"use strict";
const {ethers} = require("ethers"), solc = require("solc");
const ganache = require("ganache");
const fs = require("node:fs"), path = require("node:path");
const assert = require("node:assert/strict");
const {load,mask} = require("../adapters.cjs");
const {compile} = require("../client.cjs");
const {encodeTree} = require("./codec.cjs");
const variants=["original","bundle","weighted","work"];
const read = name => fs.readFileSync(path.join(__dirname,name),"utf8");
let build;
function artifact(task,variant){
  assert(variants.includes(variant));
  if(variant==="original")return compile(task.contract);
  if(!build){
    const raw=JSON.parse(solc.compile(JSON.stringify({
      language:"Solidity",sources:{"TreeBoard.sol":{content:read("TreeBoard.sol")}},
      settings:{optimizer:{enabled:true,runs:200},evmVersion:"shanghai",viaIR:false,
        outputSelection:{"*":{"*":["abi","evm.bytecode.object"]}}}
    })));
    for(const e of raw.errors||[])assert.notEqual(e.severity,"error",e.formattedMessage);
    build=raw.contracts["TreeBoard.sol"];
  }
  const key=(variant[0].toUpperCase()+variant.slice(1))+(task.maximize?"Clique":"Cover");
  return build[key];
}
const metadata=()=>({compiler:solc.version(),ganache:require("ganache/package.json").version,
  ethers:ethers.version,optimizerRuns:200,viaIR:false,evm:"shanghai",fund:1048576,
  sources:["../contracts/ProofBoard.sol","TreeBoard.sol"].map(f=>[f,ethers.id(read(f))]),
  setup:"In-memory chain, fixed public teaching accounts and salts, fresh contract per run."});

async function lab(mode,variant,{seed=0,lifetime=500,fund=1048576}={}){
  const task=load(mode), artifactData=artifact(task,variant);
  const iface=new ethers.Interface(artifactData.abi);
  const chain=ganache.provider({chain:{chainId:1337,hardfork:"shanghai",time:new Date("2025-01-01T00:00:00Z")},
    wallet:{totalAccounts:6,deterministic:true},miner:{timestampIncrement:1},logging:{quiet:true}});
  const rpc=(method,...params)=>chain.request({method,params});
  const people=await rpc("eth_accounts");
  let address, serial=0;
  const receipts=[];
  async function send(actor,method,args=[],extra={},fail=false){
    const data=method==="deploy"?"0x"+artifactData.evm.bytecode.object+iface.encodeDeploy(args).slice(2)
      :iface.encodeFunctionData(method,args);
    const tx={from:people[actor],gas:"0x989680",data,...extra};
    if(address) tx.to=address;
    const hash=await rpc("eth_sendTransaction",tx);
    const r=await rpc("eth_getTransactionReceipt",hash);
    const row={method,actor,block:Number(r.blockNumber),gas:Number(r.gasUsed),
      bytes:(data.length-2)/2,ok:r.status==="0x1",hash};
    receipts.push(row);
    if(row.ok===fail){
      let reason="";
      try{await rpc("eth_call",tx,"latest")}catch(e){reason=e.message}
      throw Error(JSON.stringify({method,actor,fail,reason,row}));
    }
    if(method==="deploy")address=r.contractAddress;
    return row;
  }
  async function call(method,args=[],actor=0){
    const value=await rpc("eth_call",{from:people[actor],to:address,data:iface.encodeFunctionData(method,args)},"latest");
    const out=iface.decodeFunctionResult(method,value);
    return out.length===1?out[0]:out;
  }
  async function seal(actor,kind,id,values){
    // Fixtures only. Predictable salts must NEVER be used with real accounts.
    const salt=ethers.id("proofbranch-local-"+seed+"-"+(++serial));
    const digest=await call("digestOf",[kind,id,values,salt],actor);
    await send(actor,"commit",[digest]);
    return salt;
  }
  async function candidate(actor,items,fail=false){
    const m=mask(items);
    const salt=await seal(actor,1,0,[m]);
    return send(actor,"candidate",[m,salt],{},fail);
  }
  async function close(actor,id,values,fail=false){
    const salt=await seal(actor,2,id,values);
    return send(actor,"close",[id,values,salt],{},fail);
  }
  async function split(actor,id,pivot,fail=false){
    return send(actor,"split",[id,pivot],{},fail);
  }
  const balance=async i=>BigInt(await rpc("eth_getBalance",i==null?address:people[i],"latest"));
  const credit=async()=>Promise.all(people.map(p=>call("credits",[p]).then(Number)));
  const disconnect=()=>chain.disconnect();
  async function claim(){
    const credits=await credit();
    for(const [actor,amount] of credits.entries())if(amount){
      const before=await balance(actor);
      const r=await send(actor,"withdraw");
      const raw=await rpc("eth_getTransactionReceipt",r.hash);
      const fee=BigInt(raw.gasUsed)*BigInt(raw.effectiveGasPrice);
      assert.equal(await balance(actor)-before+fee,BigInt(amount));
    }
    assert.equal(await balance(),0n);
    assert.deepEqual(await credit(),[0,0,0,0,0,0]);
    return credits;
  }
  try{
    await send(0,"deploy",[task.rows,task.universe,lifetime],{value:ethers.toQuantity(fund)});
    if(variant!=="original"){
      assert.equal(await call("weighted"),variant!=="bundle");
      assert.equal(await call("residual"),variant==="work");
    }
    return {task,send,call,seal,candidate,close,split,balance,credit,claim,disconnect,
      rpc,receipts,people,encode:t=>encodeTree(task,t)};
  }catch(e){await disconnect();throw e}
}
module.exports={lab,metadata,artifact};
