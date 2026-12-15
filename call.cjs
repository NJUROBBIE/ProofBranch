"use strict";
// node call.cjs <port/handle> <tool> [JSON arguments], or pass JSON via stdin.
const fs=require("node:fs");
const [handle,name,input]=process.argv.slice(2);
(async()=>{
  if(!/^\d{1,5}\/[a-f0-9]{32}$/.test(handle))throw Error("invalid local handle");
  const raw=input??(["list","observe","advise"].includes(name)?"{}":fs.readFileSync(0,"utf8"));
  const args=JSON.parse(raw.trim());
  const res=await fetch("http://127.0.0.1:"+handle,{
    method:"POST",redirect:"error",headers:{"content-type":"application/json"},
    body:JSON.stringify({name,args}),signal:AbortSignal.timeout(30000)
  });
  console.log(JSON.stringify(await res.json()));
  if(!res.ok)process.exitCode=1;
})().catch(e=>{console.error(e.message);process.exitCode=1});
