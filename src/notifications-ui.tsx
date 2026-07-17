"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type NotificationRule, type SmtpSettings } from "./lib/api";

const statusLabel:Record<string,string>={active:"等待触发",triggered:"已触发",cancelled:"已取消",expired:"已过期"};

export function NotificationCenter({showHeader=false}:{showHeader?:boolean}={}){
  const client=useQueryClient();
  const settingsQuery=useQuery({queryKey:["notification-settings"],queryFn:api.notificationSettings});
  const rulesQuery=useQuery({queryKey:["notifications"],queryFn:api.notifications,refetchInterval:60_000});
  const [email,setEmail]=useState("");const [emailEnabled,setEmailEnabled]=useState(true);const [notice,setNotice]=useState("");
  const [title,setTitle]=useState("");const [actionText,setActionText]=useState("");const [scheduledLocal,setScheduledLocal]=useState("");const [timeZone,setTimeZone]=useState(()=>Intl.DateTimeFormat().resolvedOptions().timeZone||"Asia/Shanghai");
  useEffect(()=>{if(settingsQuery.data){setEmail(settingsQuery.data.email);setEmailEnabled(settingsQuery.data.emailEnabled);}},[settingsQuery.data]);
  const save=useMutation({mutationFn:()=>api.saveNotificationSettings({email,emailEnabled}),onSuccess:result=>{setNotice("已保存");setEmail(result.email);setEmailEnabled(result.emailEnabled);client.setQueryData(["notification-settings"],result);}});
  const test=useMutation({mutationFn:api.testNotificationEmail,onSuccess:result=>setNotice(`测试邮件已发送至 ${result.recipient}`)});
  const cancel=useMutation({mutationFn:api.cancelNotification,onSuccess:()=>client.invalidateQueries({queryKey:["notifications"]})});
  const check=useMutation({mutationFn:api.checkNotifications,onSuccess:async()=>{setNotice("已完成一次规则检查");await client.invalidateQueries({queryKey:["notifications"]});}});
  const create=useMutation({mutationFn:()=>api.createNotification({ruleType:"scheduled_once",scheduledAt:zonedLocalToUtc(scheduledLocal,timeZone),timeZone,title,actionText,emailEnabled:true}),onSuccess:async()=>{setNotice("一次性提醒已创建");setTitle("");setActionText("");setScheduledLocal("");await client.invalidateQueries({queryKey:["notifications"]});}});
  const items=rulesQuery.data?.items||[];const active=items.filter(item=>item.status==="active").length;const triggered=items.filter(item=>item.status==="triggered").length;
  const settingsDirty=Boolean(settingsQuery.data)&&(email!==settingsQuery.data?.email||emailEnabled!==settingsQuery.data?.emailEnabled);
  const error=(save.error||test.error||cancel.error||check.error||create.error) as Error|null;
  return <div className="notification-center" id="monitoring">
    {showHeader&&<div className="page-title"><p className="eyebrow">NOTIFICATIONS</p><h1>监控计划</h1><span>把决策中的明确规则交给系统检查；条件触发后只发送提醒，不会自动交易。</span></div>}
    <section className="notice-metrics"><div><small>等待触发</small><b>{active}</b></div><div><small>已经触发</small><b>{triggered}</b></div><div className="compact-notification-settings notice-email-metric">
      <label className="notification-email-toggle"><input type="checkbox" checked={emailEnabled} onChange={event=>{setEmailEnabled(event.target.checked);setNotice("");}}/><b>启用邮箱通知</b></label>
      <div className="notice-email-controls"><label className="compact-email-field"><span>通知接收邮箱</span><input type="email" disabled={!emailEnabled} value={email} onChange={event=>{setEmail(event.target.value);setNotice("");}} placeholder="name@example.com"/></label><div className="settings-actions"><button className="secondary" type="button" disabled={!emailEnabled||!email||test.isPending||!settingsQuery.data?.runtime.email.configured} onClick={()=>{if(window.confirm(`向 ${email} 发送一封测试邮件？`))test.mutate();}}>发送测试邮件</button>{settingsDirty&&<button className="primary" type="button" disabled={save.isPending||(emailEnabled&&!email)} onClick={()=>save.mutate()}>{save.isPending?"正在保存":"确定"}</button>}</div></div>
      {!settingsQuery.data?.runtime.email.configured&&<div className="compact-config-warning">SMTP 未配置，暂时无法发送邮件</div>}{notice&&<div className="inline-message">{notice}</div>}{error&&<div className="form-error">{error.message}</div>}
    </div></section>
    <SmtpSettingsPanel/>
    <section className="panel notification-create-panel"><div className="panel-head"><div><h2>新建一次性提醒</h2><p>时间按所选时区理解，并以 UTC 保存；到点只发送一次邮件。</p></div></div>
      <div className="notification-create-grid"><label><span>标题</span><input value={title} onChange={event=>setTitle(event.target.value)} placeholder="例如：执行第一步操作"/></label><label><span>提醒时间</span><input type="datetime-local" value={scheduledLocal} onChange={event=>setScheduledLocal(event.target.value)}/></label><label><span>IANA 时区</span><input value={timeZone} onChange={event=>setTimeZone(event.target.value)} placeholder="Asia/Shanghai"/></label><label className="notification-action-field"><span>行动内容</span><textarea value={actionText} onChange={event=>setActionText(event.target.value)} placeholder="收到邮件后要执行什么？"/></label></div>
      <div className="settings-actions"><button className="primary" disabled={create.isPending||!title.trim()||!actionText.trim()||!scheduledLocal||!timeZone.trim()} onClick={()=>{let display="";try{display=formatScheduledAt(zonedLocalToUtc(scheduledLocal,timeZone),timeZone);}catch(error){setNotice(error instanceof Error?error.message:"时间或时区无效");return;}if(window.confirm(`确认在 ${display}（${timeZone}）发送一次邮件提醒？`))create.mutate();}}>{create.isPending?"正在创建":"创建提醒"}</button></div>
    </section>
    <section className="panel notification-list-panel"><div className="panel-head"><div><h2>全部通知</h2><p>按创建时间排序，可取消仍在等待的规则</p></div><button className="button-small button-outline" disabled={check.isPending} onClick={()=>check.mutate()}>立即检查</button></div>
      {rulesQuery.isLoading?<div className="list-placeholder">正在读取通知…</div>:items.length?<div className="notification-list">{items.map(item=><NotificationItem key={item.id} item={item} onCancel={()=>cancel.mutate(item.id)}/>)}</div>:<div className="empty notice-empty"><div>○</div><h3>还没有通知规则</h3><p>在新建决策的“风险纪律”步骤中填写明确止损价格，即可选择加入邮件通知。</p><Link href="/decisions/new">新建决策 →</Link></div>}
    </section>
  </div>;
}

