"use strict";

// Local teaching fixture. Each ephemeral capability maps to one test signer.
const http=require("node:http"),crypto=require("node:crypto");
const fs=require("node:fs"),path=require("node:path");
const {load}=require("./adapters.cjs");
const {openLab}=require("./client.cjs");
const json=value=>JSON.stringify(value,(_,v)=>typeof v==="bigint"?String(v):v);

function definitions(mode,role) {
  const item={type:"integer",minimum:0,maximum:63};
  const list={type:"array",items:item,maxItems:64,uniqueItems:true};
  const id={type:"integer",minimum:1};
  const def=(name,description,properties={})=>({name,description,inputSchema:{
    type:"object",properties,required:Object.keys(properties),additionalProperties:false
  }});
  const tools=[def("observe","Current task, best candidate and open branches. All item IDs are zero-based.")];
  if(role==="finder"){
    tools.push(def("candidate",mode==="cover"
      ?"Submit test IDs whose union covers all labels. Minimize count."
      :"Submit pairwise adjacent vertex IDs. Maximize count.",{items:list}));
  }else{
    tools.push(def("advise","Inspect every open branch without writing. When ok is true its certificate may close the branch. Otherwise consider splitting on pivot."));
    tools.push(def("split","Split an open branch by excluding or including one remaining item.",{id,pivot:item}));
    tools.push(def("proof",mode==="cover"
      ?"Submit uncovered label IDs with at most one per remaining test. Send [] for an infeasible branch."
      :"Submit a partition of the remaining vertices into independent sets.",{
        id,certificate:mode==="cover"?list:{type:"array",maxItems:64,items:list}
      }));
  }
  return tools;
}

async function main() {
  const mode=process.argv.includes("--clique")?"clique":"cover";
  const task=load(mode);
  const lab=await openLab(task);
  const roles=new Map(), calls=[];
  for(const [index,role] of [[1,"finder"],[2,"prover"]]){
    const handle="/"+crypto.randomBytes(16).toString("hex");
    roles.set(handle,{role,tools:definitions(mode,role),client:lab.client(index)});
  }
  let finishing=false,stopped=false;
  const server=http.createServer(async(req,res)=>{
    const reply=(code,v)=>{
      res.writeHead(code,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"});
      res.end(json(v));
    };
    const info=roles.get(req.url);
    if(req.method!=="POST"||!info||req.headers.origin||req.headers["content-type"]!=="application/json")
      return reply(403,{error:"not authorized"});
    try{
      let raw="";
      for await(const chunk of req){raw+=chunk.toString();if(raw.length>65536)throw Error("message too long")}
      const {name,args={}}=JSON.parse(raw);
      if(name==="list")return reply(200,info.tools);
      const def=info.tools.find(t=>t.name===name);
      if(!def)return reply(403,{error:"method unavailable for this role"});
      const params=def.inputSchema.required;
      if(!args||typeof args!=="object"||Array.isArray(args)||Object.keys(args).length!==params.length||
         !params.every(k=>Object.hasOwn(args,k)))throw Error("invalid argument fields");
      const read=name==="observe"||name==="advise";
      let result;
      if(read){
        const s=await info.client.observe();
        if(name==="observe")result={...s,mode,view:task.view};
        else{
          result={status:s.status,block:s.block,best:s.best,branches:[]};
          if(s.status==="open"&&s.best==null)result.reason="Wait for the finder to submit a feasible candidate.";
          else if(s.status==="open")result.branches=s.branches.map(b=>({id:b.id,...task.inspect(b,s.best)}));
        }
      }else{
        result=await info.client.submit({...args,type:name});
      }
      const recorded=name==="observe"
        ?{block:result.block,status:result.status,best:result.best,open:result.branches.map(b=>b.id)}
        :result;
      const record={role:info.role,name,args,result:recorded};
      calls.push(record);
      if(!read)console.log(json(record));
      if(!read&&result.status==="accepted"){
        const snapshot=await info.client.observe();
        if(snapshot.status==="solved"&&!finishing){
          finishing=true;
          const credits=await Promise.all([lab.credit(1),lab.credit(2)]);
          console.log("SOLVED",snapshot.best,"credits",credits);
          setTimeout(stop,10000).unref();
          if(process.argv.includes("--save")){
            const archive={mode,view:task.view,calls,snapshot,credits};
            fs.writeFileSync(path.join(__dirname,"session-"+mode+".json"),JSON.stringify(JSON.parse(json(archive)),null,2)+"\n");
          }
        }
      }
      reply(200,result);
    }catch(e){if(!res.headersSent)reply(400,{error:e.message})}
  });
  const timeout=setTimeout(stop,600000);
  function stop(){
    if(stopped)return;
    stopped=true;
    clearTimeout(timeout);
    server.close(async()=>{await lab.disconnect()});
  }
  process.once("SIGINT",stop);
  process.once("SIGTERM",stop);
  server.listen(0,"127.0.0.1",()=>{
    for(const [key,r] of roles)console.log(r.role,server.address().port+key);
    console.log("Local",mode,"lab. Give each agent only its own handle. Closes after 10 minutes or 10 seconds after solving.");
  });
}

main().catch(e=>{console.error(e);process.exitCode=1});
