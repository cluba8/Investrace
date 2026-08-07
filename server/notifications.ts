import { and, asc, eq, isNull } from "drizzle-orm";
import * as schema from "../db/schema";
import type { AppDatabase } from "./db";
import { emailTransportStatus, sendEmail, type EmailMessage } from "./email";
import { createMarketDataProvider, type MarketDataProvider } from "./market-data";
import { isExpiredPushSubscriptionError, sendWebPush, type WebPushMessage } from "./web-push";
import { webPushRuntimeStatus } from "./web-push";

export type CloseObservation={sessionDate:string;close:number;currency:string;asOf:string};
export type NotificationDependencies={
  observeClose?:(symbol:string)=>Promise<CloseObservation|null>;
  marketDataProvider?:MarketDataProvider;
  deliverEmail?:(message:EmailMessage)=>Promise<void>;
  deliverPush?:(subscription:{endpoint:string;keys:{p256dh:string;auth:string};expirationTime?:number|null},message:WebPushMessage)=>Promise<void>;
  now?:()=>Date;
  publicBasePath?:string;
};

export async function processNotificationRules(db:AppDatabase,owner:string,deps:NotificationDependencies={}){
  const observe=deps.observeClose||((symbol:string)=>observeOfficialClose(symbol,deps.marketDataProvider));
  const deliver=deps.deliverEmail||sendEmail;
  const rules=await db.select().from(schema.notificationRules)
    .where(and(eq(schema.notificationRules.userId,owner),eq(schema.notificationRules.status,"active")))
    .orderBy(asc(schema.notificationRules.createdAt)).all();
  const settings=await db.select().from(schema.notificationSettings).where(eq(schema.notificationSettings.userId,owner)).limit(1).get();
  const results:Array<{id:string;status:string;price?:number}>=[];
  for(const rule of rules){
    if(rule.ruleType==="scheduled_once"){
      const dueAt=rule.scheduledAt?new Date(rule.scheduledAt):null;
      const current=deps.now?.()||new Date();
      if(!dueAt||Number.isNaN(dueAt.getTime())||dueAt.getTime()>current.getTime())continue;
      const now=current.toISOString();
      const claim=await db.update(schema.notificationRules).set({status:"triggered",triggeredAt:now,updatedAt:now})
        .where(and(eq(schema.notificationRules.id,rule.id),eq(schema.notificationRules.status,"active"))).run();
      if(!claim.changes)continue;
      const subject=`【定时提醒】${rule.title||"投资计划提醒"}`;
      const displayTime=formatScheduledTime(dueAt,rule.timeZone||"UTC");
      const text=[rule.title||"投资计划提醒","",rule.actionText,"",`计划时间：${displayTime}（${rule.timeZone||"UTC"}）`,`UTC：${dueAt.toISOString()}`,"","系统只负责提醒，尚未执行交易。"].join("\n");
      await recordDeliveries(db,owner,rule,settings,deliver,deps.deliverPush,{subject,text},now,deps.publicBasePath);
      results.push({id:rule.id,status:"triggered"});
      continue;
    }
    if(rule.ruleType!=="close_below"||!rule.symbol||rule.threshold==null||!rule.startsOn)continue;
    const observation=await observe(rule.symbol).catch(()=>null);
    if(!observation||observation.sessionDate<rule.startsOn||observation.sessionDate===rule.lastCheckedSession)continue;
    const now=new Date().toISOString();
    if(rule.expiresOn&&observation.sessionDate>rule.expiresOn){
      await db.update(schema.notificationRules).set({status:"expired",lastCheckedSession:observation.sessionDate,updatedAt:now}).where(and(eq(schema.notificationRules.id,rule.id),eq(schema.notificationRules.status,"active"))).run();
      results.push({id:rule.id,status:"expired"});continue;
    }
    const triggered=rule.ruleType==="close_below"&&observation.close<rule.threshold;
    if(!triggered){
      await db.update(schema.notificationRules).set({lastCheckedSession:observation.sessionDate,updatedAt:now}).where(and(eq(schema.notificationRules.id,rule.id),eq(schema.notificationRules.status,"active"))).run();
      results.push({id:rule.id,status:"checked",price:observation.close});continue;
    }
    const claim=await db.update(schema.notificationRules).set({lastCheckedSession:observation.sessionDate,status:"triggered",triggeredAt:now,triggeredPrice:observation.close,updatedAt:now}).where(and(eq(schema.notificationRules.id,rule.id),eq(schema.notificationRules.status,"active"))).run();
    if(!claim.changes)continue;
    const subject=`【计划已触发】${rule.symbol} 收盘价低于 ${formatPrice(rule.threshold)}`;
    const text=[
      `${rule.company}（${rule.symbol}）的止损通知条件已经触发。`,"",
      `正式收盘价：${formatPrice(observation.close)} ${observation.currency}`,
      `规则：正式收盘价低于 ${formatPrice(rule.threshold)} ${observation.currency}`,
      `原始承诺：${rule.actionText}`,"",
      "系统只负责提醒，尚未执行交易。请回到投轨记录实际行动或不执行的原因。",
      `行情日期：${observation.sessionDate}`,
    ].join("\n");
    await recordDeliveries(db,owner,rule,settings,deliver,deps.deliverPush,{subject,text},now,deps.publicBasePath);
    results.push({id:rule.id,status:"triggered",price:observation.close});
  }
  return results;
}

