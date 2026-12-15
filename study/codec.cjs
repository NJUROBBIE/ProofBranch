"use strict";
const {ethers} = require("ethers");
const assert = require("node:assert/strict");
const leaf = t => Object.hasOwn(t,"certificate");
const size = t => leaf(t) ? 1 : size(t.left)+size(t.right);
const depth = t => leaf(t) ? 0 : 1+Math.max(depth(t.left),depth(t.right));
const same = (t,actor) => t.actor===actor && (leaf(t) || (same(t.left,actor)&&same(t.right,actor)));

// No signatures are delegated. Encode exactly one author's full subtree.
function encodeTree(task,t) {
  assert(same(t,t.actor) && depth(t)<=16,"cut the tree at author or depth changes");
  const out=[];
  function visit(n){
    if(leaf(n)){
      const words=task.encode(n.certificate);
      out.push(words.length,...words);
    }else{
      assert(Number.isInteger(n.pivot)&&n.pivot>=0&&n.pivot<64);
      out.push(128+n.pivot);
      visit(n.left);visit(n.right);
    }
  }
  visit(t);
  return out;
}

// Breadth-first local execution plan. In a live race, obtain IDs from Split
// events and refresh stale plans. No direct parent IDs inside the tape.
function plan(task,tree,variant,cap) {
  assert(Number.isInteger(cap)&&cap>=1);
  const queue=[{t:tree,id:1}],splits=[],proofs=[];
  let nextId=2;
  for(const {t,id} of queue){
    if(leaf(t)||(variant!=="original" && size(t)<=cap && depth(t)<=16 && same(t,t.actor))){
      proofs.push({actor:t.actor,id,leaves:size(t),
          values:variant==="original"?task.encode(t.certificate):encodeTree(task,t)});
    }else{
      splits.push({actor:t.actor,id,pivot:t.pivot});
      queue.push({t:t.left,id:nextId++},{t:t.right,id:nextId++});
    }
  }
  assert.equal(proofs.length,splits.length+1);
  assert.equal(proofs.reduce((s,x)=>s+x.leaves,0),size(tree));
  return {splits,proofs};
}

// For a live ethers signer. The benchmark uses the same codec but issues
// local JSON-RPC directly to inspect receipts and reproduce exact gas costs.
async function submitSubtree(board,task,id,tree){
  const values=encodeTree(task,tree);
  const salt=ethers.hexlify(ethers.randomBytes(32));
  const digest=await board.digestOf(2,id,values,salt);
  const commit=await (await board.commit(digest)).wait();
  const state=await board.nodes(id);
  if(!state.level)return {status:"stale",commit};
  const close=await (await board.close(id,values,salt)).wait();
  return {status:"accepted",commit,close};
}
module.exports={encodeTree,plan,size,submitSubtree};
