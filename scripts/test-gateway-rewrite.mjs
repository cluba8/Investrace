import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:http";

const upstream=createServer((request,response)=>{
  response.setHeader("content-type","application/json");
  response.end(JSON.stringify({url:request.url,authorization:request.headers.authorization??null,requestId:request.headers["x-llmay-request-id"]??null}));
});
await listen(upstream);
const upstreamAddress=upstream.address();
if(!upstreamAddress||typeof upstreamAddress==="string")throw new Error("Unable to allocate upstream test port");
const testEnvironment={...process.env,API_ORIGIN:`http://127.0.0.1:${upstreamAddress.port}`,INVESTRACE_BASE_PATH:"/tools/investrace",NEXT_DIST_DIR:".next-production"};
await run(process.execPath,["node_modules/next/dist/bin/next","build"],testEnvironment);
const frontendProbe=createServer();await listen(frontendProbe);const frontendAddress=frontendProbe.address();if(!frontendAddress||typeof frontendAddress==="string")throw new Error("Unable to allocate frontend test port");const frontendPort=frontendAddress.port;await close(frontendProbe);
const child=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port",String(frontendPort)],{env:testEnvironment,stdio:["ignore","pipe","pipe"]});
let output="";child.stdout.on("data",chunk=>{output+=chunk;});child.stderr.on("data",chunk=>{output+=chunk;});
try{
  const origin=`http://127.0.0.1:${frontendPort}`;await waitUntilReady(`${origin}/healthz`,child,()=>output);
  const response=await fetch(`${origin}/tools/investrace/api/header-check`,{headers:{authorization:"Bearer gateway-rewrite-test","x-llmay-request-id":"rewrite-request-123"}});
  assert.equal(response.status,200);const body=await response.json();assert.deepEqual(body,{url:"/api/header-check",authorization:"Bearer gateway-rewrite-test",requestId:"rewrite-request-123"});
  const health=await fetch(`${origin}/healthz`);assert.equal(health.status,200);assert.equal((await health.json()).url,"/healthz");
  process.stdout.write("Gateway rewrite preserved Authorization and x-llmay-request-id; root /healthz reached the upstream.\n");
}finally{child.kill("SIGTERM");await Promise.race([new Promise(resolve=>child.once("exit",resolve)),new Promise(resolve=>setTimeout(resolve,3000))]);await close(upstream);}

function listen(server){return new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});}
function close(server){return new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
function run(command,args,env){return new Promise((resolve,reject)=>{const processHandle=spawn(command,args,{env,stdio:["ignore","pipe","pipe"]});let output="";processHandle.stdout.on("data",chunk=>{output+=chunk;});processHandle.stderr.on("data",chunk=>{output+=chunk;});processHandle.once("error",reject);processHandle.once("exit",code=>code===0?resolve():reject(new Error(`Build failed (${code}): ${output}`)));});}
async function waitUntilReady(url,processHandle,readOutput){for(let attempt=0;attempt<100;attempt+=1){if(processHandle.exitCode!==null)throw new Error(`Next exited before readiness (${processHandle.exitCode}): ${readOutput()}`);try{const response=await fetch(url);if(response.ok)return;}catch{}await new Promise(resolve=>setTimeout(resolve,100));}throw new Error(`Next did not become ready: ${readOutput()}`);}
