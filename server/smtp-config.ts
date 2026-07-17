import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type SmtpSettingsInput={
  host:string;
  port:number;
  secure:boolean;
  from:string;
  user:string;
  password?:string;
  clearPassword:boolean;
};

export function smtpSettingsView(environment:NodeJS.ProcessEnv=process.env){
  const port=validPort(environment.SMTP_PORT);
  const secure=String(environment.SMTP_SECURE||"").toLowerCase()==="true"||port===465;
  return {
    host:String(environment.SMTP_HOST||""),
    port,
    secure,
    from:String(environment.SMTP_FROM||""),
    user:String(environment.SMTP_USER||""),
    passwordConfigured:Boolean(environment.SMTP_PASS),
    configured:Boolean(environment.SMTP_HOST&&environment.SMTP_FROM),
  };
}

export async function saveSmtpSettings(input:SmtpSettingsInput,envPath:string,environment:NodeJS.ProcessEnv=process.env){
  const updates:Record<string,string>={
    SMTP_HOST:input.host,
    SMTP_PORT:String(input.port),
    SMTP_SECURE:String(input.secure),
    SMTP_FROM:input.from,
    SMTP_USER:input.user,
  };
  if(input.clearPassword)updates.SMTP_PASS="";
  else if(input.password)updates.SMTP_PASS=input.password;

  let current="";
  try{current=await readFile(envPath,"utf8");}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
  const next=updateEnvText(current,updates);
  await mkdir(dirname(envPath),{recursive:true});
  const temporary=`${envPath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary,next,{encoding:"utf8",mode:0o600});
  await rename(temporary,envPath);
  await chmod(envPath,0o600);
  for(const [key,value] of Object.entries(updates))environment[key]=value;
  return smtpSettingsView(environment);
}

function validPort(value:string|undefined){const port=Number(value||587);return Number.isInteger(port)&&port>=1&&port<=65535?port:587;}
function encodeEnvValue(value:string){return JSON.stringify(value);}
function updateEnvText(current:string,updates:Record<string,string>){
  const pending=new Set(Object.keys(updates));const output:string[]=[];
  for(const line of current.split(/\r?\n/)){
    const match=/^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line);const key=match?.[1];
    if(!key||!(key in updates)){if(line||output.length)output.push(line);continue;}
    if(pending.has(key)){output.push(`${key}=${encodeEnvValue(updates[key])}`);pending.delete(key);}
  }
  while(output.at(-1)==="")output.pop();
  for(const key of pending)output.push(`${key}=${encodeEnvValue(updates[key])}`);
  return `${output.join("\n")}\n`;
}
