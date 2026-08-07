"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, type NotificationRule, type SmtpSettings } from "./lib/api";
import { publicPath } from "./lib/base-path";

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
  const items=rulesQuery.data?.items||[];const activeItems=items.filter(item=>item.status==="active");const historyItems=items.filter(item=>item.status!=="active");const active=activeItems.length;const triggered=items.filter(item=>item.status==="triggered").length;
  const settingsDirty=Boolean(settingsQuery.data)&&(email!==settingsQuery.data?.email||emailEnabled!==settingsQuery.data?.emailEnabled);
  const error=(save.error||test.error||cancel.error||check.error||create.error) as Error|null;
  return <div className="notification-center" id="monitoring">
    {showHeader&&<div className="page-title"><p className="eyebrow">NOTIFICATIONS</p><h1>监控计划</h1><span>把决策中的明确规则交给系统检查；条件触发后只发送提醒，不会自动交易。</span></div>}
    <section className="notice-metrics"><div><small>等待触发</small><b>{active}</b></div><div><small>已经触发</small><b>{triggered}</b></div></section>
    {notice&&<div className="inline-message notification-page-message">{notice}</div>}{error&&<div className="form-error notification-page-message">{error.message}</div>}
    <section className="panel notification-list-panel notification-active-panel"><div className="panel-head"><div><h2>待通知</h2><p>这些计划正在等待指定时间或市场条件触发</p></div><button className="button-small button-outline" disabled={check.isPending} onClick={()=>check.mutate()}>立即检查</button></div>
      {rulesQuery.isLoading?<div className="list-placeholder">正在读取通知…</div>:activeItems.length?<div className="notification-list">{activeItems.map(item=><NotificationItem key={item.id} item={item} onCancel={()=>cancel.mutate(item.id)}/>)}</div>:<div className="empty notice-empty"><div>○</div><h3>目前没有待触发的通知</h3><p>可以新建一次性提醒，或在投资决策中设置监控条件。</p></div>}
    </section>
    <section className="panel notification-create-panel"><div className="panel-head"><div><h2>新建一次性提醒</h2><p>时间按所选时区理解，并以 UTC 保存；到点通过所有已启用渠道发送一次。</p></div></div>
      <div className="notification-create-grid"><label><span>标题</span><input value={title} onChange={event=>setTitle(event.target.value)} placeholder="例如：执行第一步操作"/></label><label><span>提醒时间</span><input type="datetime-local" value={scheduledLocal} onChange={event=>setScheduledLocal(event.target.value)}/></label><label><span>IANA 时区</span><input value={timeZone} onChange={event=>setTimeZone(event.target.value)} placeholder="Asia/Shanghai"/></label><label className="notification-action-field"><span>行动内容</span><textarea value={actionText} onChange={event=>setActionText(event.target.value)} placeholder="收到通知后要执行什么？"/></label></div>
      <div className="settings-actions"><button className="primary" disabled={create.isPending||!title.trim()||!actionText.trim()||!scheduledLocal||!timeZone.trim()} onClick={()=>{let display="";try{display=formatScheduledAt(zonedLocalToUtc(scheduledLocal,timeZone),timeZone);}catch(error){setNotice(error instanceof Error?error.message:"时间或时区无效");return;}if(window.confirm(`确认在 ${display}（${timeZone}）通过已启用渠道发送提醒？`))create.mutate();}}>{create.isPending?"正在创建":"创建提醒"}</button></div>
    </section>
    {historyItems.length>0&&<details className="panel notification-history-panel"><summary><span><b>历史通知</b><small>{historyItems.length} 条已触发、取消或过期记录</small></span><i>展开查看</i></summary><div className="notification-list">{historyItems.map(item=><NotificationItem key={item.id} item={item} onCancel={()=>cancel.mutate(item.id)}/>)}</div></details>}
    <section className="notification-settings-section"><div className="section-heading"><p className="eyebrow">CHANNEL SETTINGS</p><h2>通知渠道设置</h2><span>首次配置后通常无需更改。</span></div><div className="panel compact-notification-settings notice-email-metric">
      <label className="notification-email-toggle"><input type="checkbox" checked={emailEnabled} onChange={event=>{setEmailEnabled(event.target.checked);setNotice("");}}/><b>启用邮箱通知</b></label>
      <div className="notice-email-controls"><label className="compact-email-field"><span>通知接收邮箱</span><input type="email" disabled={!emailEnabled} value={email} onChange={event=>{setEmail(event.target.value);setNotice("");}} placeholder="name@example.com"/></label><div className="settings-actions"><button className="secondary" type="button" disabled={!emailEnabled||!email||test.isPending||!settingsQuery.data?.runtime.email.configured} onClick={()=>{if(window.confirm(`向 ${email} 发送一封测试邮件？`))test.mutate();}}>发送测试邮件</button>{settingsDirty&&<button className="primary" type="button" disabled={save.isPending||(emailEnabled&&!email)} onClick={()=>save.mutate()}>{save.isPending?"正在保存":"确定"}</button>}</div></div>
      {!settingsQuery.data?.runtime.email.configured&&<div className="compact-config-warning">SMTP 未配置，暂时无法发送邮件</div>}
    </div></section>
    <WebPushPanel/>
    <SmtpSettingsPanel/>
  </div>;
}

