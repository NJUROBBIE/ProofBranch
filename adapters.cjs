"use strict";
const assert=require("node:assert/strict");
const bit=i=>1n<<BigInt(i);
function mask(list,n=64){
  assert(Array.isArray(list)&&list.length<=n,"invalid list");
  let m=0n;
  for(const i of list){
    assert(Number.isInteger(i)&&i>=0&&i<n&&!(m&bit(i)),"repeated or out of range");
    m |= bit(i);
  }
  return m;
}
function ids(m){const out=[];for(let i=0;m!==0n;i++,m>>=1n)if(m&1n)out.push(i);return out;}
const count=m=>ids(m).length;
const union=(rows,indices)=>indices.reduce((s,i)=>s|rows[i],0n);

// Finder A never receives the reference optimum. Every returned improvement
// consists of the underlying indices, not a trusted numerical score.
function clique({n,edges}){
  const rows=Array(n).fill(0n);
  for(const [i,j] of edges){rows[i]|=bit(j);rows[j]|=bit(i)}
  function find(){
    let best=[];
    function visit(c,p){
      if(c.length>best.length)best=c.slice();
      while(p.length+c.length>best.length){
        const v=p.pop();
        visit([...c,v],p.filter(w=>rows[v]&bit(w)));
      }
    }
    visit([],ids(bit(n)-1n).reverse());
    return best;
  }
  function groups(vertices){
    // Smallest-last ordering and balanced greedy color classes.
    const live=vertices.slice(),order=[],out=[];
    while(live.length){
      const m=mask(live);
      live.sort((i,j)=>count(rows[j]&m)-count(rows[i]&m)||j-i);
      order.push(live.pop());
    }
    for(const v of order.reverse()){
      const available=out.filter(g=>!(mask(g)&rows[v])).sort((a,b)=>a.length-b.length);
      if(!available.length)out.push([v]);else available[0].push(v);
    }
    return out.map(g=>g.sort((a,b)=>a-b));
  }
  function inspect(branch,best){
    const colors=groups(branch.remaining);
    const bound=colors.length+branch.chosen.length;
    const m=mask(branch.remaining);
    const pivot=branch.remaining.slice().sort((a,b)=>count(rows[b]&m)-count(rows[a]&m)||a-b)[0];
    return {ok:bound<=best,bound,certificate:colors,pivot};
  }
  return {name:"clique",contract:"CliqueBoard",maximize:true,rows,universe:0n,
    view:{edges}, find,inspect,
    encode:cert=>cert.map(g=>mask(g,n))};
}

function cover({labels,tests}){
  const rows=tests.map((t,i)=>{assert.equal(t.id,i);return mask(t.hits,labels.length)});
  const n=rows.length, universe=bit(labels.length)-1n;
  assert.equal(rows.reduce((m,r)=>m|r,0n),universe);
  function find(){
    // Greedy feasible incumbent followed by strict improvement search.
    let left=universe, greedy=[];
    while(left){
      const v=rows.map((_,i)=>i).sort((i,j)=>count(rows[j]&left)-count(rows[i]&left)||i-j)[0];
      greedy.push(v);left&=~rows[v];
    }
    let chosen=greedy;
    function search(picked,available,missing){
      if(picked.length>=chosen.length)return;
      if(!missing){chosen=picked;return}
      const choices=ids(missing).map(t=>available.filter(i=>rows[i]&bit(t))).sort((a,b)=>a.length-b.length)[0];
      for(const i of choices){
        search([...picked,i],available.filter(j=>j!==i),missing&~rows[i]);
      }
    }
    search([],rows.map((_,i)=>i),universe);
    return chosen.slice().sort((a,b)=>a-b);
  }
  // Prover B packs targets no remaining test can cover together.
  function inspect(branch,best){
    const {remaining,chosen}=branch;
    const missing=universe&~union(rows,chosen);
    if(missing&~union(rows,remaining))return {ok:true,bound:"infeasible",certificate:[]};
    let packing=[];
    function pack(picked,allowed){
      if(picked.length>packing.length)packing=picked;
      if(picked.length+count(allowed)<=packing.length)return;
      for(const v of ids(allowed)){
        allowed&=~bit(v);
        const clash=union(rows,remaining.filter(i=>rows[i]&bit(v)));
        pack([...picked,v],allowed&~clash);
      }
    }
    pack([],missing);
    const bound=chosen.length+packing.length;
    const pivot=remaining.slice().sort((i,j)=>count(rows[j]&missing)-count(rows[i]&missing)||i-j)[0];
    return {ok:bound>=best,bound,certificate:packing,pivot};
  }
  return {name:"cover",contract:"CoverBoard",maximize:false,rows,universe,
    view:{labels,tests:tests.map(({id,name,hits})=>({id,name,hits}))},
    find,inspect,encode:cert=>[mask(cert,labels.length)]};
}

function load(name){
  if(name==="clique")return clique(require("./cases/karate.json"));
  if(name==="cover")return cover(require("./cases/coverage.json"));
  throw Error("unknown task");
}
module.exports={bit,mask,ids,clique,cover,load};
