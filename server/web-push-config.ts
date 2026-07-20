import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import webpush from "web-push";
import { webPushRuntimeStatus } from "./web-push";

export async function ensureLocalWebPushConfiguration(envPath:string,environment:NodeJS.ProcessEnv=process.env){
  if(webPushRuntimeStatus(environment).configured)return webPushRuntimeStatus(environment);
  const keys=webpush.generateVAPIDKeys();
  const updates={WEB_PUSH_VAPID_PUBLIC_KEY:keys.publicKey,WEB_PUSH_VAPID_PRIVATE_KEY:keys.privateKey,WEB_PUSH_VAPID_SUBJECT:environment.WEB_PUSH_VAPID_SUBJECT||"mailto:admin@localhost"};
  let current="";try{current=await readFile(envPath,"utf8");}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
  const pending=new Set(Object.keys(updates));const lines:string[]=[];
  for(const line of current.split(/\r?\n/)){const key=/^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line)?.[1];if(!key||!(key in updates)){if(line||lines.length)lines.push(line);continue;}if(pending.has(key)){lines.push(`${key}=${JSON.stringify(updates[key as keyof typeof updates])}`);pending.delete(key);}}
  while(lines.at(-1)==="")lines.pop();for(const key of pending)lines.push(`${key}=${JSON.stringify(updates[key as keyof typeof updates])}`);
  await mkdir(dirname(envPath),{recursive:true});const temporary=`${envPath}.${process.pid}.${randomUUID()}.tmp`;await writeFile(temporary,`${lines.join("\n")}\n`,{encoding:"utf8",mode:0o600});await rename(temporary,envPath);await chmod(envPath,0o600);
  Object.assign(environment,updates);return webPushRuntimeStatus(environment);
}
