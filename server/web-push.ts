import webpush, { type PushSubscription } from "web-push";

export type WebPushMessage={title:string;body:string;url:string;tag:string};

export function webPushRuntimeStatus(environment:NodeJS.ProcessEnv=process.env){
  const publicKey=environment.WEB_PUSH_VAPID_PUBLIC_KEY?.trim()||"";
  const privateKey=environment.WEB_PUSH_VAPID_PRIVATE_KEY?.trim()||"";
  const subject=environment.WEB_PUSH_VAPID_SUBJECT?.trim()||"mailto:admin@localhost";
  return {configured:Boolean(publicKey&&privateKey),publicKey,subject};
}

export async function sendWebPush(subscription:PushSubscription,message:WebPushMessage,environment:NodeJS.ProcessEnv=process.env){
  const runtime=webPushRuntimeStatus(environment);
  if(!runtime.configured)throw new Error("尚未配置 Web Push VAPID 密钥");
  webpush.setVapidDetails(runtime.subject,runtime.publicKey,String(environment.WEB_PUSH_VAPID_PRIVATE_KEY));
  const proxy=environment.HTTPS_PROXY||environment.https_proxy||environment.ALL_PROXY||environment.all_proxy;
  await webpush.sendNotification(subscription,JSON.stringify(message),{TTL:60*60,urgency:"high",timeout:10_000,...(proxy?{proxy}:{})});
}

export function describeWebPushError(error:unknown){
  const candidate=error as {statusCode?:number;message?:string;body?:string};
  const status=typeof candidate?.statusCode==="number"?`Push 服务返回 ${candidate.statusCode}`:"";
  const body=typeof candidate?.body==="string"?candidate.body.trim().slice(0,200):"";
  const message=typeof candidate?.message==="string"?candidate.message.trim().slice(0,200):"";
  return [status,body||message].filter(Boolean).join("：")||"Web Push 发送失败";
}

export function isExpiredPushSubscriptionError(error:unknown){
  const status=(error as {statusCode?:number})?.statusCode;
  return status===404||status===410;
}
