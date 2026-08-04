"use client";

import { useEffect, useMemo, useRef } from "react";
import type { ECharts, EChartsCoreOption } from "echarts/core";

type DonutItem={key:string;name:string;symbol:string;value:number;percent:number};
type ChartDatum={name:string;value:number;symbol:string;details?:DonutItem[]};

const chartColors=["#5569dc","#4d8b68","#c6923c","#8a67c8","#4e89a8","#c16b5e","#718096","#86a64b","#a9678e","#5e9c91","#9a7a56","#6f7bbd"];
let enginePromise:Promise<typeof import("echarts/core")>|null=null;

async function loadEngine(){
  if(!enginePromise)enginePromise=(async()=>{const [core,charts,components,renderers]=await Promise.all([import("echarts/core"),import("echarts/charts"),import("echarts/components"),import("echarts/renderers")]);core.use([charts.PieChart,components.TooltipComponent,components.AriaComponent,renderers.SVGRenderer]);return core;})();
  return enginePromise;
}

export function PortfolioDonutChart({items,currency,total,fxMeta,variant="overview",showLegend=false}:{items:DonutItem[];currency:string;total:number;fxMeta:string;variant?:"overview"|"compact";showLegend?:boolean}){
  const containerRef=useRef<HTMLDivElement>(null);const chartRef=useRef<ECharts|null>(null);const optionRef=useRef<EChartsCoreOption>({});
  const option=useMemo(()=>buildOption(items,currency,!showLegend),[items,currency,showLegend]);optionRef.current=option;
  useEffect(()=>{let cancelled=false;let observer:ResizeObserver|null=null;loadEngine().then(engine=>{if(cancelled||!containerRef.current)return;const chart=engine.init(containerRef.current,undefined,{renderer:"svg"});chartRef.current=chart;chart.setOption(optionRef.current);observer=new ResizeObserver(()=>chart.resize());observer.observe(containerRef.current);});return()=>{cancelled=true;observer?.disconnect();chartRef.current?.dispose();chartRef.current=null;};},[]);
  useEffect(()=>{chartRef.current?.setOption(option,true);},[option]);
  const chart=<div className={`echarts-donut-shell ${variant}`}><div ref={containerRef} className="echarts-donut" role="img" aria-label={`${currency} 资产配置饼图`}/><div className="echarts-donut-center"><b>{currency}</b><span>{formatMoney(total,currency)}</span></div><span className="allocation-chart-meta">{fxMeta}</span></div>;
  if(!showLegend)return chart;
  return <div className="echarts-donut-with-legend">{chart}<div className="allocation-legend" aria-label="完整持仓比例">{items.map((item,index)=><div key={item.key}><i style={{background:chartColors[index%chartColors.length]}}/><span><b>{item.name}</b><small>{item.symbol}</small></span><strong>{formatMoney(item.value,currency)} · {item.percent.toFixed(1)}%</strong></div>)}</div></div>;
}

function buildOption(items:DonutItem[],currency:string,groupSmall:boolean):EChartsCoreOption{
  const data=groupSmall?groupSmallPositions(items):items.map(item=>({name:shortName(item.name),value:item.value,symbol:item.symbol}));
  return {color:chartColors,animationDuration:350,tooltip:{trigger:"item",confine:true,formatter:(params:{data:ChartDatum;percent:number;color:string})=>tooltipHtml(params.data,params.percent,currency,params.color)},aria:{enabled:true,decal:{show:false}},series:[{type:"pie",radius:["42%","66%"],center:["50%","48%"],avoidLabelOverlap:true,minShowLabelAngle:0,itemStyle:{borderColor:"#fafafa",borderWidth:1},label:{show:true,position:"outside",alignTo:"edge",edgeDistance:"5%",bleedMargin:3,distanceToLabelLine:4,formatter:"{name|{b}}\n{percent|{d}%}",rich:{name:{color:"#30343a",fontSize:11,fontWeight:650,lineHeight:15},percent:{color:"#7d8289",fontSize:10,fontWeight:600,lineHeight:13}}},labelLine:{show:true,length:12,length2:14,smooth:false,minTurnAngle:80,maxSurfaceAngle:80,lineStyle:{width:1.2}},data}],media:[{query:{maxWidth:420},option:{series:[{radius:["38%","61%"],label:{edgeDistance:4,formatter:(params:{data:ChartDatum;percent:number})=>`${params.data.details?"其他":params.data.symbol}\n${params.percent.toFixed(1)}%`,rich:undefined,fontSize:9,lineHeight:11},labelLine:{length:7,length2:6},labelLayout:{hideOverlap:true}}]}}]};
}

function groupSmallPositions(items:DonutItem[]):ChartDatum[]{
  const visible:ChartDatum[]=items.filter(item=>item.percent>=2).map(item=>({name:shortName(item.name),value:item.value,symbol:item.symbol}));const small=items.filter(item=>item.percent<2);
  if(small.length)visible.push({name:"其他",value:small.reduce((sum,item)=>sum+item.value,0),symbol:small.map(item=>item.symbol).join("、"),details:small});
  return visible;
}

function tooltipHtml(data:ChartDatum,percent:number,currency:string,color:string){
  const details=data.details?.map(item=>`<div style="margin-top:4px;color:#646970">${escapeHtml(item.name)} · ${item.percent.toFixed(1)}%</div>`).join("")||"";
  return `<div style="min-width:140px"><div><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHtml(color)};margin-right:6px"></span><b>${escapeHtml(data.name)}</b></div><div style="margin-top:6px">${formatMoney(data.value,currency)} · ${percent.toFixed(1)}%</div>${details}</div>`;
}

function shortName(name:string){return name.length>9?`${name.slice(0,9)}…`:name;}
function escapeHtml(value:string){return value.replace(/[&<>'"]/g,character=>({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"}[character]!));}
function formatMoney(value:number,currency:string){try{return new Intl.NumberFormat("zh-CN",{style:"currency",currency,maximumFractionDigits:0}).format(value);}catch{return `${currency} ${new Intl.NumberFormat("zh-CN",{maximumFractionDigits:0}).format(value)}`;}}
