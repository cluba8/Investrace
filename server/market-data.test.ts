import {describe,expect,it,vi} from "vitest";
import {createDisabledMarketDataProvider,createHttpMarketDataProvider,createMarketDataProvider} from "./market-data";

const openApi=(extraPaths:Record<string,unknown>={},dynamicResolve=true)=>Response.json({
  info:{title:"MarketCow",version:"0.2.0"},
  paths:{
    "/v1/quotes/query":{},
    "/v1/market-bars/query":{},
    "/v1/instruments:resolve":{},
    ...(dynamicResolve?{"/v1/instruments:resolve/query":{}}:{}),
    "/v1/instruments/search":{},
    "/v1/fundamentals":{},
    ...extraPaths,
  },
});

describe("market data providers",()=>{
  it("defaults to a fully disabled provider when no provider is configured",async()=>{
    const provider=createMarketDataProvider({});
    expect(await provider.status()).toMatchObject({mode:"disabled",configured:false,available:true,capabilities:{search:false,quotes:false,history:false,fx:false,fundamentals:false}});
    expect(await provider.quote("EXAMPLE")).toMatchObject({symbol:"EXAMPLE",status:"unavailable"});
    await expect(provider.fx()).rejects.toMatchObject({capability:"fx"});
  });

  it("discovers the MarketCow contract through OpenAPI and normalizes its protocol",async()=>{
    const fetcher=vi.fn(async(input:string|URL,init?:RequestInit)=>{
      const url=String(input);
      expect((init?.headers as Record<string,string>).authorization).toBe("Bearer provider-secret");
      if(url.endsWith("/openapi.json"))return openApi({"/v1/fx":{}});
      if(url.includes("/v1/quotes/EXAMPLE.XNAS/history"))return Response.json({bars:[{barAt:"2026-07-16T20:00:00Z",close:42}]});
      if(url.endsWith("/v1/quotes/EXAMPLE.XNAS?provider=longport&refresh=true"))return Response.json({symbol:"EXAMPLE.XNAS",price:42,changePct:1.5,asOf:"2026-07-16T20:00:00Z",cached:true});
      if(url.includes("/v1/fx?"))return Response.json({base:"USD",rates:{USD:1,CNY:7.2,HKD:7.8},asOf:"2026-07-16T00:00:00Z",source:"fixture"});
      return new Response(null,{status:404});
    });
    const provider=createHttpMarketDataProvider({baseUrl:"http://provider.test",token:"provider-secret"},fetcher);
    expect(await provider.status()).toMatchObject({provider:"MarketCow 0.2.0",available:true,capabilities:{quotes:true,history:true,fx:true,search:true}});
    expect(await provider.quote("EXAMPLE.XNAS")).toMatchObject({status:"available",price:42,changePct:1.5,priceMode:"cached"});
    expect(await provider.history("EXAMPLE.XNAS")).toEqual([{barAt:"2026-07-16T20:00:00Z",close:42}]);
    expect(await provider.fx()).toMatchObject({ratesPerUsd:{USD:1,CNY:7.2,HKD:7.8}});
  });

  it("fails closed when OpenAPI discovery is absent instead of enabling legacy symbols",async()=>{
    const fetcher=vi.fn(async(_input:string|URL)=>new Response(null,{status:404}));
    const provider=createHttpMarketDataProvider({baseUrl:"http://legacy.test"},fetcher);
    expect(await provider.status()).toMatchObject({available:false,capabilities:{quotes:false,history:false},message:"MarketCow 接口发现返回 404"});
    await expect(provider.quote("0700.HK")).resolves.toMatchObject({status:"unavailable"});
    expect(fetcher.mock.calls.some(([input])=>String(input).includes("/v1/quotes/"))).toBe(false);
  });

  it("reports an invalid HTTP configuration without making network calls",async()=>{
    const fetcher=vi.fn();const provider=createHttpMarketDataProvider({baseUrl:""},fetcher);
    expect(await provider.status()).toMatchObject({configured:false,available:false,message:"缺少 MARKET_DATA_URL"});
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("converts deterministic CN and HK identities before a batch quote request",async()=>{
    const fetcher=vi.fn(async(input:string|URL,init?:RequestInit)=>{
      const url=String(input);
      if(url.endsWith("/openapi.json"))return openApi();
      if(url.endsWith("/v1/quotes/query")){
        expect(JSON.parse(String(init?.body))).toEqual({symbols:["2400.XHKG","600519.XSHG","000001.XSHE","920001.XBSE","MCD.XNYS","SOXX.ARCX"],provider:"longport",refresh:true,allow_fallback:false});
        return Response.json({count:6,items:[
          {symbol:"2400.XHKG",price:43.86,exchange:"XHKG",cached:false,source:"fixture"},
          {symbol:"600519.XSHG",price:1300,exchange:"XSHG",cached:false,source:"fixture"},
          {symbol:"000001.XSHE",price:10,exchange:"XSHE",cached:false,source:"fixture"},
          {symbol:"920001.XBSE",price:20,exchange:"XBSE",cached:false,source:"fixture"},
          {symbol:"MCD.XNYS",price:300,exchange:"XNYS",cached:false,source:"fixture"},
          {symbol:"SOXX.ARCX",price:350,exchange:"ARCX",cached:false,source:"fixture"},
        ],errors:[]});
      }
      return new Response(null,{status:404});
    });
    const provider=createHttpMarketDataProvider({baseUrl:"http://provider.test"},fetcher);
    const result=await provider.quotes?.(["2400.HK","600519.SH","000001.SZ","920001.BJ","MCD.NYSE","SOXX.ARCA"]);
    expect(result?.map(item=>[item.symbol,item.status])).toEqual([
      ["2400.HK","available"],["600519.SH","available"],["000001.SZ","available"],["920001.BJ","available"],["MCD.NYSE","available"],["SOXX.ARCA","available"],
    ]);
    expect(fetcher.mock.calls.some(([input])=>String(input).includes("/v1/instruments:resolve"))).toBe(false);
  });

  it("resolves US instruments, caches successful mappings, and never guesses a missing MIC",async()=>{
    let resolveBatches=0;
    const fetcher=vi.fn(async(input:string|URL,init?:RequestInit)=>{
      const url=String(input);
      if(url.endsWith("/openapi.json"))return openApi();
      if(url.endsWith("/v1/instruments:resolve/query")){
        resolveBatches++;
        expect(JSON.parse(String(init?.body))).toEqual({namespace:"provider:longport",symbols:["MU.US","MISSING.US"]});
        return Response.json({namespace:"provider:longport",count:2,resolved_count:1,error_count:1,items:[
          {namespace:"provider:longport",external_symbol:"MU.US",status:"resolved",instrument_id:"MU.XNAS",resolution:"upstream"},
          {namespace:"provider:longport",external_symbol:"MISSING.US",status:"error",error:{code:"not_found",message:"instrument not found"}},
        ]});
      }
      if(url.endsWith("/v1/quotes/query")){
        expect(JSON.parse(String(init?.body))).toEqual({symbols:["MU.XNAS","600519.XSHG"],provider:"longport",refresh:true,allow_fallback:false});
        return Response.json({items:[
          {symbol:"600519.XSHG",price:1300,exchange:"XSHG",source:"longport"},
          {symbol:"MU.XNAS",price:120,exchange:"XNAS",source:"longport"},
        ],errors:[]});
      }
      return new Response(null,{status:404});
    });
    const provider=createHttpMarketDataProvider({baseUrl:"http://provider.test"},fetcher);
    const first=await provider.quotes?.(["MU","600519.SH","MISSING"]);
    expect(first?.map(item=>item.symbol)).toEqual(["MU","600519.SH","MISSING"]);
    expect(first?.slice(0,2).every(item=>item.status==="available")).toBe(true);
    expect(first?.at(2)).toMatchObject({status:"unavailable",error:"MarketCow 无法解析证券市场：MISSING（not_found: instrument not found）"});
    await provider.quote("MU");
    expect(resolveBatches).toBe(1);
    const batch=fetcher.mock.calls.find(([input])=>String(input).endsWith("/v1/quotes/query"));
    expect(String(batch?.[1]?.body)).not.toContain("MISSING");
  });

  it("falls back to the registry resolver during a rolling MarketCow upgrade",async()=>{
    const fetcher=vi.fn(async(input:string|URL)=>{
      const url=String(input);
      if(url.endsWith("/openapi.json"))return openApi({},false);
      if(url.includes("/v1/instruments:resolve?")&&url.includes("external_symbol=MU.US"))return Response.json({instrument_id:"MU.XNAS"});
      if(url.endsWith("/v1/quotes/MU.XNAS?provider=longport&refresh=true"))return Response.json({symbol:"MU.XNAS",price:120});
      return new Response(null,{status:404});
    });
    const provider=createHttpMarketDataProvider({baseUrl:"http://provider.test"},fetcher);
    await expect(provider.quote("MU")).resolves.toMatchObject({status:"available",price:120});
    expect(fetcher.mock.calls.some(([input])=>String(input).endsWith("/v1/instruments:resolve/query"))).toBe(false);
  });

  it("rejects a quote whose canonical response identity differs from the request",async()=>{
    const fetcher=vi.fn(async(input:string|URL)=>{
      const url=String(input);
      if(url.endsWith("/openapi.json"))return openApi();
      if(url.endsWith("/v1/quotes/700.XHKG?provider=longport&refresh=true"))return Response.json({symbol:"700.XNAS",price:42});
      return new Response(null,{status:404});
    });
    const provider=createHttpMarketDataProvider({baseUrl:"http://provider.test"},fetcher);
    await expect(provider.quote("0700.HK")).resolves.toMatchObject({status:"unavailable",error:"Provider 返回的证券与请求市场不匹配"});
  });
});
