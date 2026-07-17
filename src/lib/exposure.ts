import { convertCurrencyAmount, type CurrencyCode, type FxRatesPerUsd } from "./fx";

export type ExposureDimension="sector"|"market";
export type ExposureLevel="normal"|"attention"|"high";
export type ExposureAsset={key:string;name:string;symbol:string;value:number;currency:string;sector?:string;market?:string;cash?:boolean};
export type ExposureHolding={key:string;name:string;symbol:string;value:number;weight:number};
export type ExposureBucket={key:string;label:string;value:number;weight:number;level:ExposureLevel;cash:boolean;holdings:ExposureHolding[]};

export const EXPOSURE_ATTENTION_THRESHOLD=30;
export const EXPOSURE_HIGH_THRESHOLD=45;

export function calculatePortfolioExposure(assets:ExposureAsset[],displayCurrency:CurrencyCode,rates:FxRatesPerUsd|undefined,dimension:ExposureDimension){
  const converted=assets.filter(asset=>asset.value>0).map(asset=>({...asset,value:convertCurrencyAmount(asset.value,asset.currency,displayCurrency,rates)}));
  if(converted.some(asset=>asset.value==null))return {total:0,buckets:[] as ExposureBucket[],missingRate:true,unmappedWeight:0};
  const consolidated=new Map<string,{key:string;name:string;symbol:string;value:number;sector:string;market:string;cash:boolean}>();
  for(const asset of converted){const key=asset.cash?"cash":canonicalExposureSymbol(asset.key||asset.symbol);const current=consolidated.get(key);if(current){current.value+=Number(asset.value);if(!current.sector&&asset.sector)current.sector=asset.sector;if(!current.market&&asset.market)current.market=asset.market;}else consolidated.set(key,{key,name:asset.cash?"现金":asset.name,symbol:asset.cash?"CASH":asset.symbol,value:Number(asset.value),sector:asset.sector?.trim()||"",market:asset.market?.trim()||"",cash:Boolean(asset.cash)});}
  const total=[...consolidated.values()].reduce((sum,asset)=>sum+asset.value,0);
  const grouped=new Map<string,{label:string;value:number;cash:boolean;holdings:ExposureHolding[]}>();
  for(const asset of consolidated.values()){const label=asset.cash?"现金":dimension==="sector"?(asset.sector||"未分类"):(asset.market||"未分类");const current=grouped.get(label)||{label,value:0,cash:asset.cash,holdings:[]};current.value+=asset.value;current.cash=current.cash&&asset.cash;current.holdings.push({key:asset.key,name:asset.name,symbol:asset.symbol,value:asset.value,weight:total?asset.value/total*100:0});grouped.set(label,current);}
  const buckets=[...grouped.entries()].map(([key,bucket])=>{const weight=total?bucket.value/total*100:0;return {key,label:bucket.label,value:bucket.value,weight,cash:bucket.cash,level:bucket.cash?"normal":weight>=EXPOSURE_HIGH_THRESHOLD?"high":weight>=EXPOSURE_ATTENTION_THRESHOLD?"attention":"normal",holdings:bucket.holdings.sort((a,b)=>b.value-a.value)} satisfies ExposureBucket;}).sort((a,b)=>a.cash===b.cash?b.value-a.value:a.cash?1:-1);
  return {total,buckets,missingRate:false,unmappedWeight:buckets.find(bucket=>bucket.key==="未分类")?.weight||0};
}

function canonicalExposureSymbol(value:string){return String(value||"").trim().toUpperCase().replace(/-/g,".");}
