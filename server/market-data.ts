export const marketDataCapabilities = ["search", "quotes", "history", "fx", "fundamentals"] as const;
export type MarketDataCapability = typeof marketDataCapabilities[number];

export type MarketDataCapabilityMap = Record<MarketDataCapability, boolean>;
export type MarketDataStatus = {
  provider: string;
  mode: "disabled" | "http";
  protocolVersion: "1.0";
  configured: boolean;
  available: boolean;
  capabilities: MarketDataCapabilityMap;
  message: string;
};
export type MarketDataQuote = {symbol:string;status:"available"|"unavailable"|"error";price?:number;changePct?:number|null;asOf?:string;ingestedAt?:string;name?:string;exchange?:string;market?:string;currency?:string;source?:string;priceMode?:"realtime"|"cached"|"snapshot"|"saved"|"unavailable";error?:string};
export type MarketDataFx = {ratesPerUsd:{USD:number;CNY:number;HKD:number};asOf:string;source:string;cached:boolean};
export type MarketDataBar = {barAt:string;close:number;open?:number;high?:number;low?:number;volume?:number};

export interface MarketDataProvider {
  readonly id: string;
  status(): Promise<MarketDataStatus>;
  search(query:string,limit?:number):Promise<Array<Record<string,unknown>>>;
  fundamentals(limit?:number):Promise<Array<Record<string,unknown>>>;
  quote(symbol:string):Promise<MarketDataQuote>;
  quotes?(symbols:string[]):Promise<MarketDataQuote[]>;
  history(symbol:string):Promise<MarketDataBar[]>;
  fx():Promise<MarketDataFx>;
}

const noCapabilities=()=>Object.fromEntries(marketDataCapabilities.map(item=>[item,false])) as MarketDataCapabilityMap;

export class MarketDataUnavailableError extends Error {
  constructor(public capability:MarketDataCapability,message="未配置可用的数据提供方"){super(message);this.name="MarketDataUnavailableError";}
}

export function createDisabledMarketDataProvider():MarketDataProvider {
  const unavailable=(capability:MarketDataCapability)=>Promise.reject(new MarketDataUnavailableError(capability));
  return {
    id:"disabled",
    status:async()=>({provider:"disabled",mode:"disabled",protocolVersion:"1.0",configured:false,available:true,capabilities:noCapabilities(),message:"未启用外部数据提供方；手工价格与核心记录功能仍可使用。"}),
    search:()=>Promise.resolve([]),fundamentals:()=>Promise.resolve([]),
    quote:async symbol=>({symbol,status:"unavailable",priceMode:"unavailable",error:"未启用自动行情"}),
    history:()=>unavailable("history"),fx:()=>unavailable("fx"),
  };
}

type ProviderEnvironment=Record<string,string|undefined>;
type Fetcher=(input:string|URL,init?:RequestInit)=>Promise<Response>;

export function createMarketDataProvider(env:ProviderEnvironment=process.env,fetcher:Fetcher=fetch):MarketDataProvider {
  const configuredMode=String(env.MARKET_DATA_PROVIDER||"").trim().toLowerCase();
  const baseUrl=String(env.MARKET_DATA_URL||"").trim().replace(/\/$/,"");
  const mode=configuredMode||(baseUrl?"http":"disabled");
  if(mode==="disabled"||mode==="none"||mode==="off")return createDisabledMarketDataProvider();
  if(mode!=="http")throw new Error(`不支持的数据提供方类型：${mode}`);
  return createHttpMarketDataProvider({baseUrl,token:String(env.MARKET_DATA_TOKEN||""),timeoutMs:Number(env.MARKET_DATA_TIMEOUT_MS||8000),batchTimeoutMs:Number(env.MARKET_DATA_BATCH_TIMEOUT_MS||15000),quoteProviders:{cn:String(env.MARKET_DATA_CN_QUOTE_PROVIDER||env.MARKET_DATA_QUOTE_PROVIDER||"tushare"),hk:String(env.MARKET_DATA_HK_QUOTE_PROVIDER||"yahoo"),us:String(env.MARKET_DATA_US_QUOTE_PROVIDER||"yahoo")}},fetcher);
}

