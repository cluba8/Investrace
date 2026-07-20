import type { PortfolioHistoryItem } from "./api";
import { convertCurrencyAmount, type CurrencyCode, type FxRatesPerUsd } from "./fx";

export type PortfolioHistoryRange="1W"|"1M"|"3M"|"1Y"|"ALL";
export type PortfolioHistoryPoint=PortfolioHistoryItem&{value:number};

export function buildPortfolioHistorySeries(items:PortfolioHistoryItem[],currency:CurrencyCode,rates:FxRatesPerUsd|undefined,range:PortfolioHistoryRange,now=Date.now()){
  const cutoff=historyCutoff(range,now);
  const visible=items.filter(item=>new Date(item.createdAt).getTime()>=cutoff);
  const points:PortfolioHistoryPoint[]=[];
  for(const item of visible){
    let value=0;
    for(const [sourceCurrency,amount] of Object.entries(item.totalsByCurrency)){
      const converted=convertCurrencyAmount(amount,sourceCurrency,currency,rates);
      if(converted==null)return{points:[],missingRate:true};
      value+=converted;
    }
    points.push({...item,value});
  }
  return{points,missingRate:false};
}

function historyCutoff(range:PortfolioHistoryRange,now:number){
  if(range==="ALL")return Number.NEGATIVE_INFINITY;
  const date=new Date(now);
  if(range==="1W")date.setDate(date.getDate()-7);
  if(range==="1M")date.setMonth(date.getMonth()-1);
  if(range==="3M")date.setMonth(date.getMonth()-3);
  if(range==="1Y")date.setFullYear(date.getFullYear()-1);
  return date.getTime();
}

export function portfolioHistoryChange(points:PortfolioHistoryPoint[]){
  const first=points[0]?.value??0;const last=points.at(-1)?.value??0;const amount=last-first;
  return{first,last,amount,percent:first?amount/first*100:null};
}
