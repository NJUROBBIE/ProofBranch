"use strict";
const fs=require("node:fs"), path=require("node:path"), assert=require("node:assert/strict");
const {lab,metadata}=require("./lab.cjs");
const {scenario}=require("./scenarios.cjs");
const {mask}=require("../adapters.cjs");
const {plan,size}=require("./codec.cjs");

async function trial(s,variant,cap,seed=0){
  const x=await lab(s.mode,variant,{seed});
  try{
    const {splits,proofs}=plan(x.task,s.tree,variant,cap);
    for(const f of s.finders)await x.candidate(f.actor,f.items);
    for(const b of splits)await x.split(b.actor,b.id,b.pivot);
    for(const p of proofs)await x.close(p.actor,p.id,p.values);
    const best=Number(await x.call("best"));
    assert(await x.call("solved"));
    assert.equal(await x.call("openCount"),0n);
    assert.equal(await x.call("escrow"),0n);
    assert.equal(best,s.finders.at(-1).items.length);
    assert.equal(await x.call("bestMask"),mask(s.finders.at(-1).items));
    const credits=await x.claim();
    assert.equal(credits.reduce((a,b)=>a+b,0),1048576);
    const receipts=x.receipts;
    const work=receipts.filter(r=>r.method!=="deploy"&&r.method!=="withdraw");
    const sum=(l,k="gas")=>l.reduce((s,r)=>s+r[k],0);
    assert.equal(work.length,2*s.finders.length+splits.length+2*proofs.length);
    return {name:s.name,variant,cap,seed,best,credits,leaves:size(s.tree),
      publicSplits:splits.length,packets:proofs.map(({actor,id,leaves})=>({actor,id,leaves})),
      transactions:work.length+1,withdrawals:receipts.length-work.length-1,
      execution:sum(work),deployment:receipts[0].gas,throughSolve:sum(work)+receipts[0].gas,
      allGas:sum(receipts),inputBytes:sum(work,"bytes"),maxClose:Math.max(...work.filter(r=>r.method==="close").map(r=>r.gas)),receipts};
  }finally{await x.disconnect()}
}

async function main(){
  const scenarios=["clique","cover","team-clique","team-cover","extra-clique","extra-cover","forced-cover"].map(scenario);
  const runs=[];
  for(const s of scenarios){
    const max=size(s.tree);
    const caps=s.name==="cover"?[1,2,3,4,7]:Array.from(new Set([1,max]));
    const versions=[["original",1],...caps.map(c=>["bundle",c])];
    if(s.name!=="forced-cover"){
      for(const c of (s.name==="cover"||s.name==="team-cover"?[1,max]:[max])) versions.push(["weighted",c],["work",c]);
    }
    for(const [variant,cap] of versions){
      const r=await trial(s,variant,cap);
      console.log(s.name,variant,cap,r.transactions,r.execution,r.throughSolve,r.allGas,r.credits.join("/"));
      runs.push(r);
    }
  }
  // Only the random salt changes. This is calldata sensitivity, not an
  // independent sample of graphs or a wall-clock performance estimate.
  const sensitivity=[];
  for(const variant of ["original","bundle","weighted","work"]){
    const cap=variant==="original"?1:7;
    const base=runs.find(r=>r.name==="cover"&&r.variant===variant&&r.cap===cap);
    const execution=[base.execution];
    for(const seed of [1,2,3,4]){
      const r=await trial(scenarios[1],variant,cap,seed);
      assert.deepEqual(r.credits,base.credits);
      execution.push(r.execution);
    }
    sensitivity.push({variant,cap,execution,min:Math.min(...execution),max:Math.max(...execution)});
  }
  console.log("sensitivity",JSON.stringify(sensitivity));
  if(process.argv.includes("--save")){
    fs.writeFileSync(path.join(__dirname,"results.json"),JSON.stringify({metadata:metadata(),scenarios,runs,sensitivity},null,2)+"\n");
  }
}
module.exports={trial};
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1});
