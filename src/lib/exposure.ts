import { convertCurrencyAmount, type CurrencyCode, type FxRatesPerUsd } from "./fx";

export type ExposureDimension="asset_class"|"market"|"industry"|"theme"|"factor"|"currency";
export type ExposureLevel="normal"|"attention"|"high";
export type ExposureAssignment={dimension:ExposureDimension;label:string;weight:number};
export type ExposureAsset={key:string;name:string;symbol:string;value:number;currency:string;sector?:string;market?:string;cash?:boolean;exposures?:ExposureAssignment[]};
export type ExposureHolding={key:string;name:string;symbol:string;value:number;weight:number};
export type ExposureBucket={key:string;label:string;value:number;weight:number;level:ExposureLevel;cash:boolean;holdings:ExposureHolding[]};

export const EXPOSURE_ATTENTION_THRESHOLD=30;
export const EXPOSURE_HIGH_THRESHOLD=45;

export function calculatePortfolioExposure(assets:ExposureAsset[],displayCurrency:CurrencyCode,rates:FxRatesPerUsd|undefined,dimension:ExposureDimension){
  const converted=assets.filter(asset=>asset.value>0).map(asset=>({...asset,value:convertCurrencyAmount(asset.value,asset.currency,displayCurrency,rates)}));
  if(converted.some(asset=>asset.value==null))return {total:0,buckets:[] as ExposureBucket[],missingRate:true,unmappedWeight:0};
  const consolidated=new Map<string,{key:string;name:string;symbol:string;value:number;currency:string;sector:string;market:string;cash:boolean;exposures:ExposureAssignment[]}>();
  for(const asset of converted){const key=asset.cash?"cash":canonicalExposureSymbol(asset.key||asset.symbol);const current=consolidated.get(key);if(current){current.value+=Number(asset.value);if(!current.sector&&asset.sector)current.sector=asset.sector;if(!current.market&&asset.market)current.market=asset.market;if(!current.exposures.length&&asset.exposures?.length)current.exposures=asset.exposures;}else consolidated.set(key,{key,name:asset.cash?"现金":asset.name,symbol:asset.cash?"CASH":asset.symbol,value:Number(asset.value),currency:asset.currency,sector:asset.sector?.trim()||"",market:asset.market?.trim()||"",cash:Boolean(asset.cash),exposures:asset.exposures||[]});}
  const total=[...consolidated.values()].reduce((sum,asset)=>sum+asset.value,0);
  const grouped=new Map<string,{label:string;value:number;cash:boolean;holdings:ExposureHolding[]}>();
  for(const asset of consolidated.values()){let parts=asset.cash?[{label:"现金",weight:100}]:asset.exposures.filter(item=>item.dimension===dimension&&item.weight>0).map(item=>({label:item.label,weight:item.weight}));if(!parts.length){const fallback=dimension==="industry"?asset.sector:dimension==="market"?asset.market:dimension==="currency"?asset.currency:"";parts=[{label:fallback||"未分类",weight:100}];}const stated=parts.reduce((sum,item)=>sum+item.weight,0);const scale=stated>100?100/stated:1;if(stated<100)parts.push({label:"未分类",weight:100-stated});for(const part of parts){const value=asset.value*part.weight*scale/100;const current=grouped.get(part.label)||{label:part.label,value:0,cash:asset.cash,holdings:[]};current.value+=value;current.cash=current.cash&&asset.cash;current.holdings.push({key:`${asset.key}:${part.label}`,name:asset.name,symbol:asset.symbol,value,weight:total?value/total*100:0});grouped.set(part.label,current);}}
  const buckets=[...grouped.entries()].map(([key,bucket])=>{const weight=total?bucket.value/total*100:0;return {key,label:bucket.label,value:bucket.value,weight,cash:bucket.cash,level:bucket.cash?"normal":weight>=EXPOSURE_HIGH_THRESHOLD?"high":weight>=EXPOSURE_ATTENTION_THRESHOLD?"attention":"normal",holdings:bucket.holdings.sort((a,b)=>b.value-a.value)} satisfies ExposureBucket;}).sort((a,b)=>a.cash===b.cash?b.value-a.value:a.cash?1:-1);
  return {total,buckets,missingRate:false,unmappedWeight:buckets.find(bucket=>bucket.key==="未分类")?.weight||0};
}

function canonicalExposureSymbol(value:string){return String(value||"").trim().toUpperCase().replace(/-/g,".");}
