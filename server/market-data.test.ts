import {describe,expect,it,vi} from "vitest";
import {createDisabledMarketDataProvider,createHttpMarketDataProvider,createMarketDataProvider} from "./market-data";

describe("market data providers",()=>{
  it("defaults to a fully disabled provider when no provider is configured",async()=>{
    const provider=createMarketDataProvider({});
    expect(await provider.status()).toMatchObject({mode:"disabled",configured:false,available:true,capabilities:{search:false,quotes:false,history:false,fx:false,fundamentals:false}});
    expect(await provider.quote("EXAMPLE")).toMatchObject({symbol:"EXAMPLE",status:"unavailable"});
    await expect(provider.fx()).rejects.toMatchObject({capability:"fx"});
  });

  it("uses capability discovery and normalizes the public provider protocol",async()=>{
    const fetcher=vi.fn(async(input:string|URL,init?:RequestInit)=>{
      const url=String(input);
      expect((init?.headers as Record<string,string>).authorization).toBe("Bearer provider-secret");
      if(url.endsWith("/v1/capabilities"))return Response.json({provider:{id:"fixture"},capabilities:{quotes:true,history:true,fx:true,search:false,fundamentals:false}});
      if(url.includes("/v1/quotes/EXAMPLE/history"))return Response.json({bars:[{barAt:"2026-07-16T20:00:00Z",close:42}]});
      if(url.endsWith("/v1/quotes/EXAMPLE?provider=longport&refresh=true"))return Response.json({symbol:"EXAMPLE",price:42,changePct:1.5,asOf:"2026-07-16T20:00:00Z",cached:true});
      if(url.includes("/v1/fx?"))return Response.json({base:"USD",rates:{USD:1,CNY:7.2,HKD:7.8},asOf:"2026-07-16T00:00:00Z",source:"fixture"});
      return new Response(null,{status:404});
    });
    const provider=createHttpMarketDataProvider({baseUrl:"http://provider.test",token:"provider-secret"},fetcher);
    expect(await provider.status()).toMatchObject({provider:"fixture",available:true,capabilities:{quotes:true,history:true,fx:true,search:false}});
    expect(await provider.quote("EXAMPLE.US")).toMatchObject({status:"available",price:42,changePct:1.5,priceMode:"cached"});
    expect(await provider.history("EXAMPLE.US")).toEqual([{barAt:"2026-07-16T20:00:00Z",close:42}]);
    expect(await provider.fx()).toMatchObject({ratesPerUsd:{USD:1,CNY:7.2,HKD:7.8}});
    await expect(provider.search("EXAMPLE")).rejects.toMatchObject({capability:"search"});
  });

  it("keeps the existing service compatible when discovery and explicit FX are absent",async()=>{
    const fetcher=vi.fn(async(input:string|URL)=>{
      const url=String(input);
      if(url.endsWith("/v1/capabilities")||url.includes("/v1/fx?"))return new Response(null,{status:404});
      if(url.endsWith("/v1/quotes/CNY%3DX?provider=longport&refresh=true"))return Response.json({symbol:"CNY=X",price:7.1,quote_at:"2026-07-16T00:00:00Z",source:"legacy"});
      if(url.endsWith("/v1/quotes/HKD%3DX?provider=longport&refresh=true"))return Response.json({symbol:"HKD=X",price:7.8,quote_at:"2026-07-16T00:00:00Z",source:"legacy"});
      return new Response(null,{status:404});
    });
    const provider=createHttpMarketDataProvider({baseUrl:"http://legacy.test"},fetcher);
    expect(await provider.status()).toMatchObject({available:true,message:"已连接兼容旧版协议的数据服务",capabilities:{quotes:true,fx:true}});
    expect(await provider.fx()).toMatchObject({ratesPerUsd:{USD:1,CNY:7.1,HKD:7.8},source:"legacy"});
  });

  it("reports an invalid HTTP configuration without making network calls",async()=>{
    const fetcher=vi.fn();const provider=createHttpMarketDataProvider({baseUrl:""},fetcher);
    expect(await provider.status()).toMatchObject({configured:false,available:false,message:"缺少 MARKET_DATA_URL"});
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("loads multiple quotes through one provider batch request",async()=>{
    const fetcher=vi.fn(async(input:string|URL,init?:RequestInit)=>{
      const url=String(input);
      if(url.endsWith("/v1/capabilities"))return Response.json({capabilities:{quotes:true}});
      if(url.endsWith("/v1/quotes/query")){
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({symbols:["2400.HK","BRK-B","MISSING"],provider:"longport",refresh:true,allow_fallback:false});
        return Response.json({count:2,items:[
        {symbol:"2400.HK",price:43.86,exchange:"XHKG",cached:false,source:"fixture"},
        {symbol:"BRK-B",price:500,exchange:"NYSE",cached:true,source:"fixture"},
        ],errors:[{symbol:"MISSING",status:"unavailable",error:"upstream unavailable"}]});
      }
      return new Response(null,{status:404});
    });
    const provider=createHttpMarketDataProvider({baseUrl:"http://provider.test"},fetcher);
    await provider.status();
    await expect(provider.quotes?.(["2400.HK","BRK.B","MISSING"])).resolves.toEqual([
      expect.objectContaining({symbol:"2400.HK",status:"available",price:43.86,priceMode:"realtime",latencyMs:expect.any(Number)}),
      expect.objectContaining({symbol:"BRK.B",status:"available",price:500,priceMode:"cached",latencyMs:expect.any(Number)}),
      expect.objectContaining({symbol:"MISSING",status:"error",error:"upstream unavailable",latencyMs:expect.any(Number)}),
    ]);
    expect(fetcher.mock.calls.filter(([input])=>String(input).endsWith("/v1/quotes/query")).length).toBe(1);
    expect(fetcher.mock.calls.some(([input])=>/\/v1\/quotes\/2400/.test(String(input)))).toBe(false);
  });

  it("uses LongPort for every market in one batch and preserves input order",async()=>{
    const requests:Array<{url:string;init?:RequestInit}>=[];const fetcher=vi.fn(async(input:string|URL,init?:RequestInit)=>{const url=String(input);requests.push({url,init});if(url.endsWith("/v1/capabilities"))return Response.json({capabilities:{quotes:true}});if(url.endsWith("/v1/quotes/query"))return Response.json({items:[{symbol:"MU",price:120,exchange:"NASDAQ",source:"longport"},{symbol:"600519.SH",price:1300,exchange:"XSHG",source:"longport"},{symbol:"0700.HK",price:470,exchange:"HKG",source:"longport"}],errors:[]});return new Response(null,{status:404});});
    const provider=createHttpMarketDataProvider({baseUrl:"http://provider.test"},fetcher);const result=await provider.quotes?.(["0700.HK","600519.SH","MU"]);
    expect(result?.map(item=>item.symbol)).toEqual(["0700.HK","600519.SH","MU"]);expect(result?.every(item=>item.status==="available")).toBe(true);
    const batch=requests.find(item=>item.url.endsWith("/v1/quotes/query"));expect(JSON.parse(String(batch?.init?.body))).toEqual({symbols:["0700.HK","600519.SH","MU"],provider:"longport",refresh:true,allow_fallback:false});
    expect(requests.some(item=>/provider=(tushare|yahoo)/.test(item.url))).toBe(false);
  });
});
