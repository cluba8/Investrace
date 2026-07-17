import net from "node:net";
import tls from "node:tls";

export type EmailMessage = { to:string; subject:string; text:string };

export function emailTransportStatus(environment:NodeJS.ProcessEnv=process.env) {
  return {
    configured:Boolean(environment.SMTP_HOST && environment.SMTP_FROM),
    from:environment.SMTP_FROM || "",
  };
}

export async function sendEmail(message:EmailMessage,environment:NodeJS.ProcessEnv=process.env) {
  const host=String(environment.SMTP_HOST||"");
  const port=Number(environment.SMTP_PORT||587);
  const secure=String(environment.SMTP_SECURE||"").toLowerCase()==="true"||port===465;
  const from=String(environment.SMTP_FROM||"");
  const envelopeFrom=extractAddress(from);
  const user=String(environment.SMTP_USER||"");
  const pass=String(environment.SMTP_PASS||"");
  if(!host||!from)throw new Error("SMTP 尚未配置");
  for(const value of [message.to,envelopeFrom])if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))throw new Error("邮件地址格式不正确");

  let socket:net.Socket|tls.TLSSocket=secure
    ? tls.connect({host,port,servername:host,rejectUnauthorized:true})
    : net.connect({host,port});
  socket.setTimeout(15_000);
  let session=createSession(socket);
  try {
    expect(await session.read(),220);
    let ehlo=await session.command(`EHLO investrace.local`);
    expect(ehlo,250);
    if(!secure){
      if(!ehlo.text.includes("STARTTLS"))throw new Error("SMTP 服务不支持 STARTTLS");
      expect(await session.command("STARTTLS"),220);
      socket=tls.connect({socket,servername:host,rejectUnauthorized:true});
      socket.setTimeout(15_000);
      session=createSession(socket);
      ehlo=await session.command("EHLO investrace.local");
      expect(ehlo,250);
    }
    if(user){
      expect(await session.command("AUTH LOGIN"),334);
      expect(await session.command(Buffer.from(user).toString("base64")),334);
      expect(await session.command(Buffer.from(pass).toString("base64")),235);
    }
    expect(await session.command(`MAIL FROM:<${envelopeFrom}>`),250);
    expect(await session.command(`RCPT TO:<${message.to}>`),250);
    expect(await session.command("DATA"),354);
    const subject=`=?UTF-8?B?${Buffer.from(cleanHeader(message.subject)).toString("base64")}?=`;
    const body=[
      `From: ${cleanHeader(from)}`,
      `To: ${message.to}`,
      `Subject: ${subject}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@investrace.local>`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      message.text.replace(/\r?\n/g,"\r\n").replace(/^\./gm,".."),
    ].join("\r\n");
    socket.write(`${body}\r\n.\r\n`);
    expect(await session.read(),250);
    await session.command("QUIT").catch(()=>null);
  } finally { socket.destroy(); }
}

function cleanHeader(value:string){return value.replace(/[\r\n]+/g," ").slice(0,240);}
function extractAddress(value:string){return (value.match(/<([^>]+)>/)?.[1]||value).trim();}
function expect(response:{code:number;text:string},code:number){if(response.code!==code)throw new Error(`SMTP ${response.code}: ${response.text.slice(0,300)}`);}

function createSession(socket:net.Socket|tls.TLSSocket){
  let buffer=""; const pending:Array<{resolve:(value:{code:number;text:string})=>void;reject:(error:Error)=>void}>=[];
  socket.setEncoding("utf8");
  socket.on("data",chunk=>{buffer+=chunk;flush();});
  socket.on("error",error=>pending.splice(0).forEach(item=>item.reject(error)));
  socket.on("timeout",()=>{const error=new Error("SMTP 连接超时");pending.splice(0).forEach(item=>item.reject(error));socket.destroy();});
  function flush(){
    if(!pending.length)return;
    const lines=buffer.split("\r\n");
    let end=-1;
    for(let index=0;index<lines.length-1;index++)if(/^\d{3} /.test(lines[index])){end=index;break;}
    if(end<0)return;
    const text=lines.slice(0,end+1).join("\n");buffer=lines.slice(end+1).join("\r\n");
    pending.shift()!.resolve({code:Number(text.slice(0,3)),text});
  }
  const read=()=>new Promise<{code:number;text:string}>((resolve,reject)=>{pending.push({resolve,reject});flush();});
  const command=async(commandText:string)=>{socket.write(`${commandText}\r\n`);return read();};
  return {read,command};
}