function WebPushPanel(){
  const client=useQueryClient();
  const query=useQuery({queryKey:["web-push"],queryFn:api.webPushStatus});
  const [supported,setSupported]=useState(false);const [subscribed,setSubscribed]=useState(false);const [notice,setNotice]=useState("");
  useEffect(()=>{setSupported("serviceWorker" in navigator&&"PushManager" in window&&"Notification" in window);if("serviceWorker" in navigator)navigator.serviceWorker.register(publicPath("/sw.js")).then(async registration=>{await registration.update();return registration.pushManager.getSubscription();}).then(subscription=>setSubscribed(Boolean(subscription))).catch(()=>setSupported(false));const onMessage=(event:MessageEvent)=>{if(event.data?.type==="INVESTRACE_PUSH_RECEIVED")setNotice(`浏览器已收到远程 Push：${event.data.title}`);};navigator.serviceWorker?.addEventListener("message",onMessage);return()=>navigator.serviceWorker?.removeEventListener("message",onMessage);},[]);
  const enable=useMutation({mutationFn:async()=>{
    if(!query.data?.configured||!query.data.publicKey)throw new Error("服务端尚未配置 Web Push");
    const permission=await Notification.requestPermission();if(permission!=="granted")throw new Error("通知权限未获允许");
    const registration=await navigator.serviceWorker.ready;let subscription=await registration.pushManager.getSubscription();
    if(!subscription)subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlBase64ToUint8Array(query.data.publicKey)});
    await api.subscribeWebPush(subscription.toJSON());return subscription;
  },onSuccess:()=>{setSubscribed(true);setNotice("当前设备已开启实时 Push 通知");query.refetch();}});
  const disable=useMutation({mutationFn:async()=>{const registration=await navigator.serviceWorker.ready;const subscription=await registration.pushManager.getSubscription();if(subscription){await api.unsubscribeWebPush(subscription.endpoint);await subscription.unsubscribe();}},onSuccess:()=>{setSubscribed(false);setNotice("当前设备已关闭 Push 通知");query.refetch();}});
  const test=useMutation({mutationFn:api.testWebPush,onSuccess:result=>setNotice(`Push 网关已接收 ${result.sent} 台设备的测试消息${result.failed?`，${result.failed} 台失败`:"。正在等待浏览器回执…"}`)});
  const testLocal=useMutation({mutationFn:async()=>{const registration=await navigator.serviceWorker.ready;await registration.showNotification("投轨本机通知测试",{body:"如果看到这条，说明 macOS 允许 Chrome 展示通知。",icon:publicPath("/icon-192.png"),tag:"investrace-local-test",requireInteraction:true});return true;},onSuccess:()=>setNotice("已请求 macOS 展示本机通知；若仍无弹窗，请在系统设置 → 通知 → Google Chrome 中开启“允许通知”。")});
  const configure=useMutation({mutationFn:api.configureWebPush,onSuccess:async()=>{setNotice("VAPID 密钥已在本机生成");await client.invalidateQueries({queryKey:["web-push"]});}});
  const error=(query.error||enable.error||disable.error||test.error||testLocal.error||configure.error) as Error|null;
  return <section className="panel push-settings-panel"><div className="smtp-settings-head"><div><h2>实时 Push 通知</h2><p>网页关闭后仍可在锁屏和通知中心收到提醒；iPhone 需先将投轨添加到主屏幕。</p></div><span className={`smtp-status ${subscribed?"ready":"missing"}`}>{subscribed?"本设备已开启":"本设备未开启"}</span></div>
    {!supported?<div className="compact-config-warning">当前浏览器不支持 Web Push。请使用新版 Safari、Chrome 或 Edge；iPhone 请从主屏幕打开 Web App。</div>:!query.data?.configured?<div className="push-settings-actions"><div><b>服务端尚未配置 VAPID 密钥</b><small>本地模式可安全生成并写入 .env.local；云端部署请通过环境变量提供。</small></div><button className="primary" disabled={configure.isPending} onClick={()=>configure.mutate()}>{configure.isPending?"正在生成":"生成本机 Push 密钥"}</button></div>:<div className="push-settings-actions"><div><b>{query.data.subscriptionCount} 台设备已订阅</b><small>网页权限：{typeof Notification!=="undefined"?Notification.permission:"未知"}。授权按设备保存。</small></div><div className="settings-actions">{subscribed?<><button className="secondary" disabled={testLocal.isPending} onClick={()=>testLocal.mutate()}>检查本机展示</button><button className="secondary" disabled={test.isPending} onClick={()=>test.mutate()}>发送测试 Push</button><button className="button-ghost danger" disabled={disable.isPending} onClick={()=>disable.mutate()}>关闭本设备</button></>:<button className="primary" disabled={enable.isPending} onClick={()=>enable.mutate()}>{enable.isPending?"正在授权":"开启本设备实时通知"}</button>}</div></div>}
    {notice&&<div className="inline-message">{notice}</div>}{error&&<div className="form-error">{error.message}</div>}
  </section>;
}

