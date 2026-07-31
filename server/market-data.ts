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
export type MarketDataQuote = {symbol:string;status:"available"|"unavailable"|"error";price?:number;changePct?:number|null;asOf?:string;ingestedAt?:string;latencyMs?:number;name?:string;exchange?:string;market?:string;currency?:string;source?:string;priceMode?:"realtime"|"cached"|"snapshot"|"saved"|"unavailable";error?:string};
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
  return createHttpMarketDataProvider({baseUrl,token:String(env.MARKET_DATA_TOKEN||""),timeoutMs:Number(env.MARKET_DATA_TIMEOUT_MS||8000),batchTimeoutMs:Number(env.MARKET_DATA_BATCH_TIMEOUT_MS||25000)},fetcher);
}

export function createHttpMarketDataProvider(config:{baseUrl:string;token?:string;timeoutMs?:number;batchTimeoutMs?:number},fetcher:Fetcher=fetch):MarketDataProvider {
  const baseUrl=config.baseUrl.replace(/\/$/,"");const timeoutMs=config.timeoutMs||8000;const batchTimeoutMs=config.batchTimeoutMs||25000;
  let statusCache:{expiresAt:number;value:MarketDataStatus}|null=null;
  let supportsDynamicResolve=false;
  const instrumentCache=new Map<string,string>();
  const request=async(path:string,requestTimeoutMs=timeoutMs,init:RequestInit={})=>{
    if(!baseUrl)throw new MarketDataUnavailableError("quotes","MARKET_DATA_PROVIDER=http 但未设置 MARKET_DATA_URL");
    const headers:Record<string,string>={accept:"application/json",...(init.headers as Record<string,string>|undefined)};if(config.token)headers.authorization=`Bearer ${config.token}`;
    return fetcher(`${baseUrl}${path}`,{...init,headers,signal:AbortSignal.timeout(requestTimeoutMs)});
  };
  const status=async():Promise<MarketDataStatus>=>{
    if(statusCache&&statusCache.expiresAt>Date.now())return statusCache.value;
    const base={provider:"http",mode:"http" as const,protocolVersion:"1.0" as const,configured:Boolean(baseUrl)};
    if(!baseUrl)return {...base,available:false,capabilities:noCapabilities(),message:"缺少 MARKET_DATA_URL"};
    let value:MarketDataStatus;
    try{
      const response=await request("/openapi.json");
      if(!response.ok)value={...base,available:false,capabilities:noCapabilities(),message:`MarketCow 接口发现返回 ${response.status}`};
      else{
        const payload=await response.json() as {info?:{title?:unknown;version?:unknown};paths?:Record<string,unknown>};
        const paths=payload.paths||{};const has=(path:string)=>Object.hasOwn(paths,path);
        supportsDynamicResolve=has("/v1/instruments:resolve/query");
        const adapterReady=has("/v1/quotes/query")&&has("/v1/market-bars/query")&&has("/v1/instruments:resolve");
        const capabilities:MarketDataCapabilityMap={
          search:has("/v1/instruments/search"),
          quotes:adapterReady,
          history:adapterReady,
          fx:has("/v1/fx"),
          fundamentals:has("/v1/fundamentals"),
        };
        const provider=[payload.info?.title,payload.info?.version].filter(Boolean).join(" ")||"MarketCow";
        value={...base,provider,available:adapterReady,capabilities,message:adapterReady?"MarketCow 数据服务已连接":"MarketCow 缺少所需行情接口"};
      }
    }catch(error){value={...base,available:false,capabilities:noCapabilities(),message:error instanceof Error?error.message:"数据提供方不可用"};}
    statusCache={expiresAt:Date.now()+30_000,value};return value;
  };
  const ensure=async(capability:MarketDataCapability)=>{const current=await status();if(!current.capabilities[capability])throw new MarketDataUnavailableError(capability,`数据提供方未声明 ${capability} 能力`);};
  const resolveExternalSymbols=async(externals:string[])=>{
    const results=new Map<string,{canonical?:string;error?:string}>();
    if(supportsDynamicResolve){
      for(const group of chunk(externals,20)){
        const response=await request("/v1/instruments:resolve/query",batchTimeoutMs,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({namespace:"provider:longport",symbols:group})});
        if(!response.ok)throw new Error(`证券市场批量解析返回 ${response.status}`);
        const payload=await response.json() as {items?:Array<Record<string,unknown>>};
        for(const item of payload.items||[]){
          const external=String(item.external_symbol||"").trim().toUpperCase();
          const instrumentId=String(item.instrument_id||"").trim().toUpperCase();
          const error=item.error as Record<string,unknown>|undefined;
          if(String(item.status)==="resolved"&&canonicalInstrumentPattern.test(instrumentId))results.set(external,{canonical:instrumentId});
          else results.set(external,{error:`${String(error?.code||"unresolved")}: ${String(error?.message||"证券市场无法解析")}`});
        }
      }
      return results;
    }
    await Promise.all(externals.map(async external=>{
      const response=await request(`/v1/instruments:resolve?namespace=provider%3Alongport&external_symbol=${encodeURIComponent(external)}`);
      if(response.status===404){results.set(external,{error:"instrument_mapping_not_found"});return;}
      if(!response.ok){results.set(external,{error:`resolver_http_${response.status}`});return;}
      const payload=await response.json() as Record<string,unknown>;const instrumentId=String(payload.instrument_id||"").trim().toUpperCase();
      results.set(external,canonicalInstrumentPattern.test(instrumentId)?{canonical:instrumentId}:{error:"invalid_instrument_id"});
    }));
    return results;
  };
  const resolveInstruments=async(symbols:string[])=>{
    const requested=symbols.map(symbol=>{
      const deterministic=deterministicCanonicalSymbol(symbol);if(deterministic)return {symbol,canonical:deterministic};
      const external=longPortExternalSymbol(symbol);const cached=instrumentCache.get(`provider:longport|${external}`);
      return cached?{symbol,canonical:cached}:{symbol,external};
    });
    const externals=[...new Set(requested.flatMap(item=>"external" in item&&item.external?[item.external]:[]))];
    const resolutions=externals.length?await resolveExternalSymbols(externals):new Map<string,{canonical?:string;error?:string}>();
    return requested.map(item=>{
      if("canonical" in item&&item.canonical)return {symbol:item.symbol,normalized:item.canonical};
      const external=("external" in item&&item.external)||longPortExternalSymbol(item.symbol);const resolution=resolutions.get(external);
      if(resolution?.canonical){
        instrumentCache.set(`provider:longport|${external}`,resolution.canonical);
        return {symbol:item.symbol,normalized:resolution.canonical};
      }
      return {symbol:item.symbol,error:`MarketCow 无法解析证券市场：${item.symbol}${resolution?.error?`（${resolution.error}）`:""}`};
    });
  };
  const resolveInstrument=async(symbol:string)=>{
    const [resolved]=await resolveInstruments([symbol]);
    if(!resolved.normalized)throw new Error(resolved.error||`MarketCow 无法解析证券市场：${symbol}`);
    return resolved.normalized;
  };
  const quote=async(symbol:string):Promise<MarketDataQuote>=>{
    try{await ensure("quotes");const normalized=await resolveInstrument(symbol);const startedAt=performance.now();const response=await request(`/v1/quotes/${encodeURIComponent(normalized)}?provider=longport&refresh=true`);const latencyMs=performance.now()-startedAt;if(!response.ok)throw new Error(`行情服务返回 ${response.status}`);return normalizeQuote(symbol,normalized,await response.json() as Record<string,unknown>,latencyMs);}
    catch(error){return {symbol,status:error instanceof MarketDataUnavailableError?"unavailable":"error",priceMode:"unavailable",error:error instanceof Error?error.message:"行情服务不可用"};}
  };
  const quotes=async(symbols:string[]):Promise<MarketDataQuote[]>=>{
    if(!symbols.length)return [];
    try{
      await ensure("quotes");
      const requested=await resolveInstruments(symbols);
      const resolved=requested.filter((item):item is {symbol:string;normalized:string}=>"normalized" in item);
      const payloads=await Promise.all(chunk(resolved,20).map(async group=>{
        const startedAt=performance.now();const response=await request("/v1/quotes/query",batchTimeoutMs,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({symbols:group.map(item=>item.normalized),provider:"longport",refresh:true,allow_fallback:false})});const latencyMs=performance.now()-startedAt;
        if(!response.ok)throw new Error(`批量行情服务返回 ${response.status}`);
        return {payload:await response.json() as {items?:Array<Record<string,unknown>>;errors?:Array<Record<string,unknown>>},latencyMs};
      }));
      const items=new Map<string,{item:Record<string,unknown>;latencyMs:number}>();const errors=new Map<string,{error:string;latencyMs:number}>();
      for(const {payload,latencyMs} of payloads){
        for(const item of payload.items||[])items.set(String(item.symbol||"").toUpperCase(),{item,latencyMs});
        for(const item of payload.errors||[])errors.set(String(item.symbol||"").toUpperCase(),{error:String(item.error||"行情不可用"),latencyMs});
      }
      return requested.map(item=>{
        if(item.normalized==null)return {symbol:item.symbol,status:"unavailable",priceMode:"unavailable",error:item.error} as MarketDataQuote;
        const {symbol,normalized}=item;
        const success=items.get(normalized.toUpperCase());
        if(success)return normalizeQuote(symbol,normalized,success.item,success.latencyMs);
        const failure=errors.get(normalized.toUpperCase());
        return {symbol,status:"error",priceMode:"unavailable",latencyMs:failure?.latencyMs,error:failure?.error||"批量行情未返回该标的"};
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
    history:async(symbol)=>{await ensure("history");const normalized=await resolveInstrument(symbol);const response=await request(`/v1/quotes/${encodeURIComponent(normalized)}/history?range=5d&interval=1d&adjustment=raw&refresh=true&limit=10`);if(!response.ok)throw new Error(`历史行情服务返回 ${response.status}`);const payload=await response.json() as {bars?:Array<Record<string,unknown>>};return (payload.bars||[]).map(item=>({barAt:String(item.barAt||item.bar_at||""),close:Number(item.close),open:numberOrUndefined(item.open),high:numberOrUndefined(item.high),low:numberOrUndefined(item.low),volume:numberOrUndefined(item.volume)})).filter(item=>item.barAt&&Number.isFinite(item.close));},
    fx:async()=>{await ensure("fx");const response=await request("/v1/fx?base=USD&symbols=CNY,HKD");if(response.ok){const payload=await response.json() as Record<string,unknown>;const rates=(payload.rates||payload.ratesPerUsd||payload.rates_per_usd||{}) as Record<string,unknown>;return validateFx({ratesPerUsd:{USD:1,CNY:Number(rates.CNY),HKD:Number(rates.HKD)},asOf:String(payload.asOf||payload.as_of||""),source:String(payload.source||"market-data-provider"),cached:Boolean(payload.cached)});}
      if(response.status!==404)throw new Error(`汇率服务返回 ${response.status}`);
      const quotes=await Promise.all(["CNY=X","HKD=X"].map(quote));if(quotes.some(item=>item.status!=="available"))throw new Error("数据提供方没有可用汇率");return validateFx({ratesPerUsd:{USD:1,CNY:Number(quotes[0].price),HKD:Number(quotes[1].price)},asOf:[quotes[0].asOf,quotes[1].asOf].filter(Boolean).sort().at(0)||new Date().toISOString(),source:[...new Set(quotes.map(item=>item.source).filter(Boolean))].join(" + ")||"market-data-provider",cached:quotes.some(item=>item.priceMode==="cached")});
    },
  };
}

function validateFx(value:MarketDataFx){if(!(value.ratesPerUsd.CNY>0&&value.ratesPerUsd.HKD>0))throw new Error("数据提供方返回了无效汇率");return value;}
function numberOrNull(value:unknown){return value==null?null:Number(value);}
function numberOrUndefined(value:unknown){return value==null?undefined:Number(value);}
function normalizeQuote(symbol:string,canonical:string,item:Record<string,unknown>,latencyMs?:number):MarketDataQuote{const price=Number(item.price);if(!(price>=0)||!providerQuoteMatches(canonical,item))return {symbol,status:"unavailable",priceMode:"unavailable",latencyMs,error:"Provider 返回的证券与请求市场不匹配"};return {symbol,status:"available",price,changePct:numberOrNull(item.changePct??item.change_pct),asOf:String(item.asOf||item.quote_at||item.valuation_as_of||item.observed_at||item.fetched_at||""),ingestedAt:String(item.ingestedAt||item.ingested_at||""),latencyMs,name:String(item.name||""),exchange:String(item.exchange||""),market:String(item.market||""),currency:String(item.currency||""),source:String(item.source||""),priceMode:Boolean(item.cached??item.is_cached)?"cached":"realtime"};}
const canonicalInstrumentPattern=/^[A-Z0-9][A-Z0-9.-]{0,31}\.[A-Z0-9]{4}$/;
function deterministicCanonicalSymbol(symbol:string){
  const value=symbol.trim().toUpperCase().replace(/\s/g,"");let match:RegExpMatchArray|null;
  if((match=value.match(/^(\d{6})\.(SH|SS)$/)))return `${match[1]}.XSHG`;
  if((match=value.match(/^(\d{6})\.SZ$/)))return `${match[1]}.XSHE`;
  if((match=value.match(/^(\d{6})\.BJ$/)))return `${match[1]}.XBSE`;
  if((match=value.match(/^(\d{1,5})\.HK$/)))return `${String(Number(match[1]))}.XHKG`;
  if((match=value.match(/^(.+)\.NASDAQ$/)))return `${match[1]}.XNAS`;
  if((match=value.match(/^(.+)\.NYSE$/)))return `${match[1]}.XNYS`;
  if((match=value.match(/^(.+)\.(ARCA|NYSEARCA)$/)))return `${match[1]}.ARCX`;
  if(/\.(XSHG|XSHE|XBSE|XHKG|XNAS|XNYS|ARCX|XASE)$/.test(value))return value;
  return null;
}
function longPortExternalSymbol(symbol:string){const value=symbol.trim().toUpperCase().replace(/\s/g,"").replace(/\.US$/,"");return `${value}.US`;}
function providerQuoteMatches(canonical:string,item:Record<string,unknown>){const returned=String(item.symbol||item.instrument_id||"").trim().toUpperCase();return returned===canonical.toUpperCase();}
function chunk<T>(items:T[],size:number){const groups:T[][]=[];for(let index=0;index<items.length;index+=size)groups.push(items.slice(index,index+size));return groups;}
