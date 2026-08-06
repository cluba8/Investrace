"use client";

import {useEffect,useMemo,useRef,useState} from "react";
import type {ECharts,EChartsCoreOption} from "echarts/core";
import type {PortfolioHistoryItem} from "../lib/api";
import type {CurrencyCode,FxRatesPerUsd} from "../lib/fx";
import {buildPortfolioHistorySeries,portfolioHistoryChange,type PortfolioHistoryRange} from "../lib/portfolio-history";

const ranges:Array<{key:PortfolioHistoryRange;label:string}>=[{key:"1W",label:"1周"},{key:"1M",label:"1月"},{key:"3M",label:"3月"},{key:"1Y",label:"1年"},{key:"ALL",label:"全部"}];
let enginePromise:Promise<typeof import("echarts/core")>|null=null;

async function loadEngine(){
  if(!enginePromise)enginePromise=(async()=>{const[core,charts,components,renderers]=await Promise.all([import("echarts/core"),import("echarts/charts"),import("echarts/components"),import("echarts/renderers")]);core.use([charts.LineChart,components.GridComponent,components.TooltipComponent,components.AriaComponent,renderers.SVGRenderer]);return core;})();
  return enginePromise;
}

export function PortfolioValueHistoryChart({items,currency,rates,liveValue,liveAt,dailyAmount,dailyPercent,dailyCoverage,loading=false,error=false,variant="portfolio"}:{items:PortfolioHistoryItem[];currency:CurrencyCode;rates?:FxRatesPerUsd;liveValue?:number;liveAt?:string;dailyAmount?:number|null;dailyPercent?:number|null;dailyCoverage?:{calculated:number;total:number;missingSymbols:string[]};loading?:boolean;error?:boolean;variant?:"portfolio"|"assets"}){
  const[range,setRange]=useState<PortfolioHistoryRange>("3M");
  const series=useMemo(()=>buildPortfolioHistorySeries(items,currency,rates,range),[items,currency,rates,range]);
  const points=useMemo(()=>liveValue==null||!Number.isFinite(liveValue)?series.points:[...series.points,{id:"live",createdAt:liveAt||new Date().toISOString(),source:"live",totalsByCurrency:{[currency]:liveValue},value:liveValue}],[series.points,liveValue,liveAt,currency]);
  const change=portfolioHistoryChange(points);const hasPoints=points.length>0;
  const copy=variant==="assets"
    ?{eyebrow:"TOTAL ASSET HISTORY",title:"总资产走势",description:"手工估值、账户变化与保存节点",current:"当前总资产",empty:"还没有总资产历史",emptyHint:"录入余额或点击“记录当前总资产”后，这里会新增历史节点。",foot:"总资产历史使用各节点当时保存的账户价值"}
    :{eyebrow:"PORTFOLIO HISTORY",title:"组合总市值走势",description:"历史快照与每日收盘估值 · 最后一点跟随当前组合实时变化",current:"当前总市值",empty:"还没有历史组合",emptyHint:"每次保存持仓或补录成交后，这里都会新增一个历史节点。",foot:"历史持仓使用冻结价格；实时节点随行情刷新"};
  const partial=dailyCoverage!=null&&dailyCoverage.calculated<dailyCoverage.total;
  const dailyTitle=partial&&dailyCoverage.missingSymbols.length?`未纳入：${dailyCoverage.missingSymbols.join("、")}`:undefined;
  return <section className="sheet portfolio-history-card">
    <div className="portfolio-history-head"><div><p className="eyebrow">{copy.eyebrow}</p><h2>{copy.title}</h2><span>{copy.description}</span></div>{hasPoints&&<div className="portfolio-history-current"><small>{copy.current}</small><b>{formatMoney(change.last,currency)}</b><span className={change.amount>0?"positive":change.amount<0?"negative":""}>累计 {formatSignedMoney(change.amount,currency)}{change.percent==null?"":` · ${formatSignedPercent(change.percent)}`}</span>{variant==="portfolio"&&<span title={dailyTitle} className={(dailyAmount||0)>0?"positive":(dailyAmount||0)<0?"negative":""}>当日 {dailyAmount==null?"行情计算中":`${formatSignedMoney(dailyAmount,currency)}${dailyPercent==null?"":` · ${formatSignedPercent(dailyPercent)}`}${partial?` · 部分计算 ${dailyCoverage.calculated}/${dailyCoverage.total}`:""}`}</span>}</div>}</div>
    <div className="portfolio-history-ranges" role="tablist" aria-label="组合总市值时间范围">{ranges.map(item=><button type="button" role="tab" aria-selected={range===item.key} className={range===item.key?"active":""} onClick={()=>setRange(item.key)} key={item.key}>{item.label}</button>)}</div>
    {loading?<div className="portfolio-history-empty">正在读取历史数据…</div>:error?<div className="portfolio-history-empty"><b>历史数据读取失败</b><span>请检查本地服务后刷新页面。</span></div>:series.missingRate?<div className="portfolio-history-empty"><b>暂时无法汇总历史数据</b><span>需要可用汇率才能把不同币种换算为 {currency}。</span></div>:hasPoints?<><HistoryLineChart points={points.map(point=>({time:point.createdAt,value:point.value}))} currency={currency}/><div className="portfolio-history-foot"><span>{items.length} 个历史节点 · 1 个当前节点</span><span>{copy.foot}</span></div></>:<div className="portfolio-history-empty"><b>{items.length?"所选区间没有历史节点":copy.empty}</b><span>{items.length?"可以切换到更长时间范围查看。":copy.emptyHint}</span></div>}
  </section>;
}