function SmtpSettingsPanel(){
  const client=useQueryClient();
  const query=useQuery({queryKey:["smtp-settings"],queryFn:api.smtpSettings});
  const [form,setForm]=useState({host:"",port:"587",secure:false,from:"",user:"",password:"",clearPassword:false});
  const [notice,setNotice]=useState("");
  useEffect(()=>{if(query.data)setForm(()=>({host:query.data.host,port:String(query.data.port||587),secure:query.data.secure,from:query.data.from,user:query.data.user,password:"",clearPassword:false}));},[query.data]);
  const save=useMutation({
    mutationFn:()=>api.saveSmtpSettings({host:form.host,port:Number(form.port),secure:form.secure,from:form.from,user:form.user,password:form.password||undefined,clearPassword:form.clearPassword}),
    onSuccess:async(result:SmtpSettings)=>{
      setForm(current=>({...current,password:"",clearPassword:false}));
      setNotice("邮件服务配置已保存并立即生效");
      client.setQueryData(["smtp-settings"],result);
      await client.invalidateQueries({queryKey:["notification-settings"]});
    },
  });
  const update=<Key extends keyof typeof form>(key:Key,value:(typeof form)[Key])=>{setForm(current=>({...current,[key]:value}));setNotice("");};
  const missingPassword=!query.data?.passwordConfigured&&!form.password.trim();
  const invalid=!form.host.trim()||!form.from.trim()||!Number.isInteger(Number(form.port))||Number(form.port)<1||Number(form.port)>65535||missingPassword;
  const error=(query.error||save.error) as Error|null;
  return <section className="panel smtp-settings-panel">
    <div className="smtp-settings-head"><div><h2>邮件服务配置</h2><p>连接你自己的 SMTP 服务。密码仅写入本机配置文件，读取时不会返回。</p></div><span className={`smtp-status ${query.data?.configured?"ready":"missing"}`}>{query.isLoading?"读取中":query.data?.configured?"已配置":"未配置"}</span></div>
    <div className="smtp-settings-grid">
      <label><span>SMTP 服务器</span><input value={form.host} onChange={event=>update("host",event.target.value)} placeholder="smtp.example.com" autoComplete="off"/></label>
      <label><span>端口</span><input type="number" min="1" max="65535" value={form.port} onChange={event=>update("port",event.target.value)} placeholder="587"/></label>
      <label className="smtp-wide"><span>发件人</span><input value={form.from} onChange={event=>update("from",event.target.value)} placeholder="投轨 &lt;journal@example.com&gt;" autoComplete="off"/></label>
      <label><span>用户名</span><input value={form.user} onChange={event=>update("user",event.target.value)} placeholder="通常是邮箱地址" autoComplete="username"/></label>
      <label><span>密码或应用专用密码</span><input type="password" value={form.password} onChange={event=>update("password",event.target.value)} placeholder={query.data?.passwordConfigured?"已保存；留空保持不变":"请输入 SMTP 密码"} autoComplete="new-password"/></label>
    </div>
    <div className="smtp-option-row"><label><input type="checkbox" checked={form.secure} onChange={event=>update("secure",event.target.checked)}/><span>使用直连 TLS（通常用于 465 端口；587 通常不勾选）</span></label>{query.data?.passwordConfigured&&<label><input type="checkbox" checked={form.clearPassword} onChange={event=>update("clearPassword",event.target.checked)}/><span>清除已保存的密码</span></label>}</div>
    {!query.data?.writable&&<div className="compact-config-warning">出于安全考虑，只能在运行投轨的电脑上修改 SMTP；也可以手动编辑 .env.local。</div>}
    <div className="smtp-settings-footer"><small>保存到项目根目录的 .env.local，并限制为当前系统用户可读写。</small><button className="primary" type="button" disabled={save.isPending||invalid||!query.data?.writable} onClick={()=>{if(window.confirm("确认把 SMTP 配置保存到这台电脑并立即启用？"))save.mutate();}}>{save.isPending?"正在保存":"保存邮件配置"}</button></div>
    {notice&&<div className="inline-message">{notice}</div>}{error&&<div className="form-error">{error.message}</div>}
  </section>;
}