async function recordDeliveries(db:AppDatabase,owner:string,rule:typeof schema.notificationRules.$inferSelect,settings:typeof schema.notificationSettings.$inferSelect|undefined,deliverEmail:(message:EmailMessage)=>Promise<void>,deliverPush:NotificationDependencies["deliverPush"],message:{subject:string;text:string},attemptedAt:string,publicBasePath=""){
  await Promise.all([
    recordEmailDelivery(db,rule,settings,deliverEmail,message,attemptedAt),
    recordWebPushDeliveries(db,owner,rule,deliverPush||sendWebPush,{title:message.subject,body:rule.actionText,url:`${publicBasePath}${rule.decisionId?`/decisions/${rule.decisionId}`:"/notifications"}`,tag:`investrace-${rule.id}`},attemptedAt),
  ]);
}

async function recordWebPushDeliveries(db:AppDatabase,owner:string,rule:typeof schema.notificationRules.$inferSelect,deliver:(subscription:{endpoint:string;keys:{p256dh:string;auth:string};expirationTime?:number|null},message:WebPushMessage)=>Promise<void>,message:WebPushMessage,attemptedAt:string){
  const subscriptions=await db.select().from(schema.webPushSubscriptions).where(and(eq(schema.webPushSubscriptions.userId,owner),isNull(schema.webPushSubscriptions.disabledAt))).all();
  for(const subscription of subscriptions){
    const deliveryId=crypto.randomUUID();
    const target={endpoint:subscription.endpoint,expirationTime:subscription.expirationTime,keys:{p256dh:subscription.p256dh,auth:subscription.auth}};
    try{
      await deliver(target,message);
      const sentAt=new Date().toISOString();
      db.transaction(tx=>{
        tx.insert(schema.notificationDeliveries).values({id:deliveryId,ruleId:rule.id,channel:"web_push",recipient:subscription.id,subject:message.title,status:"sent",error:null,attemptedAt,sentAt}).run();
        tx.update(schema.webPushSubscriptions).set({lastSuccessAt:sentAt,updatedAt:sentAt}).where(eq(schema.webPushSubscriptions.id,subscription.id)).run();
      });
    }catch(error){
      const expired=isExpiredPushSubscriptionError(error);const failedAt=new Date().toISOString();
      await db.insert(schema.notificationDeliveries).values({id:deliveryId,ruleId:rule.id,channel:"web_push",recipient:subscription.id,subject:message.title,status:"failed",error:error instanceof Error?error.message:"推送失败",attemptedAt,sentAt:null}).run();
      if(expired)await db.update(schema.webPushSubscriptions).set({disabledAt:failedAt,updatedAt:failedAt}).where(eq(schema.webPushSubscriptions.id,subscription.id)).run();
    }
  }
}

async function recordEmailDelivery(
  db:AppDatabase,
  rule:typeof schema.notificationRules.$inferSelect,
  settings:typeof schema.notificationSettings.$inferSelect|undefined,
  deliver:(message:EmailMessage)=>Promise<void>,
  message:{subject:string;text:string},
  attemptedAt:string,
){
  const recipient=settings?.emailEnabled&&rule.emailEnabled?settings.email:"";
  const deliveryId=crypto.randomUUID();
  if(!recipient){
    await db.insert(schema.notificationDeliveries).values({id:deliveryId,ruleId:rule.id,channel:"email",recipient:"",subject:message.subject,status:"skipped",error:"尚未启用接收邮箱",attemptedAt,sentAt:null}).run();
    return;
  }
  try{
    await deliver({to:recipient,...message});
    await db.insert(schema.notificationDeliveries).values({id:deliveryId,ruleId:rule.id,channel:"email",recipient,subject:message.subject,status:"sent",error:null,attemptedAt,sentAt:new Date().toISOString()}).run();
  }catch(error){
    await db.insert(schema.notificationDeliveries).values({id:deliveryId,ruleId:rule.id,channel:"email",recipient,subject:message.subject,status:"failed",error:error instanceof Error?error.message:"发送失败",attemptedAt,sentAt:null}).run();
  }
}

export async function observeOfficialClose(symbol:string,provider:MarketDataProvider=createMarketDataProvider()):Promise<CloseObservation|null>{
  const upper=symbol.trim().toUpperCase();
  const normalized=/\.(HK|SH|SS|SZ|BJ)$/.test(upper)
    ? upper
    : upper.replace(/\.(US|NYSE|NASDAQ)$/,"").replace(/\./g,"-");
  const history=await provider.history(normalized).catch(()=>[]);
  const bar=history.at(-1);if(!bar?.barAt||bar.close==null)return null;
  const market=/\.HK$/.test(upper)?{timeZone:"Asia/Hong_Kong",currency:"HKD"}:{timeZone:"America/New_York",currency:"USD"};
  const sessionDate=marketDate(new Date(bar.barAt),market.timeZone);
  const now=new Date();const today=marketDate(now,market.timeZone);
  if(sessionDate>today||sessionDate===today&&marketMinutes(now,market.timeZone)<16*60+15)return null;
  return {sessionDate,close:Number(bar.close),currency:market.currency,asOf:String(bar.barAt)};
}

export function notificationRuntimeStatus(workerEnabled=true,environment:NodeJS.ProcessEnv=process.env){return {workerEnabled,email:emailTransportStatus(environment),webPush:webPushRuntimeStatus(environment)};}
function formatPrice(value:number){return new Intl.NumberFormat("zh-CN",{maximumFractionDigits:4}).format(value);}
function formatScheduledTime(value:Date,timeZone:string){
  return new Intl.DateTimeFormat("zh-CN",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(value);
}
function marketDate(value:Date,timeZone:string){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(value);
  const get=(type:string)=>parts.find(part=>part.type===type)?.value||"";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
function marketMinutes(value:Date,timeZone:string){
  const parts=new Intl.DateTimeFormat("en-US",{timeZone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(value);
  const get=(type:string)=>Number(parts.find(part=>part.type===type)?.value||0);
  return get("hour")*60+get("minute");
}