export function createHttpMarketDataProvider(config:{baseUrl:string;token?:string;timeoutMs?:number;batchTimeoutMs?:number;quoteProviders?:{cn?:string;hk?:string;us?:string}},fetcher:Fetcher=fetch):MarketDataProvider {
  const baseUrl=config.baseUrl.replace(/\/$/,"");const timeoutMs=config.timeoutMs||8000;const batchTimeoutMs=config.batchTimeoutMs||15000;const quoteProviders={cn:String(config.quoteProviders?.cn||"tushare").trim(),hk:String(config.quoteProviders?.hk||"yahoo").trim(),us:String(config.quoteProviders?.us||"yahoo").trim()};
  const fallbackCapabilities=Object.fromEntries(marketDataCapabilities.map(item=>[item,true])) as MarketDataCapabilityMap;
  let statusCache:{expiresAt:number;value:MarketDataStatus}|null=null;
  const request=async(path:string,requestTimeoutMs=timeoutMs)=>{
    if(!baseUrl)throw new MarketDataUnavailableError("quotes","MARKET_DATA_PROVIDER=http 但未设置 MARKET_DATA_URL");
    const headers:Record<string,string>={accept:"application/json"};if(config.token)headers.authorization=`Bearer ${config.token}`;
    return fetcher(`${baseUrl}${path}`,{headers,signal:AbortSignal.timeout(requestTimeoutMs)});
  };
  const status=async():Promise<MarketDataStatus>=>{
    if(statusCache&&statusCache.expiresAt>Date.now())return statusCache.value;
    const base={provider:"http",mode:"http" as const,protocolVersion:"1.0" as const,configured:Boolean(baseUrl)};
    if(!baseUrl)return {...base,available:false,capabilities:noCapabilities(),message:"缺少 MARKET_DATA_URL"};
    let value:MarketDataStatus;
    try{
      const response=await request("/v1/capabilities");
      if(response.status===404)value={...base,available:true,capabilities:fallbackCapabilities,message:"已连接兼容旧版协议的数据服务"};
      else if(!response.ok)value={...base,available:false,capabilities:noCapabilities(),message:`能力检查返回 ${response.status}`};
      else{
        const payload=await response.json() as Record<string,unknown>;const advertised=(payload.capabilities||{}) as Record<string,unknown>;
        const capabilities=Object.fromEntries(marketDataCapabilities.map(item=>[item,advertised[item]===true])) as MarketDataCapabilityMap;
        value={...base,provider:String((payload.provider as Record<string,unknown>|undefined)?.id||payload.providerId||"http"),available:true,capabilities,message:"数据提供方已连接"};
      }
    }catch(error){value={...base,available:false,capabilities:fallbackCapabilities,message:error instanceof Error?error.message:"数据提供方不可用"};}
    statusCache={expiresAt:Date.now()+30_000,value};return value;
  };
  const ensure=async(capability:MarketDataCapability)=>{const current=await status();if(!current.capabilities[capability])throw new MarketDataUnavailableError(capability,`数据提供方未声明 ${capability} 能力`);};
  const quote=async(symbol:string):Promise<MarketDataQuote>=>{
    try{await ensure("quotes");const normalized=normalizeProviderSymbol(symbol);const provider=quoteProviderForSymbol(normalized,quoteProviders);const response=await request(`/v1/quotes/${encodeURIComponent(normalized)}${provider?`?provider=${encodeURIComponent(provider)}&refresh=true`:""}`);if(!response.ok)throw new Error(`行情服务返回 ${response.status}`);return normalizeQuote(symbol,await response.json() as Record<string,unknown>);}
    catch(error){return {symbol,status:error instanceof MarketDataUnavailableError?"unavailable":"error",priceMode:"unavailable",error:error instanceof Error?error.message:"行情服务不可用"};}
  };
  const quotes=async(symbols:string[]):Promise<MarketDataQuote[]>=>{
    if(!symbols.length)return [];
    try{
      await ensure("quotes");
      const requested=symbols.map(symbol=>({symbol,normalized:normalizeProviderSymbol(symbol)}));const groups=new Map<string,typeof requested>();
      for(const item of requested){const provider=quoteProviderForSymbol(item.normalized,quoteProviders);groups.set(provider,[...(groups.get(provider)||[]),item]);}
      const payloads=await Promise.all([...groups].map(async([provider,items])=>{const parameters=new URLSearchParams({symbols:items.map(item=>item.normalized).join(","),provider,refresh:"true"});const response=await request(`/v1/quotes?${parameters}`,batchTimeoutMs);if(response.status===404||response.status===405)return {legacy:true,items:[],errors:[]};if(!response.ok)return {items:[],errors:items.map(item=>({symbol:item.normalized,error:`批量行情服务返回 ${response.status}`}))};return response.json() as Promise<{items?:Array<Record<string,unknown>>;errors?:Array<Record<string,unknown>>}>;}));
      if(payloads.some(payload=>"legacy" in payload&&payload.legacy))return Promise.all(symbols.map(quote));
      const items=new Map(payloads.flatMap(payload=>payload.items||[]).map(item=>[String(item.symbol||"").toUpperCase(),item]));
      const errors=new Map(payloads.flatMap(payload=>payload.errors||[]).map(item=>[String(item.symbol||"").toUpperCase(),String(item.error||"行情不可用")]));
      return requested.map(({symbol,normalized})=>{
        const item=items.get(normalized.toUpperCase());
        if(item)return normalizeQuote(symbol,item);
        return {symbol,status:"error",priceMode:"unavailable",error:errors.get(normalized.toUpperCase())||"批量行情未返回该标的"};
      });
    }catch(error){
      const message=error instanceof Error?error.message:"批量行情服务不可用";
      return symbols.map(symbol=>({symbol,status:error instanceof MarketDataUnavailableError?"unavailable":"error",priceMode:"unavailable",error:message}));
    }
  };
  return {
    id:"http",status,
    search:async(query,limit=12)=>{await ensure("search");const response=await request(`/v1/instruments/search?q=${encodeURIComponent(query)}&limit=${limit}`);if(!response.ok)return [];const payload=await response.json() as {items?:Array<Record<string,unknown>>};return payload.items||[];},
    fundamentals:async(limit=5000)=>{await ensure("fundamentals");const response=await request(`/v1/fundamentals?limit=${limit}`);if(!response.ok)return [];const payload=await response.json() as {items?:Array<Record<string,unknown>>};return payload.items||[];},
    quote,quotes,
    history:async(symbol)=>{await ensure("history");const response=await request(`/v1/quotes/${encodeURIComponent(normalizeProviderSymbol(symbol))}/history?range=5d&interval=1d&adjustment=raw&refresh=true&limit=10`);if(!response.ok)throw new Error(`历史行情服务返回 ${response.status}`);const payload=await response.json() as {bars?:Array<Record<string,unknown>>};return (payload.bars||[]).map(item=>({barAt:String(item.barAt||item.bar_at||""),close:Number(item.close),open:numberOrUndefined(item.open),high:numberOrUndefined(item.high),low:numberOrUndefined(item.low),volume:numberOrUndefined(item.volume)})).filter(item=>item.barAt&&Number.isFinite(item.close));},
    fx:async()=>{await ensure("fx");const response=await request("/v1/fx?base=USD&symbols=CNY,HKD");if(response.ok){const payload=await response.json() as Record<string,unknown>;const rates=(payload.rates||payload.ratesPerUsd||payload.rates_per_usd||{}) as Record<string,unknown>;return validateFx({ratesPerUsd:{USD:1,CNY:Number(rates.CNY),HKD:Number(rates.HKD)},asOf:String(payload.asOf||payload.as_of||""),source:String(payload.source||"market-data-provider"),cached:Boolean(payload.cached)});}
      if(response.status!==404)throw new Error(`汇率服务返回 ${response.status}`);
      const quotes=await Promise.all(["CNY=X","HKD=X"].map(quote));if(quotes.some(item=>item.status!=="available"))throw new Error("数据提供方没有可用汇率");return validateFx({ratesPerUsd:{USD:1,CNY:Number(quotes[0].price),HKD:Number(quotes[1].price)},asOf:[quotes[0].asOf,quotes[1].asOf].filter(Boolean).sort().at(0)||new Date().toISOString(),source:[...new Set(quotes.map(item=>item.source).filter(Boolean))].join(" + ")||"market-data-provider",cached:quotes.some(item=>item.priceMode==="cached")});
    },
  };
}

