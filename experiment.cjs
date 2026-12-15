"use strict";
const {load}=require("./adapters.cjs");
const {openLab}=require("./client.cjs");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {audit,measure}=require("./cases/loan.cjs");

function prove(task,state){
  if(state.best===null)return {type:"idle",reason:"waiting for candidate"};
  const work=state.branches.map(b=>({id:b.id,...task.inspect(b,state.best)}));
  const ready=work.find(w=>w.ok);
  if(ready)return {type:"proof",id:ready.id,certificate:ready.certificate};
  const todo=work.find(w=>Number.isInteger(w.pivot));
  if(!todo)throw Error("no applicable action");
  return {type:"split",id:todo.id,pivot:todo.pivot};
}

async function trial(name,handoff){
  const task=load(name),lab=await openLab(task);
  try{
    const a=lab.client(1,{allow:["candidate"]}),b=lab.client(2,{allow:["split","proof"]});
    const trace=[];
    function note(actor,x){
      const {state,action,result}=x;
      trace.push({actor,blockBefore:state.block,openBefore:state.branches.map(t=>t.id),action,...result});
      assert.equal(result.status,"accepted",JSON.stringify(result));
    }
    note(1,await a.step(()=>({type:"candidate",items:task.find()})));
    const root=await b.observe();
    const original=prove(task,root);
    const first=task.inspect(root.branches[0],root.best);
    let stale=null;
    if(handoff){
      // Fault injection: a different participant spends the root, then stops.
      const disruptor=lab.client(3,{allow:["split"]});
      note(3,await disruptor.step(()=>({type:"split",id:1,pivot:first.pivot})));
      stale=await b.submit(original);
      assert.equal(stale.status,"stale");assert.equal(stale.receipts.length,0);
    }
    // A newly instantiated client has neither the old plan nor local branch history.
    const checker=handoff?lab.client(4,{allow:["split","proof"]}):b;
    for(let i=0;i<50;i++){
      const step=await checker.step(s=>prove(task,s));
      if(step.result.status==="finished")break;
      note(handoff?4:2,step);
    }
    const final=await checker.observe();
    assert.equal(final.status,"solved");
    assert.equal(final.branches.length,0);
    assert.equal(await lab.escrow(),0);
    const credits=await Promise.all([0,1,2,3,4].map(i=>lab.credit(i)));
    assert.equal(credits[1],524288);
    assert.equal(credits[handoff?4:2],524288);
    assert.equal(credits.reduce((a,b)=>a+b,0),1048576);
    const tx=trace.flatMap(s=>s.receipts);
    const splits=trace.filter(s=>s.action.type==="split").length;
    const closes=trace.filter(s=>s.action.type==="proof").length;
    assert.equal(splits+1,closes);
    const runGas=tx.reduce((x,r)=>x+r.gas,0);
    return {task:name,handoff,best:final.best,items:final.items,rootBound:first.bound,rootCertificate:first.certificate,
      splits,closes,transactions:1+tx.length,deployment:lab.deploymentGas,runGas,totalGas:lab.deploymentGas+runGas,
      credits,stale,trace};
  }finally{await lab.disconnect()}
}
function referenceClique(){
  const {n,edges}=require("./cases/karate.json");
  const edge=new Set(edges.map(([i,j])=>Math.min(i,j)*n+Math.max(i,j)));
  let best=0;
  function walk(c,lo){
    best=Math.max(best,c.length);
    for(let i=lo;i<n;i++) if(c.every(j=>edge.has(j*n+i)))walk([...c,i],i+1);
  }
  walk([],0);return best;
}
async function main(){
  const trials=[];
  const reference={clique:referenceClique(),cover:audit(measure()).min};
  for(const name of ["clique","cover"])for(const handoff of [false,true]){
    const r=await trial(name,handoff);
    assert.equal(r.best,reference[name]);
    const {trace,rootCertificate,...print}=r;
    console.log(JSON.stringify(print));trials.push(r);
  }
  if(process.argv.includes("--save"))fs.writeFileSync(path.join(__dirname,"experiment.json"),JSON.stringify({reference,trials},null,2)+"\n");
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1});
module.exports={trial,prove};
