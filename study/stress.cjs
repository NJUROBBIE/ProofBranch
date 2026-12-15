"use strict";
// Tests use real transactions on an isolated in-memory chain. Failed reveals
// still incur gas. A reverted operation is never counted as successful work.
const fs=require("node:fs"), path=require("node:path"), assert=require("node:assert/strict");
const {lab}=require("./lab.cjs");
const {scenario}=require("./scenarios.cjs");
const {plan}=require("./codec.cjs");
const sum=list=>list.reduce((s,r)=>s+r.gas,0);
const noCredit=[0,0,0,0,0,0];
async function fixture(mode,variant,fn,init){
  const x=await lab(mode,variant,init);
  try {return await fn(x)} finally {await x.disconnect()}
}
async function wrongLast(variant,cap){
  return fixture("cover",variant,async x=>{
    const s=scenario("cover");
    const {splits,proofs}=plan(x.task,s.tree,variant,cap);
    await x.candidate(1,s.finders[0].items);
    for(const b of splits)await x.split(b.actor,b.id,b.pivot);
    for(const p of proofs.slice(0,-1))await x.close(4,p.id,p.values);
    const last=proofs.at(-1),bad=last.values.slice();
    bad[bad.length-1]=1n<<62n;
    const before=await x.credit();
    const start=x.receipts.length;
    await x.close(4,last.id,bad,true);
    const wasted=sum(x.receipts.slice(start));
    assert.deepEqual(await x.credit(),before);
    assert.equal(await x.call("openCount"),1n);
    assert(!await x.call("solved"));
    await x.close(4,last.id,last.values);
    assert(await x.call("solved"));
    assert.deepEqual(await x.claim(),[0,524288,0,0,524288,0]);
    return {variant,cap,preservedLeaves:7-last.leaves,repeatedLeaves:last.leaves,creditBeforeRetry:before[4],
      wastedGas:wasted,allGas:sum(x.receipts),failure:x.receipts[start+1]};
  });
}
async function forced(variant){
  return fixture("cover",variant,async x=>{
    const s=scenario("cover");
    assert.equal(await x.call("forced"),1792n); // bits 8, 9, 10
    await x.candidate(1,s.finders[0].items);
    const rejected=[];
    for(const pivot of [8,9,10])rejected.push(await x.split(5,1,pivot,true));
    assert.equal(await x.call("openCount"),1n);
    assert.deepEqual(await x.credit(),noCredit);
    await x.close(4,1,x.encode(s.tree));
    const credits=await x.claim();
    assert.deepEqual(credits,[0,524288,0,0,524288,0]);
    return {variant,rejected,credits};
  });
}
async function malformed(){
  return fixture("cover","work",async x=>{
    const s=scenario("team-cover"),t=scenario("cover").tree;
    const values=x.encode(t),bad=[];
    await x.candidate(1,s.finders.at(-1).items);
    await x.candidate(2,s.finders[0].items,true);
    await x.candidate(3,s.finders.at(-1).items,true);
    for(const [reason,tape] of [["missing right subtree",[128,...x.encode(t.left)]],["trailing data",[...values,1,0]],
      ["illegal opcode",[65]],["repeated pivot",[128,...values]],["short certificate",[1]]]){
      const r=await x.close(4,1,tape,true);
      bad.push({reason,hash:r.hash});
      assert.equal(await x.call("openCount"),1n);
      assert.deepEqual(await x.credit(),noCredit);
    }
    const salt=await x.seal(4,2,1,values);
    await x.send(5,"close",[1,values,salt],{},true);
    await x.send(4,"close",[1,values,salt]);
    await x.send(4,"close",[1,values,salt],{},true);
    const credits=await x.claim();
    assert.deepEqual(credits,[0,524288,0,0,524288,0]);
    await x.send(4,"withdraw",[],{},true);
    return {bad,credits,reverts:x.receipts.filter(r=>!r.ok)};
  });
}
async function race(){
  return fixture("cover","work",async x=>{
    const s=scenario("cover");
    await x.candidate(1,s.finders[0].items);
    const tape=x.encode(s.tree);
    const salt=await x.seal(4,2,1,tape);
    const lostCommit=x.receipts.at(-1).gas;
    await x.split(5,1,0);
    const stale=await x.send(4,"close",[1,tape,salt],{},true);
    assert.deepEqual(await x.credit(),noCredit);
    assert.equal(await x.call("openCount"),2n);
    await x.close(4,2,x.encode(s.tree.left));
    await x.close(5,3,x.encode(s.tree.right));
    const credits=await x.claim();
    assert.deepEqual(credits,[0,524288,0,0,320399,203889]);
    return {lostCommit,stale,credits};
  });
}
async function timeout(){
  return fixture("cover","work",async x=>{
    const s=scenario("team-cover");
    for(const f of s.finders)await x.candidate(f.actor,f.items);
    await x.split(4,1,0);
    await x.close(4,2,x.encode(s.tree.left));
    const due=(await x.credit())[4];
    assert.equal(due,306);
    for(let i=0;i<6;i++)await x.rpc("evm_mine");
    await x.send(5,"expire");
    await x.send(5,"expire",[],{},true);
    assert(!await x.call("solved"));
    const credits=await x.claim();
    assert.deepEqual(credits,[695,0,0,0,306,0]);
    return {fund:1001,credits};
  },{lifetime:12,fund:1001});
}
async function sequence(mode){
  return fixture(mode,"work",async x=>{
    const s=scenario("team-"+mode),single=scenario(mode);
    const items=s.finders.map(f=>f.items);
    const trivial=mode==="clique"?[0]:x.task.rows.map((_,i)=>i);
    await x.candidate(1,trivial);
    for(const c of items)await x.candidate(2,c);
    await x.close(4,1,x.encode(single.tree));
    const credits=await x.claim();
    assert.deepEqual(credits,[0,0,524288,0,524288,0]);
    return {mode,credits};
  });
}
async function main(){
  const failures=[];
  for(const [v,c] of [["original",1],["bundle",1],["bundle",4],["bundle",7],["work",7]]){
    failures.push(await wrongLast(v,c));
  }
  const report={failures,mandatory:[await forced("weighted"),await forced("work")],malformed:await malformed(),
    race:await race(),timeout:await timeout(),sequences:[await sequence("cover"),await sequence("clique")]};
  console.log(failures.map(({failure,...x})=>x));
  console.log("forced, malformed, race, timeout, sequences OK");
  if(process.argv.includes("--save"))fs.writeFileSync(path.join(__dirname,"stress.json"),JSON.stringify(report,null,2)+"\n");
}
main().catch(e=>{console.error(e);process.exitCode=1});
