"use strict";
// Local test fixtures only. Deterministic accounts and salts are not for deployment.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const {ethers} = require("ethers"), solc = require("solc"), ganache = require("ganache");
const file = "ProofBoard.sol", content = fs.readFileSync(path.join(__dirname,"contracts",file),"utf8");
const build = JSON.parse(solc.compile(JSON.stringify({
  language:"Solidity", sources:{[file]:{content}}, settings:{
    optimizer:{enabled:true,runs:200}, viaIR:false, evmVersion:"shanghai",
    outputSelection:{"*":{"*":["abi","evm.bytecode.object"]}}
  }
})));
for (const e of build.errors || []) assert.notEqual(e.severity,"error",e.formattedMessage);

async function verify(chain) {
  const p = new ethers.BrowserProvider(chain,undefined,{cacheTimeout:-1,pollingInterval:10});
  const [sponsor,a,b,c,d] = await Promise.all([0,1,2,3,4].map(i=>p.getSigner(i)));
  const checks=[], opts={gasLimit:1500000}, zero=ethers.ZeroHash;
  let serial=0;
  const mine=()=>p.send("evm_mine",[]);
  async function deploy(name,rows,universe,value,lifetime=50) {
    const code=build.contracts[file][name];
    const board=await new ethers.ContractFactory(code.abi,code.evm.bytecode.object,sponsor)
      .deploy(rows,universe,lifetime,{value,gasLimit:8000000});
    return board.waitForDeployment();
  }
  async function send(tx) {
    const receipt=await (await tx).wait();
    assert.equal(receipt.status,1);
  }
  async function deny(method,args,reason,callOnly=false) {
    await assert.rejects(method.staticCall(...args),{code:"CALL_EXCEPTION",reason});
    const row={method:method.name,eth_call:reason};
    if (!callOnly) {
      const tx=await method(...args,opts);
      await assert.rejects(tx.wait(),{code:"CALL_EXCEPTION"});
      const r=await p.getTransactionReceipt(tx.hash);
      assert.equal(r.status,0);
      row.revertedTx={hash:tx.hash,block:r.blockNumber,status:r.status,gas:Number(r.gasUsed)};
    }
    checks.push(row);
  }
  async function seal(board,id,values) {
    const salt=ethers.id("fixture-"+(++serial));
    await send(board.commit(await board.digestOf(id===0?1:2,id,values,salt),opts));
    return salt;
  }
  const candidate=async (x,m)=>send(x.candidate(m,await seal(x,0,[m]),opts));
  const close=async (x,id,v)=>send(x.close(id,v,await seal(x,id,v),opts));
  async function badProof(x,id,v,reason) {
    const salt=await seal(x,id,v);
    await mine(); // Isolate proof failure from the same-block reveal rule.
    await deny(x.close,[id,v,salt],reason);
  }
  async function settlement(board,expected,solved) {
    const users=[sponsor,a,b,c,d];
    const credits=async()=>Promise.all(users.map(u=>board.credits(u.address).then(Number)));
    assert.deepEqual(await credits(),expected);
    assert.equal(await board.solved(),solved);
    assert.equal(await board.expired(),!solved);
    assert.equal(await board.escrow(),0n);
    const balance=async()=>Number(await p.getBalance(await board.getAddress()));
    assert.equal(await balance(),expected.reduce((x,y)=>x+y,0));
    for (const [i,u] of users.entries()) if (expected[i]) await send(board.connect(u).withdraw(opts));
    assert.equal(await balance(),0);
    assert.deepEqual(await credits(),users.map(()=>0));
    return {solved,best:Number(await board.best()),creditsBeforeWithdrawal:expected,balanceAfterWithdrawal:0};
  }

  const g=await deploy("CliqueBoard",[18,5,10,20,9],0,1001);
  const ga=g.connect(a),gb=g.connect(b),gc=g.connect(c);
  await deny(gb.close,[1,[],zero],"no candidate");
  const bad=await seal(ga,0,[5]);
  await mine();
  await deny(ga.candidate,[5,bad],"not a clique");
  const good=await seal(ga,0,[3]);
  await deny(ga.candidate,[3,good],"missing or fresh commitment",true);
  await send(ga.candidate(3,good,opts)); // Next mined block must accept.
  await badProof(gb,1,[3,28],"group has edge");
  await send(gb.split(1,0,opts));
  await badProof(gb,2,[10,10],"invalid group");
  await close(gb,2,[10,20]);
  await deny(gc.close,[2,[10,20],zero],"not live");
  await close(gc,3,[18]);
  const cycle=await settlement(g,[0,501,250,250,0],true);
  assert.equal(cycle.best,2);
  await deny(ga.withdraw,[],"cannot withdraw");

  const t=await deploy("CoverBoard",[3,6,5],7,1003);
  const ta=t.connect(a),tb=t.connect(b),tc=t.connect(c);
  await candidate(ta,7);
  await candidate(t.connect(d),3);
  await deny(ta.candidate,[7,zero],"no improvement");
  await badProof(tb,1,[3],"test hits multiple targets");
  await badProof(tb,1,[0],"bound too low");
  await send(tb.split(1,0,opts));
  await badProof(tb,3,[1],"invalid target packing");
  await close(tb,2,[3]);
  await close(tc,3,[4]);
  const cover=await settlement(t,[0,0,250,251,502],true);
  assert.equal(cover.best,2);

  const h=await deploy("CoverBoard",[1,2,4],7,1001,10);
  await send(h.connect(c).split(1,0,opts));
  await candidate(h.connect(a),7);
  await close(h.connect(b),2,[0]); // Excluding test 0 leaves target 0 impossible.
  assert.equal(await h.openCount(),1n);
  while (BigInt(await p.getBlockNumber())<=await h.deadline()) await mine();
  await send(h.connect(d).expire(opts));
  const timeout=await settlement(h,[751,0,250,0,0],false);
  const summary={scenarios:checks.length,ethCalls:checks.length,revertedTx:checks.filter(x=>x.revertedTx).length,
    callOnly:checks.filter(x=>!x.revertedTx).length};
  assert.deepEqual(summary,{scenarios:11,ethCalls:11,revertedTx:10,callOnly:1});
  return {summary,compiler:solc.version(),sourceKeccak:ethers.id(content),unit:"test wei",
    creditOrder:["sponsor","a","b","c","d"],cycle,cover,timeout,checks};
}

(async()=>{
  const chain=ganache.provider({logging:{quiet:true},chain:{hardfork:"shanghai",vmErrorsOnRPCResponse:false},
    wallet:{deterministic:true,totalAccounts:5}});
  try {
    const result=await verify(chain);
    if (process.argv.includes("--save"))
      fs.writeFileSync(path.join(__dirname,"verification.json"),JSON.stringify(result,null,2)+"\n");
    console.log(result.summary);
  } finally { await chain.disconnect(); }
})().catch(e=>{console.error(e);process.exitCode=1});