function urlBase64ToUint8Array(value:string){const padding="=".repeat((4-value.length%4)%4);const base64=(value+padding).replace(/-/g,"+").replace(/_/g,"/");const raw=window.atob(base64);return Uint8Array.from([...raw].map(character=>character.charCodeAt(0)));}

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
  return <details className="panel smtp-settings-panel collapsible-settings">
    <summary><span><b>邮件服务配置</b><small>连接和修改 SMTP 服务器、账号与密码</small></span><span className={`smtp-status ${query.data?.configured?"ready":"missing"}`}>{query.isLoading?"读取中":query.data?.configured?"已配置":"未配置"}</span></summary>
    <div className="collapsible-settings-body"><p className="settings-description">连接你自己的 SMTP 服务。密码仅写入本机配置文件，读取时不会返回。</p>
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
    {notice&&<div className="inline-message">{notice}</div>}{error&&<div className="form-error">{error.message}</div>}</div>
  </details>;
}

export function NotificationsPage(){return <main className="page notifications-page"><NotificationCenter showHeader/></main>;}

function NotificationItem({item,onCancel}:{item:NotificationRule;onCancel:()=>void}){
  const deliveryLabels=item.deliveries.map(delivery=><span key={delivery.id} className={`delivery ${delivery.status}`}>{delivery.channel==="web_push"?"Push":"邮件"}{delivery.status==="sent"?"已发送":delivery.status==="failed"?"发送失败":"未发送"}{delivery.error?` · ${delivery.error}`:""}</span>);
  if(item.ruleType==="scheduled_once")return <article className="notification-item"><div className="notification-item-head"><div><span className={`notice-status ${item.status}`}>{statusLabel[item.status]||item.status}</span><h3>{item.title}</h3><p>一次性提醒 · {item.scheduledAt&&item.timeZone?`${formatScheduledAt(item.scheduledAt,item.timeZone)}（${item.timeZone}）`:"时间未知"}</p></div>{item.status==="active"&&<button className="button-ghost danger" onClick={()=>{if(window.confirm("确认取消这条通知？"))onCancel();}}>取消通知</button>}</div><div className="notice-rule"><small>行动内容</small><b>{item.actionText}</b></div><footer>{item.triggeredAt&&<span>触发于 {item.triggeredAt}</span>}{deliveryLabels}</footer></article>;
  return <article className="notification-item"><div className="notification-item-head"><div><span className={`notice-status ${item.status}`}>{statusLabel[item.status]||item.status}</span><h3>{item.company}</h3><p>{item.symbol} · 每个交易日正式收盘</p></div>{item.status==="active"&&<button className="button-ghost danger" onClick={()=>{if(window.confirm("确认取消这条通知？"))onCancel();}}>取消通知</button>}</div>
    <div className="notice-rule"><small>触发条件</small><b>收盘价低于 {item.threshold}</b><span>{item.actionText}</span></div>
    <footer><span>开始 {item.startsOn}{item.expiresOn?` · 到期 ${item.expiresOn}`:" · 长期有效"}</span>{item.lastCheckedSession&&<span>最近检查 {item.lastCheckedSession}</span>}{item.triggeredPrice!=null&&<span>触发价 {item.triggeredPrice}</span>}{deliveryLabels}</footer>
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