export function NotificationsPage(){return <main className="page notifications-page"><NotificationCenter showHeader/></main>;}

function NotificationItem({item,onCancel}:{item:NotificationRule;onCancel:()=>void}){
  const latest=item.deliveries[0];
  if(item.ruleType==="scheduled_once")return <article className="notification-item"><div className="notification-item-head"><div><span className={`notice-status ${item.status}`}>{statusLabel[item.status]||item.status}</span><h3>{item.title}</h3><p>一次性邮件 · {item.scheduledAt&&item.timeZone?`${formatScheduledAt(item.scheduledAt,item.timeZone)}（${item.timeZone}）`:"时间未知"}</p></div>{item.status==="active"&&<button className="button-ghost danger" onClick={()=>{if(window.confirm("确认取消这条通知？"))onCancel();}}>取消通知</button>}</div><div className="notice-rule"><small>行动内容</small><b>{item.actionText}</b></div><footer>{item.triggeredAt&&<span>触发于 {item.triggeredAt}</span>}{latest&&<span className={`delivery ${latest.status}`}>邮件{latest.status==="sent"?"已发送":latest.status==="failed"?"发送失败":"未发送"}{latest.error?` · ${latest.error}`:""}</span>}</footer></article>;
  return <article className="notification-item"><div className="notification-item-head"><div><span className={`notice-status ${item.status}`}>{statusLabel[item.status]||item.status}</span><h3>{item.company}</h3><p>{item.symbol} · 每个交易日正式收盘</p></div>{item.status==="active"&&<button className="button-ghost danger" onClick={()=>{if(window.confirm("确认取消这条通知？"))onCancel();}}>取消通知</button>}</div>
    <div className="notice-rule"><small>触发条件</small><b>收盘价低于 {item.threshold}</b><span>{item.actionText}</span></div>
    <footer><span>开始 {item.startsOn}{item.expiresOn?` · 到期 ${item.expiresOn}`:" · 长期有效"}</span>{item.lastCheckedSession&&<span>最近检查 {item.lastCheckedSession}</span>}{item.triggeredPrice!=null&&<span>触发价 {item.triggeredPrice}</span>}{latest&&<span className={`delivery ${latest.status}`}>邮件{latest.status==="sent"?"已发送":latest.status==="failed"?"发送失败":"未发送"}{latest.error?` · ${latest.error}`:""}</span>}</footer>
  </article>;
}

export function formatScheduledAt(value:string,timeZone:string){
  return new Intl.DateTimeFormat("zh-CN",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(value));
}

export function zonedLocalToUtc(value:string,timeZone:string){
  const match=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if(!match)throw new Error("请选择完整的提醒时间");
  new Intl.DateTimeFormat("en",{timeZone}).format();
  const wanted={year:+match[1],month:+match[2],day:+match[3],hour:+match[4],minute:+match[5]};
  const target=Date.UTC(wanted.year,wanted.month-1,wanted.day,wanted.hour,wanted.minute);
  let guess=target;
  const formatter=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  for(let index=0;index<3;index+=1){const parts=formatter.formatToParts(new Date(guess));const part=(type:string)=>Number(parts.find(item=>item.type===type)?.value);const actual=Date.UTC(part("year"),part("month")-1,part("day"),part("hour"),part("minute"));guess+=target-actual;}
  const actualParts=formatter.formatToParts(new Date(guess));const actual=(type:string)=>Number(actualParts.find(item=>item.type===type)?.value);
  if(actual("year")!==wanted.year||actual("month")!==wanted.month||actual("day")!==wanted.day||actual("hour")!==wanted.hour||actual("minute")!==wanted.minute)throw new Error("这个本地时间在所选时区中不存在");
  const iso=new Date(guess).toISOString();
  return iso;
}