function validateFx(value:MarketDataFx){if(!(value.ratesPerUsd.CNY>0&&value.ratesPerUsd.HKD>0))throw new Error("数据提供方返回了无效汇率");return value;}
function numberOrNull(value:unknown){return value==null?null:Number(value);}
function numberOrUndefined(value:unknown){return value==null?undefined:Number(value);}
function normalizeQuote(symbol:string,item:Record<string,unknown>):MarketDataQuote{const price=Number(item.price);if(!(price>=0)||!providerQuoteMatches(symbol,item))return {symbol,status:"unavailable",priceMode:"unavailable",error:"Provider 返回的证券与请求市场不匹配"};return {symbol,status:"available",price,changePct:numberOrNull(item.changePct??item.change_pct),asOf:String(item.asOf||item.quote_at||item.valuation_as_of||item.observed_at||item.fetched_at||""),ingestedAt:String(item.ingestedAt||item.ingested_at||""),name:String(item.name||""),exchange:String(item.exchange||""),market:String(item.market||""),currency:String(item.currency||""),source:String(item.source||""),priceMode:Boolean(item.cached??item.is_cached)?"cached":"realtime"};}
function normalizeProviderSymbol(symbol:string){const value=symbol.trim().toUpperCase().replace(/\.(US|NYSE|NASDAQ)$/,"");return /\.(HK|SH|SS|SZ|BJ)$/.test(value)?value:value.replace(/\./g,"-");}
function quoteProviderForSymbol(symbol:string,providers:{cn:string;hk:string;us:string}){if(/\.(SH|SS|SZ|BJ)$/.test(symbol))return providers.cn;if(/\.HK$/.test(symbol))return providers.hk;return providers.us;}
function providerQuoteMatches(input:string,item:Record<string,unknown>){
  const requested=normalizeProviderSymbol(input);const returned=String(item.symbol||"").trim().toUpperCase();if(!returned)return false;
  const exchange=String(item.exchange||"").toUpperCase();
  if(/\.(SH|SS)$/.test(requested)&&exchange&&!(["XSHG","SH","SSE"].includes(exchange)))return false;
  if(/\.SZ$/.test(requested)&&exchange&&!(["XSHE","SZ","SZSE"].includes(exchange)))return false;
  if(/\.BJ$/.test(requested)&&exchange&&!(["XBSE","BSE","BJ"].includes(exchange)))return false;
  if(/\.HK$/.test(requested)&&exchange&&!(["XHKG","HKEX","HKG","HK"].includes(exchange)))return false;
  const requestedDigits=requested.replace(/\D/g,"");const returnedDigits=returned.replace(/\D/g,"");
  if(requestedDigits&&/\.(HK|SH|SS|SZ|BJ)$/.test(requested))return requestedDigits.padStart(requested.endsWith(".HK")?4:6,"0")===returnedDigits.padStart(requested.endsWith(".HK")?4:6,"0");
  return returned.replace(/\.(US|NYSE|NASDAQ)$/," ").trim().replace(/\./g,"-")===requested.replace(/\./g,"-");
}
