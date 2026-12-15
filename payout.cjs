"use strict";
// Replay just the accepted agent actions in a fresh local lab. The sponsor
// account is locked immediately after deployment. No real funds are used.
const fs = require("node:fs"), path = require("node:path");
const assert = require("node:assert/strict");
const {ethers} = require("ethers");
const {compile, createClient} = require("./client.cjs");
const {load} = require("./adapters.cjs");

async function replay(mode) {
  const task = load(mode);
  const log = require("./session-"+mode+".json");
  const chain = require("ganache").provider({chain:{hardfork:"shanghai",chainId:1337},
    wallet:{totalAccounts:3}, logging:{quiet:true}});
  try {
    const provider = new ethers.BrowserProvider(chain,undefined,{cacheTimeout:-1,pollingInterval:10});
    const [sponsor,a,b] = await Promise.all([0,1,2].map(i=>provider.getSigner(i)));
    const code = compile(task.contract);
    const board = await new ethers.ContractFactory(code.abi,code.evm.bytecode.object,sponsor)
      .deploy(task.rows,task.universe,500,{value:1048576,gasLimit:10000000});
    await board.waitForDeployment();
    const addr = await board.getAddress();
    const locked = await provider.send("personal_lockAccount",[sponsor.address]);
    assert.equal(locked,true);
    const nonce = async()=>provider.getTransactionCount(sponsor.address);
    const afterDeploy = await nonce();
    assert.equal(afterDeploy,1);
    const clients = {finder:createClient(board.connect(a),task), prover:createClient(board.connect(b),task)};
    let writes = 0;
    for (const {role,name,args,result} of log.calls) {
      if (!["candidate","split","proof"].includes(name)) continue;
      assert.equal(result.status,"accepted");
      const r = await clients[role].submit({type:name,...args});
      assert.equal(r.status,"accepted");
      writes += r.receipts.length;
    }
    assert.equal(await board.solved(),true);
    assert.equal(Number(await board.best()),log.snapshot.best);
    assert.equal(await provider.getBalance(addr),1048576n);
    const claims = [];
    for (const [role,user] of [["finder",a],["prover",b]]) {
      const credit = await board.credits(user.address);
      assert.equal(credit,524288n);
      const before = await provider.getBalance(user.address);
      const r = await (await board.connect(user).withdraw({gasLimit:150000})).wait();
      const after = await provider.getBalance(user.address);
      assert.equal(r.status,1);
      assert.equal(after-before+r.fee,credit);
      assert.equal(await board.credits(user.address),0n);
      claims.push({role,credit:Number(credit),gas:Number(r.gasUsed),feeWei:String(r.fee),
        deltaWei:String(after-before),grossReceived:Number(after-before+r.fee),hash:r.hash});
    }
    const afterClaims = await nonce();
    assert.equal(afterClaims,afterDeploy);
    assert.equal(await provider.getBalance(addr),0n);
    return {mode,locked,afterDeploy,afterClaims,postDeploymentTransactions:writes+claims.length,
      claims,remainingBalance:0};
  } finally { await chain.disconnect(); }
}

(async()=>{
  const runs = [];
  for (const mode of ["clique","cover"]) runs.push(await replay(mode));
  console.log(JSON.stringify(runs));
  if (process.argv.includes("--save")) fs.writeFileSync(path.join(__dirname,"payout.json"),
    JSON.stringify({unit:"local test wei",runs},null,2)+"\n");
})().catch(e=>{console.error(e);process.exitCode=1});
