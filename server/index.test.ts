import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import BetterSqlite3 from "better-sqlite3";
import { buildApp, marketQuoteMatches, mergeMarketSearchResults, searchSymbolCandidate } from "./index";
import {createDisabledMarketDataProvider} from "./market-data";

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function testApp() {
  const app = await buildApp({ databasePath: ":memory:" });
  apps.push(app);
  return app;
}

async function agentTestApp() {
  const app = await buildApp({ databasePath: ":memory:", agentApiToken: "test-agent-token" });
  apps.push(app);
  return app;
}

const agentHeaders = { authorization: "Bearer test-agent-token", "x-agent-client-id": "vitest-agent" };

async function notificationTestApp(deliveries:Array<{to:string;subject:string;text:string}>=[]) {
  const app=await buildApp({databasePath:":memory:",notificationDependencies:{observeClose:async()=>({sessionDate:"2026-07-15",close:117,currency:"USD",asOf:"2026-07-15T20:00:00Z"}),deliverEmail:async message=>{deliveries.push(message);}}});
  apps.push(app);return app;
}

async function createPortfolio(app: FastifyInstance) {
  return app.inject({
    method: "POST",
    url: "/api/portfolio/snapshots",
    payload: { cashValue: 100000, currency: "USD", source: "manual", positions: [] },
  });
}

const completeDecision = {
  company: "示例公司",
  symbol: "EXAMPLE",
  action: "buy",
  decisionDate: "2026-07-14",
  targetWeight: 10,
  nextReviewAt: "2026-10-14",
  planPriceMin: 90,
  planPriceMax: 105,
  planQuantity: 100,
  executionDeadline: "2026-07-21",
  cancelConditions: "基本面出现重大不利变化。",
  answers: {
    thesis: "长期竞争优势仍在扩大。",
    whyNow: "估值进入可接受区间。",
    opportunityCost: "优于继续持有现金。",
    marketContext: "无直接影响。",
    baseCase: "未来三年稳健增长。",
    downside: "需求放缓会降低回报。",
    invalidation: "核心客户持续流失。",
    discipline: "证伪条件触发时退出。",
    emotion: "平静",
    fundingSource: "现有现金",
  },
};

