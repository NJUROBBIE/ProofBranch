"use strict";
// Shared local EVM client for both tasks. Presentation and certificate encoders
// are provided by the adapter. The contract rechecks every claimed result.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {ethers}=require("ethers");
const {mask,ids}=require("./adapters.cjs");

let compilation;
function compile(name){
  if(!compilation){
    const content=fs.readFileSync(path.join(__dirname,"contracts","ProofBoard.sol"),"utf8");
    const output=JSON.parse(require("solc").compile(JSON.stringify({
      language:"Solidity",sources:{"ProofBoard.sol":{content}},
      settings:{optimizer:{enabled:true,runs:200},evmVersion:"shanghai",viaIR:false,
        outputSelection:{"*":{"*":["abi","evm.bytecode.object"]}}}
    })));
    if(output.errors?.some(e=>e.severity==="error"))throw Error(JSON.stringify(output.errors));
    compilation=output.contracts["ProofBoard.sol"];
  }
  return compilation[name];
}

function createClient(board,task,{fromBlock=0,allow=["candidate","proof","split"],maxWrites=100}={}){
  const provider=board.runner.provider;
  let writes=0,busy=false;
  async function observe(){
    const block=Number(await provider.send("eth_blockNumber",[])),at={blockTag:block};
    const [solved,expired,deadline,has,best,items,open,splits,closed]=await Promise.all([
      board.solved(at),board.expired(at),board.deadline(at),board.hasCandidate(at),board.best(at),
      board.bestMask(at),board.openCount(at),board.queryFilter("Split",fromBlock,block),
      board.queryFilter("Closed",fromBlock,block)]);
    const live=new Set([1]);
    for(const e of splits){
      const [id,,l,r]=Array.from(e.args,Number);
      assert(live.delete(id),"missing history");
      live.add(l);live.add(r);
    }
    for(const e of closed)assert(live.delete(Number(e.args[0])),"closed unknown node");
    assert.equal(live.size,Number(open));
    const branches=await Promise.all([...live].map(async id=>{
      const x=await board.nodes(id,at);
      assert(x.live);
      return {id,remaining:ids(x.remaining),chosen:ids(x.chosen),prize:String(x.prize)};
    }));
    const status=solved?"solved":expired||block>Number(deadline)?"expired":"open";
    return {name:task.name,maximize:task.maximize,status,block,deadline:Number(deadline),
      best:has?Number(best):null,items:ids(items),branches};
  }
  async function submit(action){
    const receipts=[];
    const stop=(status,reason)=>({status,reason,receipts});
    if(busy)return stop("busy","one pending write per client");
    busy=true;
    async function send(method,args){
      const estimate=await board[method].estimateGas(...args);
      assert(estimate<2500000n,"local gas budget");
      writes++;
      const r=await (await board[method](...args,{gasLimit:2500000})).wait();
      receipts.push({block:r.blockNumber,method,gas:Number(r.gasUsed),hash:r.hash});
    }
    try{
      const a=structuredClone(action);
      if(a.type==="idle")return stop("idle",a.reason);
      if(!allow.includes(a.type))return stop("rejected","not authorized");
      const s=await observe();
      const b=s.branches.find(x=>x.id===a.id);
      if(s.status!=="open"||(!b&&a.type!=="candidate"))return stop("stale","target inactive");
      const cost=a.type==="split"?1:2;
      if(writes+cost>maxWrites||s.block+cost>s.deadline)return stop("limited","write budget or deadline");
      if(a.type==="split"){
        if(!b.remaining.includes(a.pivot)||BigInt(b.prize)<2n)return stop("rejected","invalid pivot or exhausted prize");
        await send("split",[b.id,a.pivot]);
      }else{
        const isCandidate=a.type==="candidate";
        assert(isCandidate||a.type==="proof","unknown action");
        const id=isCandidate?0:b.id;
        if(!isCandidate&&s.best===null)return stop("waiting","no incumbent");
        if(isCandidate&&s.best!==null&&(task.maximize?a.items.length<=s.best:a.items.length>=s.best))
          return stop("stale","not an improvement");
        const data=isCandidate?[mask(a.items,task.rows.length)]:task.encode(a.certificate);
        const salt=ethers.hexlify(ethers.randomBytes(32));
        const digest=ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
          ["uint256","address","address","uint8","uint256","uint256[]","bytes32"],
          [(await provider.getNetwork()).chainId,await board.getAddress(),await board.runner.getAddress(),
            isCandidate?1:2,id,data,salt]));
        await send("commit",[digest]);
        if(!isCandidate&&!(await board.nodes(id)).live)return stop("stale","changed after commit");
        if(isCandidate)await send("candidate",[data[0],salt]);
        else await send("close",[id,data,salt]);
      }
      return stop("accepted",a.type);
    }catch(e){
      if(e.receipt)receipts.push({block:e.receipt.blockNumber,method:"revert",gas:Number(e.receipt.gasUsed)});
      if(e.code==="CALL_EXCEPTION"||e.code==="ERR_ASSERTION"||e instanceof TypeError)
        return stop("rejected",e.reason||e.shortMessage||e.message);
      throw e;
    }finally{busy=false}
  }
  async function step(policy){
    const state=await observe();
    if(state.status!=="open")return {state,result:{status:"finished",receipts:[]}};
    const action=await policy(structuredClone(state));
    return {state,action,result:await submit(action)};
  }
  return {observe,submit,step};
}

async function openLab(task,{lifetime=500,funding=1048576}={}){
  const code=compile(task.contract);
  const chain=require("ganache").provider({chain:{hardfork:"shanghai",chainId:1337},
    wallet:{totalAccounts:6},logging:{quiet:true}});
  try{
    const provider=new ethers.BrowserProvider(chain,undefined,{cacheTimeout:-1,pollingInterval:10});
    const people=await Promise.all([0,1,2,3,4,5].map(i=>provider.getSigner(i)));
    const factory=new ethers.ContractFactory(code.abi,code.evm.bytecode.object,people[0]);
    const board=await factory.deploy(task.rows,task.universe,lifetime,{value:funding,gasLimit:10000000});
    const deployment=await board.deploymentTransaction().wait();
    assert.equal(await board.maximize(),task.maximize);
    return {client:(i,options={})=>createClient(board.connect(people[i]),task,{fromBlock:deployment.blockNumber,...options}),
      deploymentGas:Number(deployment.gasUsed),credit:async i=>Number(await board.credits(people[i].address)),
      escrow:async()=>Number(await board.escrow()),disconnect:()=>chain.disconnect()};
  }catch(e){await chain.disconnect();throw e}
}
module.exports={createClient,openLab,compile};