function HistoryLineChart({points,currency}:{points:Array<{time:string;value:number}>;currency:CurrencyCode}){
  const containerRef=useRef<HTMLDivElement>(null);const chartRef=useRef<ECharts|null>(null);const optionRef=useRef<EChartsCoreOption>({});
  const option=useMemo(()=>buildOption(points,currency),[points,currency]);optionRef.current=option;
  useEffect(()=>{let cancelled=false;let observer:ResizeObserver|null=null;loadEngine().then(engine=>{if(cancelled||!containerRef.current)return;const chart=engine.init(containerRef.current,undefined,{renderer:"svg"});chartRef.current=chart;chart.setOption(optionRef.current);observer=new ResizeObserver(()=>chart.resize());observer.observe(containerRef.current);});return()=>{cancelled=true;observer?.disconnect();chartRef.current?.dispose();chartRef.current=null;};},[]);
  useEffect(()=>{chartRef.current?.setOption(option,true);},[option]);
  return <div ref={containerRef} className="portfolio-history-chart" role="img" aria-label={`${currency} 组合总市值历史走势图`}/>;
}

type TooltipPoint={data:[string,number];marker:string};
function buildOption(points:Array<{time:string;value:number}>,currency:CurrencyCode):EChartsCoreOption{
  const data=points.map(point=>[point.time,point.value]);
  return{animationDuration:350,grid:{left:10,right:14,top:22,bottom:8,containLabel:true},tooltip:{trigger:"axis",confine:true,axisPointer:{type:"line",lineStyle:{color:"#aeb4bd",type:"dashed"}},formatter:(params:TooltipPoint|TooltipPoint[])=>{const point=Array.isArray(params)?params[0]:params;return `<div class="history-tooltip"><small>${formatDate(point.data[0])}</small><b>${point.marker}${formatMoney(point.data[1],currency)}</b></div>`;}},aria:{enabled:true,decal:{show:false}},xAxis:{type:"time",boundaryGap:false,axisLine:{lineStyle:{color:"#dfe2e6"}},axisTick:{show:false},axisLabel:{color:"#8b9097",fontSize:10,hideOverlap:true,formatter:(value:number)=>formatAxisDate(value)}},yAxis:{type:"value",scale:true,splitNumber:4,axisLine:{show:false},axisTick:{show:false},axisLabel:{color:"#8b9097",fontSize:10,formatter:(value:number)=>compactMoney(value,currency)},splitLine:{lineStyle:{color:"#eceef1",type:"dashed"}}},series:[{type:"line",data,smooth:.25,showSymbol:points.length<=4,symbol:"circle",symbolSize:7,lineStyle:{width:2.4,color:"#5569dc"},itemStyle:{color:"#5569dc",borderColor:"#fff",borderWidth:2},areaStyle:{color:"rgba(85,105,220,.12)"},emphasis:{focus:"series"}}]};
}

function formatMoney(value:number,currency:string){return new Intl.NumberFormat("zh-CN",{style:"currency",currency,maximumFractionDigits:0}).format(value);}
function formatSignedMoney(value:number,currency:string){return `${value>0?"+":""}${formatMoney(value,currency)}`;}
function formatSignedPercent(value:number){return `${value>0?"+":""}${value.toFixed(1)}%`;}
function compactMoney(value:number,currency:string){return `${currency} ${new Intl.NumberFormat("zh-CN",{notation:"compact",maximumFractionDigits:1}).format(value)}`;}
function formatDate(value:string){return new Intl.DateTimeFormat("zh-CN",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"}).format(new Date(value));}
function formatAxisDate(value:number){return new Intl.DateTimeFormat("zh-CN",{month:"numeric",day:"numeric"}).format(new Date(value));}
