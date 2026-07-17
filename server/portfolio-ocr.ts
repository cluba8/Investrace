import { execFile } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync=promisify(execFile);
const scriptPath=resolve("server/ocr.swift");
const binaryPath=join(tmpdir(),"investrace-ocr");

export type OcrToken={text:string;confidence:number;x:number;y:number;width:number;height:number};
export type ParsedHolding={name:string;symbol:string;quantity:number|null;costPrice:number|null;marketValue:number|null;confidence:number;rawText:string};

export async function recognizePortfolioImage(buffer:Buffer,filename="screenshot.png"){
  if(!buffer.length)throw new Error("截图内容为空");
  if(buffer.length>15*1024*1024)throw new Error("截图不能超过 15MB");
  await ensureOcrBinary();
  const folder=await mkdtemp(join(tmpdir(),"investrace-upload-"));
  const extension=extname(filename).toLowerCase().replace(/[^.a-z0-9]/g,"")||".png";
  const imagePath=join(folder,`portfolio${extension}`);
  try{
    await writeFile(imagePath,buffer,{mode:0o600});
    const {stdout}=await execFileAsync(binaryPath,[imagePath],{timeout:45_000,maxBuffer:8*1024*1024});
    const tokens=JSON.parse(stdout) as OcrToken[];
    return {tokens,rawText:tokens.map(token=>token.text).join("\n"),...parseOcrTokens(tokens)};
  }finally{await rm(folder,{recursive:true,force:true});}
}

async function ensureOcrBinary(){
  const [script,binary]=await Promise.all([stat(scriptPath),stat(binaryPath).catch(()=>null)]);
  if(binary&&binary.mtimeMs>=script.mtimeMs)return;
  await execFileAsync("swiftc",[scriptPath,"-O","-o",binaryPath],{timeout:90_000,maxBuffer:4*1024*1024});
}

export function parseOcrTokens(tokens:OcrToken[]){
  const tableHeader=tokens.find(token=>/(证券代码|股票代码|标的)/.test(token.text));
  const candidateTokens=tableHeader?tokens.filter(token=>token.y<tableHeader.y+tableHeader.height*0.5):tokens;
  const lines=groupLines(candidateTokens);
  const holdings:ParsedHolding[]=[];
  for(let index=0;index<lines.length;index++){
    const line=lines[index];const joined=line.map(token=>token.text).join(" ");
    if(/(现金|CASH|总资产|总市值|合计)/i.test(joined))continue;
    const symbol=extractSymbol(joined);if(!symbol)continue;
    const nearby=[...line,...(lines[index-1]||[]),...(lines[index+1]||[])];
    const name=extractName(nearby.map(token=>token.text),symbol);
    const symbolCode=symbol.split(".")[0];
    const withoutSymbol=joined.replace(new RegExp(`\\b${escapeRegExp(symbolCode)}(?:\\.(?:HK|SH|SS|SZ|BJ))?\\b`,"i"),"");
    const withoutPercent=withoutSymbol.replace(/[+-]?\d[\d,]*(?:\.\d+)?\s*%/g,"");
    const numbers=extractNumbers(withoutPercent);
    const quantity=numbers.length===1&&/(未设置成本价|--|—)/.test(joined)?null:numbers.length?numbers[0]:null;
    const costPrice=/(未设置成本价|--|—)/.test(joined)?null:numbers.length>1?numbers[1]:null;
    const marketValue=numbers.length>3?numbers.at(-1)!:null;
    holdings.push({name,symbol,quantity,costPrice,marketValue,confidence:average(line.map(token=>token.confidence)),rawText:joined});
  }
  const unique=[...new Map(holdings.map(item=>[item.symbol,item])).values()];
  const warnings:string[]=[];
  if(!unique.length)warnings.push("没有识别出明确的证券代码，请换用包含代码列的清晰截图");
  if(unique.some(item=>item.quantity==null))warnings.push("部分持仓没有识别出数量，需要手工补充");
  return {holdings:unique,warnings};
}

function groupLines(tokens:OcrToken[]){
  const rows:Array<{center:number;height:number;tokens:OcrToken[]}>=[];
  for(const token of [...tokens].sort((a,b)=>(b.y+b.height/2)-(a.y+a.height/2)||a.x-b.x)){
    const center=token.y+token.height/2;const row=rows.find(item=>Math.abs(item.center-center)<Math.max(item.height,token.height)*0.65);
    if(row){row.tokens.push(token);row.center=(row.center+center)/2;row.height=Math.max(row.height,token.height);}else rows.push({center,height:token.height,tokens:[token]});
  }
  return rows.sort((a,b)=>b.center-a.center).map(row=>row.tokens.sort((a,b)=>a.x-b.x));
}
function extractSymbol(text:string){
  const normalized=text.toUpperCase().replace(/[，,]/g,"");
  const explicit=normalized.match(/\b(?:\d{4,6}\.(?:HK|SH|SS|SZ|BJ)|[A-Z]{1,5}(?:[.-][A-Z])?)\b/);
  if(explicit&&!headerWords.has(explicit[0]))return explicit[0].replace(/\.SS$/,".SH");
  const digits=normalized.match(/\b\d{6}\b/);if(digits)return `${digits[0]}.${/^[569]/.test(digits[0])?"SH":/^[48]/.test(digits[0])?"BJ":"SZ"}`;
  const hk=normalized.match(/\b\d{4,5}\b/);if(hk)return `${hk[0].replace(/^0+(?=\d{4})/,"")}.HK`;
  return "";
}
const headerWords=new Set(["CASH","USD","HKD","CNY","ETF","TOTAL","PRICE","COST","QTY","NAME","CODE","MARKET","VALUE","P/L"]);
function extractName(parts:string[],symbol:string){
  return parts.map(part=>part.trim()).find(part=>part&&!part.toUpperCase().includes(symbol)&&/[\u3400-\u9fff]/.test(part)&&!/(证券代码|股票代码|持仓|数量|成本|现价|市值|盈亏|名称|资产)/.test(part))||"";
}
function extractNumbers(text:string){return [...text.replace(/[¥$￥]/g,"").matchAll(/(?<![A-Z\d.])-?\d[\d,]*(?:\.\d+)?/gi)].map(match=>Number(match[0].replace(/,/g,""))).filter(Number.isFinite);}
function average(values:number[]){return values.length?values.reduce((sum,value)=>sum+value,0)/values.length:0;}
function escapeRegExp(value:string){return value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");}
