"use client";

import { CheckCircle2, KeyRound, ShieldCheck, XCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "../../src/lib/api";

type Pairing = { userCode:string;clientId:string;label:string;scopes:string[];status:string;expiresAt:string;approvedAt:string|null };
type AgentToken = { id:string;clientId:string;label:string;scopes:string[];createdAt:string;lastUsedAt:string|null;revokedAt:string|null;status:"active"|"revoked" };

const scopeLabels:Record<string,string>={"journal:full_access":"完整使用投轨：读取组合与总资产、记录决策、创建提醒、补录成交及确认后的手工估值","context:read":"读取当前组合与历史决策","assets:write":"在明确确认后追加银行、支付或理财账户的手工估值","decision:validate":"预检决策完整性","decision:write":"创建草稿或固化决策","notification:write":"根据你的明确提醒请求创建多渠道提醒","execution:write":"在你明确确认后补录成交并更新持仓"};

export function AgentAccessClient({initialCode}:{initialCode:string}) {
  const code=initialCode.trim().toUpperCase();
  const [pairing,setPairing]=useState<Pairing|null>(null);
  const [tokens,setTokens]=useState<AgentToken[]>([]);
  const [loading,setLoading]=useState(Boolean(code));
  const [working,setWorking]=useState(false);
  const [error,setError]=useState("");

  const loadTokens=useCallback(async()=>{
    const response=await fetch(apiUrl("/api/agent-access/tokens"));
    if(response.ok)setTokens((await response.json()).items);
  },[]);
  useEffect(()=>{void loadTokens();},[loadTokens]);
  useEffect(()=>{
    if(!code)return;
    setLoading(true);setError("");
    fetch(apiUrl(`/api/agent-access/pairings/${encodeURIComponent(code)}`)).then(async response=>{
      const body=await response.json();if(!response.ok)throw new Error(body.error||"无法读取配对请求");setPairing(body);
    }).catch(reason=>setError(reason instanceof Error?reason.message:"无法读取配对请求")).finally(()=>setLoading(false));
  },[code]);

  const decide=async(action:"approve"|"deny")=>{
    setWorking(true);setError("");
    try{
      const response=await fetch(apiUrl(`/api/agent-access/pairings/${encodeURIComponent(code)}/${action}`),{method:"POST"});
      const body=await response.json();if(!response.ok)throw new Error(body.error||"操作失败");
      setPairing(value=>value?{...value,status:body.status,approvedAt:body.approvedAt||null}:value);
      if(action==="approve")setTimeout(()=>void loadTokens(),2500);
    }catch(reason){setError(reason instanceof Error?reason.message:"操作失败");}finally{setWorking(false);}
  };
  const revoke=async(id:string)=>{
    setWorking(true);setError("");
    try{const response=await fetch(apiUrl(`/api/agent-access/tokens/${id}/revoke`),{method:"POST"});const body=await response.json();if(!response.ok)throw new Error(body.error||"撤销失败");await loadTokens();}
    catch(reason){setError(reason instanceof Error?reason.message:"撤销失败");}finally{setWorking(false);}
  };

  const pending=pairing?.status==="pending";
  return <main className="page narrow agent-access-page">
    <div className="page-title"><p className="eyebrow">AGENT ACCESS</p><h1>Agent 访问</h1><span>批准 Agent 代表你读取投资上下文和记录决策。凭证由系统自动管理，不需要手工复制 Token。</span></div>
    {code&&<section className="agent-pairing-card">
      {loading?<div className="agent-access-loading">正在读取配对请求…</div>:error&&!pairing?<AgentAccessMessage icon="error" title="无法完成配对" text={error}/>:pairing?.status==="approved"||pairing?.status==="consumed"?<AgentAccessMessage icon="success" title="已经允许访问" text="Agent 正在自动完成连接。你可以关闭这个页面，回到刚才的对话。"/>:pairing?.status==="denied"?<AgentAccessMessage icon="error" title="已拒绝访问" text="该 Agent 没有获得任何访问凭证。"/>:pairing?.status==="expired"?<AgentAccessMessage icon="error" title="配对请求已过期" text="请回到 Agent 对话重新触发一次 Skill。"/>:pairing&&<>
        <header><span className="agent-access-icon"><ShieldCheck/></span><div><small>请求访问</small><h2>{pairing.label}</h2><p>客户端标识：{pairing.clientId}</p></div></header>
        <div className="agent-access-code"><small>本次配对码</small><strong>{pairing.userCode}</strong><span>有效期至 {new Date(pairing.expiresAt).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"})}</span></div>
        <div className="agent-scope-list"><b>首次运行一次性授权</b>{pairing.scopes.map(scope=><div key={scope}><CheckCircle2/><span>{scopeLabels[scope]||scope}</span></div>)}<p>这项授权也覆盖以后新增的 Investrace Agent 操作；正式固化、每笔成交和每封提醒仍需你的单独明确确认。</p></div>
        {error&&<p className="agent-access-error">{error}</p>}
        <div className="agent-access-actions"><button className="secondary" disabled={working} onClick={()=>void decide("deny")}>拒绝</button><button className="primary" disabled={working||!pending} onClick={()=>void decide("approve")}>{working?"处理中…":"允许访问"}</button></div>
      </>}
    </section>}
    <section className="agent-token-panel">
      <header><div><small>AUTHORIZED AGENTS</small><h2>已授权的 Agent</h2></div><KeyRound/></header>
      {tokens.length?<div className="agent-token-list">{tokens.map(token=><div key={token.id} className={token.status}><span><b>{token.label}</b><small>{token.clientId} · 授权于 {new Date(token.createdAt).toLocaleString("zh-CN")}{token.lastUsedAt?` · 最近使用 ${new Date(token.lastUsedAt).toLocaleString("zh-CN")}`:""}</small></span>{token.status==="active"?<button className="button-outline" disabled={working} onClick={()=>void revoke(token.id)}>撤销访问</button>:<em>已撤销</em>}</div>)}</div>:<div className="agent-token-empty"><KeyRound/><b>还没有已授权的 Agent</b><span>在 Agent 中触发 investrace Skill 后，这里会出现配对请求。</span></div>}
    </section>
  </main>;
}

function AgentAccessMessage({icon,title,text}:{icon:"success"|"error";title:string;text:string}){return <div className={`agent-access-message ${icon}`}>{icon==="success"?<CheckCircle2/>:<XCircle/>}<h2>{title}</h2><p>{text}</p></div>}