describe("Investrace API", () => {
  it("exports only child rows reachable from the current owner",async()=>{
    const directory=mkdtempSync(join(tmpdir(),"investrace-export-owner-"));const databasePath=join(directory,"investrace.sqlite");
    try{
      const app=await buildApp({databasePath});apps.push(app);
      await createPortfolio(app);
      const outsider=new BetterSqlite3(databasePath);
      try{
        outsider.prepare("INSERT INTO portfolio_snapshots(id,user_id,total_value,cash_value,currency,source,created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run("outsider-snapshot","other-user",999,999,"USD","test","2026-08-07T00:00:00.000Z");
        outsider.prepare("INSERT INTO snapshot_accounts(id,snapshot_id,account_key,name,cash_value,cash_currency) VALUES (?, ?, ?, ?, ?, ?)").run("outsider-account","outsider-snapshot","other-account","Other",999,"USD");
        outsider.prepare("INSERT INTO snapshot_positions(id,snapshot_id,account_id,symbol,name,quantity,price,quote_mode,instrument_type,contract_multiplier,market_value,weight,currency) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run("outsider-position","outsider-snapshot","outsider-account","SECRET","Secret",1,999,"manual","equity",1,999,100,"USD");
      }finally{outsider.close();}
      const exported=(await app.inject({method:"GET",url:"/api/export"})).json();
      expect(exported.portfolioSnapshots.some((item:{id:string})=>item.id==="outsider-snapshot")).toBe(false);
      expect(exported.snapshotAccounts.some((item:{id:string})=>item.id==="outsider-account")).toBe(false);
      expect(exported.snapshotPositions.some((item:{id:string})=>item.id==="outsider-position")).toBe(false);
    }finally{rmSync(directory,{recursive:true,force:true});}
  });

  it("records actual dividends and separates announced from baseline estimates",async()=>{
    const app=await testApp();const year=new Date().getFullYear();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"broker-a",name:"券商A",cashValue:0,cashCurrency:"CNY",positions:[{symbol:"510880.SS",name:"红利ETF",quantity:1000,price:3,currency:"CNY"}]}]}});
    expect((await app.inject({method:"POST",url:"/api/dividends/forecast-inputs",payload:{symbol:"510880.SS",company:"红利ETF",year,inputType:"prior_year_baseline",amountPerShare:0.2,currency:"CNY",sourceNote:"去年全年"}})).statusCode).toBe(201);
    expect((await app.inject({method:"POST",url:"/api/dividends/forecast-inputs",payload:{symbol:"510880.SS",company:"红利ETF",year,inputType:"announced",amountPerShare:0.08,currency:"CNY",expectedPayDate:`${year}-12-20`,sourceNote:"基金公告"}})).statusCode).toBe(201);
    expect((await app.inject({method:"POST",url:"/api/dividends/records",payload:{accountKey:"broker-a",symbol:"510880.SS",company:"红利ETF",shares:1000,grossAmount:50,taxAmount:0,netAmount:50,currency:"CNY",paidAt:`${year}-07-01T10:00:00+08:00`,note:"已到账"}})).statusCode).toBe(201);
    const result=(await app.inject({method:"GET",url:`/api/dividends?year=${year}`})).json();
    expect(result.actualByCurrency).toEqual({CNY:50});
    expect(result.estimateThrough).toBe(`${year}-12-30`);
    expect(result.annualEstimatedByCurrency).toEqual({CNY:200});
    expect(result.projections[0]).toMatchObject({quantity:1000,confirmedAmount:80,estimatedAmount:120,annualEstimatedAmount:200,totalRemainingAmount:200,baselineDps:0.2});
  });

  it("refreshes confirmed MarketCow dividends and uses the previous complete year as estimate basis",async()=>{
    const year=new Date().getFullYear();let batchRequests=0;const marketCow=createServer(async(request,response)=>{batchRequests++;const chunks=[];for await(const chunk of request)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString()) as {symbols:string[];fiscal_year:number};expect(request.method).toBe("POST");expect(request.url).toBe("/v1/dividends/query");expect(body.symbols).toEqual(["510880.SH"]);expect([year-1,year]).toContain(body.fiscal_year);const data={symbol:"510880.SH",fiscal_year:body.fiscal_year,announcements:[{dividend_id:"official",symbol:"510880.SH",fiscal_year:body.fiscal_year,amount_per_share:"0.08",currency:"CNY",announcement_date:`${year}-07-01`,expected_payment_date:`${year}-12-20`,confirmation_status:"confirmed",event_status:"active",source_type:"fund_manager",source_name:"基金管理人公告",source_url:"https://example.test/official",source_document_id:"doc-1"}],announced_count:1,amount_per_share_total:"0.08",confirmed_amount_per_share_total:"0.08",previous_complete_year:{fiscal_year:year-1,confirmed_amount_per_share_total:"0.20",currency:"CNY",is_estimate_basis:true,basis:"confirmed_announcements"}};response.setHeader("content-type","application/json");response.end(JSON.stringify({fiscal_year:body.fiscal_year,requested_count:1,completed_count:1,items:[{requested_symbol:"510880.SH",symbol:"510880.SH",status:"available",cache_status:"fresh",error:null,data}]}));});await new Promise<void>(resolve=>marketCow.listen(0,"127.0.0.1",resolve));const address=marketCow.address();const previousUrl=process.env.MARKET_DATA_URL;process.env.MARKET_DATA_URL=`http://127.0.0.1:${typeof address==="object"&&address?address.port:0}`;
    try{const app=await testApp();await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"broker",name:"券商",cashValue:0,cashCurrency:"CNY",positions:[{symbol:"510880.SH",name:"红利ETF",quantity:1000,price:3,currency:"CNY"}]}]}});const refreshed=await app.inject({method:"POST",url:"/api/dividends/refresh",payload:{year}});expect(refreshed.statusCode).toBe(200);expect(batchRequests).toBe(2);expect(refreshed.json().summary.projections[0]).toMatchObject({confirmedAmount:80,estimatedAmount:120,annualEstimatedAmount:200,totalRemainingAmount:200,baselineOrigin:"marketcow",marketDataStatus:"available"});expect(refreshed.json().summary.projections[0].announcements[0]).toMatchObject({origin:"marketcow",confirmationStatus:"confirmed",sourceDocumentId:"doc-1"});}
    finally{await new Promise<void>(resolve=>marketCow.close(()=>resolve()));if(previousUrl==null)delete process.env.MARKET_DATA_URL;else process.env.MARKET_DATA_URL=previousUrl;}
  });

  it("creates versioned exposure profiles and keeps LLM calls opt-in",async()=>{
    const previousUrl=process.env.MARKET_DATA_URL;delete process.env.MARKET_DATA_URL;
    try{
      const app=await testApp();
      await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:0,cashCurrency:"USD",positions:[{symbol:"MU",name:"Micron",quantity:10,price:100,currency:"USD",sector:"半导体"}]}]}});
      const denied=await app.inject({method:"POST",url:"/api/exposure-profiles/refresh",payload:{symbols:["MU"],useLlm:true,confirmedExternal:false}});
      expect(denied.statusCode).toBe(400);
      const refreshed=await app.inject({method:"POST",url:"/api/exposure-profiles/refresh",payload:{symbols:["MU"],useLlm:false,confirmedExternal:false}});
      expect(refreshed.statusCode).toBe(200);
      expect(refreshed.json().items[0]).toMatchObject({symbol:"MU",factsStatus:"unavailable",assignments:[{dimension:"currency",label:"USD",source:"manual"},{dimension:"industry",label:"半导体",source:"manual"}]});
      const overridden=await app.inject({method:"PUT",url:"/api/exposure-profiles/MU",payload:{assignments:[{dimension:"theme",label:"存储周期",weight:70,source:"llm",confidence:.6,evidence:["用户复核"]}]}});
      expect(overridden.statusCode).toBe(200);
      expect(overridden.json().assignments).toEqual([{dimension:"theme",label:"存储周期",weight:70,source:"manual",confidence:1,evidence:["用户复核"]}]);
    }finally{if(previousUrl==null)delete process.env.MARKET_DATA_URL;else process.env.MARKET_DATA_URL=previousUrl;}
  });

  it("keeps one current portfolio valuation fresh without rewriting immutable history",async()=>{
    let price=25;let available=true;
    const marketData={...createDisabledMarketDataProvider(),quote:async(symbol:string)=>available?({symbol,status:"available" as const,price,priceMode:"realtime" as const,source:"fixture",asOf:"2026-07-20T05:00:00Z"}):({symbol,status:"error" as const,priceMode:"unavailable" as const,error:"offline"})};
    const app=await buildApp({databasePath:":memory:",marketDataProvider:marketData});apps.push(app);
    const saved=await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:0,cashCurrency:"USD",positions:[{symbol:"TEST",name:"Test",quantity:2,price:10,currency:"USD"}]}]}});
    expect(saved.statusCode).toBe(201);
    expect((await app.inject({method:"GET",url:"/api/portfolio/history"})).json().items).toHaveLength(1);

    expect((await app.inject({method:"GET",url:"/api/market/quotes?symbols=TEST"})).statusCode).toBe(200);
    const current=(await app.inject({method:"GET",url:"/api/bootstrap"})).json().portfolio;
    expect(current).toMatchObject({total_value:50,positions:[{symbol:"TEST",price:25,market_value:50}]});
    expect((await app.inject({method:"GET",url:"/api/portfolio/history"})).json().items[0].totalsByCurrency).toEqual({USD:20});

    price=0;available=false;
    await app.inject({method:"GET",url:"/api/market/quotes?symbols=TEST"});
    expect((await app.inject({method:"GET",url:"/api/bootstrap"})).json().portfolio.positions[0].price).toBe(25);
    expect((await app.inject({method:"GET",url:"/api/portfolio/history"})).json().items).toHaveLength(1);
  });

  it("refreshes 2400.HK before returning Agent context and exposes quote provenance",async()=>{
    const refreshedAt=new Date("2026-07-27T06:15:00.000Z");
    const marketData={...createDisabledMarketDataProvider(),quote:async(symbol:string)=>({symbol,status:"available" as const,price:44.96,priceMode:"realtime" as const,source:"longport",asOf:"2026-07-27T06:13:37.000Z",ingestedAt:"2026-07-27T06:14:58.000Z"})};
    const app=await buildApp({databasePath:":memory:",agentApiToken:"test-agent-token",marketDataProvider:marketData,agentQuoteNow:()=>refreshedAt});apps.push(app);
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"HKD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:0,cashCurrency:"HKD",positions:[{symbol:"2400.HK",name:"心动公司",quantity:100,price:44,currency:"HKD"}]}]}});
    const response=await app.inject({method:"GET",url:"/api/agent/v1/context",headers:agentHeaders});
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      portfolio:{quotes_updated_at:"2026-07-27T06:15:00.000Z",positions:[{symbol:"2400.HK",price:44.96,market_value:4496}]},
      quoteFreshness:{status:"fresh",code:null,refreshedAt:"2026-07-27T06:15:00.000Z",items:[{symbol:"2400.HK",status:"fresh",source:"longport",asOf:"2026-07-27T06:13:37.000Z",ingestedAt:"2026-07-27T06:14:58.000Z",priceMode:"realtime",error:null}]},
    });
  });

  it("skips manual-price holdings during automatic quote refreshes",async()=>{
    const requested:string[]=[];
    const marketData={...createDisabledMarketDataProvider(),quote:async(symbol:string)=>{requested.push(symbol);return {symbol,status:"available" as const,price:99,priceMode:"realtime" as const,source:"fixture",asOf:"2026-08-05T04:00:00.000Z",ingestedAt:"2026-08-05T04:00:00.000Z"};}};
    const app=await buildApp({databasePath:":memory:",agentApiToken:"test-agent-token",marketDataProvider:marketData,agentQuoteNow:()=>new Date("2026-08-05T04:01:00.000Z")});apps.push(app);
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:0,cashCurrency:"USD",positions:[{symbol:"PRIVATE",name:"Private asset",quantity:2,price:10,quoteMode:"manual",currency:"USD"},{symbol:"PUBLIC",name:"Public asset",quantity:1,price:20,quoteMode:"automatic",currency:"USD"}]}]}});

    const context=(await app.inject({method:"GET",url:"/api/agent/v1/context",headers:agentHeaders})).json();
    expect(requested).toEqual(["PUBLIC"]);
    expect(context.quoteFreshness).toMatchObject({status:"fresh",items:[{symbol:"PUBLIC",status:"fresh"}]});
    expect(context.portfolio.positions).toEqual(expect.arrayContaining([
      expect.objectContaining({symbol:"PRIVATE",price:10,quote_mode:"manual"}),
      expect.objectContaining({symbol:"PUBLIC",price:99,quote_mode:"automatic"}),
    ]));

    await app.inject({method:"GET",url:"/api/market/quotes?symbols=PRIVATE"});
    const portfolio=(await app.inject({method:"GET",url:"/api/bootstrap"})).json().portfolio;
    expect(portfolio.positions.find((position:{symbol:string})=>position.symbol==="PRIVATE")).toMatchObject({price:10,quote_mode:"manual"});
    expect(portfolio.quotes_updated_at).toBe("2026-08-05T04:01:00.000Z");
  });

  it("marks quote freshness not applicable when every holding uses manual prices",async()=>{
    let requests=0;
    const marketData={...createDisabledMarketDataProvider(),quote:async(symbol:string)=>{requests++;return {symbol,status:"available" as const,price:99,priceMode:"realtime" as const};}};
    const app=await buildApp({databasePath:":memory:",agentApiToken:"test-agent-token",marketDataProvider:marketData});apps.push(app);
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:0,cashCurrency:"USD",positions:[{symbol:"PRIVATE",name:"Private asset",quantity:2,price:10,quoteMode:"manual",currency:"USD"}]}]}});
    const context=(await app.inject({method:"GET",url:"/api/agent/v1/context",headers:agentHeaders})).json();
    expect(requests).toBe(0);
    expect(context.quoteFreshness).toMatchObject({status:"not_applicable",items:[]});
    expect(context.portfolio.positions[0]).toMatchObject({price:10,quote_mode:"manual"});
  });

  it.each([
    {name:"unavailable",quote:{symbol:"2400.HK",status:"error" as const,priceMode:"unavailable" as const,error:"provider offline"},expectedStatus:"unavailable",expectedError:"provider offline"},
    {name:"stale",quote:{symbol:"2400.HK",status:"available" as const,price:44.8,priceMode:"cached" as const,source:"longport",asOf:"2026-07-27T05:00:00.000Z",ingestedAt:"2026-07-27T05:00:00.000Z"},expectedStatus:"stale",expectedError:"超过 300 秒"},
  ])("marks an Agent context quote as $name instead of silently presenting it as current",async({quote,expectedStatus,expectedError})=>{
    const marketData={...createDisabledMarketDataProvider(),quote:async()=>quote};
    const app=await buildApp({databasePath:":memory:",agentApiToken:"test-agent-token",marketDataProvider:marketData,agentQuoteNow:()=>new Date("2026-07-27T06:15:00.000Z")});apps.push(app);
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"HKD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:0,cashCurrency:"HKD",positions:[{symbol:"2400.HK",name:"心动公司",quantity:100,price:44,currency:"HKD"}]}]}});
    const before=(await app.inject({method:"GET",url:"/api/bootstrap"})).json().portfolio.quotes_updated_at;
    const context=(await app.inject({method:"GET",url:"/api/agent/v1/context",headers:agentHeaders})).json();
    expect(context.portfolio.positions[0]).toMatchObject({symbol:"2400.HK",price:44,market_value:4400});
    expect(context.portfolio.quotes_updated_at).toBe(before);
    expect(context.quoteFreshness).toMatchObject({status:"unavailable",code:"agent_context_quotes_unavailable",refreshedAt:null,items:[{symbol:"2400.HK",status:expectedStatus,error:expect.stringContaining(expectedError)}]});
  });

  it("exposes disabled market capabilities while keeping saved portfolio search available",async()=>{
    const app=await buildApp({databasePath:":memory:",marketDataProvider:createDisabledMarketDataProvider()});apps.push(app);
    expect((await app.inject({method:"GET",url:"/api/market/capabilities"})).json()).toMatchObject({mode:"disabled",capabilities:{quotes:false,fx:false,history:false}});
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"local",name:"手工账户",cashValue:0,cashCurrency:"CNY",positions:[{symbol:"LOCAL",name:"本地标的",quantity:1,price:10,currency:"CNY"}]}]}});
    const search=await app.inject({method:"GET",url:"/api/market/search?q=LOCAL"});
    expect(search.statusCode).toBe(200);expect(search.json().items).toEqual([expect.objectContaining({symbol:"LOCAL",source:"portfolio",priceMode:"saved"})]);
  });
  it("keeps the website unauthenticated while protecting Agent API routes separately", async () => {
    const app = await testApp();
    expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    const disabled = await app.inject({ method: "GET", url: "/api/agent/v1/context" });
    expect(disabled.statusCode).toBe(401);
    expect(disabled.json()).toMatchObject({ code: "agent_pairing_required" });

    const protectedApp = await agentTestApp();
    expect((await protectedApp.inject({ method: "GET", url: "/api/agent/v1/context" })).statusCode).toBe(401);
    const context = await protectedApp.inject({ method: "GET", url: "/api/agent/v1/context", headers: agentHeaders });
    expect(context.statusCode).toBe(200);
    expect(context.json()).toMatchObject({ apiVersion: "v1", ownerMode: "local-single-user", agent: { clientId: "vitest-agent" } });
  });

  it("manages a versioned discipline from fixture creation through decision and review validation", async () => {
    const app = await agentTestApp();
    await createPortfolio(app);
    const committed = await app.inject({
      method: "POST",
      url: "/api/agent/v1/decisions",
      headers: agentHeaders,
      payload: {
        mode: "finalized",
        idempotencyKey: "discipline-fixture-decision",
        confirmation: { finalize: true, notification: false },
        decision: completeDecision,
      },
    });
    expect(committed.statusCode).toBe(201);
    const decisionId = committed.json().id as string;
    const initialContext = (await app.inject({ method: "GET", url: "/api/agent/v1/context", headers: agentHeaders })).json();
    const caseId = initialContext.recentDecisions.find((item: {id:string}) => item.id === decisionId).case_id as string;
    const reviewed = await app.inject({
      method: "POST",
      url: `/api/investment-cases/${caseId}/reviews`,
      payload: {
        reviewType: "event",
        reviewedAt: "2026-07-31",
        thesisStatus: "unchanged",
        outcome: "测试夹具：隔夜利好高开后未追涨",
        lessons: "测试夹具，不写入用户真实纪律。",
        nextAction: "observe",
        judgmentScore: 4,
        executionScore: 4,
        resultScore: 3,
        luckScore: 3,
        nextReviewAt: "2026-08-31",
        decisionId,
      },
    });
    expect(reviewed.statusCode).toBe(201);
    const reviewId = reviewed.json().id as string;
    const discipline = {
      name: "测试夹具：隔夜利好后的期权入场纪律",
      category: "options",
      normalizedRule: "隔夜确定性利好已广泛知晓且次日高开时，不得仅凭方向在开盘初段追入裸多期权。",
      rationale: "高开往往已完成第一轮定价，裸多期权还承担隐含波动率和买卖价差风险。",
      applicability: {
        scenarios: ["overnight-known-catalyst", "gap-up-open"],
        instrumentTypes: ["option"],
        symbols: [],
        caseTypes: ["event"],
      },
      triggerConditions: "前一日或隔夜利好已被市场广泛知晓，且次日明显高开。",
      prohibitedActions: "未确认剩余涨幅、隐含波动率和价差正赔率前，在开盘初段买入裸多期权。",
      exceptions: "仅在剩余涨幅、隐含波动率和价差均经明确评估且具正赔率时例外。",
      confidence: 0.8,
    };

    expect((await app.inject({
      method: "POST",
      url: "/api/agent/v1/disciplines/validate",
      headers: agentHeaders,
      payload: discipline,
    })).json()).toMatchObject({ valid: true, automaticActivation: false });
    expect((await app.inject({
      method: "POST",
      url: "/api/agent/v1/disciplines",
      headers: agentHeaders,
      payload: { idempotencyKey: "discipline-missing-confirmation", discipline },
    })).statusCode).toBe(400);
    const created = await app.inject({
      method: "POST",
      url: "/api/agent/v1/disciplines",
      headers: agentHeaders,
      payload: {
        idempotencyKey: "discipline-fixture-create",
        confirmation: { saveDiscipline: true },
        discipline,
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ status: "draft", version: 1, replayed: false });
    const disciplineId = created.json().id as string;
    const replayed = await app.inject({
      method: "POST",
      url: "/api/agent/v1/disciplines",
      headers: agentHeaders,
      payload: {
        idempotencyKey: "discipline-fixture-create",
        confirmation: { saveDiscipline: true },
        discipline,
      },
    });
    expect(replayed.json()).toMatchObject({ id: disciplineId, replayed: true });

    const activationPayload = {
      idempotencyKey: "discipline-fixture-activate",
      confirmation: { activate: true },
      action: "activate",
      reason: "测试夹具确认启用",
    };
    expect((await app.inject({
      method: "POST",
      url: `/api/agent/v1/disciplines/${disciplineId}/transition`,
      headers: agentHeaders,
      payload: activationPayload,
    })).json()).toMatchObject({ id: disciplineId, status: "active" });
    expect((await app.inject({
      method: "POST",
      url: `/api/agent/v1/disciplines/${disciplineId}/transition`,
      headers: agentHeaders,
      payload: activationPayload,
    })).json()).toMatchObject({ id: disciplineId, status: "active", replayed: true });
    expect((await app.inject({
      method: "POST",
      url: `/api/agent/v1/disciplines/${disciplineId}/evidence`,
      headers: agentHeaders,
      payload: {
        idempotencyKey: "discipline-fixture-evidence",
        confirmation: { linkEvidence: true },
        evidence: { evidenceType: "case", evidenceId: caseId, relation: "source", note: "测试夹具来源案例" },
      },
    })).statusCode).toBe(201);
    expect((await app.inject({
      method: "POST",
      url: `/api/agent/v1/disciplines/${disciplineId}/assessments`,
      headers: agentHeaders,
      payload: {
        idempotencyKey: "discipline-fixture-decision-check",
        confirmation: { assessment: true },
        assessment: {
          caseId,
          decisionId,
          outcome: "compliant",
          note: "测试夹具：决策阶段先检查剩余涨幅、隐含波动率和价差。",
          assessedAt: "2026-07-31T09:35:00+08:00",
        },
      },
    })).json()).toMatchObject({ outcome: "compliant", assessmentSource: "human_confirmed", validationCount: 1 });
    expect((await app.inject({
      method: "POST",
      url: `/api/agent/v1/disciplines/${disciplineId}/assessments`,
      headers: agentHeaders,
      payload: {
        idempotencyKey: "discipline-fixture-review-check",
        confirmation: { assessment: true },
        assessment: {
          caseId,
          reviewId,
          outcome: "compliant",
          note: "测试夹具：复盘确认未在开盘初段仅凭方向追入。",
          assessedAt: "2026-07-31T16:00:00+08:00",
        },
      },
    })).json()).toMatchObject({ validationCount: 2, lastValidatedAt: "2026-07-31T16:00:00+08:00" });

    const context = (await app.inject({ method: "GET", url: "/api/agent/v1/context", headers: agentHeaders })).json();
    expect(context.disciplines).toMatchObject({
      totalActive: 1,
      truncated: false,
      items: [{
        id: disciplineId,
        category: "options",
        version: 1,
        validationCount: 2,
      }],
    });
    expect(context.disciplines.items[0]).not.toHaveProperty("rationale");
    const filtered = (await app.inject({
      method: "GET",
      url: "/api/agent/v1/disciplines?status=active&instrumentType=option&scenario=gap-up-open",
      headers: agentHeaders,
    })).json();
    expect(filtered).toMatchObject({ total: 1, items: [{ id: disciplineId }] });
    const detail = (await app.inject({
      method: "GET",
      url: `/api/agent/v1/disciplines/${disciplineId}`,
      headers: agentHeaders,
    })).json();
    expect(detail).toMatchObject({
      evidence: [{ evidenceType: "case", evidenceId: caseId }],
      assessments: expect.arrayContaining([
        expect.objectContaining({ decisionId, outcome: "compliant" }),
        expect.objectContaining({ reviewId, outcome: "compliant" }),
      ]),
    });
    const versioned = await app.inject({
      method: "PUT",
      url: `/api/agent/v1/disciplines/${disciplineId}`,
      headers: agentHeaders,
      payload: {
        idempotencyKey: "discipline-fixture-version",
        confirmation: { saveDiscipline: true },
        discipline: { ...discipline, name: `${discipline.name} v2`, confidence: 0.85 },
      },
    });
    expect(versioned.json()).toMatchObject({ version: 2, status: "draft", supersedesId: disciplineId });
    const versionId = versioned.json().id as string;
    const beforeVersionActivation = (await app.inject({ method: "GET", url: "/api/agent/v1/context", headers: agentHeaders })).json();
    expect(beforeVersionActivation.disciplines.items).toEqual([expect.objectContaining({ id: disciplineId, version: 1 })]);
    expect((await app.inject({
      method: "POST",
      url: `/api/agent/v1/disciplines/${versionId}/transition`,
      headers: agentHeaders,
      payload: {
        idempotencyKey: "discipline-fixture-version-activate",
        confirmation: { activate: true },
        action: "activate",
        reason: "测试夹具确认替代版本",
      },
    })).json()).toMatchObject({ id: versionId, status: "active" });
    const oldVersion = (await app.inject({
      method: "GET",
      url: `/api/agent/v1/disciplines/${disciplineId}`,
      headers: agentHeaders,
    })).json();
    expect(oldVersion.discipline).toMatchObject({ status: "superseded", supersededBy: versionId });
    const afterVersionActivation = (await app.inject({ method: "GET", url: "/api/agent/v1/context", headers: agentHeaders })).json();
    expect(afterVersionActivation.disciplines.items).toEqual([expect.objectContaining({ id: versionId, version: 2 })]);
    const exported = (await app.inject({ method: "GET", url: "/api/export" })).json();
    expect(exported.agentApiRequests.map((item: {operation:string}) => item.operation)).toEqual(expect.arrayContaining([
      "discipline.create",
      "discipline.activate",
      "discipline.evidence.link",
      "discipline.assessment.create",
    ]));
  });

  it("configures SMTP locally without returning the password and blocks direct remote writes",async()=>{
    const directory=mkdtempSync(join(tmpdir(),"investrace-smtp-"));const envPath=join(directory,".env.local");const environment:NodeJS.ProcessEnv={NODE_ENV:"test"};
    try{
      const app=await buildApp({databasePath:":memory:",smtpEnvPath:envPath,smtpEnvironment:environment});apps.push(app);
      expect((await app.inject({method:"GET",url:"/api/smtp-settings"})).json()).toMatchObject({configured:false,passwordConfigured:false,writable:true});
      const saved=await app.inject({method:"PUT",url:"/api/smtp-settings",payload:{host:"smtp.example.com",port:587,secure:false,from:"投轨 <journal@example.com>",user:"journal@example.com",password:"local-secret",clearPassword:false}});
      expect(saved.statusCode).toBe(200);expect(saved.body).not.toContain("local-secret");expect(saved.json()).toMatchObject({host:"smtp.example.com",port:587,secure:false,passwordConfigured:true,configured:true,writable:true});
      expect(environment).toMatchObject({SMTP_HOST:"smtp.example.com",SMTP_PORT:"587",SMTP_FROM:"投轨 <journal@example.com>",SMTP_PASS:"local-secret"});
      expect(readFileSync(envPath,"utf8")).toContain('SMTP_PASS="local-secret"');expect(statSync(envPath).mode&0o777).toBe(0o600);
      const preserved=await app.inject({method:"PUT",url:"/api/smtp-settings",payload:{host:"smtp.changed.example",port:465,secure:true,from:"journal@example.com",user:"journal@example.com",clearPassword:false}});
      expect(preserved.json()).toMatchObject({host:"smtp.changed.example",passwordConfigured:true});expect(readFileSync(envPath,"utf8")).toContain('SMTP_PASS="local-secret"');
      expect((await app.inject({method:"PUT",url:"/api/smtp-settings",remoteAddress:"192.168.1.20",payload:{host:"attacker.example",port:587,secure:false,from:"bad@example.com",user:"",clearPassword:true}})).statusCode).toBe(403);
      expect((await app.inject({method:"GET",url:"/api/smtp-settings",headers:{"x-forwarded-for":"192.168.1.20"}})).json()).toMatchObject({writable:false});
      expect((await app.inject({method:"PUT",url:"/api/smtp-settings",headers:{"x-forwarded-for":"192.168.1.20"},payload:{host:"attacker.example",port:587,secure:false,from:"bad@example.com",user:"",clearPassword:true}})).statusCode).toBe(403);
    }finally{rmSync(directory,{recursive:true,force:true});}
  });

  it("configures the exposure LLM locally without returning the API key",async()=>{
    const directory=mkdtempSync(join(tmpdir(),"investrace-llm-"));const envPath=join(directory,".env.local");const environment:NodeJS.ProcessEnv={NODE_ENV:"test"};
    try{
      const app=await buildApp({databasePath:":memory:",smtpEnvPath:envPath,smtpEnvironment:environment});apps.push(app);
      expect((await app.inject({method:"GET",url:"/api/llm-settings"})).json()).toMatchObject({configured:false,apiKeyConfigured:false,writable:true});
      const saved=await app.inject({method:"PUT",url:"/api/llm-settings",payload:{provider:"Local Gateway",baseUrl:"http://127.0.0.1:11434/v1",model:"test-model",apiKey:"local-secret",clearApiKey:false,timeoutMs:20000}});
      expect(saved.statusCode).toBe(200);expect(saved.body).not.toContain("local-secret");expect(saved.json()).toMatchObject({provider:"Local Gateway",baseUrl:"http://127.0.0.1:11434/v1",model:"test-model",apiKeyConfigured:true,configured:true,writable:true});
      expect(environment).toMatchObject({EXPOSURE_LLM_PROVIDER:"Local Gateway",EXPOSURE_LLM_MODEL:"test-model",EXPOSURE_LLM_API_KEY:"local-secret",EXPOSURE_LLM_TIMEOUT_MS:"20000"});
      expect(readFileSync(envPath,"utf8")).toContain('EXPOSURE_LLM_API_KEY="local-secret"');expect(statSync(envPath).mode&0o777).toBe(0o600);
      expect((await app.inject({method:"PUT",url:"/api/llm-settings",remoteAddress:"192.168.1.20",payload:{provider:"bad",baseUrl:"https://bad.example/v1",model:"bad",clearApiKey:true,timeoutMs:1000}})).statusCode).toBe(403);
    }finally{rmSync(directory,{recursive:true,force:true});}
  });

  it("pairs an Agent through browser approval and supports revocation without manual tokens", async () => {
    const app = await testApp();
    const started = await app.inject({ method: "POST", url: "/api/agent/v1/pairing/start", payload: { clientId: "codex-test", label: "Codex 测试" } });
    expect(started.statusCode).toBe(201);
    expect(started.json()).toMatchObject({ userCode: expect.stringMatching(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/), verificationUri: expect.stringContaining("/agent-access?code=") });

    const pending = await app.inject({ method: "POST", url: "/api/agent/v1/pairing/token", payload: { deviceCode: started.json().deviceCode } });
    expect(pending.statusCode).toBe(202);
    expect(pending.json()).toEqual({ status: "authorization_pending" });
    const pairing = await app.inject({ method: "GET", url: `/api/agent-access/pairings/${started.json().userCode}` });
    expect(pairing.json()).toMatchObject({ clientId: "codex-test", label: "Codex 测试", status: "pending", scopes: ["journal:full_access"] });
    expect((await app.inject({ method: "POST", url: `/api/agent-access/pairings/${started.json().userCode}/approve` })).statusCode).toBe(200);

    const exchanged = await app.inject({ method: "POST", url: "/api/agent/v1/pairing/token", payload: { deviceCode: started.json().deviceCode } });
    expect(exchanged.statusCode).toBe(200);
    expect(exchanged.json().accessToken).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const authorization = { authorization: `Bearer ${exchanged.json().accessToken}` };
    expect((await app.inject({ method: "GET", url: "/api/agent/v1/context", headers: authorization })).statusCode).toBe(200);
    const tokens = (await app.inject({ method: "GET", url: "/api/agent-access/tokens" })).json();
    expect(tokens.items).toEqual([expect.objectContaining({ clientId: "codex-test", label: "Codex 测试", status: "active", lastUsedAt: expect.any(String) })]);
    expect((await app.inject({ method: "POST", url: `/api/agent-access/tokens/${tokens.items[0].id}/revoke` })).statusCode).toBe(200);
    const revoked = await app.inject({ method: "GET", url: "/api/agent/v1/context", headers: authorization });
    expect(revoked.statusCode).toBe(401);
    expect(revoked.json()).toMatchObject({ code: "agent_pairing_required" });
  });

  it("validates, finalizes, creates a notification, and replays Agent requests idempotently", async () => {
    const app = await agentTestApp();
    await createPortfolio(app);
    await app.inject({ method: "PUT", url: "/api/notification-settings", payload: { email: "owner@example.com", emailEnabled: true } });
    const decision = { ...completeDecision, stopLossPlan: { enabled: true, threshold: 88, actionText: "卖出计划仓位", startsOn: "2026-07-16", expiresOn: null, emailNotification: true } };

    const validation = await app.inject({ method: "POST", url: "/api/agent/v1/decisions/validate", headers: agentHeaders, payload: { decision } });
    expect(validation.statusCode).toBe(200);
    expect(validation.json()).toMatchObject({ readiness: { ready: true }, notification: { requested: true, threshold: 88 } });

    const payload = { mode: "finalized", idempotencyKey: "decision-example-20260716", confirmation: { finalize: true, notification: true }, decision };
    const created = await app.inject({ method: "POST", url: "/api/agent/v1/decisions", headers: agentHeaders, payload });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ status: "finalized", replayed: false, notification: { created: true, emailEnabled: true } });
    expect(created.json().contentHash).toMatch(/^[a-f0-9]{64}$/);

    const replayed = await app.inject({ method: "POST", url: "/api/agent/v1/decisions", headers: agentHeaders, payload });
    expect(replayed.statusCode).toBe(200);
    expect(replayed.json()).toMatchObject({ id: created.json().id, replayed: true });
    const bootstrap = (await app.inject({ method: "GET", url: "/api/bootstrap" })).json();
    expect(bootstrap.decisions).toHaveLength(1);
    const notifications = (await app.inject({ method: "GET", url: "/api/notifications" })).json();
    expect(notifications.items).toHaveLength(1);
    expect(notifications.items[0]).toMatchObject({ decisionId: created.json().id, threshold: 88, status: "active" });

    const conflicting = await app.inject({ method: "POST", url: "/api/agent/v1/decisions", headers: agentHeaders, payload: { ...payload, decision: { ...decision, company: "另一家公司" } } });
    expect(conflicting.statusCode).toBe(409);
    expect(conflicting.json()).toMatchObject({ code: "idempotency_conflict" });
  });

  it("uses the original reminder request as notification authority without a second confirmation", async () => {
    const app = await agentTestApp();
    await createPortfolio(app);
    const decision = { ...completeDecision, stopLossPlan: { enabled: true, threshold: 88, actionText: "卖出计划仓位", startsOn: "2026-07-16", emailNotification: true } };
    const missingFinalize = await app.inject({ method: "POST", url: "/api/agent/v1/decisions", headers: agentHeaders, payload: { mode: "finalized", idempotencyKey: "missing-finalize-confirmation", confirmation: { finalize: false, notification: true }, decision } });
    expect(missingFinalize.statusCode).toBe(400);
    expect(missingFinalize.json().issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ["confirmation", "finalize"] })]));
    const missingNotification = await app.inject({ method: "POST", url: "/api/agent/v1/decisions", headers: agentHeaders, payload: { mode: "finalized", idempotencyKey: "missing-notify-request", confirmation: { finalize: true, notification: false }, decision } });
    expect(missingNotification.statusCode).toBe(400);
    expect(missingNotification.json().issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ["confirmation", "notification"] })]));
    const requested = await app.inject({ method: "POST", url: "/api/agent/v1/decisions", headers: agentHeaders, payload: { mode: "finalized", idempotencyKey: "original-reminder-request", confirmation: { finalize: true, notification: true }, decision } });
    expect(requested.statusCode).toBe(201);
    expect(requested.json()).toMatchObject({status:"finalized",notification:{created:true,emailEnabled:true}});
    const decisionOnly={...completeDecision,stopLossPlan:{enabled:false,threshold:null,actionText:"",startsOn:"2026-07-16",expiresOn:null,emailNotification:false}};
    const withoutReminder=await app.inject({method:"POST",url:"/api/agent/v1/decisions",headers:agentHeaders,payload:{mode:"finalized",idempotencyKey:"decision-without-reminder",confirmation:{finalize:true,notification:false},decision:decisionOnly}});
    expect(withoutReminder.statusCode).toBe(201);
    expect(withoutReminder.json()).toMatchObject({notification:{created:false,ruleId:null,emailEnabled:false}});
  });

  it("deletes explicitly confirmed drafts without deleting finalized decisions",async()=>{
    const app=await agentTestApp();await createPortfolio(app);
    const finalizedPayload={mode:"finalized",idempotencyKey:"cleanup-finalized-seed",confirmation:{finalize:true,notification:false},decision:completeDecision};
    const finalized=await app.inject({method:"POST",url:"/api/agent/v1/decisions",headers:agentHeaders,payload:finalizedPayload});
    const context=(await app.inject({method:"GET",url:"/api/agent/v1/context",headers:agentHeaders})).json();
    const caseId=context.investmentCases[0].id;
    const draftDecision={...completeDecision,caseId,relationType:"continuation",answers:{...completeDecision.answers,whatChanged:"草稿修订"}};
    const draftOne=await app.inject({method:"POST",url:"/api/agent/v1/decisions",headers:agentHeaders,payload:{mode:"draft",idempotencyKey:"cleanup-draft-one",confirmation:{finalize:false,notification:false},decision:draftDecision}});
    const draftTwo=await app.inject({method:"POST",url:"/api/agent/v1/decisions",headers:agentHeaders,payload:{mode:"draft",idempotencyKey:"cleanup-draft-two",confirmation:{finalize:false,notification:false},decision:draftDecision}});
    const cleanupPayload={idempotencyKey:"cleanup-drafts-confirmed",confirmation:{cleanup:true},draftIds:[draftOne.json().id,draftTwo.json().id]};
    const cleanup=await app.inject({method:"POST",url:"/api/agent/v1/decisions/cleanup-drafts",headers:agentHeaders,payload:cleanupPayload});
    expect(cleanup.statusCode).toBe(200);expect(cleanup.json()).toMatchObject({deletedDraftIds:cleanupPayload.draftIds,pointerRepairs:[],replayed:false,auditRequestId:expect.any(String)});
    const refreshed=(await app.inject({method:"GET",url:"/api/agent/v1/context",headers:agentHeaders})).json();
    expect(refreshed.recentDecisions.map((item:{id:string})=>item.id)).toEqual([finalized.json().id]);
    const replay=await app.inject({method:"POST",url:"/api/agent/v1/decisions/cleanup-drafts",headers:agentHeaders,payload:cleanupPayload});
    expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({deletedDraftIds:cleanupPayload.draftIds,replayed:true});
  });

  it("lets the local UI delete only an unlinked draft and removes its empty investment case",async()=>{
    const app=await testApp();await createPortfolio(app);
    const draft=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,company:"待删除草稿",symbol:"DELETE-ME"}});
    expect(draft.statusCode).toBe(201);
    expect((await app.inject({method:"DELETE",url:`/api/decisions/${draft.json().id}`,payload:{confirmed:false}})).statusCode).toBe(400);
    const removed=await app.inject({method:"DELETE",url:`/api/decisions/${draft.json().id}`,payload:{confirmed:true}});
    expect(removed.statusCode).toBe(200);expect(removed.json()).toMatchObject({id:draft.json().id,status:"deleted",deleted:true,investmentCaseDeleted:true});
    expect((await app.inject({method:"GET",url:`/api/decisions/${draft.json().id}`})).statusCode).toBe(404);
    const bootstrap=(await app.inject({method:"GET",url:"/api/bootstrap"})).json();
    expect(bootstrap.decisions).toEqual([]);expect(bootstrap.investmentCases).toEqual([]);expect(bootstrap.actionQueue).toEqual([]);

    const formal=await app.inject({method:"POST",url:"/api/decisions",payload:completeDecision});
    await app.inject({method:"POST",url:`/api/decisions/${formal.json().id}/finalize`});
    const rejected=await app.inject({method:"DELETE",url:`/api/decisions/${formal.json().id}`,payload:{confirmed:true}});
    expect(rejected.statusCode).toBe(409);expect(rejected.json().error).toContain("正式记录请使用作废功能");
  });

  it("lets an authorized Agent idempotently record a confirmed execution and update the portfolio snapshot",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"primary",name:"主账户",cashValue:1000,cashCurrency:"USD",positions:[]}]}});
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,symbol:"EXAMPLE",company:"Example Corp",planQuantity:2}});const decisionId=created.json().id;
    await app.inject({method:"POST",url:`/api/decisions/${decisionId}/finalize`});
    const execution={accountKey:"primary",side:"buy",executedAt:"2026-07-17T09:31:00+08:00",price:120,quantity:2,fees:1,note:"Agent 补录"};
    const denied=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload:{idempotencyKey:"example-execution-denied",confirmation:{execution:false},execution}});
    expect(denied.statusCode).toBe(400);expect(denied.json().issues).toEqual(expect.arrayContaining([expect.objectContaining({path:["confirmation","execution"]})]));
    const payload={idempotencyKey:"example-execution-20260717",confirmation:{execution:true},execution};
    const result=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload});
    expect(result.statusCode).toBe(201);expect(result.json()).toMatchObject({decisionId,replayed:false,execution:{accountKey:"primary",side:"buy",price:120,quantity:2,fees:1},executionProgress:{executedQuantity:2,plannedQuantity:2,completionPercent:100},portfolio:{accounts:[{accountKey:"primary",cashValue:759,positions:[{symbol:"EXAMPLE",quantity:2,costPrice:120.5}]}]},auditRequestId:expect.any(String)});
    expect(result.json().portfolioSnapshotId).not.toBe(result.json().portfolioBeforeSnapshotId);
    const replay=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload});
    expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({id:result.json().id,replayed:true});
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${decisionId}`})).json();expect(detail.executions).toHaveLength(1);expect(detail.executions[0]).toMatchObject({quantity:2,price:120,note:"Agent 补录"});
    const latest=(await app.inject({method:"GET",url:"/api/bootstrap"})).json().portfolio;expect(latest.id).toBe(result.json().portfolioSnapshotId);expect(latest.positions[0]).toMatchObject({symbol:"EXAMPLE",quantity:2,cost_price:120.5});
    const conflict=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload:{...payload,execution:{...execution,quantity:3}}});expect(conflict.statusCode).toBe(409);expect(conflict.json()).toMatchObject({code:"idempotency_conflict"});
  });

  it("uses option contract units through a complete round trip and leaves the expected net cash delta",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"broker",name:"示例券商",cashValue:2000,cashCurrency:"CNY",positions:[]}]}});
    const option={instrumentType:"option",contractMultiplier:10000,quantity:1,fees:5,accountKey:"broker"};
    const bought=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload:{idempotencyKey:"option-roundtrip-buy",confirmation:{execution:true},trade:{company:"示例ETF购12月9999",symbol:"159999C9912M009999",execution:{...option,side:"buy",executedAt:"2026-01-15T09:31:00+08:00",price:0.1}}}});
    expect(bought.statusCode).toBe(201);expect(bought.json()).toMatchObject({execution:{instrumentType:"option",contractMultiplier:10000},portfolio:{accounts:[{cashValue:995,positions:[{quantity:1,instrumentType:"option",contractMultiplier:10000,costPrice:0.1005}]}]}});
    const sold=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload:{idempotencyKey:"option-roundtrip-sell",confirmation:{execution:true},trade:{company:"示例ETF购12月9999",symbol:"159999C9912M009999",execution:{...option,side:"sell",executedAt:"2026-01-15T10:01:00+08:00",price:0.098}}}});
    expect(sold.statusCode).toBe(201);expect(sold.json()).toMatchObject({portfolio:{accounts:[{cashValue:1970,positions:[]}]}});
    const bootstrap=(await app.inject({method:"GET",url:"/api/bootstrap"})).json();
    expect(bootstrap.portfolio.cash_value).toBe(1970);expect(bootstrap.portfolio.positions).toEqual([]);
  });

  it("appends an idempotent audited correction and preserves the original execution",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"broker",name:"示例券商",cashValue:2000,cashCurrency:"CNY",positions:[]}]}});
    const recorded=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload:{idempotencyKey:"option-wrong-unit-buy",confirmation:{execution:true},trade:{company:"测试期权",symbol:"159999C9912M009999",execution:{accountKey:"broker",side:"buy",executedAt:"2026-01-15T09:31:00+08:00",price:0.1,quantity:1,fees:5}}}});
    const executionId=recorded.json().id;const decisionId=recorded.json().decisionId;const decisionLegId=recorded.json().decisionLegId;
    const payload={idempotencyKey:"option-correction-10000",confirmation:{executionCorrection:true},reason:"券商合约乘数补录",correctedExecution:{decisionLegId,accountKey:"broker",side:"buy",executedAt:"2026-01-15T09:31:00+08:00",price:0.1,quantity:1,instrumentType:"option",contractMultiplier:10000,fees:5,note:""}};
    const corrected=await app.inject({method:"POST",url:`/api/agent/v1/executions/${executionId}/corrections`,headers:agentHeaders,payload});
    expect(corrected.statusCode,corrected.body).toBe(201);expect(corrected.json()).toMatchObject({executionId,decisionId,correctedExecution:{instrument_type:"option",contract_multiplier:10000},portfolio:{accounts:[{cashValue:995,positions:[{instrumentType:"option",contractMultiplier:10000}]}]},auditRequestId:expect.any(String),replayed:false});
    const replay=await app.inject({method:"POST",url:`/api/agent/v1/executions/${executionId}/corrections`,headers:agentHeaders,payload});expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({id:corrected.json().id,replayed:true});
    const conflict=await app.inject({method:"POST",url:`/api/agent/v1/executions/${executionId}/corrections`,headers:agentHeaders,payload:{...payload,reason:"不同请求"}});expect(conflict.statusCode).toBe(409);expect(conflict.json()).toMatchObject({code:"idempotency_conflict"});
    const exported=(await app.inject({method:"GET",url:"/api/export"})).json();
    expect(exported.executions.find((item:{id:string})=>item.id===executionId)).toMatchObject({instrumentType:"equity",contractMultiplier:1});
    expect(exported.corrections).toEqual(expect.arrayContaining([expect.objectContaining({recordId:executionId})]));
  });

  it("replays a corrected historical option buy through the existing sell without duplicating executions",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"broker",name:"示例券商",cashValue:2000,cashCurrency:"CNY",positions:[]}]}});
    const bought=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload:{idempotencyKey:"historical-option-buy",confirmation:{execution:true},trade:{company:"中证500ETF购8月3200",symbol:"159922C2608M003200",execution:{accountKey:"broker",side:"buy",lifecycleRole:"entry",executedAt:"2026-07-31T09:30:30+08:00",price:0.0675,quantity:1,fees:6}}}});
    expect(bought.statusCode,bought.body).toBe(201);const executionId=bought.json().id,decisionId=bought.json().decisionId,decisionLegId=bought.json().decisionLegId;
    const correctedExecution={decisionLegId,accountKey:"broker",side:"buy" as const,lifecycleRole:"entry" as const,executedAt:"2026-07-31T09:30:30+08:00",price:0.0675,quantity:1,instrumentType:"option" as const,contractMultiplier:10000,fees:6,note:""};
    const firstCorrection=await app.inject({method:"POST",url:`/api/agent/v1/executions/${executionId}/corrections`,headers:agentHeaders,payload:{idempotencyKey:"historical-option-first-correction",confirmation:{executionCorrection:true},reason:"补充期权乘数",correctedExecution}});
    expect(firstCorrection.statusCode,firstCorrection.body).toBe(201);expect(firstCorrection.json()).toMatchObject({replayedExecutionCount:1,cashDeltaByAccount:{broker:-681}});
    const sold=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload:{idempotencyKey:"historical-option-existing-sell",confirmation:{execution:true},execution:{decisionLegId,accountKey:"broker",side:"sell",lifecycleRole:"exit",positionEffect:"close",executedAt:"2026-07-31T09:59:18+08:00",price:0.0658,quantity:1,instrumentType:"option",contractMultiplier:10000,fees:6,note:""}}});
    expect(sold.statusCode,sold.body).toBe(201);expect(sold.json()).toMatchObject({portfolio:{accounts:[{cashValue:1971,positions:[]}]}});
    const missingHead=await app.inject({method:"POST",url:`/api/agent/v1/executions/${executionId}/corrections`,headers:agentHeaders,payload:{idempotencyKey:"historical-option-missing-head",confirmation:{executionCorrection:true},reason:"缺少并发头",correctedExecution}});expect(missingHead.statusCode).toBe(409);expect(missingHead.json()).toMatchObject({code:"execution_replay_expected_head_required"});
    const staleHead=await app.inject({method:"POST",url:`/api/agent/v1/executions/${executionId}/corrections`,headers:agentHeaders,payload:{idempotencyKey:"historical-option-stale-head",confirmation:{executionCorrection:true},expectedCurrentSnapshotId:firstCorrection.json().portfolioSnapshotId,reason:"过期并发头",correctedExecution}});expect(staleHead.statusCode).toBe(409);expect(staleHead.json()).toMatchObject({code:"execution_replay_head_changed"});
    const replay=await app.inject({method:"POST",url:`/api/agent/v1/executions/${executionId}/corrections`,headers:agentHeaders,payload:{idempotencyKey:"historical-option-forward-replay",confirmation:{executionCorrection:true},expectedCurrentSnapshotId:sold.json().portfolioSnapshotId,reason:"在后续卖出存在时重新验证完整现金与持仓链",correctedExecution}});
    expect(replay.statusCode,replay.body).toBe(201);expect(replay.json()).toMatchObject({executionId,replayedExecutionCount:2,cashDeltaByAccount:{broker:-29},portfolio:{accounts:[{cashValue:1971,positions:[]}]}});
    expect(replay.json().steps.map((step:{executionId:string})=>step.executionId)).toEqual([executionId,sold.json().id]);
    const bootstrap=(await app.inject({method:"GET",url:"/api/bootstrap"})).json();expect(bootstrap.portfolio).toMatchObject({id:replay.json().portfolioSnapshotId,cash_value:1971,positions:[]});
    const exported=(await app.inject({method:"GET",url:"/api/export"})).json();expect(exported.executions).toHaveLength(2);expect(exported.executions.find((item:{id:string})=>item.id===executionId)).toMatchObject({instrumentType:"equity",contractMultiplier:1});expect(exported.corrections.filter((item:{recordId:string})=>item.recordId===executionId)).toHaveLength(2);expect(exported.executionReplayRuns).toHaveLength(2);expect(exported.executionReplaySteps).toHaveLength(3);
  });

  it("rejects a historical correction atomically when a later manual snapshot makes replay indeterminate",async()=>{
    const app=await agentTestApp();await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"broker",name:"券商",cashValue:2000,cashCurrency:"CNY",positions:[]}]}});
    const bought=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload:{idempotencyKey:"unknown-dependency-buy",confirmation:{execution:true},trade:{company:"测试期权",symbol:"159922C2608M003200",execution:{accountKey:"broker",side:"buy",executedAt:"2026-01-01T09:30:00+08:00",price:1,quantity:1,fees:0}}}});expect(bought.statusCode,bought.body).toBe(201);const bootstrap=(await app.inject({method:"GET",url:"/api/bootstrap"})).json();
    const manual=await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:bootstrap.portfolio.accounts.map((account:Record<string,unknown>)=>({accountKey:account.account_key,name:account.name,cashValue:account.cash_value,cashCurrency:account.cash_currency,positions:(account.positions as Array<Record<string,unknown>>).map(position=>({symbol:position.symbol,name:position.name,quantity:position.quantity,costPrice:position.cost_price,price:position.price,instrumentType:position.instrument_type,contractMultiplier:position.contract_multiplier,currency:position.currency,sector:position.sector||""}))}))}});expect(manual.statusCode).toBe(201);
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${bought.json().decisionId}`})).json();const rejected=await app.inject({method:"POST",url:`/api/agent/v1/executions/${bought.json().id}/corrections`,headers:agentHeaders,payload:{idempotencyKey:"unknown-dependency-correction",confirmation:{executionCorrection:true},expectedCurrentSnapshotId:manual.json().id,reason:"should reject",correctedExecution:{decisionLegId:detail.legs[0].id,accountKey:"broker",side:"buy",executedAt:"2026-01-01T09:30:00+08:00",price:1,quantity:1,instrumentType:"option",contractMultiplier:10000,fees:0,note:""}}});expect(rejected.statusCode).toBe(409);expect(rejected.json()).toMatchObject({code:"execution_replay_unknown_dependency"});
    const exported=(await app.inject({method:"GET",url:"/api/export"})).json();expect(exported.corrections).toHaveLength(0);expect(exported.executionReplayRuns).toHaveLength(0);expect(exported.executionReplaySteps).toHaveLength(0);
  });

  it("archives an erroneous post-trade draft only after its execution has an effective attribution",async()=>{
    const app=await agentTestApp();await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:0,cashCurrency:"USD",positions:[{symbol:"EXAMPLE",name:"示例公司",quantity:1,costPrice:90,price:100,currency:"USD"}]}]}});
    const target=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,action:"buy",planQuantity:1}});await app.inject({method:"POST",url:`/api/decisions/${target.json().id}/finalize`});const targetDetail=(await app.inject({method:"GET",url:`/api/decisions/${target.json().id}`})).json();
    const postTrade=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload:{idempotencyKey:"archive-erroneous-sell",confirmation:{execution:true},trade:{caseId:targetDetail.case_id,company:"示例公司",symbol:"EXAMPLE",execution:{accountKey:"broker",side:"sell",executedAt:"2026-07-31T10:00:00Z",price:100,quantity:1,fees:0}}}});expect(postTrade.statusCode,postTrade.body).toBe(201);
    const denied=await app.inject({method:"POST",url:"/api/agent/v1/decisions/archive-drafts",headers:agentHeaders,payload:{idempotencyKey:"archive-draft-before-attribution",confirmation:{archiveDrafts:true},drafts:[{id:postTrade.json().decisionId,reason:"错误卖出草稿"}]}});expect(denied.statusCode).toBe(409);expect(denied.json()).toMatchObject({code:"draft_archive_execution_unattributed"});
    const attributed=await app.inject({method:"POST",url:`/api/agent/v1/executions/${postTrade.json().id}/attributions`,headers:agentHeaders,payload:{idempotencyKey:"archive-sell-attribution",confirmation:{executionAttribution:true},attribution:{effectiveDecisionId:target.json().id,effectiveDecisionLegId:targetDetail.legs[0].id,effectiveCaseId:targetDetail.case_id,lifecycleRole:"exit",positionEffect:"close",reason:"归入原始判断"}}});expect(attributed.statusCode,attributed.body).toBe(201);
    const payload={idempotencyKey:"archive-draft-after-attribution",confirmation:{archiveDrafts:true},drafts:[{id:postTrade.json().decisionId,reason:"卖出成交已归入原始判断，保留错误草稿供审计"}]};const archived=await app.inject({method:"POST",url:"/api/agent/v1/decisions/archive-drafts",headers:agentHeaders,payload});expect(archived.statusCode,archived.body).toBe(200);expect(archived.json()).toMatchObject({archivedDrafts:[{id:postTrade.json().decisionId,status:"voided"}],auditRequestId:expect.any(String),replayed:false});const replay=await app.inject({method:"POST",url:"/api/agent/v1/decisions/archive-drafts",headers:agentHeaders,payload});expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({auditRequestId:archived.json().auditRequestId,replayed:true});
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${postTrade.json().decisionId}`})).json();expect(detail).toMatchObject({status:"voided",void_reason:"卖出成交已归入原始判断，保留错误草稿供审计",amendments:[{amendmentType:"draft_archived"}]});
  });

  it("requires option multiplier and rejects a lifecycle role that contradicts the derived position effect",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"broker",name:"券商",cashValue:1000,cashCurrency:"CNY",positions:[{symbol:"EXAMPLE",name:"示例",quantity:1,price:100,currency:"CNY"}]}]}});
    const missing=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload:{idempotencyKey:"option-missing-multiplier",confirmation:{execution:true},trade:{symbol:"OPT",execution:{accountKey:"broker",side:"buy",executedAt:"2026-07-31T09:30:00+08:00",price:1,quantity:1,instrumentType:"option",fees:0}}}});expect(missing.statusCode).toBe(400);
    const sellDecision=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,action:"sell",targetWeight:0,nextReviewAt:null,planPriceMin:90,planPriceMax:105,planQuantity:1,symbol:"EXAMPLE"}});await app.inject({method:"POST",url:`/api/decisions/${sellDecision.json().id}/finalize`});
    const legId=(await app.inject({method:"GET",url:`/api/decisions/${sellDecision.json().id}`})).json().legs[0].id;
    const mismatch=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${sellDecision.json().id}/executions`,headers:agentHeaders,payload:{idempotencyKey:"decision-side-mismatch",confirmation:{execution:true},execution:{decisionLegId:legId,accountKey:"broker",side:"buy",lifecycleRole:"exit",executedAt:"2026-07-31T10:00:00+08:00",price:100,quantity:1,fees:0}}});
    expect(mismatch.statusCode).toBe(409);expect(mismatch.json()).toMatchObject({code:"execution_lifecycle_mismatch"});
  });

  it("keeps entry, partial exit, full exit and re-entry on one explicit decision leg with signed lifecycle progress",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:1000,cashCurrency:"USD",positions:[]}]}});
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,planPriceMin:9,planPriceMax:11,planQuantity:10,stopLossPlan:{enabled:true,threshold:8,actionText:"退出",startsOn:"2026-07-14",expiresOn:null,emailNotification:false}}});const decisionId=created.json().id;
    await app.inject({method:"POST",url:`/api/decisions/${decisionId}/finalize`});const legId=(await app.inject({method:"GET",url:`/api/decisions/${decisionId}`})).json().legs[0].id;
    const execute=async(idempotencyKey:string,execution:Record<string,unknown>)=>app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload:{idempotencyKey,confirmation:{execution:true},execution:{decisionLegId:legId,accountKey:"broker",instrumentType:"equity",contractMultiplier:1,fees:0,...execution}}});
    const opened=await execute("lifecycle-entry-open",{side:"buy",lifecycleRole:"entry",positionEffect:"open",executedAt:"2026-07-14T09:30:00Z",price:10,quantity:4});
    const increased=await execute("lifecycle-entry-increase",{side:"buy",lifecycleRole:"entry",positionEffect:"increase",executedAt:"2026-07-14T09:31:00Z",price:10,quantity:6});
    const reduced=await execute("lifecycle-exit-reduce",{side:"sell",lifecycleRole:"exit",positionEffect:"reduce",planSource:{type:"exit_plan",id:legId,version:1},executedAt:"2026-07-14T10:00:00Z",price:11,quantity:3});
    const closed=await execute("lifecycle-exit-close",{side:"sell",lifecycleRole:"exit",positionEffect:"close",planSource:{type:"stop_loss",id:decisionId,version:1},executedAt:"2026-07-14T10:01:00Z",price:11,quantity:7});
    expect([opened.statusCode,increased.statusCode,reduced.statusCode,closed.statusCode]).toEqual([201,201,201,201]);
    expect(closed.json().executionProgress).toMatchObject({grossEntryQuantity:10,grossExitQuantity:10,openQuantity:0,entryCompletionPercent:100,exitCompletionPercent:100});
    const reentered=await execute("lifecycle-adjustment-reopen",{side:"buy",lifecycleRole:"adjustment",positionEffect:"open",executedAt:"2026-07-14T10:02:00Z",price:9,quantity:2});
    expect(reentered.statusCode,reentered.body).toBe(201);expect(reentered.json().execution).toMatchObject({lifecycleRole:"adjustment",positionEffect:"open"});
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${decisionId}`})).json();
    expect(detail.executions).toHaveLength(5);expect(detail.executionProgress).toMatchObject({grossEntryQuantity:10,grossExitQuantity:10,openQuantity:2,adjustmentBuyQuantity:2,entryCompletionPercent:100});expect(detail.executionAttributions).toHaveLength(5);
    const fakeSource=await execute("lifecycle-fake-source",{side:"buy",lifecycleRole:"adjustment",executedAt:"2026-07-14T10:03:00Z",price:9,quantity:1,planSource:{type:"decision_plan",id:"not-a-real-source",version:1}});expect(fakeSource.statusCode).toBe(409);expect(fakeSource.json()).toMatchObject({code:"execution_plan_source_not_found"});
    const badVersion=await execute("lifecycle-bad-source-version",{side:"sell",lifecycleRole:"exit",executedAt:"2026-07-14T10:04:00Z",price:9,quantity:1,planSource:{type:"stop_loss",id:decisionId,version:2}});expect(badVersion.statusCode).toBe(409);expect(badVersion.json()).toMatchObject({code:"execution_plan_source_version_mismatch"});
    const fakeExit=await execute("lifecycle-fake-exit-source",{side:"sell",lifecycleRole:"exit",executedAt:"2026-07-14T10:05:00Z",price:9,quantity:1,planSource:{type:"exit_plan",id:"missing-exit-plan",version:1}});expect(fakeExit.statusCode).toBe(409);expect(fakeExit.json()).toMatchObject({code:"execution_plan_source_not_found"});
    const fakeAmendment=await execute("lifecycle-fake-amendment",{side:"buy",lifecycleRole:"adjustment",executedAt:"2026-07-14T10:06:00Z",price:9,quantity:1,planSource:{type:"amendment",id:"missing-amendment",version:1}});expect(fakeAmendment.statusCode).toBe(409);expect(fakeAmendment.json()).toMatchObject({code:"execution_plan_source_not_found"});
  });

  it("validates explicit post-trade case selection and rejects duplicate active-case ambiguity",async()=>{
    const app=await agentTestApp();await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:1000,cashCurrency:"USD",positions:[]}]}});
    const first=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,symbol:"DUP",company:"Duplicate",planQuantity:1}});const firstCase=(await app.inject({method:"GET",url:`/api/decisions/${first.json().id}`})).json().case_id;
    const second=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,symbol:"DUP",company:"Duplicate",planQuantity:1}});const secondCase=(await app.inject({method:"GET",url:`/api/decisions/${second.json().id}`})).json().case_id;
    const base={confirmation:{execution:true},trade:{company:"Duplicate",symbol:"DUP",execution:{accountKey:"broker",side:"buy",lifecycleRole:"entry",executedAt:"2026-07-22T09:31:00Z",price:10,quantity:1,fees:0}}};
    const ambiguous=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload:{...base,idempotencyKey:"post-trade-ambiguous"}});expect(ambiguous.statusCode).toBe(409);expect(ambiguous.json()).toMatchObject({code:"case_selection_required"});
    const explicit=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload:{...base,idempotencyKey:"post-trade-explicit",trade:{...base.trade,caseId:firstCase}}});expect(explicit.statusCode,explicit.body).toBe(201);expect((await app.inject({method:"GET",url:`/api/decisions/${explicit.json().decisionId}`})).json().case_id).toBe(firstCase);
    const wrong=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload:{...base,idempotencyKey:"post-trade-wrong-case",trade:{...base.trade,symbol:"OTHER",caseId:secondCase}}});expect(wrong.statusCode).toBe(409);expect(wrong.json()).toMatchObject({code:"case_symbol_mismatch"});
  });

  it("appends an idempotent execution attribution without rewriting the original execution",async()=>{
    const app=await agentTestApp();await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:1000,cashCurrency:"USD",positions:[]}]}});
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,planQuantity:1}});const decisionId=created.json().id;await app.inject({method:"POST",url:`/api/decisions/${decisionId}/finalize`});const detail=(await app.inject({method:"GET",url:`/api/decisions/${decisionId}`})).json();const legId=detail.legs[0].id;
    const recorded=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload:{idempotencyKey:"attribution-seed",confirmation:{execution:true},execution:{decisionLegId:legId,accountKey:"broker",side:"buy",lifecycleRole:"entry",executedAt:"2026-07-14T09:30:00Z",price:10,quantity:1,fees:0}}});
    const invalidSource={idempotencyKey:"attribution-invalid-source",confirmation:{executionAttribution:true},attribution:{effectiveDecisionId:decisionId,effectiveDecisionLegId:legId,effectiveCaseId:detail.case_id,lifecycleRole:"adjustment",positionEffect:"open",planSource:{type:"amendment",id:"forged-amendment",version:7},reason:"伪造来源"}};
    const rejected=await app.inject({method:"POST",url:`/api/agent/v1/executions/${recorded.json().id}/attributions`,headers:agentHeaders,payload:invalidSource});expect(rejected.statusCode).toBe(409);expect(rejected.json()).toMatchObject({code:"execution_plan_source_not_found"});
    const payload={idempotencyKey:"attribution-append",confirmation:{executionAttribution:true},attribution:{effectiveDecisionId:decisionId,effectiveDecisionLegId:legId,effectiveCaseId:detail.case_id,lifecycleRole:"adjustment",positionEffect:"open",reason:"归一测试"}};
    const attributed=await app.inject({method:"POST",url:`/api/agent/v1/executions/${recorded.json().id}/attributions`,headers:agentHeaders,payload});expect(attributed.statusCode,attributed.body).toBe(201);
    const replay=await app.inject({method:"POST",url:`/api/agent/v1/executions/${recorded.json().id}/attributions`,headers:agentHeaders,payload});expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({id:attributed.json().id,replayed:true});
    const exported=(await app.inject({method:"GET",url:"/api/export"})).json();expect(exported.executions.find((item:{id:string})=>item.id===recorded.json().id)).toMatchObject({decisionId,lifecycleRole:"entry"});expect(exported.executionAttributions.filter((item:{executionId:string})=>item.executionId===recorded.json().id)).toHaveLength(2);
  });

  it("records a trade before its decision rationale and keeps the later rationale audit-labeled",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"primary",name:"主账户",cashValue:1000,cashCurrency:"USD",positions:[]}]}});
    const payload={idempotencyKey:"post-trade-example-20260722",confirmation:{execution:true},trade:{company:"Example Corp",symbol:"EXAMPLE",execution:{accountKey:"primary",side:"buy",executedAt:"2026-07-22T09:31:00+08:00",price:120,quantity:2,fees:1,note:"先成交后补录"}}};
    const created=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload});
    expect(created.statusCode).toBe(201);expect(created.json()).toMatchObject({postTrade:true,decisionStatus:"draft",decisionUrl:expect.stringMatching(/\/edit$/),execution:{side:"buy",price:120,quantity:2},portfolio:{accounts:[{accountKey:"primary",cashValue:759,positions:[{symbol:"EXAMPLE",quantity:2}]}]},replayed:false});
    const decisionId=created.json().decisionId;
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${decisionId}`})).json();
    expect(detail).toMatchObject({status:"draft",recording_mode:"post_trade",executions:[{note:"先成交后补录"}]});
    const queue=(await app.inject({method:"GET",url:"/api/bootstrap"})).json().actionQueue;
    expect(queue).toContainEqual(expect.objectContaining({decisionId,type:"draft",recordingMode:"post_trade"}));
    const updated=await app.inject({method:"PUT",url:`/api/decisions/${decisionId}`,payload:{...completeDecision,company:"Example Corp",symbol:"EXAMPLE",planQuantity:2}});
    expect(updated.statusCode).toBe(200);
    const finalized=await app.inject({method:"POST",url:`/api/decisions/${decisionId}/finalize`});
    expect(finalized.statusCode).toBe(200);
    const completed=(await app.inject({method:"GET",url:`/api/decisions/${decisionId}`})).json();
    expect(completed).toMatchObject({status:"finalized",recording_mode:"post_trade",answers:{thesis:"长期竞争优势仍在扩大。"}});
    expect(new Date(completed.finalized_at).getTime()).toBeGreaterThan(new Date(completed.executions[0].executed_at).getTime());
    const replay=await app.inject({method:"POST",url:"/api/agent/v1/executions",headers:agentHeaders,payload});
    expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({decisionId,postTrade:true,replayed:true});
  });

  it("keeps a DRAM to Micron rotation in one active multi-instrument case with leg-specific executions",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:100,cashCurrency:"USD",positions:[{symbol:"DRAM",name:"DRAM ETF",quantity:10,costPrice:18,price:20,currency:"USD"}]}]}});
    const rotation={...completeDecision,caseTitle:"存储周期：DRAM ETF 换仓美光",caseType:"rotation",company:"DRAM ETF",symbol:"DRAM",action:"sell",targetWeight:0,nextReviewAt:"2026-10-14",planPriceMin:19,planPriceMax:21,planQuantity:10,legs:[{company:"DRAM ETF",symbol:"DRAM",action:"sell",targetWeight:0,planPriceMin:19,planPriceMax:21,planQuantity:10,executionDeadline:"2026-07-24",cancelConditions:"换仓逻辑失效",role:"source"},{company:"Micron Technology",symbol:"MU",action:"buy",targetWeight:20,planPriceMin:95,planPriceMax:105,planQuantity:2,executionDeadline:"2026-07-24",cancelConditions:"美光估值超出上限",role:"destination"}]};
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:rotation});expect(created.statusCode).toBe(201);
    const draftDetail=(await app.inject({method:"GET",url:`/api/decisions/${created.json().id}`})).json();
    expect(draftDetail.legs).toHaveLength(2);expect(draftDetail.investmentCase).toMatchObject({title:"存储周期：DRAM ETF 换仓美光",caseType:"rotation",instruments:[{symbol:"DRAM",role:"source"},{symbol:"MU",role:"destination"}]});
    expect((await app.inject({method:"POST",url:`/api/decisions/${created.json().id}/finalize`})).statusCode).toBe(200);
    const [source,destination]=draftDetail.legs;
    const forgedRoll=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${created.json().id}/executions`,headers:agentHeaders,payload:{idempotencyKey:"forged-roll-source",confirmation:{execution:true},execution:{decisionLegId:source.id,accountKey:"broker",side:"sell",lifecycleRole:"exit",positionEffect:"close",planSource:{type:"roll",id:"forged-roll",version:1},executedAt:"2026-07-22T09:59:00+08:00",price:20,quantity:10,fees:0,note:"伪造展期来源"}}});expect(forgedRoll.statusCode).toBe(409);expect(forgedRoll.json()).toMatchObject({code:"execution_plan_source_not_found"});
    const sold=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${created.json().id}/executions`,headers:agentHeaders,payload:{idempotencyKey:"valid-roll-source-exit",confirmation:{execution:true},execution:{decisionLegId:source.id,accountKey:"broker",side:"sell",lifecycleRole:"exit",positionEffect:"close",planSource:{type:"roll",id:created.json().id,version:1},executedAt:"2026-07-22T10:00:00+08:00",price:20,quantity:10,fees:0,note:"卖出来源腿"}}});expect(sold.statusCode).toBe(201);
    const afterSell=(await app.inject({method:"GET",url:`/api/investment-cases/${draftDetail.investmentCase.id}`})).json();expect(afterSell.investmentCase.status).toBe("active");
    expect((await app.inject({method:"GET",url:"/api/bootstrap"})).json().actionQueue).toContainEqual(expect.objectContaining({decisionId:created.json().id,type:"execution",progress:50}));
    const bought=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${created.json().id}/executions`,headers:agentHeaders,payload:{idempotencyKey:"valid-roll-source-entry",confirmation:{execution:true},execution:{decisionLegId:destination.id,accountKey:"broker",side:"buy",lifecycleRole:"entry",positionEffect:"open",planSource:{type:"roll",id:created.json().id,version:1},executedAt:"2026-07-22T10:05:00+08:00",price:100,quantity:2,fees:0,note:"买入去向腿"}}});expect(bought.statusCode).toBe(201);expect(bought.json().executionProgress).toMatchObject({scope:"per_leg",comparable:false,grossEntryQuantity:null,grossExitQuantity:null,openQuantity:null,byLeg:expect.arrayContaining([expect.objectContaining({decisionLegId:source.id,grossExitQuantity:10,openQuantity:0}),expect.objectContaining({decisionLegId:destination.id,grossEntryQuantity:2,openQuantity:2})])});
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${created.json().id}`})).json();expect(detail.executions).toEqual(expect.arrayContaining([expect.objectContaining({decision_leg_id:source.id,lifecycle_role:"exit",position_effect:"close",plan_source:expect.objectContaining({type:"roll"})}),expect.objectContaining({decision_leg_id:destination.id,lifecycle_role:"entry",position_effect:"open",plan_source:expect.objectContaining({type:"roll"})})]));expect(detail.executionProgress).toMatchObject({scope:"per_leg",comparable:false,grossEntryQuantity:null,grossExitQuantity:null,openQuantity:null,byLeg:expect.arrayContaining([expect.objectContaining({decisionLegId:source.id,symbol:"DRAM",grossExitQuantity:10,openQuantity:0}),expect.objectContaining({decisionLegId:destination.id,symbol:"MU",grossEntryQuantity:2,openQuantity:2})])});
    const portfolio=(await app.inject({method:"GET",url:"/api/bootstrap"})).json().portfolio;expect(portfolio.accounts[0]).toMatchObject({cash_value:100,positions:[{symbol:"MU",quantity:2}]});
  });

  it("records an independent hedge leg without confusing broker side with lifecycle purpose",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:10000,cashCurrency:"USD",positions:[]}]}});
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,caseType:"hedge",caseTitle:"Index downside hedge",company:"SPY put",symbol:"SPY-PUT",action:"buy",planQuantity:1,legs:[{company:"SPY put",symbol:"SPY-PUT",action:"buy",targetWeight:1,planPriceMin:1,planPriceMax:2,planQuantity:1,executionDeadline:"2026-08-01",cancelConditions:"hedge no longer needed",role:"hedge"}]}});expect(created.statusCode).toBe(201);
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${created.json().id}`})).json();await app.inject({method:"POST",url:`/api/decisions/${created.json().id}/finalize`});
    const result=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${created.json().id}/executions`,headers:agentHeaders,payload:{idempotencyKey:"independent-hedge-leg",confirmation:{execution:true},execution:{decisionLegId:detail.legs[0].id,accountKey:"broker",side:"buy",lifecycleRole:"hedge",positionEffect:"open",executedAt:"2026-07-31T12:00:00Z",price:1.5,quantity:1,fees:0}}});
    expect(result.statusCode,result.body).toBe(201);expect(result.json().execution).toMatchObject({side:"buy",lifecycleRole:"hedge",positionEffect:"open"});expect(result.json().executionProgress).toMatchObject({grossEntryQuantity:0,grossExitQuantity:0,hedgeBuyQuantity:1,openQuantity:1});
  });

  it("records an HKD-quoted Stock Connect buy with explicit CNY settlement",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"stock-connect",name:"示例券商（港股通）",cashValue:10000,cashCurrency:"CNY",positions:[]}]}});
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,symbol:"2400.HK",company:"XD Inc.",planQuantity:200}});const decisionId=created.json().id;await app.inject({method:"POST",url:`/api/decisions/${decisionId}/finalize`});
    const base={accountKey:"stock-connect",side:"buy",executedAt:"2026-07-20T14:37:00+08:00",price:43.86,quantity:200,fees:0,quoteCurrency:"HKD",settlementCurrency:"CNY",note:"港股通真实成交"};
    const missing=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload:{idempotencyKey:"stock-connect-missing",confirmation:{execution:true},execution:base}});
    expect(missing.statusCode).toBe(409);expect(missing.json()).toMatchObject({code:"portfolio_execution_conflict"});expect(missing.json().error).toContain("不会自动使用市场汇率");
    const insufficient=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload:{idempotencyKey:"stock-connect-insufficient",confirmation:{execution:true},execution:{...base,settlementAmount:10001}}});
    expect(insufficient.statusCode).toBe(409);expect(insufficient.json().error).toContain("现金不足");
    const payload={idempotencyKey:"stock-connect-success",confirmation:{execution:true},execution:{...base,settlementAmount:8040.12,feesCurrency:"CNY"}};
    const result=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload});
    expect(result.statusCode).toBe(201);expect(result.json()).toMatchObject({replayed:false,execution:{price:43.86,quantity:200,quoteCurrency:"HKD",settlementCurrency:"CNY",settlementAmount:8040.12,feesCurrency:"CNY"},portfolio:{accounts:[{accountKey:"stock-connect",cashValue:1959.88,positions:[{symbol:"2400.HK",quantity:200,price:43.86,currency:"HKD"}]}]}});
    const replay=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload});expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({id:result.json().id,replayed:true});
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${decisionId}`})).json();expect(detail.executions[0]).toMatchObject({price:43.86,quote_currency:"HKD",settlement_currency:"CNY",settlement_amount:8040.12,fees_currency:"CNY"});
  });

  it("maps raw Stock Connect contract-note principal and net cash fields without caller arithmetic",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"connect",name:"示例券商",cashValue:20000,cashCurrency:"CNY",positions:[]}]}});
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,symbol:"2400.HK",company:"心动公司",planQuantity:200}});const decisionId=created.json().id;await app.inject({method:"POST",url:`/api/decisions/${decisionId}/finalize`});
    const payload={idempotencyKey:"contract-note-principal",confirmation:{execution:true},execution:{accountKey:"connect",side:"buy",executedAt:"2026-07-20T14:37:00+08:00",price:43.86,quantity:200,fees:12.34,feesCurrency:"CNY",stockConnect:true,contractNote:{broker:"示例券商",channel:"stock_connect",settlementPrincipal:{fieldName:"人民币结算金额",amount:8040.12,currency:"CNY"},rawFields:{合同编号:"EX-001"}},note:"原始交割单"}};
    const result=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload});
    expect(result.statusCode).toBe(201);expect(result.json()).toMatchObject({execution:{price:43.86,quantity:200,settlementAmount:8040.12,settlementSource:"broker_contract_note_principal",settlementRateType:"exact_principal",settlementStatus:"final",settlementAuditJson:expect.any(String)},portfolio:{accounts:[{cashValue:11947.54,positions:[{symbol:"2400.HK",currency:"HKD"}]}]}});
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${decisionId}`})).json();expect(detail.executions[0]).toMatchObject({settlement_source:"broker_contract_note_principal",settlement_audit:{broker:"示例券商",contractNote:{rawFields:{合同编号:"EX-001"}}}});
    const replay=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload});expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({id:result.json().id,replayed:true});
  });

  it("uses the existing HKD/CNY FX path as an auditable estimate with deterministic rounding",async()=>{
    const now=new Date("2026-07-20T15:00:00+08:00");
    const app=await buildApp({databasePath:":memory:",agentApiToken:"test-agent-token",marketFxNow:()=>now,marketFxFetcher:async()=>({ratesPerUsd:{USD:1,CNY:7.116291,HKD:7.8},asOf:"2026-07-20T14:30:00+08:00",source:"existing-market-fx",cached:false})});apps.push(app);
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"connect",name:"港股通",cashValue:10000,cashCurrency:"CNY",positions:[]}]}});
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,symbol:"2400.HK",company:"心动公司",planQuantity:3}});const decisionId=created.json().id;await app.inject({method:"POST",url:`/api/decisions/${decisionId}/finalize`});
    const automatic={idempotencyKey:"contract-note-market-estimate",confirmation:{execution:true},execution:{accountKey:"connect",side:"buy",executedAt:"2026-07-20T14:37:00+08:00",price:43.86,quantity:3,fees:0,stockConnect:true,contractNote:{broker:"示例券商",channel:"stock_connect",rawFields:{成交编号:"A-1"}},note:"市场汇率估算"}};
    const result=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload:automatic});
    expect(result.statusCode).toBe(201);expect(result.json()).toMatchObject({execution:{settlementAmount:120.05,settlementFxRate:0.912345,settlementSource:"estimated_market_fx",settlementAsOf:"2026-07-20T14:30:00+08:00",settlementRateType:"market_hkd_cny",settlementStatus:"estimated"},portfolio:{accounts:[{cashValue:9879.95,positions:[{symbol:"2400.HK",price:43.86,currency:"HKD"}]}]}});
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${decisionId}`})).json();expect(detail.executions[0]).toMatchObject({settlement_source:"estimated_market_fx",settlement_status:"estimated",settlement_audit:{contractNote:{rawFields:{__resolvedRateProvider:"existing-market-fx",__resolvedRateFetchedAt:now.toISOString()}}}});
    const replay=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload:automatic});expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({id:result.json().id,replayed:true});

    const second=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,symbol:"0700.HK",company:"腾讯",planQuantity:1}});await app.inject({method:"POST",url:`/api/decisions/${second.json().id}/finalize`});
    const broker=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${second.json().id}/executions`,headers:agentHeaders,payload:{idempotencyKey:"contract-note-broker-rate",confirmation:{execution:true},execution:{accountKey:"connect",side:"buy",executedAt:"2026-07-20T15:00:00+08:00",price:100,quantity:1,fees:0,stockConnect:true,contractNote:{broker:"示例券商",channel:"stock_connect",brokerSettlementRate:{fieldName:"结算汇率",rate:0.91,quoteCurrency:"HKD",settlementCurrency:"CNY"},rawFields:{}},note:""}}});
    expect(broker.statusCode).toBe(201);expect(broker.json().execution).toMatchObject({settlementAmount:91,settlementFxRate:0.91,settlementSource:"broker_contract_note_rate",settlementRateType:"broker_settlement_rate",settlementStatus:"final"});
  });

  it.each([{name:"unavailable",fetcher:async()=>{throw new Error("provider offline");},expected:"provider offline"},{name:"stale",fetcher:async()=>({ratesPerUsd:{USD:1,CNY:7.1,HKD:7.8},asOf:"2026-07-12T00:00:00+08:00",source:"old-fx",cached:false}),expected:"超过 7 天"}])("fails actionably when existing market FX is $name",async({fetcher,expected})=>{
    const app=await buildApp({databasePath:":memory:",agentApiToken:"test-agent-token",marketFxNow:()=>new Date("2026-07-20T15:00:00+08:00"),marketFxFetcher:fetcher});apps.push(app);
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"connect",name:"港股通",cashValue:10000,cashCurrency:"CNY",positions:[]}]}});
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,symbol:"2400.HK",company:"心动公司",planQuantity:200}});await app.inject({method:"POST",url:`/api/decisions/${created.json().id}/finalize`});
    const result=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${created.json().id}/executions`,headers:agentHeaders,payload:{idempotencyKey:"contract-note-no-rate",confirmation:{execution:true},execution:{accountKey:"connect",side:"buy",executedAt:"2020-01-02T14:37:00+08:00",price:43.86,quantity:200,fees:0,stockConnect:true,contractNote:{broker:"示例券商",channel:"stock_connect",rawFields:{}},note:""}}});
    expect(result.statusCode).toBe(409);expect(result.json()).toMatchObject({code:"portfolio_execution_conflict"});expect(result.json().error).toContain(expected);
  });

  it.each([{currency:"CNY",symbol:"600000.SH"},{currency:"HKD",symbol:"0700.HK"},{currency:"USD",symbol:"EXAMPLE"}])("keeps ordinary $currency same-currency executions backward compatible",async({currency,symbol})=>{
    const app=await testApp();await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency,source:"manual",accounts:[{accountKey:`broker-${currency}`,name:"普通账户",cashValue:1000,cashCurrency:currency,positions:[]}]}});
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,symbol,company:"普通标的",planQuantity:2}});await app.inject({method:"POST",url:`/api/decisions/${created.json().id}/finalize`});
    const result=await app.inject({method:"POST",url:`/api/decisions/${created.json().id}/executions`,payload:{accountKey:`broker-${currency}`,side:"buy",executedAt:"2026-07-20T09:30:00+08:00",price:100,quantity:2,fees:1,note:"普通成交"}});
    expect(result.statusCode).toBe(201);const bootstrap=(await app.inject({method:"GET",url:"/api/bootstrap"})).json();expect(bootstrap.portfolio.accounts[0]).toMatchObject({cash_value:799,positions:[{symbol,quantity:2,cost_price:100.5,currency}]});const detail=(await app.inject({method:"GET",url:`/api/decisions/${created.json().id}`})).json();expect(detail.executions[0]).toMatchObject({price:100,quantity:2,quote_currency:currency,settlement_currency:currency,settlement_amount:200,fees_currency:currency});
  });

  it("records an immutable idempotent CNY cash deposit without changing positions or other accounts",async()=>{
    const app=await agentTestApp();await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"legacy",name:"示例券商",cashValue:1000,cashCurrency:"CNY",positions:[{symbol:"0700.HK",name:"腾讯",quantity:2,costPrice:400,price:478,currency:"HKD"}]},{accountKey:"other",name:"其他券商",cashValue:500,cashCurrency:"CNY",positions:[{symbol:"600000.SH",name:"浦发",quantity:10,costPrice:10,price:11,currency:"CNY"}]}]}});
    const deposit={accountKey:"legacy",occurredAt:"2026-07-20T15:30:00+08:00",amount:50000,currency:"CNY",note:"银行转入",reference:"BANK-001"};
    const missing=await app.inject({method:"POST",url:"/api/agent/v1/cash-ledger/deposits",headers:agentHeaders,payload:{idempotencyKey:"deposit-missing-confirm",confirmation:{cashDeposit:false},deposit}});expect(missing.statusCode).toBe(400);
    const invalid=await app.inject({method:"POST",url:"/api/agent/v1/cash-ledger/deposits",headers:agentHeaders,payload:{idempotencyKey:"deposit-invalid-amount",confirmation:{cashDeposit:true},deposit:{...deposit,amount:0}}});expect(invalid.statusCode).toBe(400);
    const invalidTime=await app.inject({method:"POST",url:"/api/agent/v1/cash-ledger/deposits",headers:agentHeaders,payload:{idempotencyKey:"deposit-invalid-time",confirmation:{cashDeposit:true},deposit:{...deposit,occurredAt:"not-a-time"}}});expect(invalidTime.statusCode).toBe(400);
    const mismatch=await app.inject({method:"POST",url:"/api/agent/v1/cash-ledger/deposits",headers:agentHeaders,payload:{idempotencyKey:"deposit-currency-mismatch",confirmation:{cashDeposit:true},deposit:{...deposit,currency:"HKD"}}});expect(mismatch.statusCode).toBe(409);expect(mismatch.json()).toMatchObject({code:"cash_currency_mismatch"});
    const missingAccount=await app.inject({method:"POST",url:"/api/agent/v1/cash-ledger/deposits",headers:agentHeaders,payload:{idempotencyKey:"deposit-account-missing",confirmation:{cashDeposit:true},deposit:{...deposit,accountKey:"guessed"}}});expect(missingAccount.statusCode).toBe(404);expect(missingAccount.json()).toMatchObject({code:"account_not_found"});
    const payload={idempotencyKey:"deposit-bank-001",confirmation:{cashDeposit:true},deposit};const result=await app.inject({method:"POST",url:"/api/agent/v1/cash-ledger/deposits",headers:agentHeaders,payload});
    expect(result.statusCode).toBe(201);expect(result.json()).toMatchObject({cashLedgerId:expect.any(String),accountKey:"legacy",beforeAccountCash:1000,afterAccountCash:51000,amount:50000,currency:"CNY",source:"agent_api",portfolioBeforeSnapshotId:expect.any(String),portfolioSnapshotId:expect.any(String),auditRequestId:expect.any(String),replayed:false});
    const replay=await app.inject({method:"POST",url:"/api/agent/v1/cash-ledger/deposits",headers:agentHeaders,payload});expect(replay.statusCode).toBe(200);expect(replay.json()).toMatchObject({cashLedgerId:result.json().cashLedgerId,afterAccountCash:51000,replayed:true});
    const conflict=await app.inject({method:"POST",url:"/api/agent/v1/cash-ledger/deposits",headers:agentHeaders,payload:{...payload,deposit:{...deposit,amount:1}}});expect(conflict.statusCode).toBe(409);expect(conflict.json()).toMatchObject({code:"idempotency_conflict"});
    const bootstrap=(await app.inject({method:"GET",url:"/api/bootstrap"})).json();expect(bootstrap.portfolio.accounts).toEqual(expect.arrayContaining([expect.objectContaining({account_key:"legacy",cash_value:51000,positions:[expect.objectContaining({symbol:"0700.HK",quantity:2})]}),expect.objectContaining({account_key:"other",cash_value:500,positions:[expect.objectContaining({symbol:"600000.SH",quantity:10})]})]));expect(bootstrap.cashLedger).toEqual([expect.objectContaining({id:result.json().cashLedgerId,type:"deposit",accountKey:"legacy",amount:50000,note:"银行转入",reference:"BANK-001",auditRequestId:result.json().auditRequestId})]);
    const history=(await app.inject({method:"GET",url:"/api/cash-ledger?accountKey=legacy"})).json();expect(history.items).toHaveLength(1);expect(history.items[0]).toMatchObject({source:"agent_api",portfolioSnapshotId:result.json().portfolioSnapshotId});
  });

  it("requires cash write scope for Agent deposits",async()=>{
    const app=await buildApp({databasePath:":memory:",agentApiToken:"read-only-token",agentApiTokenScopes:["context:read"]});apps.push(app);
    const result=await app.inject({method:"POST",url:"/api/agent/v1/cash-ledger/deposits",headers:{authorization:"Bearer read-only-token"},payload:{idempotencyKey:"deposit-scope-denied",confirmation:{cashDeposit:true},deposit:{accountKey:"legacy",occurredAt:"2026-07-20T15:30:00+08:00",amount:1,currency:"CNY"}}});expect(result.statusCode).toBe(403);expect(result.json()).toMatchObject({code:"agent_scope_required"});
  });

  it("rejects execution writes when the Agent token lacks execution:write",async()=>{
    const app=await buildApp({databasePath:":memory:",agentApiToken:"read-only-token",agentApiTokenScopes:["context:read"]});apps.push(app);
    const response=await app.inject({method:"POST",url:"/api/agent/v1/decisions/missing/executions",headers:{authorization:"Bearer read-only-token"},payload:{idempotencyKey:"scope-denied-execution",confirmation:{execution:true},execution:{side:"buy",executedAt:"2026-07-17T09:31:00+08:00",price:1,quantity:1,fees:0,note:""}}});
    expect(response.statusCode).toBe(403);expect(response.json()).toMatchObject({code:"agent_scope_required",requiredScope:"journal:full_access"});
  });

  it("updates broker cash by the sale proceeds when an Agent records an execution",async()=>{
    const app=await agentTestApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker-us",name:"示例券商",cashValue:25,cashCurrency:"USD",positions:[{symbol:"EXAMPLE",name:"Example Corp",quantity:1,costPrice:35,price:40,currency:"USD",sector:"科技"}]}]}});
    const decision=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,company:"Example Corp",symbol:"EXAMPLE",action:"sell",targetWeight:0,planQuantity:1}});const decisionId=decision.json().id;await app.inject({method:"POST",url:`/api/decisions/${decisionId}/finalize`});
    const result=await app.inject({method:"POST",url:`/api/agent/v1/decisions/${decisionId}/executions`,headers:agentHeaders,payload:{idempotencyKey:"example-sale",confirmation:{execution:true},execution:{accountKey:"broker-us",side:"sell",executedAt:"2026-07-17T09:30:00+08:00",price:40,quantity:1,fees:0,note:"示例卖出"}}});
    expect(result.statusCode).toBe(201);expect(result.json()).toMatchObject({portfolio:{accounts:[{accountKey:"broker-us",cashValue:65,positions:[]}]}});
    const latest=(await app.inject({method:"GET",url:"/api/bootstrap"})).json().portfolio;expect(latest.accounts[0]).toMatchObject({account_key:"broker-us",cash_value:65,positions:[]});
  });

  it("persists exchange rates and refreshes them only after seven days",async()=>{
    let now=new Date("2026-07-16T00:00:00.000Z");let fetches=0;
    const app=await buildApp({databasePath:":memory:",marketFxNow:()=>now,marketFxFetcher:async()=>{fetches+=1;return {ratesPerUsd:{USD:1,CNY:7+fetches/10,HKD:7.8},asOf:now.toISOString(),source:"test-fx",cached:false};}});apps.push(app);
    const first=(await app.inject({method:"GET",url:"/api/market/fx"})).json();
    expect(first).toMatchObject({ratesPerUsd:{CNY:7.1},fetchedAt:"2026-07-16T00:00:00.000Z",cached:false,stale:false});expect(fetches).toBe(1);
    now=new Date("2026-07-22T23:59:59.000Z");const withinWeek=(await app.inject({method:"GET",url:"/api/market/fx"})).json();
    expect(withinWeek).toMatchObject({ratesPerUsd:{CNY:7.1},fetchedAt:"2026-07-16T00:00:00.000Z",cached:true,stale:false});expect(fetches).toBe(1);
    now=new Date("2026-07-23T00:00:01.000Z");const refreshed=(await app.inject({method:"GET",url:"/api/market/fx"})).json();
    expect(refreshed).toMatchObject({ratesPerUsd:{CNY:7.2},fetchedAt:"2026-07-23T00:00:01.000Z",cached:false,stale:false});expect(fetches).toBe(2);
  });

  it("stores portfolio snapshots in SQLite and returns them from bootstrap", async () => {
    const app = await testApp();
    const saved = await app.inject({
      method: "POST",
      url: "/api/portfolio/snapshots",
      payload: {
        cashValue: 100,
        currency: "CNY",
        source: "manual",
        positions: [{
          symbol: "EXAMPLE",
          name: "示例公司",
          quantity: 1,
          costPrice: 80,
          price: 100,
          marketValue: 0,
          currency: "CNY",
          sector: "测试",
        }],
      },
    });
    expect(saved.statusCode).toBe(201);
    expect(saved.json()).toMatchObject({ total_value: 200, cash_value: 100 });

    const bootstrap = await app.inject({ method: "GET", url: "/api/bootstrap" });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json().portfolio.positions[0]).toMatchObject({ symbol: "EXAMPLE", cost_price: 80, weight: 50 });
  });

  it("stores separate broker accounts and aggregates cash and positions by currency", async () => {
    const app = await testApp();
    const position = (symbol: string, name: string, currency: string, marketValue: number) => ({ symbol, name, quantity: 1, price: marketValue, marketValue, currency, sector: "" });
    const saved = await app.inject({ method: "POST", url: "/api/portfolio/snapshots", payload: {
      currency: "CNY", source: "manual", accounts: [
        { accountKey: "broker-cn-one", name: "示例券商一", cashValue: 1000, cashCurrency: "CNY", positions: [position("EXAMPLE.CN", "示例公司甲", "CNY", 2000)] },
        { accountKey: "broker-cn-two", name: "示例券商二", cashValue: 500, cashCurrency: "CNY", positions: [] },
        { accountKey: "broker-us", name: "示例券商三", cashValue: 100, cashCurrency: "USD", positions: [position("EXAMPLE", "Example Corp", "USD", 1000)] },
      ],
    }});
    expect(saved.statusCode).toBe(201);
    expect(saved.json().accounts).toHaveLength(3);
    expect(saved.json().totals_by_currency).toEqual({ CNY: 3500, USD: 1100 });
    expect(saved.json().positions).toEqual(expect.arrayContaining([expect.objectContaining({ account_name: "示例券商一" }), expect.objectContaining({ account_name: "示例券商三" })]));
  });

  it("returns the frozen full-portfolio snapshot with decision details",async()=>{
    const app=await testApp();
    const position=(quantity:number,price:number)=>({symbol:"AAPL",name:"Apple",quantity,costPrice:price-10,price,marketValue:quantity*price,currency:"USD",sector:"科技"});
    const original=await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"one",name:"券商一",cashValue:100,cashCurrency:"USD",positions:[position(2,200)]},{accountKey:"two",name:"券商二",cashValue:50,cashCurrency:"USD",positions:[position(3,200)]}]}});
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:completeDecision});
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"one",name:"券商一",cashValue:999,cashCurrency:"USD",positions:[]}]}});
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${created.json().id}`})).json();
    expect(detail.portfolioSnapshot).toMatchObject({id:original.json().id,totals_by_currency:{USD:1150}});
    expect(detail.portfolioSnapshot.accounts).toHaveLength(2);
    expect(detail.portfolioSnapshot.positions).toEqual(expect.arrayContaining([expect.objectContaining({account_name:"券商一",symbol:"AAPL",quantity:2}),expect.objectContaining({account_name:"券商二",symbol:"AAPL",quantity:3})]));
  });

  it("returns total market value history from every frozen portfolio snapshot",async()=>{
    const app=await testApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"mixed",name:"综合账户",cashValue:100,cashCurrency:"USD",positions:[{symbol:"600519.SH",name:"贵州茅台",quantity:2,price:1500,currency:"CNY"}]}]}});
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"mixed",name:"综合账户",cashValue:80,cashCurrency:"USD",positions:[{symbol:"600519.SH",name:"贵州茅台",quantity:2,price:1600,currency:"CNY"}]}]}});
    const response=await app.inject({method:"GET",url:"/api/portfolio/history"});
    expect(response.statusCode).toBe(200);expect(response.json().items).toHaveLength(2);
    expect(response.json().items).toEqual(expect.arrayContaining([expect.objectContaining({source:"manual",totalsByCurrency:{USD:100,CNY:3000}}),expect.objectContaining({source:"manual",totalsByCurrency:{USD:80,CNY:3200}})]));
  });

  it("rejects a quote returned from the wrong market", () => {
    expect(marketQuoteMatches("600519.SH", { symbol: "600519", exchange: "XSHG" })).toBe(true);
    expect(marketQuoteMatches("513180.SH", { symbol: "513180.SH", exchange: "XSHG" })).toBe(true);
    expect(marketQuoteMatches("0700.HK", { symbol: "000700", exchange: "XSHE" })).toBe(false);
    expect(marketQuoteMatches("0700.HK", { symbol: "0700.HK", market: "HK", exchange: "HKG" })).toBe(true);
    expect(marketQuoteMatches("AAPL", { symbol: "AAPL", market: "US", exchange: "NMS" })).toBe(true);
    expect(marketQuoteMatches("BRK.B", { symbol: "BRK-B", market: "US", exchange: "NYQ" })).toBe(true);
  });

  it("normalizes market search symbols", () => {
    expect(searchSymbolCandidate("600519")).toBe("600519.SH");
    expect(searchSymbolCandidate("000001")).toBe("000001.SZ");
    expect(searchSymbolCandidate("0700")).toBe("0700.HK");
    expect(searchSymbolCandidate("AAPL")).toBe("AAPL");
  });

  it("keeps live search prices ahead of saved and catalog prices", () => {
    const live={symbol:"600036.SH",price:37.76,priceMode:"realtime"};
    const saved={symbol:"600036.SH",price:37.65,priceMode:"saved"};
    const snapshot={symbol:"600036.SH",price:37.65,priceMode:"snapshot"};
    expect(mergeMarketSearchResults([live],[saved],[snapshot])).toEqual([live]);
  });

  it("applies executions to the selected broker with weighted cost and immutable snapshots", async () => {
    const app = await testApp();
    await app.inject({ method: "POST", url: "/api/portfolio/snapshots", payload: {
      currency: "CNY", source: "manual", accounts: [{ accountKey: "broker", name: "测试券商", cashValue: 10000, cashCurrency: "USD", positions: [{ symbol: "EXAMPLE", name: "示例公司", quantity: 100, costPrice: 20, price: 25, marketValue: 2500, currency: "USD", sector: "" }] }],
    }});
    const created = await app.inject({ method: "POST", url: "/api/decisions", payload: completeDecision });
    const decisionId = created.json().id;
    await app.inject({ method: "POST", url: `/api/decisions/${decisionId}/finalize` });

    const bought = await app.inject({ method: "POST", url: `/api/decisions/${decisionId}/executions`, payload: { accountKey: "broker", side: "buy", executedAt: "2026-07-15T09:30", price: 26, quantity: 50, fees: 10, note: "加仓" } });
    expect(bought.statusCode).toBe(201);
    let bootstrap = (await app.inject({ method: "GET", url: "/api/bootstrap" })).json();
    expect(bootstrap.portfolio).toMatchObject({ source: "execution" });
    expect(bootstrap.portfolio.accounts[0].cash_value).toBe(8690);
    expect(bootstrap.portfolio.positions[0]).toMatchObject({ quantity: 150, price: 26, market_value: 3900 });
    expect(bootstrap.portfolio.positions[0].cost_price).toBeCloseTo((100 * 20 + 50 * 26 + 10) / 150);

    const corrected = await app.inject({ method: "POST", url: `/api/decisions/${decisionId}/corrections`, payload: { recordType: "execution", recordId: bought.json().id, reason: "成交价录入错误", correctedData: { price: 30 } } });
    expect(corrected.statusCode).toBe(201);
    bootstrap = (await app.inject({ method: "GET", url: "/api/bootstrap" })).json();
    expect(bootstrap.portfolio).toMatchObject({ source: "execution_correction" });
    expect(bootstrap.portfolio.accounts[0].cash_value).toBe(8490);
    expect(bootstrap.portfolio.positions[0].cost_price).toBeCloseTo((100 * 20 + 50 * 30 + 10) / 150);

    const sold = await app.inject({ method: "POST", url: `/api/decisions/${decisionId}/executions`, payload: { accountKey: "broker", side: "sell", executedAt: "2026-07-16T09:30", price: 35, quantity: 30, fees: 5, note: "减仓" } });
    expect(sold.statusCode).toBe(201);
    bootstrap = (await app.inject({ method: "GET", url: "/api/bootstrap" })).json();
    expect(bootstrap.portfolio.positions[0]).toMatchObject({ quantity: 120, price: 35, market_value: 4200 });
    expect(bootstrap.portfolio.accounts[0].cash_value).toBe(9535);
    expect(bootstrap.portfolio.positions[0].cost_price).toBeCloseTo((100 * 20 + 50 * 30 + 10) / 150);

    const closed = await app.inject({ method: "POST", url: `/api/decisions/${decisionId}/executions`, payload: { accountKey: "broker", side: "sell", executedAt: "2026-07-17T09:30", price: 36, quantity: 120, fees: 5, note: "清仓" } });
    expect(closed.statusCode).toBe(201);
    bootstrap = (await app.inject({ method: "GET", url: "/api/bootstrap" })).json();
    expect(bootstrap.portfolio.positions).toHaveLength(0);
    expect(bootstrap.portfolio.accounts[0].cash_value).toBe(13850);
    const oversold = await app.inject({ method: "POST", url: `/api/decisions/${decisionId}/executions`, payload: { accountKey: "broker", side: "sell", executedAt: "2026-07-18T09:30", price: 36, quantity: 1, fees: 0, note: "错误超卖" } });
    expect(oversold.statusCode).toBe(409);
  });

  it("preserves a manual valuation price when a trade changes the holding",async()=>{
    const app=await testApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"broker",name:"Broker",cashValue:1000,cashCurrency:"USD",positions:[{symbol:"EXAMPLE",name:"Example Corp",quantity:2,costPrice:10,price:50,quoteMode:"manual",currency:"USD"}]}]}});
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,company:"Example Corp",symbol:"EXAMPLE"}});
    await app.inject({method:"POST",url:`/api/decisions/${created.json().id}/finalize`});
    const execution=await app.inject({method:"POST",url:`/api/decisions/${created.json().id}/executions`,payload:{accountKey:"broker",side:"buy",executedAt:"2026-08-05T10:00",price:20,quantity:1,fees:0,note:"add"}});
    expect(execution.statusCode).toBe(201);
    const position=(await app.inject({method:"GET",url:"/api/bootstrap"})).json().portfolio.positions[0];
    expect(position).toMatchObject({symbol:"EXAMPLE",quantity:3,price:50,market_value:150,quote_mode:"manual"});
  });

  it("rejects executions that cannot safely update account cash",async()=>{
    const insufficient=await testApp();
    await insufficient.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"USD",source:"manual",accounts:[{accountKey:"usd",name:"美元账户",cashValue:10,cashCurrency:"USD",positions:[]}]}});
    const created=await insufficient.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,company:"Example Corp",symbol:"EXAMPLE"}});await insufficient.inject({method:"POST",url:`/api/decisions/${created.json().id}/finalize`});
    const buy=await insufficient.inject({method:"POST",url:`/api/decisions/${created.json().id}/executions`,payload:{accountKey:"usd",side:"buy",executedAt:"2026-07-17T09:30",price:20,quantity:1,fees:1,note:""}});
    expect(buy.statusCode).toBe(409);expect(buy.json().error).toContain("现金不足");

    const mismatch=await testApp();
    await mismatch.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"cny",name:"人民币账户",cashValue:1000,cashCurrency:"CNY",positions:[]}]}});
    const other=await mismatch.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,company:"Example Corp",symbol:"EXAMPLE"}});await mismatch.inject({method:"POST",url:`/api/decisions/${other.json().id}/finalize`});
    const trade=await mismatch.inject({method:"POST",url:`/api/decisions/${other.json().id}/executions`,payload:{accountKey:"cny",side:"buy",executedAt:"2026-07-17T09:30",price:20,quantity:1,fees:0,note:""}});
    expect(trade.statusCode).toBe(409);expect(trade.json().error).toContain("成交币种 USD 与账户现金币种 CNY 不一致");
  });

  it("allows revisions before the first execution and locks the decision afterward", async () => {
    const app = await testApp();
    await createPortfolio(app);
    const created = await app.inject({ method: "POST", url: "/api/decisions", payload: completeDecision });
    expect(created.statusCode).toBe(201);
    const { id } = created.json<{ id: string }>();

    const finalized = await app.inject({ method: "POST", url: `/api/decisions/${id}/finalize` });
    expect(finalized.statusCode).toBe(200);
    expect(finalized.json().contentHash).toMatch(/^[a-f0-9]{64}$/);

    const pendingExecution = await app.inject({ method: "GET", url: "/api/bootstrap" });
    expect(pendingExecution.json().actionQueue).toContainEqual(expect.objectContaining({ decisionId: id, type: "execution" }));

    const revisedInput={...completeDecision,answers:{...completeDecision.answers,thesis:"下单前重新审视后的投资逻辑。"}};
    const edit = await app.inject({ method: "PUT", url: `/api/decisions/${id}`, payload: revisedInput });
    expect(edit.statusCode).toBe(200);
    expect(edit.json().status).toBe("draft");
    expect((await app.inject({method:"GET",url:`/api/decisions/${id}`})).json()).toMatchObject({status:"draft",answers:{thesis:"下单前重新审视后的投资逻辑。"},content_hash:null,finalized_at:null});
    expect((await app.inject({method:"POST",url:`/api/decisions/${id}/finalize`})).statusCode).toBe(200);

    const execution = await app.inject({
      method: "POST",
      url: `/api/decisions/${id}/executions`,
      payload: { side: "buy", executedAt: "2026-07-14T09:30", price: 100, quantity: 1, fees: 0, note: "按计划执行" },
    });
    expect(execution.statusCode).toBe(201);

    const lockedEdit=await app.inject({method:"PUT",url:`/api/decisions/${id}`,payload:completeDecision});
    expect(lockedEdit.statusCode).toBe(409);
    expect(lockedEdit.json().error).toContain("永久锁定");

    const partialExecution = await app.inject({ method: "GET", url: "/api/bootstrap" });
    expect(partialExecution.json().actionQueue).toContainEqual(expect.objectContaining({ decisionId: id, type: "execution", progress: 1 }));

    await app.inject({ method: "POST", url: `/api/decisions/${id}/executions`, payload: { side: "buy", executedAt: "2026-07-15T09:30", price: 101, quantity: 99, fees: 0, note: "完成剩余计划" } });
    const executionClosed = await app.inject({ method: "GET", url: "/api/bootstrap" });
    expect(executionClosed.json().actionQueue).not.toContainEqual(expect.objectContaining({ decisionId: id, type: "execution" }));

    const review = await app.inject({
      method: "POST",
      url: `/api/decisions/${id}/reviews`,
      payload: { reviewType: "periodic", reviewedAt: "2026-10-14", thesisStatus: "unchanged", outcome: "经营符合预期", lessons: "继续观察", nextAction: "observe", nextReviewAt: "2027-01-14", judgmentScore: 4, executionScore: 4, resultScore: 3, luckScore: 2 },
    });
    expect(review.statusCode).toBe(201);

    const detail = await app.inject({ method: "GET", url: `/api/decisions/${id}` });
    expect(detail.json().executions).toHaveLength(2);
    expect(detail.json().reviews).toHaveLength(1);
    expect(detail.json().executionProgress).toMatchObject({ executedQuantity: 100, completionPercent: 100 });

    const exported = await app.inject({ method: "GET", url: `/api/decisions/${id}/export` });
    expect(exported.statusCode).toBe(200);
    expect(exported.headers["content-type"]).toContain("text/markdown");
    expect(exported.body).toContain("# 示例公司投资决策快照");
  });

  it("links decisions into an investment case and closes it only after user confirmation",async()=>{
    const app=await testApp();await createPortfolio(app);
    const buy=await app.inject({method:"POST",url:"/api/decisions",payload:completeDecision});const buyId=buy.json().id;
    expect((await app.inject({method:"POST",url:`/api/decisions/${buyId}/finalize`})).statusCode).toBe(200);
    expect((await app.inject({method:"POST",url:`/api/decisions/${buyId}/executions`,payload:{side:"buy",executedAt:"2026-07-14T09:30",price:100,quantity:100,fees:0,note:"首次建仓"}})).statusCode).toBe(201);
    const buyDetail=(await app.inject({method:"GET",url:`/api/decisions/${buyId}`})).json();expect(buyDetail).toMatchObject({relation_type:"initial",investmentCase:{status:"active"}});

    const sellInput={...completeDecision,caseId:buyDetail.case_id,relationType:"invalidated",action:"sell",targetWeight:0,answers:{...completeDecision.answers,whatChanged:"核心客户持续流失，原投资逻辑被证伪。"}};
    const sell=await app.inject({method:"POST",url:"/api/decisions",payload:sellInput});const sellId=sell.json().id;
    const sellDraft=(await app.inject({method:"GET",url:`/api/decisions/${sellId}`})).json();expect(sellDraft).toMatchObject({case_id:buyDetail.case_id,prior_decision_id:buyId,relation_type:"invalidated"});expect(sellDraft.caseDecisions).toHaveLength(2);
    expect((await app.inject({method:"POST",url:`/api/decisions/${sellId}/finalize`})).statusCode).toBe(200);
    expect((await app.inject({method:"POST",url:`/api/decisions/${sellId}/executions`,payload:{side:"sell",executedAt:"2027-01-14T09:30",price:90,quantity:100,fees:0,note:"完全退出"}})).statusCode).toBe(201);
    let bootstrap=(await app.inject({method:"GET",url:"/api/bootstrap"})).json();expect(bootstrap.investmentCases.find((item:{id:string})=>item.id===buyDetail.case_id).status).toBe("active");expect(bootstrap.actionQueue).not.toContainEqual(expect.objectContaining({decisionId:sellId,type:"exit_review"}));
    expect((await app.inject({method:"POST",url:`/api/investment-cases/${buyDetail.case_id}/close`,payload:{confirmed:true}})).statusCode).toBe(200);
    bootstrap=(await app.inject({method:"GET",url:"/api/bootstrap"})).json();expect(bootstrap.actionQueue).toContainEqual(expect.objectContaining({decisionId:sellId,type:"exit_review"}));
    const caseDetail=await app.inject({method:"GET",url:`/api/investment-cases/${buyDetail.case_id}`});expect(caseDetail.statusCode).toBe(200);expect(caseDetail.json()).toMatchObject({investmentCase:{id:buyDetail.case_id,status:"closed",latestDecisionId:sellId},decisions:[{id:buyId,relation_type:"initial",execution_count:1},{id:sellId,relation_type:"invalidated",execution_count:1}]});

    const nextBuy=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,decisionDate:"2027-06-01"}});const nextDetail=(await app.inject({method:"GET",url:`/api/decisions/${nextBuy.json().id}`})).json();expect(nextDetail.case_id).not.toBe(buyDetail.case_id);expect(nextDetail.relation_type).toBe("initial");
    bootstrap=(await app.inject({method:"GET",url:"/api/bootstrap"})).json();expect(bootstrap.investmentCases).toHaveLength(2);
  });

  it("merges active cases without rewriting records and supports case-level reviews",async()=>{
    const app=await testApp();await createPortfolio(app);
    const dram=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,company:"Roundhill Memory ETF",symbol:"DRAM",action:"sell",targetWeight:0}});const dramId=dram.json().id;await app.inject({method:"POST",url:`/api/decisions/${dramId}/finalize`});
    await new Promise(resolve=>setTimeout(resolve,2));
    const mu=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,company:"Micron Technology",symbol:"MU",action:"buy"}});const muId=mu.json().id;await app.inject({method:"POST",url:`/api/decisions/${muId}/finalize`});
    const dramCaseId=(await app.inject({method:"GET",url:`/api/decisions/${dramId}`})).json().case_id;const muCaseId=(await app.inject({method:"GET",url:`/api/decisions/${muId}`})).json().case_id;
    const reviewPayload={reviewType:"event",reviewedAt:"2026-07-22",thesisStatus:"unchanged",outcome:"换仓执行需要统一复盘",lessons:"按案例管理",nextAction:"observe",nextReviewAt:"2026-08-22",judgmentScore:4,executionScore:3,resultScore:3,luckScore:2,decisionId:muId};
    expect((await app.inject({method:"POST",url:`/api/investment-cases/${muCaseId}/reviews`,payload:reviewPayload})).statusCode).toBe(201);
    expect((await app.inject({method:"POST",url:`/api/investment-cases/${muCaseId}/reviews`,payload:{...reviewPayload,reviewType:"exit",nextReviewAt:null}})).statusCode).toBe(409);

    const merged=await app.inject({method:"POST",url:`/api/investment-cases/${dramCaseId}/merge`,payload:{sourceCaseIds:[muCaseId],title:"DRAM ETF → 美光换仓",caseType:"rotation",instrumentRoles:{DRAM:"source",MU:"destination"},confirmed:true}});
    expect(merged.statusCode).toBe(200);expect(merged.json()).toMatchObject({id:dramCaseId,mergedCaseIds:[muCaseId],decisionCount:2,instrumentCount:2});
    expect((await app.inject({method:"GET",url:`/api/investment-cases/${muCaseId}`})).statusCode).toBe(404);
    const detail=(await app.inject({method:"GET",url:`/api/investment-cases/${dramCaseId}`})).json();
    expect(detail.investmentCase).toMatchObject({title:"DRAM ETF → 美光换仓",caseType:"rotation",instruments:expect.arrayContaining([expect.objectContaining({symbol:"DRAM",role:"source"}),expect.objectContaining({symbol:"MU",role:"destination"})])});
    expect(detail.decisions.map((item:{id:string})=>item.id)).toEqual([dramId,muId]);expect(detail.reviews).toEqual([expect.objectContaining({decision_id:muId,review_type:"event"})]);
    expect((await app.inject({method:"PUT",url:`/api/investment-cases/${dramCaseId}`,payload:{title:"Roundhill Memory ETF"}})).statusCode).toBe(400);
    const renamed=await app.inject({method:"PUT",url:`/api/investment-cases/${dramCaseId}`,payload:{title:"存储周期工具切换"}});expect(renamed.statusCode).toBe(200);expect(renamed.json()).toMatchObject({id:dramCaseId,title:"存储周期工具切换"});
    expect((await app.inject({method:"GET",url:`/api/investment-cases/${dramCaseId}`})).json().investmentCase.title).toBe("存储周期工具切换");

    expect((await app.inject({method:"POST",url:`/api/investment-cases/${dramCaseId}/close`,payload:{confirmed:true}})).statusCode).toBe(200);
    expect((await app.inject({method:"GET",url:"/api/bootstrap"})).json().actionQueue).toContainEqual(expect.objectContaining({decisionId:muId,type:"exit_review"}));
    expect((await app.inject({method:"POST",url:`/api/investment-cases/${dramCaseId}/reviews`,payload:{...reviewPayload,decisionId:null,reviewType:"exit",nextAction:"exit",nextReviewAt:null}})).statusCode).toBe(201);
    expect((await app.inject({method:"GET",url:"/api/bootstrap"})).json().actionQueue).not.toContainEqual(expect.objectContaining({type:"exit_review",decisionId:muId}));
  });

  it("requires a snapshot before finalization", async () => {
    const app = await testApp();
    const created = await app.inject({ method: "POST", url: "/api/decisions", payload: completeDecision });
    const result = await app.inject({ method: "POST", url: `/api/decisions/${created.json().id}/finalize` });
    expect(result.statusCode).toBe(422);
    expect(result.json().missing).toContain("组合快照");
  });

  it("rejects append-only records on drafts", async () => {
    const app = await testApp();
    await createPortfolio(app);
    const created = await app.inject({ method: "POST", url: "/api/decisions", payload: completeDecision });
    const execution = await app.inject({ method: "POST", url: `/api/decisions/${created.json().id}/executions`, payload: { side: "buy", executedAt: "2026-07-14T09:30", price: 100, quantity: 1, fees: 0, note: "" } });
    expect(execution.statusCode).toBe(409);
  });

  it("allows an event review on a voided decision without making it executable again", async () => {
    const app = await testApp();
    await createPortfolio(app);
    const created = await app.inject({ method: "POST", url: "/api/decisions", payload: completeDecision });
    const id = created.json().id;
    expect((await app.inject({ method: "POST", url: `/api/decisions/${id}/finalize` })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/api/decisions/${id}/void`, payload: { reason: "计划条件失效，未执行" } })).statusCode).toBe(200);

    const review = await app.inject({
      method: "POST",
      url: `/api/decisions/${id}/reviews`,
      payload: { reviewType: "event", reviewedAt: "2026-07-22", thesisStatus: "unchanged", outcome: "未及时执行，随后价格下跌并产生浮亏", lessons: "复盘未执行的操作纪律", nextAction: "observe", nextReviewAt: "2026-08-22", judgmentScore: 3, executionScore: 1, resultScore: 2, luckScore: 2 },
    });
    expect(review.statusCode).toBe(201);
    expect((await app.inject({ method: "GET", url: `/api/decisions/${id}` })).json()).toMatchObject({ status: "voided", executions: [], reviews: [{ review_type: "event" }] });

    const execution = await app.inject({ method: "POST", url: `/api/decisions/${id}/executions`, payload: { side: "buy", executedAt: "2026-07-22T09:30", price: 100, quantity: 1, fees: 0, note: "" } });
    expect(execution.statusCode).toBe(409);
  });

  it("marks a formal decision as failed so it remains reviewable and can close its case",async()=>{
    const app=await testApp();await createPortfolio(app);
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:completeDecision});const id=created.json().id;
    await app.inject({method:"POST",url:`/api/decisions/${id}/finalize`});
    await app.inject({method:"POST",url:`/api/decisions/${id}/void`,payload:{reason:"误把执行失败当成作废"}});
    const failed=await app.inject({method:"POST",url:`/api/decisions/${id}/fail`,payload:{reason:"没有在计划窗口内果断执行，随后条件失效"}});
    expect(failed.statusCode).toBe(200);expect(failed.json()).toMatchObject({id,status:"failed"});
    const detail=(await app.inject({method:"GET",url:`/api/decisions/${id}`})).json();expect(detail).toMatchObject({status:"failed",failure_reason:"没有在计划窗口内果断执行，随后条件失效"});
    expect((await app.inject({method:"GET",url:"/api/bootstrap"})).json().actionQueue).not.toContainEqual(expect.objectContaining({decisionId:id,type:"execution"}));
    expect((await app.inject({method:"POST",url:`/api/investment-cases/${detail.case_id}/reviews`,payload:{reviewType:"event",reviewedAt:"2026-07-22",thesisStatus:"unchanged",outcome:"执行失败",lessons:"提高执行纪律",nextAction:"observe",nextReviewAt:"2026-08-22",judgmentScore:3,executionScore:1,resultScore:2,luckScore:2,decisionId:id}})).statusCode).toBe(201);
    expect((await app.inject({method:"POST",url:`/api/investment-cases/${detail.case_id}/close`,payload:{confirmed:true}})).statusCode).toBe(200);
  });

  it("creates the final review task only after the user confirms the case has ended", async () => {
    const app = await testApp();
    await app.inject({ method: "POST", url: "/api/portfolio/snapshots", payload: { cashValue: 10000, currency: "USD", source: "manual", positions: [{ symbol: "EXAMPLE", name: "示例公司", quantity: 10, costPrice: 80, price: 100, marketValue: 1000, currency: "USD", sector: "" }] } });
    const sell = { ...completeDecision, action: "sell", planQuantity: 10, targetWeight: 0 };
    const created = await app.inject({ method: "POST", url: "/api/decisions", payload: sell }); const id = created.json().id;
    expect((await app.inject({ method: "POST", url: `/api/decisions/${id}/finalize` })).statusCode).toBe(200);
    await app.inject({ method: "POST", url: `/api/decisions/${id}/executions`, payload: { side: "sell", executedAt: "2026-07-15T09:30", price: 100, quantity: 10, fees: 0, note: "清仓" } });
    expect((await app.inject({ method: "GET", url: "/api/bootstrap" })).json().actionQueue).not.toContainEqual(expect.objectContaining({ decisionId: id, type: "exit_review" }));
    const reviewPayload={ reviewType: "exit", reviewedAt: "2026-07-15", thesisStatus: "broken", outcome: "投资结束", lessons: "记录教训", nextAction: "exit", judgmentScore: 3, executionScore: 4, resultScore: 2, luckScore: 2 };
    expect((await app.inject({method:"POST",url:`/api/decisions/${id}/reviews`,payload:reviewPayload})).statusCode).toBe(409);
    const caseId=(await app.inject({method:"GET",url:`/api/decisions/${id}`})).json().case_id;
    expect((await app.inject({method:"POST",url:`/api/investment-cases/${caseId}/close`,payload:{confirmed:true}})).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/bootstrap" })).json().actionQueue).toContainEqual(expect.objectContaining({ decisionId: id, type: "exit_review" }));
    await app.inject({ method: "POST", url: `/api/decisions/${id}/reviews`, payload:reviewPayload });
    expect((await app.inject({ method: "GET", url: "/api/bootstrap" })).json().actionQueue).not.toContainEqual(expect.objectContaining({ decisionId: id }));
  });

  it("does not create a review task merely because nextReviewAt has passed",async()=>{
    const app=await testApp();await createPortfolio(app);
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,nextReviewAt:"2020-01-01"}});await app.inject({method:"POST",url:`/api/decisions/${created.json().id}/finalize`});
    const queue=(await app.inject({method:"GET",url:"/api/bootstrap"})).json().actionQueue;
    expect(queue).not.toContainEqual(expect.objectContaining({decisionId:created.json().id,type:"review"}));
  });

  it("keeps corrections and voids in the audit trail and full export", async () => {
    const app = await testApp(); await createPortfolio(app);
    const created = await app.inject({ method: "POST", url: "/api/decisions", payload: completeDecision }); const id = created.json().id;
    await app.inject({ method: "POST", url: `/api/decisions/${id}/finalize` });
    const execution = await app.inject({ method: "POST", url: `/api/decisions/${id}/executions`, payload: { side: "buy", executedAt: "2026-07-15T09:30", price: 110, quantity: 100, fees: 0, note: "原录入" } });
    const correction = await app.inject({ method: "POST", url: `/api/decisions/${id}/corrections`, payload: { recordType: "execution", recordId: execution.json().id, reason: "价格录入错误", correctedData: { price: 100 } } });
    expect(correction.statusCode).toBe(201);
    const detail = (await app.inject({ method: "GET", url: `/api/decisions/${id}` })).json();
    expect(detail.executions[0]).toMatchObject({ price: 100, corrected: true });
    expect(detail.executionProgress.averagePrice).toBe(100);
    expect((await app.inject({ method: "POST", url: `/api/decisions/${id}/void`, payload: { reason: "误建决策" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/decisions/${id}` })).json()).toMatchObject({ status: "voided", void_reason: "误建决策" });
    const exported = await app.inject({ method: "GET", url: "/api/export" });
    expect(exported.statusCode).toBe(200);
    expect(exported.json().corrections).toHaveLength(1);
  });

  it("triggers a close-price rule once, sends email, and keeps the delivery audit",async()=>{
    const deliveries:Array<{to:string;subject:string;text:string}>=[];const app=await notificationTestApp(deliveries);
    expect((await app.inject({method:"PUT",url:"/api/notification-settings",payload:{email:"owner@example.com",emailEnabled:true}})).statusCode).toBe(200);
    const created=await app.inject({method:"POST",url:"/api/notifications",payload:{company:"示例公司",symbol:"EXAMPLE",ruleType:"close_below",threshold:118,actionText:"卖出3股",schedule:"daily_close",startsOn:"2026-07-15",emailEnabled:true}});
    expect(created.statusCode).toBe(201);
    const checked=await app.inject({method:"POST",url:"/api/notifications/check"});
    expect(checked.json().results).toContainEqual(expect.objectContaining({id:created.json().id,status:"triggered",price:117}));
    expect(deliveries).toHaveLength(1);expect(deliveries[0]).toMatchObject({to:"owner@example.com"});expect(deliveries[0].text).toContain("卖出3股");
    await app.inject({method:"POST",url:"/api/notifications/check"});expect(deliveries).toHaveLength(1);
    const list=(await app.inject({method:"GET",url:"/api/notifications"})).json();
    expect(list.items[0]).toMatchObject({status:"triggered",triggeredPrice:117,deliveries:[expect.objectContaining({status:"sent",recipient:"owner@example.com"})]});
  });

  it("creates an active email rule when a finalized decision opts in and allows manual cancellation",async()=>{
    const app=await notificationTestApp();await createPortfolio(app);
    const created=await app.inject({method:"POST",url:"/api/decisions",payload:{...completeDecision,stopLossPlan:{enabled:true,threshold:88,actionText:"卖出计划仓位",startsOn:"2026-07-15",expiresOn:null,emailNotification:true}}});
    expect(created.statusCode).toBe(201);expect((await app.inject({method:"POST",url:`/api/decisions/${created.json().id}/finalize`})).statusCode).toBe(200);
    let list=(await app.inject({method:"GET",url:"/api/notifications"})).json();expect(list.items).toHaveLength(1);expect(list.items[0]).toMatchObject({decisionId:created.json().id,status:"active",threshold:88});
    const revised={...completeDecision,stopLossPlan:{enabled:true,threshold:80,actionText:"卖出计划仓位",startsOn:"2026-07-15",expiresOn:null,emailNotification:true}};
    expect((await app.inject({method:"PUT",url:`/api/decisions/${created.json().id}`,payload:revised})).statusCode).toBe(200);
    list=(await app.inject({method:"GET",url:"/api/notifications"})).json();expect(list.items[0].status).toBe("cancelled");
    expect((await app.inject({method:"POST",url:`/api/decisions/${created.json().id}/finalize`})).statusCode).toBe(200);
    list=(await app.inject({method:"GET",url:"/api/notifications"})).json();const active=list.items.find((item:{status:string})=>item.status==="active");expect(active).toMatchObject({threshold:80});
    expect((await app.inject({method:"POST",url:`/api/notifications/${active.id}/cancel`})).statusCode).toBe(200);
    list=(await app.inject({method:"GET",url:"/api/notifications"})).json();expect(list.items.find((item:{id:string})=>item.id===active.id).status).toBe("cancelled");
  });

  it("sends a scheduled reminder exactly once at its UTC instant and preserves its display time zone",async()=>{
    const deliveries:Array<{to:string;subject:string;text:string}>=[];
    const app=await buildApp({databasePath:":memory:",notificationDependencies:{now:()=>new Date("2026-07-17T00:00:00.000Z"),deliverEmail:async message=>{deliveries.push(message);}}});apps.push(app);
    await app.inject({method:"PUT",url:"/api/notification-settings",payload:{email:"owner@example.com",emailEnabled:true}});
    const created=await app.inject({method:"POST",url:"/api/notifications",payload:{ruleType:"scheduled_once",scheduledAt:"2026-07-17T08:00:01+08:00",timeZone:"Asia/Shanghai",title:"示例计划",actionText:"执行示例计划的第一步操作",emailEnabled:true}});
    expect(created.statusCode).toBe(201);
    let list=(await app.inject({method:"GET",url:"/api/notifications"})).json();
    expect(list.items[0]).toMatchObject({ruleType:"scheduled_once",scheduledAt:"2026-07-17T00:00:01.000Z",timeZone:"Asia/Shanghai",status:"active"});
    expect((await app.inject({method:"POST",url:"/api/notifications/check"})).json().results).toEqual([]);
    const dueApp=await buildApp({databasePath:":memory:",notificationDependencies:{now:()=>new Date("2026-07-17T00:00:01.000Z"),deliverEmail:async()=>{}}});apps.push(dueApp);
    await dueApp.inject({method:"PUT",url:"/api/notification-settings",payload:{email:"owner@example.com",emailEnabled:true}});
    const due=await dueApp.inject({method:"POST",url:"/api/notifications",payload:{ruleType:"scheduled_once",scheduledAt:"2026-07-17T08:00:02+08:00",timeZone:"Asia/Shanghai",title:"到点提醒",actionText:"执行第一步",emailEnabled:true}});
    expect(due.statusCode).toBe(201);
    const sharedNow={now:()=>new Date("2026-07-17T00:00:02.000Z")};
    // The first app verifies normalization; a separate concurrency case follows below.
    const concurrentDeliveries:Array<unknown>=[];
    const concurrentApp=await buildApp({databasePath:":memory:",notificationDependencies:{...sharedNow,deliverEmail:async message=>{concurrentDeliveries.push(message);}}});apps.push(concurrentApp);
    await concurrentApp.inject({method:"PUT",url:"/api/notification-settings",payload:{email:"owner@example.com",emailEnabled:true}});
    const concurrent=await concurrentApp.inject({method:"POST",url:"/api/notifications",payload:{ruleType:"scheduled_once",scheduledAt:"2026-07-17T00:00:03.000Z",timeZone:"UTC",title:"一次",actionText:"只发一次",emailEnabled:true}});
    expect(concurrent.statusCode).toBe(201);
    // Advance by rebuilding the injected clock value without changing the stored rule.
    let clock=new Date("2026-07-17T00:00:03.000Z");
    const exactlyOnce:Array<unknown>=[];
    const atomicApp=await buildApp({databasePath:":memory:",notificationDependencies:{now:()=>clock,deliverEmail:async message=>{exactlyOnce.push(message);}}});apps.push(atomicApp);
    await atomicApp.inject({method:"PUT",url:"/api/notification-settings",payload:{email:"owner@example.com",emailEnabled:true}});
    await atomicApp.inject({method:"POST",url:"/api/notifications",payload:{ruleType:"scheduled_once",scheduledAt:"2026-07-17T00:00:04.000Z",timeZone:"UTC",title:"一次",actionText:"只发一次",emailEnabled:true}});
    clock=new Date("2026-07-17T00:00:04.000Z");
    await Promise.all([atomicApp.inject({method:"POST",url:"/api/notifications/check"}),atomicApp.inject({method:"POST",url:"/api/notifications/check"})]);
    await atomicApp.inject({method:"POST",url:"/api/notifications/check"});
    expect(exactlyOnce).toHaveLength(1);
    list=(await atomicApp.inject({method:"GET",url:"/api/notifications"})).json();
    expect(list.items[0]).toMatchObject({status:"triggered",deliveries:[expect.objectContaining({status:"sent"})]});
  });

  it("does not send a cancelled scheduled reminder and rejects a past time",async()=>{
    let now=new Date("2026-07-17T00:00:00.000Z");const deliveries:Array<unknown>=[];
    const app=await buildApp({databasePath:":memory:",notificationDependencies:{now:()=>now,deliverEmail:async message=>{deliveries.push(message);}}});apps.push(app);
    await app.inject({method:"PUT",url:"/api/notification-settings",payload:{email:"owner@example.com",emailEnabled:true}});
    expect((await app.inject({method:"POST",url:"/api/notifications",payload:{ruleType:"scheduled_once",scheduledAt:"2026-07-16T23:59:59Z",timeZone:"UTC",title:"过去",actionText:"不创建"}})).statusCode).toBe(409);
    const created=await app.inject({method:"POST",url:"/api/notifications",payload:{ruleType:"scheduled_once",scheduledAt:"2026-07-17T01:00:00Z",timeZone:"UTC",title:"取消",actionText:"不发送"}});
    expect((await app.inject({method:"POST",url:`/api/notifications/${created.json().id}/cancel`})).statusCode).toBe(200);
    now=new Date("2026-07-17T02:00:00Z");await app.inject({method:"POST",url:"/api/notifications/check"});expect(deliveries).toHaveLength(0);
  });

  it("catches up after a service restart and records a failed delivery without retrying",async()=>{
    const directory=mkdtempSync(join(tmpdir(),"investrace-reminder-"));const databasePath=join(directory,"journal.sqlite");
    try{
      const before=await buildApp({databasePath,notificationDependencies:{now:()=>new Date("2026-07-17T00:00:00Z")}});
      await before.inject({method:"PUT",url:"/api/notification-settings",payload:{email:"owner@example.com",emailEnabled:true}});
      await before.inject({method:"POST",url:"/api/notifications",payload:{ruleType:"scheduled_once",scheduledAt:"2026-07-17T00:01:00Z",timeZone:"UTC",title:"重启补发",actionText:"恢复后提醒"}});
      await before.close();
      let attempts=0;const after=await buildApp({databasePath,notificationDependencies:{now:()=>new Date("2026-07-17T00:03:00Z"),deliverEmail:async()=>{attempts+=1;throw new Error("SMTP 暂不可用");}}});apps.push(after);
      await after.inject({method:"POST",url:"/api/notifications/check"});await after.inject({method:"POST",url:"/api/notifications/check"});
      expect(attempts).toBe(1);
      expect((await after.inject({method:"GET",url:"/api/notifications"})).json().items[0]).toMatchObject({status:"triggered",deliveries:[expect.objectContaining({status:"failed",error:"SMTP 暂不可用"})]});
    }finally{rmSync(directory,{recursive:true,force:true});}
  });

  it("registers a PWA device and delivers a triggered reminder through email and Web Push",async()=>{
    const pushed:Array<{endpoint:string;title:string;url:string}>=[];
    let now=new Date("2026-07-17T00:01:00Z");
    const app=await buildApp({databasePath:":memory:",smtpEnvironment:{NODE_ENV:"test",WEB_PUSH_VAPID_PUBLIC_KEY:"public-key",WEB_PUSH_VAPID_PRIVATE_KEY:"private-key",WEB_PUSH_VAPID_SUBJECT:"mailto:test@example.com"},notificationDependencies:{now:()=>now,deliverEmail:async()=>{},deliverPush:async(subscription,message)=>{pushed.push({endpoint:subscription.endpoint,title:message.title,url:message.url});}}});apps.push(app);
    await app.inject({method:"PUT",url:"/api/notification-settings",payload:{email:"owner@example.com",emailEnabled:true}});
    const subscription={endpoint:"https://push.example.test/device-one",expirationTime:null,keys:{p256dh:"device-public-key",auth:"device-auth"}};
    const registered=await app.inject({method:"POST",url:"/api/web-push/subscriptions",payload:subscription});
    expect(registered.statusCode).toBe(201);expect(registered.json()).toMatchObject({subscribed:true});
    expect((await app.inject({method:"GET",url:"/api/web-push"})).json()).toMatchObject({configured:true,publicKey:"public-key",subscriptionCount:1});
    const reminder=await app.inject({method:"POST",url:"/api/notifications",payload:{ruleType:"scheduled_once",scheduledAt:"2026-07-17T00:01:30Z",timeZone:"UTC",title:"收盘前复查",actionText:"检查调仓计划",emailEnabled:true}});
    now=new Date("2026-07-17T00:02:00Z");
    await app.inject({method:"POST",url:"/api/notifications/check"});
    expect(pushed).toEqual([{endpoint:subscription.endpoint,title:"【定时提醒】收盘前复查",url:"/notifications"}]);
    const item=(await app.inject({method:"GET",url:"/api/notifications"})).json().items.find((entry:{id:string})=>entry.id===reminder.json().id);
    expect(item.deliveries).toEqual(expect.arrayContaining([expect.objectContaining({channel:"email",status:"sent"}),expect.objectContaining({channel:"web_push",status:"sent"})]));
    expect((await app.inject({method:"DELETE",url:"/api/web-push/subscriptions",payload:{endpoint:subscription.endpoint}})).json()).toEqual({subscribed:false});
    expect((await app.inject({method:"GET",url:"/api/web-push"})).json()).toMatchObject({subscriptionCount:0});
  });

  it("disables an expired Web Push subscription after a 410 response",async()=>{
    const expired=Object.assign(new Error("subscription gone"),{statusCode:410});
    let now=new Date("2026-07-17T00:01:00Z");
    const app=await buildApp({databasePath:":memory:",smtpEnvironment:{NODE_ENV:"test",WEB_PUSH_VAPID_PUBLIC_KEY:"public-key",WEB_PUSH_VAPID_PRIVATE_KEY:"private-key"},notificationDependencies:{now:()=>now,deliverPush:async()=>{throw expired;}}});apps.push(app);
    const subscription={endpoint:"https://push.example.test/expired",keys:{p256dh:"device-public-key",auth:"device-auth"}};
    await app.inject({method:"POST",url:"/api/web-push/subscriptions",payload:subscription});
    await app.inject({method:"POST",url:"/api/notifications",payload:{ruleType:"scheduled_once",scheduledAt:"2026-07-17T00:01:30Z",timeZone:"UTC",title:"过期订阅",actionText:"不应重试",emailEnabled:false}});
    now=new Date("2026-07-17T00:02:00Z");
    await app.inject({method:"POST",url:"/api/notifications/check"});
    expect((await app.inject({method:"GET",url:"/api/web-push"})).json()).toMatchObject({subscriptionCount:0});
  });

  it("treats a complete original reminder request as authority, reports linkage, and replays idempotently",async()=>{
    const app=await testApp();
    const started=await app.inject({method:"POST",url:"/api/agent/v1/pairing/start",payload:{clientId:"reminder-agent",label:"提醒 Agent"}});
    await app.inject({method:"POST",url:`/api/agent-access/pairings/${started.json().userCode}/approve`});
    const exchanged=await app.inject({method:"POST",url:"/api/agent/v1/pairing/token",payload:{deviceCode:started.json().deviceCode}});
    const headers={authorization:`Bearer ${exchanged.json().accessToken}`,"x-agent-client-id":"reminder-agent"};
    const decision=await app.inject({method:"POST",url:"/api/decisions",payload:completeDecision});
    const notification={ruleType:"scheduled_once",scheduledAt:"2099-07-17T00:00:00Z",timeZone:"Asia/Shanghai",title:"Agent 提醒",actionText:"执行第一步",decisionId:decision.json().id,emailEnabled:true};
    const denied=await app.inject({method:"POST",url:"/api/agent/v1/notifications",headers,payload:{idempotencyKey:"agent-reminder-denied",confirmation:{notification:false},notification}});
    expect(denied.statusCode).toBe(400);expect(denied.json().issues).toEqual(expect.arrayContaining([expect.objectContaining({path:["confirmation","notification"]})]));
    const missingTime=await app.inject({method:"POST",url:"/api/agent/v1/notifications",headers,payload:{idempotencyKey:"agent-reminder-missing-time",confirmation:{notification:true},notification:{...notification,scheduledAt:undefined}}});
    expect(missingTime.statusCode).toBe(400);expect(missingTime.json().issues).toEqual(expect.arrayContaining([expect.objectContaining({path:["notification","scheduledAt"]})]));
    const payload={idempotencyKey:"agent-reminder-create",confirmation:{notification:true},notification};
    const created=await app.inject({method:"POST",url:"/api/agent/v1/notifications",headers,payload});expect(created.statusCode).toBe(201);expect(created.json()).toMatchObject({decisionId:decision.json().id,created:true,status:"active",scheduledAt:"2099-07-17T00:00:00.000Z",timeZone:"Asia/Shanghai",ruleType:"scheduled_once",replayed:false});
    const replayed=await app.inject({method:"POST",url:"/api/agent/v1/notifications",headers,payload});expect(replayed.statusCode).toBe(200);expect(replayed.json()).toMatchObject({id:created.json().id,replayed:true});
    expect((await app.inject({method:"GET",url:"/api/notifications"})).json().items).toHaveLength(1);
  });

  it("migrates brokerage accounts to stable asset identities and preserves snapshot links",async()=>{
    const app=await testApp();
    const saved=await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[
      {accountKey:"broker-a",name:"券商 A",cashValue:1000,cashCurrency:"CNY",positions:[{symbol:"600000.SH",name:"浦发银行",quantity:10,price:10,currency:"CNY"}]},
      {accountKey:"broker-b",name:"券商 B",cashValue:200,cashCurrency:"CNY",positions:[]},
    ]}});
    expect(saved.statusCode).toBe(201);
    const accounts=(await app.inject({method:"GET",url:"/api/asset-accounts"})).json().items;
    expect(accounts).toEqual(expect.arrayContaining([
      expect.objectContaining({accountKey:"broker-a",accountType:"brokerage",valuationMode:"market_mixed"}),
      expect.objectContaining({accountKey:"broker-b",accountType:"brokerage",valuationMode:"market_mixed"}),
    ]));
    const exported=(await app.inject({method:"GET",url:"/api/export"})).json();
    expect(exported.version).toBe(11);
    expect(exported.assetAccounts).toHaveLength(2);
    expect(exported.snapshotAccounts.every((item:{assetAccountId:string|null})=>Boolean(item.assetAccountId))).toBe(true);
  });

  it("manages manual accounts with append-only valuations, freshness and total-asset history",async()=>{
    const app=await testApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"broker",name:"券商",cashValue:1000,cashCurrency:"CNY",positions:[]}]}});
    const created=await app.inject({method:"POST",url:"/api/asset-accounts",payload:{accountType:"bank",institution:"招商银行",name:"工资卡",baseCurrency:"CNY",staleAfterDays:30}});
    expect(created.statusCode).toBe(201);
    const accountId=created.json().id;
    const asset=await app.inject({method:"POST",url:`/api/asset-accounts/${accountId}/manual-assets`,payload:{name:"活期余额",assetType:"cash_balance",currency:"CNY",initialValue:5000,asOf:"2026-01-01T00:00:00.000Z"}});
    expect(asset.statusCode).toBe(201);
    let overview=(await app.inject({method:"GET",url:"/api/assets/overview?currency=CNY"})).json();
    expect(overview).toMatchObject({status:"partial",total:6000,totalsByCurrency:{CNY:6000}});
    expect(overview.issues).toContainEqual(expect.objectContaining({code:"manual_valuation_stale",assetId:asset.json().id}));
    const payload={value:5200,currency:"CNY",asOf:new Date().toISOString(),note:"月末更新",idempotencyKey:"manual-value-2026-07"};
    const updated=await app.inject({method:"POST",url:`/api/manual-assets/${asset.json().id}/valuations`,payload});
    const replayed=await app.inject({method:"POST",url:`/api/manual-assets/${asset.json().id}/valuations`,payload});
    expect(updated.statusCode).toBe(201);
    expect(replayed.json()).toMatchObject({id:updated.json().id,replayed:true});
    overview=(await app.inject({method:"GET",url:"/api/assets/overview?currency=CNY"})).json();
    expect(overview).toMatchObject({status:"complete",total:6200});
    const history=(await app.inject({method:"GET",url:"/api/assets/history"})).json().items;
    expect(history.length).toBeGreaterThanOrEqual(2);
    expect(history.at(-1)).toMatchObject({total:6200,source:"manual_valuation"});
  });

  it("creates brokerage accounts in the portfolio and updates one account with optimistic concurrency",async()=>{
    const app=await testApp();
    await app.inject({method:"POST",url:"/api/portfolio/snapshots",payload:{currency:"CNY",source:"manual",accounts:[{accountKey:"existing",name:"已有券商",cashValue:100,cashCurrency:"CNY",positions:[]}]}});
    const created=await app.inject({method:"POST",url:"/api/asset-accounts",payload:{accountType:"brokerage",institution:"新券商",name:"新券商",baseCurrency:"CNY",accountKey:"new-broker"}});
    expect(created.statusCode).toBe(201);
    let portfolio=(await app.inject({method:"GET",url:"/api/bootstrap"})).json().portfolio;
    expect(portfolio.accounts).toEqual(expect.arrayContaining([expect.objectContaining({account_key:"existing",cash_value:100}),expect.objectContaining({account_key:"new-broker",cash_value:0})]));
    const updated=await app.inject({method:"PUT",url:`/api/portfolio/accounts/${created.json().id}`,payload:{expectedPortfolioVersion:portfolio.id,name:"新券商",cashValue:300,cashCurrency:"CNY",positions:[{symbol:"510300.SH",name:"沪深300ETF",quantity:10,price:4,quoteMode:"manual",currency:"CNY"}]}});
    expect(updated.statusCode).toBe(200);
    portfolio=updated.json();
    expect(portfolio.accounts.find((item:{account_key:string})=>item.account_key==="new-broker")).toMatchObject({cash_value:300,positions:[{symbol:"510300.SH",market_value:40,quote_mode:"manual"}]});
    expect(portfolio.accounts.find((item:{account_key:string})=>item.account_key==="existing")).toMatchObject({cash_value:100});
    const conflict=await app.inject({method:"PUT",url:`/api/portfolio/accounts/${created.json().id}`,payload:{expectedPortfolioVersion:"stale-version",name:"新券商",cashValue:0,cashCurrency:"CNY",positions:[]}});
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({code:"portfolio_version_conflict",latestPortfolioVersion:portfolio.id});
  });

  it("exposes total assets to Agents and requires confirmation for idempotent manual valuation writes",async()=>{
    const app=await agentTestApp();
    const account=(await app.inject({method:"POST",url:"/api/asset-accounts",payload:{accountType:"digital_wallet",institution:"支付宝",name:"余额宝",baseCurrency:"CNY"}})).json();
    const asset=(await app.inject({method:"POST",url:`/api/asset-accounts/${account.id}/manual-assets`,payload:{name:"余额",assetType:"cash_balance",currency:"CNY",initialValue:800,asOf:new Date().toISOString()}})).json();
    const context=await app.inject({method:"GET",url:"/api/agent/v1/assets/context?currency=CNY",headers:agentHeaders});
    expect(context.statusCode).toBe(200);
    expect(context.json()).toMatchObject({apiVersion:"v1",totalAssets:{status:"complete",total:800}});
    const denied=await app.inject({method:"POST",url:`/api/agent/v1/manual-assets/${asset.id}/valuations`,headers:agentHeaders,payload:{value:900,currency:"CNY",asOf:new Date().toISOString(),idempotencyKey:"agent-asset-value-1",confirmation:{record:false}}});
    expect(denied.statusCode).toBe(400);
    const payload={value:900,currency:"CNY",asOf:new Date().toISOString(),idempotencyKey:"agent-asset-value-1",confirmation:{record:true}};
    const written=await app.inject({method:"POST",url:`/api/agent/v1/manual-assets/${asset.id}/valuations`,headers:agentHeaders,payload});
    const replayed=await app.inject({method:"POST",url:`/api/agent/v1/manual-assets/${asset.id}/valuations`,headers:agentHeaders,payload});
    expect(written.statusCode).toBe(201);
    expect(replayed.json()).toMatchObject({id:written.json().id,replayed:true});
    expect((await app.inject({method:"GET",url:"/api/agent/v1/assets/context?currency=CNY",headers:agentHeaders})).json().totalAssets.total).toBe(900);
  });

  it("previews and commits a local CSV asset import only after confirmation",async()=>{
    const app=await testApp();
    const account=(await app.inject({method:"POST",url:"/api/asset-accounts",payload:{accountType:"bank",institution:"银行",name:"存款账户",baseCurrency:"CNY"}})).json();
    const preview=await app.inject({method:"POST",url:"/api/assets/import/preview",payload:{accountId:account.id,text:"名称,金额,币种,日期,类型,备注\n活期,1200,CNY,2026-07-28,cash_balance,本机导入\n坏数据,abc,CNY,2026-07-28,cash_balance,"}});
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({localOnly:true,items:[{name:"活期",value:1200,currency:"CNY",assetType:"cash_balance"}]});
    expect(preview.json().warnings).toHaveLength(1);
    const denied=await app.inject({method:"POST",url:"/api/assets/import/commit",payload:{accountId:account.id,items:preview.json().items,idempotencyKey:"bank-import-20260728",confirmation:{import:false}}});
    expect(denied.statusCode).toBe(400);
    const payload={accountId:account.id,items:preview.json().items,idempotencyKey:"bank-import-20260728",confirmation:{import:true}};
    const committed=await app.inject({method:"POST",url:"/api/assets/import/commit",payload});
    const replayed=await app.inject({method:"POST",url:"/api/assets/import/commit",payload});
    expect(committed.statusCode).toBe(201);
    expect(committed.json()).toMatchObject({createdCount:1,replayed:false});
    expect(replayed.statusCode).toBe(200);
    expect(replayed.json()).toMatchObject({createdCount:0,replayed:true,itemIds:committed.json().itemIds});
    expect((await app.inject({method:"GET",url:"/api/assets/overview?currency=CNY"})).json().total).toBe(1200);
  });

  it("converts total assets with auditable FX and reports missing FX without adding currencies directly",async()=>{
    const fx={ratesPerUsd:{USD:1,CNY:7,HKD:7.8},asOf:"2026-07-28T00:00:00.000Z",source:"fixture-fx",cached:false};
    const app=await buildApp({databasePath:":memory:",marketFxFetcher:async()=>fx,marketFxNow:()=>new Date("2026-07-28T01:00:00.000Z")});apps.push(app);
    const account=(await app.inject({method:"POST",url:"/api/asset-accounts",payload:{accountType:"wealth_management",institution:"银行",name:"美元理财",baseCurrency:"USD"}})).json();
    await app.inject({method:"POST",url:`/api/asset-accounts/${account.id}/manual-assets`,payload:{name:"美元产品",assetType:"wealth_product",currency:"USD",initialValue:100,asOf:"2026-07-28T00:00:00.000Z"}});
    const converted=(await app.inject({method:"GET",url:"/api/assets/overview?currency=CNY"})).json();
    expect(converted).toMatchObject({status:"complete",total:700,fxFreshness:{ratesPerUsd:fx.ratesPerUsd,source:"fixture-fx",stale:false}});

    const unavailable=await buildApp({databasePath:":memory:",marketFxFetcher:async()=>{throw new Error("FX offline");}});apps.push(unavailable);
    const missingAccount=(await unavailable.inject({method:"POST",url:"/api/asset-accounts",payload:{accountType:"bank",institution:"银行",name:"美元账户",baseCurrency:"USD"}})).json();
    await unavailable.inject({method:"POST",url:`/api/asset-accounts/${missingAccount.id}/manual-assets`,payload:{name:"余额",assetType:"cash_balance",currency:"USD",initialValue:100,asOf:new Date().toISOString()}});
    const missing=(await unavailable.inject({method:"GET",url:"/api/assets/overview?currency=CNY"})).json();
    expect(missing).toMatchObject({status:"unavailable",total:null,fxFreshness:null});
    expect(missing.issues).toContainEqual(expect.objectContaining({code:"fx_unavailable",accountId:missingAccount.id}));
  });

  it("archives manual accounts from current totals without rewriting prior total-asset snapshots",async()=>{
    const app=await testApp();
    const account=(await app.inject({method:"POST",url:"/api/asset-accounts",payload:{accountType:"digital_wallet",institution:"微信",name:"零钱",baseCurrency:"CNY"}})).json();
    await app.inject({method:"POST",url:`/api/asset-accounts/${account.id}/manual-assets`,payload:{name:"零钱余额",assetType:"cash_balance",currency:"CNY",initialValue:300,asOf:new Date().toISOString()}});
    const before=(await app.inject({method:"GET",url:"/api/assets/history"})).json().items;
    expect(before.at(-1).total).toBe(300);
    expect((await app.inject({method:"POST",url:`/api/asset-accounts/${account.id}/archive`})).statusCode).toBe(200);
    expect((await app.inject({method:"GET",url:"/api/assets/overview?currency=CNY"})).json().accounts).toEqual([]);
    const after=(await app.inject({method:"GET",url:"/api/assets/history"})).json().items;
    expect(after.some((item:{total:number|null})=>item.total===300)).toBe(true);
    expect(after.at(-1)).toMatchObject({source:"asset_account_archive",total:null});
  });
});
