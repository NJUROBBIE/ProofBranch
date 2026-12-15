"use strict";
// Independently compare each on-chain milestone payment with the permutation
// calculation in order.py. Only strict improvements are sent to the chain.
const assert=require("node:assert/strict");
const path=require("node:path"), fs=require("node:fs");
const {lab}=require("./lab.cjs"), {scenario}=require("./scenarios.cjs");
async function main(){
  const reference=require("./order.json");
  const runs=[];
  for(const s of reference.scenarios){
    const {mode,finders,tree}=scenario(s.name);
    for(const order of s.orders){
      const x=await lab(mode,"work");
      try{
        const accepted=[];
        for(const i of order.order){
          const {actor,items}=finders.find(f=>f.actor===i);
          if(await x.call("hasCandidate")){
            const now=Number(await x.call("best"));
            if(x.task.maximize?items.length<=now:items.length>=now)continue;
          }
          accepted.push(actor);
          await x.candidate(actor,items);
        }
        assert.deepEqual(accepted,order.accepted);
        await x.split(4,1,tree.pivot);
        await x.close(4,2,x.encode(tree.left));
        await x.close(5,3,x.encode(tree.right));
        assert(await x.call("solved"));
        const credits=await x.claim();
        assert.deepEqual(credits.slice(1,4),order.paid);
        assert.equal(credits.reduce((a,b)=>a+b),1048576);
        runs.push({name:s.name,order:order.order,accepted,credits,receipts:x.receipts});
      }finally{await x.disconnect()}
    }
  }
  assert.equal(runs.length,12);
  if(process.argv.includes("--save"))fs.writeFileSync(path.join(__dirname,"arrivals.json"),JSON.stringify({runs},null,2)+"\n");
  console.log("12/12 on-chain finder order checks passed, withdrawals included");
}
main().catch(e=>{console.error(e);process.exitCode=1});
