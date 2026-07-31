import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "./index";
import { createDisabledMarketDataProvider } from "./market-data";

const processes:ChildProcessWithoutNullStreams[]=[];
const directories:string[]=[];
afterEach(async()=>{
  for(const child of processes.splice(0))child.kill();
  for(const directory of directories.splice(0))rmSync(directory,{recursive:true,force:true});
});

describe("native MCP discipline end to end",()=>{
  it("installs in an arbitrary workspace and manages a discipline through the real Agent API",async()=>{
    const app=await buildApp({
      databasePath:":memory:",
      agentApiToken:"discipline-mcp-token",
      marketDataProvider:createDisabledMarketDataProvider(),
    });
    const address=await app.listen({host:"127.0.0.1",port:0});
    const workspace=mkdtempSync(join(tmpdir(),"investrace-discipline-mcp-"));
    const cwd=mkdtempSync(join(tmpdir(),"investrace-discipline-cwd-"));
    directories.push(workspace,cwd);
    const installed=spawnSync(process.execPath,[
      resolve("plugins/investrace/scripts/install-workspace.mjs"),
      "--workspace",workspace,
      "--service-url",address,
    ],{encoding:"utf8"});
    expect(installed.status,installed.stderr).toBe(0);
    const serverPath=join(workspace,".codex/plugins/investrace/scripts/investrace-mcp.mjs");
    const child=spawn(process.execPath,[serverPath],{
      cwd,
      env:{...process.env,INVESTRACE_URL:address,INVESTRACE_TOKEN:"discipline-mcp-token"},
      stdio:["pipe","pipe","pipe"],
    });
    processes.push(child);
    const rpc=createRpc(child);
    await rpc("initialize",{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"vitest",version:"1"}});
    const discipline={
      name:"MCP 测试纪律",
      category:"options",
      normalizedRule:"隔夜利好已广泛知晓且高开时，不得仅凭方向在开盘初段追入裸多期权。",
      rationale:"高开、隐含波动率和价差可能已使赔率恶化。",
      applicability:{scenarios:["gap-up-open"],instrumentTypes:["option"],symbols:[],caseTypes:["event"]},
      triggerConditions:"隔夜利好广泛传播且次日高开。",
      prohibitedActions:"未检查剩余涨幅、隐含波动率和价差就追入。",
      exceptions:"完成三项检查且确认正赔率。",
      confidence:0.8,
    };
    expect((await rpc("tools/call",{name:"investrace_validate_discipline",arguments:{discipline}})).structuredContent).toMatchObject({
      ok:true,data:{valid:true,automaticActivation:false},
    });
    const saved=await rpc("tools/call",{name:"investrace_save_discipline",arguments:{request:{
      idempotencyKey:"native-mcp-discipline-create",
      confirmation:{saveDiscipline:true},
      discipline,
    }}});
    expect(saved.structuredContent).toMatchObject({ok:true,data:{status:"draft",version:1}});
    const disciplineId=saved.structuredContent.data.id;
    expect((await rpc("tools/call",{name:"investrace_transition_discipline",arguments:{disciplineId,request:{
      idempotencyKey:"native-mcp-discipline-activate",
      confirmation:{activate:true},
      action:"activate",
      reason:"MCP E2E 测试确认",
    }}})).structuredContent).toMatchObject({ok:true,data:{status:"active"}});
    expect((await rpc("tools/call",{name:"investrace_disciplines",arguments:{status:"active",scenario:"gap-up-open",instrumentType:"option"}})).structuredContent)
      .toMatchObject({ok:true,data:{total:1,items:[{id:disciplineId,status:"active"}]}});
    expect((await rpc("tools/call",{name:"investrace_context",arguments:{}})).structuredContent)
      .toMatchObject({ok:true,data:{quoteFreshness:{status:"not_applicable"},disciplines:{totalActive:1,items:[{id:disciplineId}]}}});
    child.kill();
    await app.close();
  },15_000);
});

function createRpc(child:ChildProcessWithoutNullStreams){
  let id=1;
  const pending=new Map<number,{resolve:(value:any)=>void;reject:(error:Error)=>void}>();
  createInterface({input:child.stdout,crlfDelay:Infinity}).on("line",line=>{
    const message=JSON.parse(line);
    const request= pending.get(message.id);
    if(!request)return;
    pending.delete(message.id);
    if(message.error)request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  return (method:string,params:unknown)=>new Promise<any>((resolveResult,reject)=>{
    const requestId=id++;
    pending.set(requestId,{resolve:resolveResult,reject});
    child.stdin.write(`${JSON.stringify({jsonrpc:"2.0",id:requestId,method,params})}\n`);
  });
}
