import { existsSync } from "node:fs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { and, countDistinct, desc, eq, getTableColumns, inArray, isNull } from "drizzle-orm";
import type { JSONWebKeySet, JWTVerifyGetKey } from "jose";
import * as schema from "../db/schema";
import {
  correctionInputSchema,
  agentCashDepositInputSchema,
  cashDepositInputSchema,
  dividendRecordInputSchema,
  dividendForecastInputSchema,
  dividendMarketRefreshInputSchema,
  exposureRefreshInputSchema,
  exposureOverrideInputSchema,
  exposureAssignmentSchema,
  agentDraftCleanupInputSchema,
  agentDraftArchiveInputSchema,
  agentExecutionInputSchema,
  agentExecutionAttributionInputSchema,
  agentExecutionCorrectionInputSchema,
  agentPostTradeExecutionInputSchema,
  agentScheduledNotificationInputSchema,
  agentDecisionCommitInputSchema,
  agentDecisionValidationInputSchema,
  agentPairingStartInputSchema,
  agentPairingTokenInputSchema,
  agentCaseReviewInputSchema,
  agentFailDecisionInputSchema,
  agentCloseInvestmentCaseInputSchema,
  agentMergeInvestmentCasesInputSchema,
  agentRenameInvestmentCaseInputSchema,
  agentDisciplineSaveInputSchema,
  agentDisciplineTransitionInputSchema,
  agentDisciplineEvidenceInputSchema,
  agentDisciplineAssessmentInputSchema,
  disciplineContentSchema,
  decisionInputSchema,
  executionInputSchema,
  notificationRuleInputSchema,
  notificationSettingsInputSchema,
  webPushSubscriptionInputSchema,
  smtpSettingsInputSchema,
  llmSettingsInputSchema,
  assetAccountCreateSchema,
  assetAccountUpdateSchema,
  manualAssetCreateSchema,
  manualAssetImportCommitSchema,
  manualAssetImportItemSchema,
  manualAssetImportPreviewSchema,
  manualAssetUpdateSchema,
  manualAssetValuationInputSchema,
  brokerageAccountUpdateSchema,
  portfolioInputSchema,
  reviewInputSchema,
  caseReviewInputSchema,
  mergeInvestmentCasesInputSchema,
  renameInvestmentCaseInputSchema,
  voidDecisionInputSchema,
  failDecisionInputSchema,
  type AgentDecisionCommitInput,
  type CashDepositInput,
  type DecisionInput,
  type DecisionLegInput,
  type ExecutionInput,
  type ExecutionLifecycleRole,
  type ExecutionPositionEffect,
  type ManualAssetImportItem,
  type PortfolioInput,
} from "../packages/contracts/src";
import {
  decisionFieldProfiles,
  decisionMarkdown,
  decisionReadiness,
  portfolioTotals,
  QUESTIONNAIRE_VERSION,
  sha256,
} from "../packages/domain/src";
import { latestSnapshot, LOCAL_OWNER, openDatabase, snapshotById, snapshotHistory, snapshotSummary, type AppDatabase } from "./db";
import { authenticateBearer, IdentityAuthError, localIdentity, validateAuthConfiguration, type RequestIdentity } from "./auth";
import { DatabaseManager, UserDatabaseCapacityError, UserDatabaseMigrationRequiredError, UserDatabaseUnavailableError, type ControlAgentAccessToken, type ControlPairingSession } from "./database-manager";
import { RequestContextStore } from "./request-context";
import { sendEmail } from "./email";
import { notificationRuntimeStatus, processNotificationRules, type NotificationDependencies } from "./notifications";
import { createMarketDataProvider, type MarketDataFx, type MarketDataProvider, type MarketDataQuote } from "./market-data";
import { recognizePortfolioImage } from "./portfolio-ocr";
import { saveSmtpSettings, smtpSettingsView } from "./smtp-config";
import { llmSettingsView, saveLlmSettings } from "./llm-config";
import { describeWebPushError, isExpiredPushSubscriptionError, sendWebPush, webPushRuntimeStatus } from "./web-push";
import { ensureLocalWebPushConfiguration } from "./web-push-config";
import {
  assetAccountsView,
  backfillBrokerageSnapshotLinks,
  ensureBrokerageAssetAccounts,
  insertTotalAssetSnapshot,
  totalAssetHistory,
  totalAssetsOverview,
  type AssetCurrency,
  type AssetFx,
} from "./assets";
import {
  assessDiscipline,
  disciplineContext,
  DisciplineError,
  getDisciplineDetail,
  linkDisciplineEvidence,
  listDisciplines,
  saveDiscipline,
  transitionDiscipline,
} from "./disciplines";

type BuildAppOptions = {
  databasePath?: string;
  logger?: boolean;
  serveStatic?: boolean;
  notificationWorker?: boolean;
  portfolioCloseWorker?: boolean;
  notificationDependencies?: NotificationDependencies;
  marketDataProvider?: MarketDataProvider;
  agentQuoteNow?: () => Date;
  agentQuoteMaxAgeMs?: number;
  marketFxFetcher?: () => Promise<MarketFxPayload>;
  marketFxNow?: () => Date;
  agentApiToken?: string;
  agentApiTokenScopes?: readonly string[];
  agentApiAllowRemote?: boolean;
  agentPairingUiOrigin?: string;
  smtpEnvPath?: string;
  smtpEnvironment?: NodeJS.ProcessEnv;
  authEnvironment?: NodeJS.ProcessEnv;
  authKeySet?: JWTVerifyGetKey | JSONWebKeySet;
  authNow?: number;
  databaseManager?: DatabaseManager;
  basePath?: string;
};

function isGatewayPublicRoute(url:string){
  const pathname=url.split("?",1)[0];
  return pathname==="/healthz";
}

function isAgentPairingRoute(url:string){
  const pathname=url.split("?",1)[0];
  return pathname==="/api/agent/v1/pairing/start"||pathname==="/api/agent/v1/pairing/token";
}

function normalizeBasePath(value:string|undefined){
  const normalized=String(value||"").trim().replace(/^\/+|\/+$/g,"");
  return normalized?`/${normalized}`:"";
}

function requiredWebScopes(method:string,url:string){
  const pathname=url.split("?",1)[0];
  if(pathname==="/api/export"||/^\/api\/decisions\/[^/]+\/export$/.test(pathname))return ["investrace:export"];
  if(pathname.startsWith("/api/smtp-settings")||pathname.startsWith("/api/llm-settings")||pathname==="/api/web-push/configure")return ["investrace:admin"];
  if(method==="GET"||method==="HEAD")return ["investrace:use"];
  return ["investrace:write"];
}

async function runForEachBusinessDatabase(
  mode:"local"|"gateway",
  manager:DatabaseManager|null,
  localDb:AppDatabase,
  localOwner:string,
  callback:(db:AppDatabase,owner:string)=>Promise<void>,
){
  if(mode==="local"){
    await callback(localDb,localOwner);
    return 1;
  }
  const configured=Number(process.env.INVESTRACE_BACKGROUND_DB_CONCURRENCY||2);
  const concurrency=Number.isSafeInteger(configured)&&configured>0?configured:2;
  return manager!.forEachActiveUser((lease,user)=>callback(lease.db,user.subjectId),{concurrency});
}

export async function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({ logger: options.logger ?? false, bodyLimit:16*1024*1024 });
  const authEnvironment=options.authEnvironment??process.env;
  const configuredAuth=validateAuthConfiguration(authEnvironment);
  const publicBasePath=normalizeBasePath(options.basePath??authEnvironment.INVESTRACE_BASE_PATH??process.env.INVESTRACE_BASE_PATH);
  const connection = openDatabase(configuredAuth.mode==="gateway"?":memory:":options.databasePath);
  const fallbackIdentity=localIdentity({...authEnvironment,AUTH_MODE:"local"});
  const requestContexts=new RequestContextStore({identity:fallbackIdentity,db:connection.db});
  const db = requestContexts.databaseProxy();
  const owner = requestContexts.dynamicOwner();
  const databaseManager=options.databaseManager??(configuredAuth.mode==="gateway"?new DatabaseManager():null);
  const ownsDatabaseManager=Boolean(databaseManager&&!options.databaseManager);
  const requestLeases=new WeakMap<object,{release:()=>void}>();
  const marketData = options.marketDataProvider ?? createMarketDataProvider();
  const agentQuoteNow=options.agentQuoteNow||(()=>new Date());
  const agentQuoteMaxAgeMs=options.agentQuoteMaxAgeMs??5*60_000;
  const agentApiToken = options.agentApiToken ?? process.env.AGENT_API_TOKEN ?? "";
  if(configuredAuth.mode==="gateway"&&agentApiToken)throw new Error("AGENT_API_TOKEN is not supported when AUTH_MODE=gateway; use Agent pairing instead");
  const agentApiAllowRemote = options.agentApiAllowRemote ?? process.env.AGENT_API_ALLOW_REMOTE === "true";
  const agentPairingUiOrigin = String(options.agentPairingUiOrigin ?? authEnvironment.INVESTRACE_PUBLIC_ORIGIN ?? process.env.INVESTRACE_PUBLIC_ORIGIN ?? process.env.AGENT_PAIRING_UI_ORIGIN ?? "http://127.0.0.1:4174").replace(/\/$/, "");
  const smtpEnvironment=options.smtpEnvironment??process.env;
  const smtpEnvPath=options.smtpEnvPath??resolve(process.cwd(),".env.local");
  const marketFxFetcher=options.marketFxFetcher||(()=>marketData.fx());
  const marketFxNow=options.marketFxNow||(()=>new Date());
  const executionFxResolver=()=>settlementMarketFx(db,marketFxFetcher,marketFxNow());
  const notificationDependencies={...options.notificationDependencies,publicBasePath,marketDataProvider:options.notificationDependencies?.marketDataProvider??marketData,deliverEmail:options.notificationDependencies?.deliverEmail??((message:Parameters<typeof sendEmail>[0])=>sendEmail(message,smtpEnvironment)),deliverPush:options.notificationDependencies?.deliverPush??((subscription:Parameters<typeof sendWebPush>[0],message:Parameters<typeof sendWebPush>[1])=>sendWebPush(subscription,message,smtpEnvironment))};
  const agentRequestScopes = new WeakMap<object,readonly string[]>();
  await backfillInvestmentCases(db,owner);

  app.addHook("onRequest",(request,reply,done)=>{
    if(configuredAuth.mode!=="gateway"||isGatewayPublicRoute(request.url)||isAgentPairingRoute(request.url)){
      requestContexts.run({identity:fallbackIdentity,db:connection.db},done);
      return;
    }
    if(request.url.startsWith("/api/agent/v1")){
      const authorization=String(request.headers.authorization||"");
      const token=authorization.startsWith("Bearer ")?authorization.slice(7):"";
      const storedToken=token?databaseManager!.findAgentAccessTokenByHash(sha256Sync(token)):null;
      if(!storedToken){reply.header("Cache-Control","no-store").code(401).send({error:"Agent 尚未获得访问授权，请先完成网页配对",code:"agent_pairing_required"});return;}
      try{
        const lease=databaseManager!.acquire(storedToken.subjectId);
        requestLeases.set(request,lease);
        const scopes=JSON.parse(storedToken.scopesJson) as string[];
        const identity:RequestIdentity={
          ownerId:storedToken.subjectId,subjectType:"agent",clientId:storedToken.clientId,sessionId:null,
          scopes,requestId:String(request.headers["x-agent-client-id"]||`agent-${storedToken.id}`),
          expiresAt:Number.MAX_SAFE_INTEGER,mode:"gateway",
        };
        agentRequestScopes.set(request,scopes);
        databaseManager!.touchAgentAccessToken(storedToken.id,new Date().toISOString());
        requestContexts.run({identity,db:lease.db},done);
      }catch(error){
        if(error instanceof UserDatabaseCapacityError){reply.header("Retry-After","1").code(503).send({error:"用户数据库连接暂时不可用",code:error.code});return;}
        if(error instanceof UserDatabaseMigrationRequiredError){reply.code(503).send({error:"用户数据库需要先完成离线升级",code:error.code});return;}
        if(error instanceof UserDatabaseUnavailableError){reply.code(error.status==="disabled"?403:503).send({error:error.status==="disabled"?"当前用户已被停用":"用户数据库暂时不可用",code:error.code});return;}
        done(error as Error);
      }
      return;
    }
    const requiredScopes=requiredWebScopes(request.method,request.url);
    authenticateBearer(request.headers.authorization,requiredScopes,{environment:authEnvironment,keySet:options.authKeySet,now:options.authNow,requiredSubjectType:"user"})
      .then(identity=>{
        const lease=databaseManager!.acquire(identity.ownerId);
        requestLeases.set(request,lease);
        requestContexts.run({identity,db:lease.db},done);
      })
      .catch(error=>{
        if(error instanceof IdentityAuthError){reply.header("Cache-Control","no-store").code(error.status).send({error:error.message,code:error.code});return;}
        if(error instanceof UserDatabaseCapacityError){reply.header("Retry-After","1").code(503).send({error:"用户数据库连接暂时不可用",code:error.code});return;}
        if(error instanceof UserDatabaseMigrationRequiredError){reply.code(503).send({error:"用户数据库需要先完成离线升级",code:error.code});return;}
        if(error instanceof UserDatabaseUnavailableError){reply.code(error.status==="disabled"?403:503).send({error:error.status==="disabled"?"当前用户已被停用":"用户数据库暂时不可用",code:error.code});return;}
        done(error as Error);
      });
  });

  app.addHook("onResponse",(request,_reply,done)=>{
    requestLeases.get(request)?.release();
    requestLeases.delete(request);
    done();
  });

  app.addHook("onSend",(request,reply,payload,done)=>{
    const requestId=request.headers["x-llmay-request-id"];
    if(typeof requestId==="string"&&requestId.length<=128&&/^[\x20-\x7e]+$/.test(requestId))reply.header("x-llmay-request-id",requestId);
    done(null,payload);
  });

  app.addHook("preHandler", async (request, reply) => {
    if (!request.url.startsWith("/api/agent/v1")) return;
    if (!agentApiAllowRemote && !isLoopbackAddress(request.ip)) return reply.code(403).send({ error: "Agent API 当前只允许本机访问", code: "agent_remote_access_disabled" });
    if (request.url.startsWith("/api/agent/v1/pairing/")) return;
    if(configuredAuth.mode==="gateway")return;
    const authorization = String(request.headers.authorization || "");
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    const staticTokenValid = Boolean(agentApiToken && secureTokenEqual(token, agentApiToken));
    const storedToken = token && !staticTokenValid ? await findAgentAccessToken(db, owner, token) : null;
    if (!staticTokenValid && !storedToken) return reply.code(401).send({ error: "Agent 尚未获得访问授权，请先完成网页配对", code: "agent_pairing_required" });
    if (storedToken) await db.update(schema.agentAccessTokens).set({ lastUsedAt: new Date().toISOString() }).where(eq(schema.agentAccessTokens.id, storedToken.id)).run();
    agentRequestScopes.set(request,staticTokenValid?(options.agentApiTokenScopes||["*"]):JSON.parse(storedToken?.scopesJson||"[]"));
  });

  app.addHook("onClose", async () => {connection.sqlite.close();if(ownsDatabaseManager)databaseManager?.close();});
  app.addContentTypeParser(/^image\//,{parseAs:"buffer"},(_request,body,done)=>done(null,body));

  let notificationTimer:ReturnType<typeof setInterval>|null=null;
  let portfolioCloseTimer:ReturnType<typeof setTimeout>|null=null;
  if(options.notificationWorker){
    const run=()=>runForEachBusinessDatabase(configuredAuth.mode,databaseManager,connection.db,String(owner),async(userDb,userOwner)=>{await processNotificationRules(userDb,userOwner,notificationDependencies);}).catch(error=>app.log.error(error,"notification worker failed"));
    notificationTimer=setInterval(run,2*60_000);notificationTimer.unref();setTimeout(run,2_000).unref();
  }
  if(options.portfolioCloseWorker){
    const schedule=()=>{portfolioCloseTimer=setTimeout(async()=>{try{await runForEachBusinessDatabase(configuredAuth.mode,databaseManager,connection.db,String(owner),async(userDb,userOwner)=>{await recordPortfolioDailyClose(userDb,userOwner,new Date());await recordCurrentTotalAssetsSnapshot(userDb,userOwner,marketFxNow,"daily_close");});}catch(error){app.log.error(error,"portfolio daily close failed");}schedule();},millisecondsUntilShanghaiMidnight(new Date()));portfolioCloseTimer.unref();};schedule();
  }
  app.addHook("onClose", async()=>{if(notificationTimer)clearInterval(notificationTimer);if(portfolioCloseTimer)clearTimeout(portfolioCloseTimer);});

  app.get("/api/health", async () => ({ status: "ok", database: "sqlite" }));
  app.get("/healthz",async()=>({status:"ok",service:"investrace",version:process.env.INVESTRACE_VERSION||process.env.npm_package_version||"development",authMode:configuredAuth.mode,databaseMode:configuredAuth.mode==="gateway"?"per-user-sqlite":"local-sqlite"}));

  app.get("/api/market/capabilities", async () => marketData.status());

  app.get<{ Querystring: { symbols?: string } }>("/api/market/quotes", async (request) => {
    const symbols = [...new Set(String(request.query.symbols || "").split(",").map(item => item.trim()).filter(Boolean))].slice(0, 100);
    const quotes = marketData.quotes?await marketData.quotes(symbols):await Promise.all(symbols.map(symbol=>marketData.quote(symbol)));
    const fetchedAt = new Date().toISOString();
    await updateCurrentPortfolioQuotes(db,owner,quotes,fetchedAt);
    return { quotes, fetchedAt };
  });

  app.get("/api/market/fx", async (_request, reply) => {
    try {
      return await cachedMarketFx(db,marketFxFetcher,marketFxNow());
    } catch (error) {
      return reply.code(503).send({ error:error instanceof Error?error.message:"汇率服务暂不可用" });
    }
  });

  app.get<{ Querystring: { q?: string } }>("/api/market/search", async (request) => {
    const query = String(request.query.q || "").trim();
    if (!query) return { items: [] };
    const portfolio = await currentPortfolio(db, owner);
    return { items: await searchMarketInstruments(query, portfolio?.positions || [],marketData) };
  });

  app.post<{Querystring:{filename?:string}}>("/api/portfolio/import-image",async(request,reply)=>{
    if(!Buffer.isBuffer(request.body))return reply.code(400).send({error:"请选择 PNG、JPEG、HEIC 或 AVIF 截图"});
    try{
      const recognized=await recognizePortfolioImage(request.body,request.query.filename||"screenshot.png");
      const portfolio=await currentPortfolio(db,owner);
      const positions=await Promise.all(recognized.holdings.map(async holding=>{
        const results=await searchMarketInstruments(holding.symbol||holding.name,portfolio?.positions||[],marketData);
        const canonical=canonicalSymbol(holding.symbol);const match=results.find(item=>canonicalSymbol(String(item.symbol))===canonical)||results[0];
        return {name:String(match?.name||holding.name||holding.symbol),symbol:String(match?.symbol||holding.symbol),quantity:holding.quantity,costPrice:holding.costPrice,price:Number(match?.price||0),currency:String(match?.currency||inferPositionCurrency(holding.symbol,"CNY")),marketValue:holding.marketValue,confidence:holding.confidence,rawText:holding.rawText};
      }));
      return {positions,warnings:recognized.warnings,rawText:recognized.rawText,localOnly:true};
    }catch(error){return reply.code(422).send({error:error instanceof Error?error.message:"无法识别这张截图"});}
  });

  app.get("/api/notification-settings",async()=>{
    const row=await db.select().from(schema.notificationSettings).where(eq(schema.notificationSettings.userId,owner)).limit(1).get();
    return {email:row?.email||"",emailEnabled:row?.emailEnabled||false,runtime:notificationRuntimeStatus(Boolean(options.notificationWorker),smtpEnvironment)};
  });

  app.put("/api/notification-settings",async(request,reply)=>{
    const parsed=notificationSettingsInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"邮箱设置不完整",issues:parsed.error.issues});
    const now=new Date().toISOString();
    await db.insert(schema.notificationSettings).values({userId:owner,email:parsed.data.email,emailEnabled:parsed.data.emailEnabled,createdAt:now,updatedAt:now})
      .onConflictDoUpdate({target:schema.notificationSettings.userId,set:{email:parsed.data.email,emailEnabled:parsed.data.emailEnabled,updatedAt:now}}).run();
    return {email:parsed.data.email,emailEnabled:parsed.data.emailEnabled,runtime:notificationRuntimeStatus(Boolean(options.notificationWorker),smtpEnvironment)};
  });

  const canWriteServiceConfiguration=(request:{ip:string;headers:Record<string,unknown>})=>configuredAuth.mode==="local"&&isLocalConfigurationRequest(request.ip,request.headers["x-forwarded-for"] as string|string[]|undefined,request.headers["x-real-ip"] as string|string[]|undefined);
  const gatewayConfigurationReadOnly=(reply:FastifyReply)=>reply.code(403).send({error:"Gateway 模式下服务级配置只能通过运行环境修改",code:"service_configuration_read_only"});

  app.get("/api/smtp-settings",async(request)=>({...smtpSettingsView(smtpEnvironment),writable:canWriteServiceConfiguration(request)}));

  app.put("/api/smtp-settings",async(request,reply)=>{
    if(configuredAuth.mode==="gateway")return gatewayConfigurationReadOnly(reply);
    if(!canWriteServiceConfiguration(request))return reply.code(403).send({error:"SMTP 凭据只能在运行投轨的本机上配置"});
    const parsed=smtpSettingsInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"SMTP 设置不完整",issues:parsed.error.issues});
    try{return {...await saveSmtpSettings(parsed.data,smtpEnvPath,smtpEnvironment),writable:true};}
    catch(error){request.log.error(error,"failed to save smtp settings");return reply.code(500).send({error:"无法写入本机 SMTP 配置文件"});}
  });

  app.get("/api/llm-settings",async(request)=>({...llmSettingsView(smtpEnvironment),writable:canWriteServiceConfiguration(request)}));

  app.put("/api/llm-settings",async(request,reply)=>{
    if(configuredAuth.mode==="gateway")return gatewayConfigurationReadOnly(reply);
    if(!canWriteServiceConfiguration(request))return reply.code(403).send({error:"LLM 设置只能在本机修改"});
    const parsed=llmSettingsInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"LLM 设置不完整",issues:parsed.error.issues});
    try{return {...await saveLlmSettings(parsed.data,smtpEnvPath,smtpEnvironment),writable:true};}
    catch(error){request.log.error(error,"failed to save LLM settings");return reply.code(500).send({error:"无法写入本机 LLM 配置文件"});}
  });

  app.post("/api/llm-settings/test",async(request,reply)=>{
    if(configuredAuth.mode==="gateway")return gatewayConfigurationReadOnly(reply);
    if(!canWriteServiceConfiguration(request))return reply.code(403).send({error:"LLM 连接只能在本机测试"});
    const settings=llmSettingsView(smtpEnvironment);
    if(!settings.configured)return reply.code(409).send({error:"请先保存 LLM Base URL 和模型"});
    try{
      const response=await fetch(`${settings.baseUrl}/chat/completions`,{method:"POST",headers:{"content-type":"application/json",...(smtpEnvironment.EXPOSURE_LLM_API_KEY?{authorization:`Bearer ${smtpEnvironment.EXPOSURE_LLM_API_KEY}`}:{})},body:JSON.stringify({model:settings.model,messages:[{role:"user",content:'仅回复 JSON：{\"ok\":true}'}],temperature:0,max_tokens:20}),signal:AbortSignal.timeout(settings.timeoutMs)});
      if(!response.ok)return reply.code(409).send({error:`LLM Provider 返回 ${response.status}`});
      const payload=await response.json() as any;
      if(!payload.choices?.[0]?.message?.content)return reply.code(409).send({error:"LLM Provider 响应格式不兼容"});
      return {connected:true,provider:settings.provider,model:settings.model};
    }catch(error){return reply.code(409).send({error:`LLM 连接失败：${error instanceof Error?error.message:"未知错误"}`});}
  });

  app.post("/api/notification-settings/test",async(_request,reply)=>{
    const settings=await db.select().from(schema.notificationSettings).where(eq(schema.notificationSettings.userId,owner)).limit(1).get();
    if(!settings?.email||!settings.emailEnabled)return reply.code(409).send({error:"请先保存并启用接收邮箱"});
    try{await sendEmail({to:settings.email,subject:"投轨邮件通知测试",text:"这是一封测试邮件。收到它说明投轨的邮件通知配置可以正常工作。"},smtpEnvironment);}
    catch(error){return reply.code(503).send({error:error instanceof Error?error.message:"测试邮件发送失败"});}
    return {sent:true,recipient:settings.email};
  });

  app.get("/api/web-push",async()=>{
    const runtime=webPushRuntimeStatus(smtpEnvironment);
    const subscriptions=await db.select().from(schema.webPushSubscriptions).where(and(eq(schema.webPushSubscriptions.userId,owner),isNull(schema.webPushSubscriptions.disabledAt))).all();
    return {configured:runtime.configured,publicKey:runtime.publicKey,subscriptionCount:subscriptions.length};
  });

  app.post("/api/web-push/configure",async(request,reply)=>{
    if(configuredAuth.mode==="gateway")return gatewayConfigurationReadOnly(reply);
    if(!canWriteServiceConfiguration(request))return reply.code(403).send({error:"VAPID 密钥只能在运行投轨的本机上生成"});
    const runtime=await ensureLocalWebPushConfiguration(smtpEnvPath,smtpEnvironment);
    return {configured:runtime.configured,publicKey:runtime.publicKey};
  });

  app.post("/api/web-push/subscriptions",async(request,reply)=>{
    const parsed=webPushSubscriptionInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Push 订阅不完整",issues:parsed.error.issues});
    if(!webPushRuntimeStatus(smtpEnvironment).configured)return reply.code(503).send({error:"服务端尚未配置 Web Push VAPID 密钥"});
    const now=new Date().toISOString();const subscription=parsed.data;
    const existing=await db.select().from(schema.webPushSubscriptions).where(eq(schema.webPushSubscriptions.endpoint,subscription.endpoint)).limit(1).get();
    const id=existing?.id||crypto.randomUUID();
    await db.insert(schema.webPushSubscriptions).values({id,userId:owner,endpoint:subscription.endpoint,p256dh:subscription.keys.p256dh,auth:subscription.keys.auth,expirationTime:subscription.expirationTime??null,userAgent:String(request.headers["user-agent"]||""),createdAt:existing?.createdAt||now,updatedAt:now,lastSuccessAt:existing?.lastSuccessAt||null,disabledAt:null})
      .onConflictDoUpdate({target:schema.webPushSubscriptions.endpoint,set:{p256dh:subscription.keys.p256dh,auth:subscription.keys.auth,expirationTime:subscription.expirationTime??null,userAgent:String(request.headers["user-agent"]||""),updatedAt:now,disabledAt:null}}).run();
    return reply.code(existing?200:201).send({id,subscribed:true});
  });

  app.delete("/api/web-push/subscriptions",async(request,reply)=>{
    const endpoint=String((request.body as {endpoint?:string}|undefined)?.endpoint||"");
    if(!endpoint)return reply.code(400).send({error:"缺少 Push endpoint"});
    const now=new Date().toISOString();
    await db.update(schema.webPushSubscriptions).set({disabledAt:now,updatedAt:now}).where(and(eq(schema.webPushSubscriptions.userId,owner),eq(schema.webPushSubscriptions.endpoint,endpoint))).run();
    return {subscribed:false};
  });

  app.post("/api/web-push/test",async(_request,reply)=>{
    const subscriptions=await db.select().from(schema.webPushSubscriptions).where(and(eq(schema.webPushSubscriptions.userId,owner),isNull(schema.webPushSubscriptions.disabledAt))).all();
    if(!subscriptions.length)return reply.code(409).send({error:"请先在当前设备开启 Web Push"});
    let sent=0;let failed=0;const errors:string[]=[];
    for(const subscription of subscriptions){
      try{
        await (notificationDependencies.deliverPush||sendWebPush)({endpoint:subscription.endpoint,expirationTime:subscription.expirationTime,keys:{p256dh:subscription.p256dh,auth:subscription.auth}},{title:"投轨 Push 通知测试",body:"收到这条通知说明当前设备已经可以接收实时提醒。",url:`${publicBasePath}/notifications`,tag:"investrace-push-test"});sent+=1;
      }catch(error){failed+=1;errors.push(describeWebPushError(error));if(isExpiredPushSubscriptionError(error)){const now=new Date().toISOString();await db.update(schema.webPushSubscriptions).set({disabledAt:now,updatedAt:now}).where(eq(schema.webPushSubscriptions.id,subscription.id)).run();}}
    }
    if(!sent)return reply.code(503).send({error:errors[0]||"Web Push 测试发送失败"});
    return {sent,failed};
  });

  app.get("/api/notifications",async()=>{
    const rules=await db.select().from(schema.notificationRules).where(eq(schema.notificationRules.userId,owner)).orderBy(desc(schema.notificationRules.createdAt)).all();
    const ruleIds=rules.map(item=>item.id);const deliveries=ruleIds.length?await db.select().from(schema.notificationDeliveries).where(inArray(schema.notificationDeliveries.ruleId,ruleIds)).orderBy(desc(schema.notificationDeliveries.attemptedAt)).all():[];
    return {items:rules.map(rule=>serializeNotificationRule(rule,deliveries.filter(item=>item.ruleId===rule.id))),runtime:notificationRuntimeStatus(Boolean(options.notificationWorker),smtpEnvironment)};
  });

  app.post("/api/notifications",async(request,reply)=>{
    const parsed=notificationRuleInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"通知规则不完整",issues:parsed.error.issues});
    if(parsed.data.decisionId&&!await findDecision(db,parsed.data.decisionId,owner))return reply.code(404).send({error:"关联决策不存在"});
    const now=options.notificationDependencies?.now?.()||new Date();
    if(parsed.data.ruleType==="scheduled_once"&&new Date(parsed.data.scheduledAt).getTime()<=now.getTime())return reply.code(409).send({error:"提醒时间已经过去，请重新选择未来时间",code:"scheduled_time_in_past"});
    const id=crypto.randomUUID();
    await insertNotificationRule(db,owner,id,parsed.data,now.toISOString());
    return reply.code(201).send({id,status:"active"});
  });

  app.post<{Params:{id:string}}>("/api/notifications/:id/cancel",async(request,reply)=>{
    const rule=await db.select().from(schema.notificationRules).where(and(eq(schema.notificationRules.id,request.params.id),eq(schema.notificationRules.userId,owner))).limit(1).get();
    if(!rule)return reply.code(404).send({error:"通知不存在"});
    if(rule.status!=="active")return reply.code(409).send({error:"只有等待中的通知可以取消"});
    const now=new Date().toISOString();await db.update(schema.notificationRules).set({status:"cancelled",cancelledAt:now,updatedAt:now}).where(eq(schema.notificationRules.id,rule.id)).run();
    return {id:rule.id,status:"cancelled"};
  });

  app.post("/api/notifications/check",async()=>({results:await processNotificationRules(db,owner,notificationDependencies)}));

  app.get("/api/bootstrap", async () => {
    const [portfolio,rows,caseRows,cashLedger] = await Promise.all([
      currentPortfolio(db, owner),
      db.select({
        ...getTableColumns(schema.decisions),
        executionCount: countDistinct(schema.executions.id),
        reviewCount: countDistinct(schema.reviews.id),
      }).from(schema.decisions)
        .leftJoin(schema.executions, eq(schema.executions.decisionId, schema.decisions.id))
        .leftJoin(schema.reviews, eq(schema.reviews.decisionId, schema.decisions.id))
        .where(eq(schema.decisions.userId, owner))
        .groupBy(schema.decisions.id)
        .orderBy(desc(schema.decisions.updatedAt))
        .limit(100)
        .all(),
      db.select().from(schema.investmentCases).where(eq(schema.investmentCases.userId,owner)).orderBy(desc(schema.investmentCases.updatedAt)).all(),
      db.select().from(schema.cashLedgerEntries).where(eq(schema.cashLedgerEntries.userId,owner)).orderBy(desc(schema.cashLedgerEntries.occurredAt)).limit(100).all(),
    ]);
    const caseIds=caseRows.map(item=>item.id);const decisionIds=rows.map(item=>item.id);
    const [caseInstrumentRows,decisionLegRows,caseAliases]=await Promise.all([
      caseIds.length?db.select().from(schema.caseInstruments).where(inArray(schema.caseInstruments.caseId,caseIds)).orderBy(schema.caseInstruments.addedAt).all():Promise.resolve([]),
      decisionIds.length?db.select().from(schema.decisionLegs).where(inArray(schema.decisionLegs.decisionId,decisionIds)).orderBy(schema.decisionLegs.sequence).all():Promise.resolve([]),
      caseIds.length?db.select().from(schema.investmentCaseAliases).where(and(inArray(schema.investmentCaseAliases.sourceCaseId,caseIds),inArray(schema.investmentCaseAliases.targetCaseId,caseIds))).all():Promise.resolve([]),
    ]);
    const effectiveCaseId=(caseId:string|null)=>caseAliases.find(alias=>alias.sourceCaseId===caseId)?.targetCaseId||caseId;
    const visibleCases=caseRows.filter(item=>item.status!=="merged");
    return { portfolio, decisions: rows.map(row=>({...serializeDecision(row),original_case_id:row.caseId,case_id:effectiveCaseId(row.caseId),legs:decisionLegRows.filter(leg=>leg.decisionId===row.id).map(serializeDecisionLeg)})), investmentCases:visibleCases.map(item=>serializeInvestmentCase(item,rows.find(row=>effectiveCaseId(row.caseId)===item.id)?.id||null,[...new Map(caseInstrumentRows.filter(instrument=>effectiveCaseId(instrument.caseId)===item.id).map(instrument=>[canonicalSymbol(instrument.symbol),instrument])).values()])),cashLedger:cashLedger.map(serializeCashLedgerEntry), actionQueue: await buildActionQueue(db,owner,rows) };
  });

  app.get<{Querystring:{accountKey?:string}}>("/api/cash-ledger",async request=>{
    const condition=request.query.accountKey?and(eq(schema.cashLedgerEntries.userId,owner),eq(schema.cashLedgerEntries.accountKey,request.query.accountKey)):eq(schema.cashLedgerEntries.userId,owner);
    const items=await db.select().from(schema.cashLedgerEntries).where(condition).orderBy(desc(schema.cashLedgerEntries.occurredAt)).limit(250).all();return {items:items.map(serializeCashLedgerEntry)};
  });
  app.post("/api/cash-ledger/deposits",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"现金入金页面只能在本机使用"});
    const body=request.body as Record<string,unknown>;if(body?.confirmed!==true)return reply.code(400).send({error:"请确认本次现金入金"});
    const validated=cashDepositInputSchema.safeParse(body);
    if(!validated.success)return reply.code(400).send({error:"现金入金信息不完整",issues:validated.error.issues});
    try{return reply.code(201).send(await recordCashDeposit(db,owner,validated.data,{clientId:"local-ui",idempotencyKey:`local-ui-${crypto.randomUUID()}`,requestHash:await sha256(stableJson(validated.data)),source:"local_ui"}));}
    catch(error){if(error instanceof ExecutionWriteError)return reply.code(error.statusCode).send({error:error.message,code:error.code});throw error;}
  });

  app.get<{Querystring:{year?:string}}>("/api/dividends",async request=>{
    return buildDividendSummary(db,owner,Number(request.query.year)||new Date().getFullYear());
  });

  app.post("/api/dividends/refresh",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"股息数据只能在本机刷新"});const parsed=dividendMarketRefreshInputSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({error:"股息刷新请求不完整",issues:parsed.error.issues});const portfolio=await currentPortfolio(db,owner);if(!portfolio)return reply.code(409).send({error:"请先建立持仓"});const held=[...new Set(portfolio.positions.filter(item=>item.quantity>0).map(item=>canonicalSymbol(item.symbol)))];const requested=parsed.data.symbols?.map(canonicalSymbol)||held;if(requested.some(symbol=>!held.includes(symbol)))return reply.code(409).send({error:"只能刷新当前持仓标的"});if(parsed.data.forceBaseline||await dividendBaselineRefreshDue(db,owner,parsed.data.year-1))await refreshDividendMarketSnapshots(db,owner,requested,parsed.data.year-1);const results=await refreshDividendMarketSnapshots(db,owner,requested,parsed.data.year);return {items:results,summary:await buildDividendSummary(db,owner,parsed.data.year)};
  });

  app.post("/api/dividends/records",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"股息只能在本机记录"});const parsed=dividendRecordInputSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({error:"股息到账信息不完整",issues:parsed.error.issues});const portfolio=await currentPortfolio(db,owner);const account=portfolio?.accounts.find(item=>item.account_key===parsed.data.accountKey);if(!account)return reply.code(409).send({error:"找不到所选券商账户"});const position=account.positions.find(item=>canonicalSymbol(item.symbol)===canonicalSymbol(parsed.data.symbol));if(!position)return reply.code(409).send({error:"所选账户当前没有该持仓"});const id=crypto.randomUUID(),createdAt=new Date().toISOString();const row={id,userId:owner,...parsed.data,symbol:canonicalSymbol(parsed.data.symbol),currency:parsed.data.currency.toUpperCase(),paidAt:new Date(parsed.data.paidAt).toISOString(),createdAt};await db.insert(schema.dividendRecords).values(row).run();return reply.code(201).send(serializeDividendRecord(row));
  });

  app.post("/api/dividends/forecast-inputs",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"股息推算依据只能在本机记录"});const parsed=dividendForecastInputSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({error:"股息推算依据不完整",issues:parsed.error.issues});const portfolio=await currentPortfolio(db,owner);if(!portfolio?.positions.some(item=>canonicalSymbol(item.symbol)===canonicalSymbol(parsed.data.symbol)))return reply.code(409).send({error:"当前组合中没有该持仓"});const now=new Date().toISOString(),id=crypto.randomUUID();if(parsed.data.inputType==="prior_year_baseline")await db.delete(schema.dividendForecastInputs).where(and(eq(schema.dividendForecastInputs.userId,owner),eq(schema.dividendForecastInputs.symbol,canonicalSymbol(parsed.data.symbol)),eq(schema.dividendForecastInputs.year,parsed.data.year),eq(schema.dividendForecastInputs.inputType,"prior_year_baseline"))).run();const row={id,userId:owner,...parsed.data,symbol:canonicalSymbol(parsed.data.symbol),currency:parsed.data.currency.toUpperCase(),expectedPayDate:parsed.data.inputType==="announced"?parsed.data.expectedPayDate||null:null,createdAt:now,updatedAt:now};await db.insert(schema.dividendForecastInputs).values(row).run();return reply.code(201).send(serializeDividendForecastInput(row));
  });

  app.get("/api/exposure-profiles",async()=>{
    const rows=await db.select().from(schema.exposureProfiles).where(and(eq(schema.exposureProfiles.userId,owner),isNull(schema.exposureProfiles.supersededAt))).orderBy(schema.exposureProfiles.symbol).all();
    return {items:rows.map(serializeExposureProfile),capability:{marketFactsConfigured:Boolean(process.env.MARKET_DATA_URL),llmConfigured:Boolean(process.env.EXPOSURE_LLM_BASE_URL&&process.env.EXPOSURE_LLM_MODEL),llmProvider:process.env.EXPOSURE_LLM_PROVIDER||"OpenAI-compatible",llmModel:process.env.EXPOSURE_LLM_MODEL||null,promptVersion:"exposure-v1"}};
  });

  app.post("/api/exposure-profiles/refresh",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"暴露分类只能在本机刷新"});const parsed=exposureRefreshInputSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({error:"暴露分类请求不完整",issues:parsed.error.issues});
    const portfolio=await currentPortfolio(db,owner);const held=new Set((portfolio?.positions||[]).map(item=>canonicalSymbol(item.symbol)));const symbols=[...new Set(parsed.data.symbols.map(canonicalSymbol))];if(symbols.some(symbol=>!held.has(symbol)))return reply.code(409).send({error:"只能刷新当前持仓标的"});
    try{const items=[];for(const symbol of symbols)items.push(await refreshExposureProfile(db,owner,symbol,portfolio!,parsed.data.useLlm));return {items};}catch(error){if(error instanceof ExecutionWriteError)return reply.code(error.statusCode).send({error:error.message,code:error.code});throw error;}
  });

  app.put<{Params:{symbol:string}}>("/api/exposure-profiles/:symbol",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"暴露分类只能在本机修改"});const parsed=exposureOverrideInputSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({error:"暴露分类不完整",issues:parsed.error.issues});const symbol=canonicalSymbol(request.params.symbol);const current=await db.select().from(schema.exposureProfiles).where(and(eq(schema.exposureProfiles.userId,owner),eq(schema.exposureProfiles.symbol,symbol),isNull(schema.exposureProfiles.supersededAt))).limit(1).get();const now=new Date().toISOString();const assignments=parsed.data.assignments.map(item=>({...item,source:"manual" as const,confidence:1}));const row={id:crypto.randomUUID(),userId:owner,symbol,status:"available",factsStatus:current?.factsStatus||"unavailable",factsJson:current?.factsJson||"{}",assignmentsJson:JSON.stringify(assignments),sourceSummary:"人工覆盖",model:null,promptVersion:null,asOf:now,supersededAt:null,createdAt:now};db.transaction(tx=>{if(current)tx.update(schema.exposureProfiles).set({supersededAt:now}).where(eq(schema.exposureProfiles.id,current.id)).run();tx.insert(schema.exposureProfiles).values(row).run();});return serializeExposureProfile(row);
  });

  app.get<{Params:{id:string}}>("/api/investment-cases/:id",async(request,reply)=>{
    const requestedCase=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,request.params.id),eq(schema.investmentCases.userId,owner))).limit(1).get();
    if(!requestedCase)return reply.code(404).send({error:"投资案例不存在"});
    const sourceAlias=await db.select().from(schema.investmentCaseAliases).where(eq(schema.investmentCaseAliases.sourceCaseId,requestedCase.id)).limit(1).get();
    const investmentCase=sourceAlias?await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,sourceAlias.targetCaseId),eq(schema.investmentCases.userId,owner))).limit(1).get():requestedCase;
    if(!investmentCase)return reply.code(404).send({error:"合并后的目标投资案例不存在"});
    const aliases=await db.select().from(schema.investmentCaseAliases).where(eq(schema.investmentCaseAliases.targetCaseId,investmentCase.id)).orderBy(schema.investmentCaseAliases.createdAt).all();
    const relatedCaseIds=[investmentCase.id,...aliases.map(item=>item.sourceCaseId)];
    const rows=await db.select({...getTableColumns(schema.decisions),executionCount:countDistinct(schema.executions.id),reviewCount:countDistinct(schema.reviews.id)})
      .from(schema.decisions)
      .leftJoin(schema.executions,eq(schema.executions.decisionId,schema.decisions.id))
      .leftJoin(schema.reviews,eq(schema.reviews.decisionId,schema.decisions.id))
      .where(and(inArray(schema.decisions.caseId,relatedCaseIds),eq(schema.decisions.userId,owner)))
      .groupBy(schema.decisions.id).orderBy(schema.decisions.createdAt).all();
    const rowIds=rows.map(item=>item.id);const [allInstruments,legs,caseReviewRows]=await Promise.all([db.select().from(schema.caseInstruments).where(inArray(schema.caseInstruments.caseId,relatedCaseIds)).orderBy(schema.caseInstruments.addedAt).all(),rowIds.length?db.select().from(schema.decisionLegs).where(inArray(schema.decisionLegs.decisionId,rowIds)).all():Promise.resolve([]),db.select().from(schema.caseReviews).where(inArray(schema.caseReviews.caseId,relatedCaseIds)).orderBy(schema.caseReviews.reviewedAt).all()]);
    const instruments=[...new Map(allInstruments.map(item=>[canonicalSymbol(item.symbol),item])).values()];
    return {investmentCase:serializeInvestmentCase(investmentCase,rows.at(-1)?.id||null,instruments),aliases,decisions:rows.map(row=>({...serializeDecision(row),effective_case_id:investmentCase.id,legs:legs.filter(leg=>leg.decisionId===row.id).map(serializeDecisionLeg)})),reviews:caseReviewRows.map(serializeCaseReview)};
  });

  app.put<{Params:{id:string}}>("/api/investment-cases/:id",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"投资案例只能在本机重命名"});
    const parsed=renameInvestmentCaseInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"请输入至少两个字的案例名称",issues:parsed.error.issues});
    const investmentCase=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,request.params.id),eq(schema.investmentCases.userId,owner))).limit(1).get();
    if(!investmentCase)return reply.code(404).send({error:"投资案例不存在"});
    const instruments=await db.select().from(schema.caseInstruments).where(eq(schema.caseInstruments.caseId,investmentCase.id)).all();
    const normalizedTitle=parsed.data.title.toLocaleLowerCase();
    const reserved=[investmentCase.company,investmentCase.symbol,...instruments.flatMap(item=>[item.name,item.symbol])].map(value=>value.trim().toLocaleLowerCase());
    if(reserved.includes(normalizedTitle))return reply.code(400).send({error:"案例名称不能直接使用标的名称或代码，请概括投资逻辑"});
    const updatedAt=new Date().toISOString();
    await db.update(schema.investmentCases).set({title:parsed.data.title,updatedAt}).where(and(eq(schema.investmentCases.id,investmentCase.id),eq(schema.investmentCases.userId,owner))).run();
    return {id:investmentCase.id,title:parsed.data.title,updatedAt};
  });

  app.post<{Params:{id:string}}>("/api/investment-cases/:id/reviews",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"案例复盘只能在本机记录"});
    const parsed=caseReviewInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"案例复盘数据不完整",issues:parsed.error.issues});
    const investmentCase=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,request.params.id),eq(schema.investmentCases.userId,owner))).limit(1).get();
    if(!investmentCase)return reply.code(404).send({error:"投资案例不存在"});
    if(parsed.data.reviewType==="exit"&&investmentCase.status!=="closed")return reply.code(409).send({error:"只有用户确认结束投资案例后才能完成退出复盘"});
    if(parsed.data.decisionId){
      const decision=await db.select().from(schema.decisions).where(and(eq(schema.decisions.id,parsed.data.decisionId),eq(schema.decisions.caseId,investmentCase.id),eq(schema.decisions.userId,owner))).limit(1).get();
      if(!decision)return reply.code(400).send({error:"关联决策不属于这个投资案例"});
      if(decision.status==="draft")return reply.code(409).send({error:"案例复盘不能关联未固化草稿"});
    }
    const id=crypto.randomUUID();const now=new Date().toISOString();
    await db.insert(schema.caseReviews).values({id,caseId:investmentCase.id,decisionId:parsed.data.decisionId||null,reviewType:parsed.data.reviewType,reviewedAt:parsed.data.reviewedAt,thesisStatus:parsed.data.thesisStatus,outcome:parsed.data.outcome,lessons:parsed.data.lessons,nextAction:parsed.data.nextAction,judgmentScore:parsed.data.judgmentScore,executionScore:parsed.data.executionScore,resultScore:parsed.data.resultScore,luckScore:parsed.data.luckScore,nextReviewAt:parsed.data.nextReviewAt||null,createdAt:now}).run();
    return reply.code(201).send({id,caseId:investmentCase.id,decisionId:parsed.data.decisionId||null});
  });

  app.post<{Params:{id:string}}>("/api/investment-cases/:id/merge",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"投资案例只能在本机合并"});
    const parsed=mergeInvestmentCasesInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"案例合并信息不完整",issues:parsed.error.issues});
    const sourceIds=[...new Set(parsed.data.sourceCaseIds)];
    if(sourceIds.includes(request.params.id))return reply.code(400).send({error:"目标案例不能同时作为来源案例"});
    const allIds=[request.params.id,...sourceIds];
    const cases=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.userId,owner),inArray(schema.investmentCases.id,allIds))).all();
    if(cases.length!==allIds.length)return reply.code(404).send({error:"存在无法访问的投资案例"});
    if(cases.some(item=>item.status!=="active"))return reply.code(409).send({error:"目前只能合并仍在进行中的投资案例"});
    const [decisionRows,instrumentRows]=await Promise.all([db.select().from(schema.decisions).where(and(eq(schema.decisions.userId,owner),inArray(schema.decisions.caseId,allIds))).all(),db.select().from(schema.caseInstruments).where(inArray(schema.caseInstruments.caseId,allIds)).all()]);
    const target=cases.find(item=>item.id===request.params.id)!;const now=new Date().toISOString();
    const orderedDecisions=[...decisionRows].sort((left,right)=>left.createdAt.localeCompare(right.createdAt)||left.id.localeCompare(right.id));
    const instruments=new Map<string,typeof instrumentRows[number]>();
    for(const instrument of instrumentRows){const key=canonicalSymbol(instrument.symbol);if(!instruments.has(key)||instrument.caseId===target.id)instruments.set(key,instrument);}
    db.transaction(tx=>{
      for(const sourceId of sourceIds){
        tx.update(schema.decisions).set({caseId:target.id}).where(eq(schema.decisions.caseId,sourceId)).run();
        tx.update(schema.caseReviews).set({caseId:target.id}).where(eq(schema.caseReviews.caseId,sourceId)).run();
      }
      orderedDecisions.forEach((decision,index)=>tx.update(schema.decisions).set({priorDecisionId:index?orderedDecisions[index-1].id:null,relationType:index&&decision.relationType==="initial"?"continuation":decision.relationType}).where(eq(schema.decisions.id,decision.id)).run());
      tx.delete(schema.caseInstruments).where(inArray(schema.caseInstruments.caseId,allIds)).run();
      for(const instrument of instruments.values())tx.insert(schema.caseInstruments).values({id:crypto.randomUUID(),caseId:target.id,symbol:instrument.symbol,name:instrument.name,role:parsed.data.instrumentRoles[canonicalSymbol(instrument.symbol)]||instrument.role,addedAt:instrument.addedAt,removedAt:instrument.removedAt}).run();
      tx.update(schema.investmentCases).set({title:parsed.data.title,caseType:parsed.data.caseType,openedAt:cases.map(item=>item.openedAt).sort()[0],createdAt:cases.map(item=>item.createdAt).sort()[0],updatedAt:now}).where(eq(schema.investmentCases.id,target.id)).run();
      tx.delete(schema.investmentCases).where(inArray(schema.investmentCases.id,sourceIds)).run();
    });
    return {id:target.id,mergedCaseIds:sourceIds,title:parsed.data.title,caseType:parsed.data.caseType,decisionCount:orderedDecisions.length,instrumentCount:instruments.size};
  });

  app.post<{Params:{id:string}}>("/api/investment-cases/:id/close",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"投资案例只能在本机结束"});
    const body=request.body as {confirmed?:boolean}|null;
    if(body?.confirmed!==true)return reply.code(400).send({error:"结束投资案例前必须明确确认"});
    const investmentCase=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,request.params.id),eq(schema.investmentCases.userId,owner))).limit(1).get();
    if(!investmentCase)return reply.code(404).send({error:"投资案例不存在"});
    if(investmentCase.status!=="active")return reply.code(409).send({error:"投资案例已经结束"});
    const formalDecisions=await db.select({id:schema.decisions.id,status:schema.decisions.status}).from(schema.decisions).where(and(eq(schema.decisions.caseId,investmentCase.id),eq(schema.decisions.userId,owner))).all();
    if(!formalDecisions.some(item=>item.status==="finalized"||item.status==="failed"))return reply.code(409).send({error:"案例至少需要一份已固化或执行失败的决策才能结束"});
    const closedAt=new Date().toISOString();
    await db.update(schema.investmentCases).set({status:"closed",closedAt,updatedAt:closedAt}).where(and(eq(schema.investmentCases.id,investmentCase.id),eq(schema.investmentCases.userId,owner))).run();
    return {id:investmentCase.id,status:"closed",closedAt,reviewRequired:true};
  });

  app.post("/api/agent/v1/pairing/start", async (request, reply) => {
    const parsed = agentPairingStartInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "配对请求不完整", code: "pairing_request_invalid", issues: parsed.error.issues });
    const now = new Date();
    const deviceCode = randomBytes(32).toString("base64url");
    const userCode = generatePairingUserCode();
    const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();
    const pairingId=crypto.randomUUID();
    const deviceCodeHash=await sha256(deviceCode);
    if(configuredAuth.mode==="gateway")databaseManager!.createPairing({
      id:pairingId,deviceCodeHash,userCode,clientId:parsed.data.clientId,label:parsed.data.label,
      requestedScopesJson:JSON.stringify(AGENT_DEFAULT_SCOPES),expiresAt,createdAt:now.toISOString(),
    });
    else await db.insert(schema.agentPairingSessions).values({
      id:pairingId,deviceCodeHash,userCode,clientId:parsed.data.clientId,
      label:parsed.data.label,requestedScopesJson:JSON.stringify(AGENT_DEFAULT_SCOPES),status:"pending",
      expiresAt,approvedAt:null,consumedAt:null,createdAt:now.toISOString(),
    }).run();
    return reply.code(201).send({
      deviceCode, userCode, verificationUri: `${agentPairingUiOrigin}${publicBasePath}/agent-access?code=${encodeURIComponent(userCode)}`,
      expiresAt, pollIntervalSeconds: 2,
    });
  });

  app.post("/api/agent/v1/pairing/token", async (request, reply) => {
    const parsed = agentPairingTokenInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "设备代码无效", code: "pairing_device_code_invalid" });
    const deviceCodeHash=await sha256(parsed.data.deviceCode);
    const pairing = configuredAuth.mode==="gateway"
      ?databaseManager!.findPairingByDeviceHash(deviceCodeHash)
      :await db.select().from(schema.agentPairingSessions).where(eq(schema.agentPairingSessions.deviceCodeHash,deviceCodeHash)).limit(1).get();
    if (!pairing) return reply.code(404).send({ error: "配对请求不存在", code: "pairing_not_found" });
    if (pairing.status === "denied") return reply.code(403).send({ error: "用户拒绝了 Agent 访问", code: "pairing_denied" });
    if (pairing.status === "consumed") return reply.code(409).send({ error: "该配对请求已经完成", code: "pairing_consumed" });
    if (new Date(pairing.expiresAt).getTime() <= Date.now()) {
      if(configuredAuth.mode==="gateway")databaseManager!.expirePairing(pairing.id);
      else await db.update(schema.agentPairingSessions).set({ status: "expired" }).where(eq(schema.agentPairingSessions.id, pairing.id)).run();
      return reply.code(410).send({ error: "配对请求已过期，请重新发起", code: "pairing_expired" });
    }
    if (pairing.status !== "approved") return reply.code(202).send({ status: "authorization_pending" });
    const accessToken = randomBytes(32).toString("base64url");
    const tokenId = crypto.randomUUID();
    const now = new Date().toISOString();
    if(configuredAuth.mode==="gateway")databaseManager!.consumePairing({pairingId:pairing.id,tokenId,tokenHash:sha256Sync(accessToken),createdAt:now});
    else db.transaction(tx => {
      tx.insert(schema.agentAccessTokens).values({ id: tokenId, userId: owner, clientId: pairing.clientId, label: pairing.label, tokenHash: sha256Sync(accessToken), scopesJson: pairing.requestedScopesJson, createdAt: now, lastUsedAt: null, revokedAt: null }).run();
      tx.update(schema.agentPairingSessions).set({ status: "consumed", consumedAt: now }).where(eq(schema.agentPairingSessions.id, pairing.id)).run();
    });
    return { accessToken, tokenType: "Bearer", clientId: pairing.clientId, scopes: JSON.parse(pairing.requestedScopesJson) };
  });

  app.get<{ Params: { code: string } }>("/api/agent-access/pairings/:code", async (request, reply) => {
    if (configuredAuth.mode==="local"&&!isLoopbackAddress(request.ip)) return reply.code(403).send({ error: "Agent 授权页面只能在本机访问" });
    const pairing = configuredAuth.mode==="gateway"?databaseManager!.findPairingByUserCode(request.params.code):await findPairingByUserCode(db,request.params.code);
    if (!pairing) return reply.code(404).send({ error: "配对请求不存在" });
    if(configuredAuth.mode==="gateway"){const approvedBy=(pairing as ControlPairingSession).approvedBySubjectId;if(approvedBy&&approvedBy!==requestContexts.currentIdentity().ownerId)return reply.code(404).send({error:"配对请求不存在"});}
    return serializePairingSession(pairing);
  });

  app.post<{ Params: { code: string } }>("/api/agent-access/pairings/:code/approve", async (request, reply) => {
    if (configuredAuth.mode==="local"&&!isLoopbackAddress(request.ip)) return reply.code(403).send({ error: "Agent 授权页面只能在本机访问" });
    const pairing = configuredAuth.mode==="gateway"?databaseManager!.findPairingByUserCode(request.params.code):await findPairingByUserCode(db,request.params.code);
    if (!pairing) return reply.code(404).send({ error: "配对请求不存在" });
    if (new Date(pairing.expiresAt).getTime() <= Date.now()) return reply.code(410).send({ error: "配对请求已经过期" });
    if (pairing.status !== "pending") return reply.code(409).send({ error: "配对请求已经处理" });
    const approvedAt = new Date().toISOString();
    if(configuredAuth.mode==="gateway"){
      const approved=databaseManager!.approvePairing(pairing.id,requestContexts.currentIdentity().ownerId,approvedAt);
      if(!approved)return reply.code(409).send({error:"配对请求已经处理"});
    }else await db.update(schema.agentPairingSessions).set({ status: "approved", approvedAt }).where(eq(schema.agentPairingSessions.id, pairing.id)).run();
    return { status: "approved", approvedAt };
  });

  app.post<{ Params: { code: string } }>("/api/agent-access/pairings/:code/deny", async (request, reply) => {
    if (configuredAuth.mode==="local"&&!isLoopbackAddress(request.ip)) return reply.code(403).send({ error: "Agent 授权页面只能在本机访问" });
    const pairing = configuredAuth.mode==="gateway"?databaseManager!.findPairingByUserCode(request.params.code):await findPairingByUserCode(db,request.params.code);
    if (!pairing) return reply.code(404).send({ error: "配对请求不存在" });
    if (pairing.status !== "pending") return reply.code(409).send({ error: "配对请求已经处理" });
    if(configuredAuth.mode==="gateway")databaseManager!.denyPairing(pairing.id);
    else await db.update(schema.agentPairingSessions).set({ status: "denied" }).where(eq(schema.agentPairingSessions.id, pairing.id)).run();
    return { status: "denied" };
  });

  app.get("/api/agent-access/tokens", async (request, reply) => {
    if (configuredAuth.mode==="local"&&!isLoopbackAddress(request.ip)) return reply.code(403).send({ error: "Agent 授权管理只能在本机访问" });
    const rows = configuredAuth.mode==="gateway"
      ?databaseManager!.listAgentAccessTokens(requestContexts.currentIdentity().ownerId)
      :await db.select().from(schema.agentAccessTokens).where(eq(schema.agentAccessTokens.userId, owner)).orderBy(desc(schema.agentAccessTokens.createdAt)).all();
    return { items: rows.map(serializeAgentAccessToken) };
  });

  app.post<{ Params: { id: string } }>("/api/agent-access/tokens/:id/revoke", async (request, reply) => {
    if (configuredAuth.mode==="local"&&!isLoopbackAddress(request.ip)) return reply.code(403).send({ error: "Agent 授权管理只能在本机访问" });
    const identity=requestContexts.currentIdentity();
    const token = configuredAuth.mode==="gateway"
      ?databaseManager!.listAgentAccessTokens(identity.ownerId).find(item=>item.id===request.params.id)
      :await db.select().from(schema.agentAccessTokens).where(and(eq(schema.agentAccessTokens.id, request.params.id), eq(schema.agentAccessTokens.userId, owner))).limit(1).get();
    if (!token) return reply.code(404).send({ error: "Agent 授权不存在" });
    if (token.revokedAt) return reply.code(409).send({ error: "Agent 授权已经撤销" });
    const revokedAt = new Date().toISOString();
    if(configuredAuth.mode==="gateway")databaseManager!.revokeAgentAccessToken(identity.ownerId,token.id,revokedAt);
    else await db.update(schema.agentAccessTokens).set({ revokedAt }).where(eq(schema.agentAccessTokens.id, token.id)).run();
    return { id: token.id, status: "revoked", revokedAt };
  });

  app.get<{Querystring:{status?:string;category?:string;scenario?:string;instrumentType?:string;symbol?:string}}>("/api/disciplines",async(request)=>{
    return listDisciplines(db,owner,{...request.query,limit:200});
  });
  app.get<{Params:{id:string}}>("/api/disciplines/:id",async(request,reply)=>{
    try{return await getDisciplineDetail(db,owner,request.params.id);}catch(error){return disciplineErrorReply(reply,error);}
  });
  app.post("/api/disciplines/validate",async(request,reply)=>{
    const parsed=disciplineContentSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"纪律内容不完整",code:"discipline_invalid",issues:parsed.error.issues});
    return {valid:true,discipline:parsed.data,automaticActivation:false};
  });
  app.post("/api/disciplines",async(request,reply)=>{
    const parsed=agentDisciplineSaveInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"保存纪律前必须确认完整内容",code:"discipline_invalid",issues:parsed.error.issues});
    try{return reply.code(201).send(await saveDiscipline(db,owner,parsed.data.discipline,{clientId:"local-ui",idempotencyKey:parsed.data.idempotencyKey,operation:"discipline.create"}));}catch(error){return disciplineErrorReply(reply,error);}
  });
  app.put<{Params:{id:string}}>("/api/disciplines/:id",async(request,reply)=>{
    const parsed=agentDisciplineSaveInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"保存纪律新版本前必须确认完整内容",code:"discipline_invalid",issues:parsed.error.issues});
    try{return await saveDiscipline(db,owner,parsed.data.discipline,{clientId:"local-ui",idempotencyKey:parsed.data.idempotencyKey,operation:"discipline.version.create"},request.params.id);}catch(error){return disciplineErrorReply(reply,error);}
  });
  app.post<{Params:{id:string}}>("/api/disciplines/:id/transition",async(request,reply)=>{
    const parsed=agentDisciplineTransitionInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"纪律状态变更请求不完整",code:"discipline_invalid",issues:parsed.error.issues});
    try{return await transitionDiscipline(db,owner,request.params.id,parsed.data,{clientId:"local-ui",idempotencyKey:parsed.data.idempotencyKey,operation:`discipline.${parsed.data.action}`});}catch(error){return disciplineErrorReply(reply,error);}
  });
  app.post<{Params:{id:string}}>("/api/disciplines/:id/evidence",async(request,reply)=>{
    const parsed=agentDisciplineEvidenceInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"纪律来源关联请求不完整",code:"discipline_invalid",issues:parsed.error.issues});
    try{return reply.code(201).send(await linkDisciplineEvidence(db,owner,request.params.id,parsed.data.evidence,{clientId:"local-ui",idempotencyKey:parsed.data.idempotencyKey,operation:"discipline.evidence.link"}));}catch(error){return disciplineErrorReply(reply,error);}
  });
  app.post<{Params:{id:string}}>("/api/disciplines/:id/assessments",async(request,reply)=>{
    const parsed=agentDisciplineAssessmentInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"纪律检查请求不完整",code:"discipline_invalid",issues:parsed.error.issues});
    try{return reply.code(201).send(await assessDiscipline(db,owner,request.params.id,parsed.data.assessment,{clientId:"local-ui",idempotencyKey:parsed.data.idempotencyKey,operation:"discipline.assessment.create"}));}catch(error){return disciplineErrorReply(reply,error);}
  });

  app.get<{Querystring:{status?:string;category?:string;scenario?:string;instrumentType?:string;symbol?:string}}>("/api/agent/v1/disciplines",async(request)=>{
    return listDisciplines(db,owner,{...request.query,limit:100});
  });
  app.get<{Params:{id:string}}>("/api/agent/v1/disciplines/:id",async(request,reply)=>{
    try{return await getDisciplineDetail(db,owner,request.params.id);}catch(error){return disciplineErrorReply(reply,error);}
  });
  app.post("/api/agent/v1/disciplines/validate",async(request,reply)=>{
    const parsed=disciplineContentSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"纪律内容不完整",code:"discipline_invalid",issues:parsed.error.issues});
    return {valid:true,discipline:parsed.data,automaticActivation:false};
  });
  app.post("/api/agent/v1/disciplines",async(request,reply)=>{
    if(!agentCan(agentRequestScopes.get(request),"discipline:write"))return reply.code(403).send({error:"当前 Agent 授权不包含纪律写入",code:"agent_scope_required",requiredScope:"journal:full_access"});
    const parsed=agentDisciplineSaveInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 纪律保存请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    try{return reply.code(201).send(await saveDiscipline(db,owner,parsed.data.discipline,{clientId:agentClientId(request.headers["x-agent-client-id"]),idempotencyKey:parsed.data.idempotencyKey,operation:"discipline.create"}));}catch(error){return disciplineErrorReply(reply,error);}
  });
  app.put<{Params:{id:string}}>("/api/agent/v1/disciplines/:id",async(request,reply)=>{
    if(!agentCan(agentRequestScopes.get(request),"discipline:write"))return reply.code(403).send({error:"当前 Agent 授权不包含纪律写入",code:"agent_scope_required",requiredScope:"journal:full_access"});
    const parsed=agentDisciplineSaveInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 纪律版本请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    try{return await saveDiscipline(db,owner,parsed.data.discipline,{clientId:agentClientId(request.headers["x-agent-client-id"]),idempotencyKey:parsed.data.idempotencyKey,operation:"discipline.version.create"},request.params.id);}catch(error){return disciplineErrorReply(reply,error);}
  });
  app.post<{Params:{id:string}}>("/api/agent/v1/disciplines/:id/transition",async(request,reply)=>{
    if(!agentCan(agentRequestScopes.get(request),"discipline:write"))return reply.code(403).send({error:"当前 Agent 授权不包含纪律状态变更",code:"agent_scope_required",requiredScope:"journal:full_access"});
    const parsed=agentDisciplineTransitionInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 纪律状态变更请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    try{return await transitionDiscipline(db,owner,request.params.id,parsed.data,{clientId:agentClientId(request.headers["x-agent-client-id"]),idempotencyKey:parsed.data.idempotencyKey,operation:`discipline.${parsed.data.action}`});}catch(error){return disciplineErrorReply(reply,error);}
  });
  app.post<{Params:{id:string}}>("/api/agent/v1/disciplines/:id/evidence",async(request,reply)=>{
    if(!agentCan(agentRequestScopes.get(request),"discipline:write"))return reply.code(403).send({error:"当前 Agent 授权不包含纪律来源关联",code:"agent_scope_required",requiredScope:"journal:full_access"});
    const parsed=agentDisciplineEvidenceInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 纪律来源关联请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    try{return reply.code(201).send(await linkDisciplineEvidence(db,owner,request.params.id,parsed.data.evidence,{clientId:agentClientId(request.headers["x-agent-client-id"]),idempotencyKey:parsed.data.idempotencyKey,operation:"discipline.evidence.link"}));}catch(error){return disciplineErrorReply(reply,error);}
  });
  app.post<{Params:{id:string}}>("/api/agent/v1/disciplines/:id/assessments",async(request,reply)=>{
    if(!agentCan(agentRequestScopes.get(request),"discipline:write"))return reply.code(403).send({error:"当前 Agent 授权不包含纪律检查写入",code:"agent_scope_required",requiredScope:"journal:full_access"});
    const parsed=agentDisciplineAssessmentInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 纪律检查请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    try{return reply.code(201).send(await assessDiscipline(db,owner,request.params.id,parsed.data.assessment,{clientId:agentClientId(request.headers["x-agent-client-id"]),idempotencyKey:parsed.data.idempotencyKey,operation:"discipline.assessment.create"}));}catch(error){return disciplineErrorReply(reply,error);}
  });

  app.get("/api/agent/v1/context", async (request) => {
    const [{portfolio,quoteFreshness},caseRows,decisionRows,settings,cashLedger,disciplines] = await Promise.all([
      refreshAgentPortfolioQuotes(db,owner,marketData,agentQuoteNow,agentQuoteMaxAgeMs),
      db.select().from(schema.investmentCases).where(eq(schema.investmentCases.userId, owner)).orderBy(desc(schema.investmentCases.updatedAt)).all(),
      db.select().from(schema.decisions).where(eq(schema.decisions.userId, owner)).orderBy(desc(schema.decisions.updatedAt)).limit(100).all(),
      db.select().from(schema.notificationSettings).where(eq(schema.notificationSettings.userId, owner)).limit(1).get(),
      db.select().from(schema.cashLedgerEntries).where(eq(schema.cashLedgerEntries.userId,owner)).orderBy(desc(schema.cashLedgerEntries.occurredAt)).limit(100).all(),
      disciplineContext(db,owner),
    ]);
    const caseIds=caseRows.map(item=>item.id);const decisionIds=decisionRows.map(item=>item.id);
    const [caseInstrumentRows,decisionLegRows,caseReviewRows,caseAliases]=await Promise.all([
      caseIds.length?db.select().from(schema.caseInstruments).where(inArray(schema.caseInstruments.caseId,caseIds)).orderBy(schema.caseInstruments.addedAt).all():Promise.resolve([]),
      decisionIds.length?db.select().from(schema.decisionLegs).where(inArray(schema.decisionLegs.decisionId,decisionIds)).orderBy(schema.decisionLegs.sequence).all():Promise.resolve([]),
      caseIds.length?db.select().from(schema.caseReviews).where(inArray(schema.caseReviews.caseId,caseIds)).orderBy(desc(schema.caseReviews.reviewedAt)).all():Promise.resolve([]),
      caseIds.length?db.select().from(schema.investmentCaseAliases).where(and(inArray(schema.investmentCaseAliases.sourceCaseId,caseIds),inArray(schema.investmentCaseAliases.targetCaseId,caseIds))).all():Promise.resolve([]),
    ]);
    const effectiveCaseId=(caseId:string|null)=>caseAliases.find(alias=>alias.sourceCaseId===caseId)?.targetCaseId||caseId;
    const visibleCases=caseRows.filter(item=>item.status!=="merged");
    return {
      apiVersion: "v1",
      ownerMode: configuredAuth.mode==="gateway"?"portal-user-database":"local-single-user",
      portfolio,
      quoteFreshness,
      investmentCases: visibleCases.map(item => serializeInvestmentCase(item, decisionRows.find(row => effectiveCaseId(row.caseId)===item.id)?.id || null,[...new Map(caseInstrumentRows.filter(instrument=>effectiveCaseId(instrument.caseId)===item.id).map(instrument=>[canonicalSymbol(instrument.symbol),instrument])).values()])),
      recentDecisions: decisionRows.slice(0, 20).map(row=>({...serializeDecision(row),original_case_id:row.caseId,case_id:effectiveCaseId(row.caseId),legs:decisionLegRows.filter(leg=>leg.decisionId===row.id).map(serializeDecisionLeg)})),
      caseReviews:caseReviewRows.filter(review=>visibleCases.some(item=>item.id===effectiveCaseId(review.caseId))).map(review=>({...serializeCaseReview(review),original_case_id:review.caseId,effective_case_id:effectiveCaseId(review.caseId)})),
      disciplines,
      cashLedger:cashLedger.map(serializeCashLedgerEntry),
      notificationCapability: {
        settingsEnabled: Boolean(settings?.emailEnabled),
        recipientConfigured: Boolean(settings?.email),
        deliveryConfigured: notificationRuntimeStatus(Boolean(options.notificationWorker),smtpEnvironment).email.configured,
      },
      agent: { clientId: agentClientId(request.headers["x-agent-client-id"]) },
    };
  });

  app.get<{Querystring:{currency?:string}}>("/api/agent/v1/assets/context",async(request,reply)=>{
    const currency=normalizeAssetCurrency(request.query.currency);
    if(!currency)return reply.code(400).send({error:"展示币种必须是 CNY、HKD 或 USD",code:"asset_currency_invalid"});
    const portfolio=await currentPortfolio(db,owner);
    let fx:AssetFx|null=null;
    try{fx=await cachedMarketFx(db,marketFxFetcher,marketFxNow()) as AssetFx;}catch{fx=null;}
    const totalAssets=await totalAssetsOverview(db,owner,portfolio,fx,currency,marketFxNow());
    return {apiVersion:"v1",ownerMode:"local-single-user",totalAssets,agent:{clientId:agentClientId(request.headers["x-agent-client-id"])}};
  });

  app.post<{Params:{assetId:string}}>("/api/agent/v1/manual-assets/:assetId/valuations",async(request,reply)=>{
    if(!agentCan(agentRequestScopes.get(request),"assets:write"))return reply.code(403).send({error:"当前 Agent 授权不包含资产估值写入",code:"agent_scope_required",requiredScope:"assets:write"});
    const body=request.body as {value?:unknown;currency?:unknown;asOf?:unknown;note?:unknown;idempotencyKey?:unknown;confirmation?:{record?:boolean}}|null;
    if(body?.confirmation?.record!==true)return reply.code(400).send({error:"写入手工估值前必须明确确认",code:"agent_confirmation_required"});
    const parsed=manualAssetValuationInputSchema.safeParse(body);
    if(!parsed.success||!parsed.data.idempotencyKey)return reply.code(400).send({error:"Agent 估值请求不完整",code:"agent_request_invalid",issues:parsed.success?[]:parsed.error.issues});
    const idempotencyKey=parsed.data.idempotencyKey;
    const owned=await ownedManualAsset(db,owner,request.params.assetId);
    if(!owned)return reply.code(404).send({error:"手工资产不存在",code:"manual_asset_not_found"});
    const requestHash=await sha256(stableJson({assetId:owned.asset.id,...parsed.data}));
    const priorRequest=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,idempotencyKey))).limit(1).get();
    if(priorRequest){if(priorRequest.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});return {...JSON.parse(priorRequest.responseJson),replayed:true};}
    const id=crypto.randomUUID(),auditRequestId=crypto.randomUUID(),recordedAt=marketFxNow().toISOString();
    const response={id,manualAssetId:owned.asset.id,value:parsed.data.value,currency:parsed.data.currency,asOf:parsed.data.asOf,recordedAt,auditRequestId,replayed:false};
    db.transaction(tx=>{
      tx.insert(schema.manualAssetValuations).values({id,manualAssetId:owned.asset.id,value:parsed.data.value,currency:parsed.data.currency,asOf:parsed.data.asOf,recordedAt,source:"agent_api",note:parsed.data.note,idempotencyKey}).run();
      tx.update(schema.manualAssets).set({currency:parsed.data.currency,updatedAt:recordedAt}).where(eq(schema.manualAssets.id,owned.asset.id)).run();
      tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:agentClientId(request.headers["x-agent-client-id"]),operation:"manual_asset.valuation.create",idempotencyKey,requestHash,decisionId:null,responseJson:JSON.stringify(response),createdAt:recordedAt}).run();
    });
    await recordCurrentTotalAssetsSnapshot(db,owner,marketFxNow,"agent_manual_valuation");
    return reply.code(201).send(response);
  });

  app.post<{Params:{id:string}}>("/api/agent/v1/investment-cases/:id/reviews",async(request,reply)=>{
    const parsed=agentCaseReviewInputSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({error:"Agent 案例复盘请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});const input=parsed.data;const requestHash=await sha256(stableJson({caseId:request.params.id,...input}));
    const existing=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();if(existing){if(existing.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});return {...JSON.parse(existing.responseJson),replayed:true};}
    const investmentCase=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,request.params.id),eq(schema.investmentCases.userId,owner))).limit(1).get();if(!investmentCase)return reply.code(404).send({error:"投资案例不存在",code:"investment_case_not_found"});if(input.review.reviewType==="exit"&&investmentCase.status!=="closed")return reply.code(409).send({error:"只有用户确认结束投资案例后才能完成退出复盘",code:"investment_case_conflict"});
    if(input.review.decisionId){const decision=await findDecision(db,input.review.decisionId,owner);if(!decision||decision.caseId!==investmentCase.id)return reply.code(409).send({error:"关联决策不属于这个投资案例",code:"investment_case_conflict"});if(decision.status==="draft")return reply.code(409).send({error:"案例复盘不能关联未固化草稿",code:"investment_case_conflict"});}
    const id=crypto.randomUUID(),auditRequestId=crypto.randomUUID(),now=new Date().toISOString();const response={id,caseId:investmentCase.id,decisionId:input.review.decisionId||null,reviewType:input.review.reviewType,reviewUrl:`/decisions/cases/${investmentCase.id}`,auditRequestId,replayed:false};
    db.transaction(tx=>{tx.insert(schema.caseReviews).values({id,caseId:investmentCase.id,decisionId:input.review.decisionId||null,reviewType:input.review.reviewType,reviewedAt:input.review.reviewedAt,thesisStatus:input.review.thesisStatus,outcome:input.review.outcome,lessons:input.review.lessons,nextAction:input.review.nextAction,judgmentScore:input.review.judgmentScore,executionScore:input.review.executionScore,resultScore:input.review.resultScore,luckScore:input.review.luckScore,nextReviewAt:input.review.nextReviewAt||null,createdAt:now}).run();tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:agentClientId(request.headers["x-agent-client-id"]),operation:"investment_case.review.create",idempotencyKey:input.idempotencyKey,requestHash,decisionId:input.review.decisionId||null,responseJson:JSON.stringify(response),createdAt:now}).run();});return reply.code(201).send(response);
  });

  app.post<{Params:{id:string}}>("/api/agent/v1/decisions/:id/fail",async(request,reply)=>{
    const parsed=agentFailDecisionInputSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({error:"Agent 决策失败请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});const input=parsed.data;const requestHash=await sha256(stableJson({decisionId:request.params.id,...input}));const existing=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();if(existing){if(existing.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});return {...JSON.parse(existing.responseJson),replayed:true};}
    const decision=await findDecision(db,request.params.id,owner);if(!decision)return reply.code(404).send({error:"决策不存在",code:"decision_not_found"});if(decision.status!=="finalized"&&decision.status!=="voided")return reply.code(409).send({error:"只有已固化或误作废的正式决策可以标记为执行失败",code:"decision_status_conflict"});const now=new Date().toISOString(),auditRequestId=crypto.randomUUID();const response={id:decision.id,status:"failed",failedAt:now,failureReason:input.reason,decisionUrl:`${publicBasePath}/decisions/${decision.id}`,auditRequestId,replayed:false};db.transaction(tx=>{tx.update(schema.decisions).set({status:"failed",failedAt:now,failureReason:input.reason}).where(eq(schema.decisions.id,decision.id)).run();tx.update(schema.notificationRules).set({status:"cancelled",cancelledAt:now,updatedAt:now}).where(and(eq(schema.notificationRules.decisionId,decision.id),eq(schema.notificationRules.status,"active"))).run();tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:agentClientId(request.headers["x-agent-client-id"]),operation:"decision.fail",idempotencyKey:input.idempotencyKey,requestHash,decisionId:decision.id,responseJson:JSON.stringify(response),createdAt:now}).run();});return reply.code(200).send(response);
  });

  app.post<{Params:{id:string}}>("/api/agent/v1/investment-cases/:id/close",async(request,reply)=>{
    const parsed=agentCloseInvestmentCaseInputSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({error:"Agent 结束案例请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});const input=parsed.data;const requestHash=await sha256(stableJson({caseId:request.params.id,...input}));const existing=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();if(existing){if(existing.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});return {...JSON.parse(existing.responseJson),replayed:true};}
    const investmentCase=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,request.params.id),eq(schema.investmentCases.userId,owner))).limit(1).get();if(!investmentCase)return reply.code(404).send({error:"投资案例不存在",code:"investment_case_not_found"});if(investmentCase.status!=="active")return reply.code(409).send({error:"投资案例已经结束",code:"investment_case_conflict"});const decisions=await db.select({id:schema.decisions.id,status:schema.decisions.status}).from(schema.decisions).where(and(eq(schema.decisions.caseId,investmentCase.id),eq(schema.decisions.userId,owner))).all();if(!decisions.some(item=>item.status==="finalized"||item.status==="failed"))return reply.code(409).send({error:"案例至少需要一份已固化或执行失败的决策才能结束",code:"investment_case_conflict"});const now=new Date().toISOString(),auditRequestId=crypto.randomUUID();const response={id:investmentCase.id,status:"closed",closedAt:now,reviewRequired:true,caseUrl:`${publicBasePath}/decisions/cases/${investmentCase.id}`,auditRequestId,replayed:false};db.transaction(tx=>{tx.update(schema.investmentCases).set({status:"closed",closedAt:now,updatedAt:now}).where(eq(schema.investmentCases.id,investmentCase.id)).run();tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:agentClientId(request.headers["x-agent-client-id"]),operation:"investment_case.close",idempotencyKey:input.idempotencyKey,requestHash,decisionId:null,responseJson:JSON.stringify(response),createdAt:now}).run();});return response;
  });

  app.put<{Params:{id:string}}>("/api/agent/v1/investment-cases/:id",async(request,reply)=>{
    const parsed=agentRenameInvestmentCaseInputSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({error:"Agent 案例重命名请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});const input=parsed.data;const requestHash=await sha256(stableJson({caseId:request.params.id,...input}));const existing=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();if(existing){if(existing.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});return {...JSON.parse(existing.responseJson),replayed:true};}
    const investmentCase=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,request.params.id),eq(schema.investmentCases.userId,owner))).limit(1).get();if(!investmentCase)return reply.code(404).send({error:"投资案例不存在",code:"investment_case_not_found"});const instruments=await db.select().from(schema.caseInstruments).where(eq(schema.caseInstruments.caseId,investmentCase.id)).all();const reserved=[investmentCase.company,investmentCase.symbol,...instruments.flatMap(item=>[item.name,item.symbol])].map(value=>value.trim().toLocaleLowerCase());if(reserved.includes(input.title.toLocaleLowerCase()))return reply.code(400).send({error:"案例名称不能直接使用标的名称或代码，请概括投资逻辑",code:"investment_case_title_invalid"});const now=new Date().toISOString(),auditRequestId=crypto.randomUUID();const response={id:investmentCase.id,title:input.title,updatedAt:now,caseUrl:`${publicBasePath}/decisions/cases/${investmentCase.id}`,auditRequestId,replayed:false};db.transaction(tx=>{tx.update(schema.investmentCases).set({title:input.title,updatedAt:now}).where(eq(schema.investmentCases.id,investmentCase.id)).run();tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:agentClientId(request.headers["x-agent-client-id"]),operation:"investment_case.rename",idempotencyKey:input.idempotencyKey,requestHash,decisionId:null,responseJson:JSON.stringify(response),createdAt:now}).run();});return response;
  });

  app.post<{Params:{id:string}}>("/api/agent/v1/investment-cases/:id/merge",async(request,reply)=>{
    const parsed=agentMergeInvestmentCasesInputSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({error:"Agent 案例合并请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});const input=parsed.data;const requestHash=await sha256(stableJson({caseId:request.params.id,...input}));const existing=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();if(existing){if(existing.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});return {...JSON.parse(existing.responseJson),replayed:true};}
    const sourceIds=[...new Set(input.merge.sourceCaseIds)];if(sourceIds.includes(request.params.id))return reply.code(400).send({error:"目标案例不能同时作为来源案例",code:"investment_case_conflict"});const allIds=[request.params.id,...sourceIds];const cases=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.userId,owner),inArray(schema.investmentCases.id,allIds))).all();if(cases.length!==allIds.length)return reply.code(404).send({error:"存在无法访问的投资案例",code:"investment_case_not_found"});if(cases.some(item=>item.status!=="active"))return reply.code(409).send({error:"目前只能合并仍在进行中的投资案例",code:"investment_case_conflict"});
    const [decisionRows,instrumentRows]=await Promise.all([db.select().from(schema.decisions).where(and(eq(schema.decisions.userId,owner),inArray(schema.decisions.caseId,allIds))).all(),db.select().from(schema.caseInstruments).where(inArray(schema.caseInstruments.caseId,allIds)).all()]);const target=cases.find(item=>item.id===request.params.id)!;const now=new Date().toISOString(),auditRequestId=crypto.randomUUID();const orderedDecisions=[...decisionRows].sort((left,right)=>left.createdAt.localeCompare(right.createdAt)||left.id.localeCompare(right.id));const instruments=new Map<string,typeof instrumentRows[number]>();for(const instrument of instrumentRows){const key=canonicalSymbol(instrument.symbol);if(!instruments.has(key)||instrument.caseId===target.id)instruments.set(key,instrument);}const response={id:target.id,mergedCaseIds:sourceIds,title:input.merge.title,caseType:input.merge.caseType,decisionCount:orderedDecisions.length,instrumentCount:instruments.size,caseUrl:`${publicBasePath}/decisions/cases/${target.id}`,auditRequestId,replayed:false};
    db.transaction(tx=>{for(const sourceId of sourceIds){tx.insert(schema.investmentCaseAliases).values({id:crypto.randomUUID(),sourceCaseId:sourceId,targetCaseId:target.id,reason:`用户确认合并为：${input.merge.title}`,auditRequestId,createdAt:now}).run();tx.update(schema.investmentCases).set({status:"merged",closedAt:now,updatedAt:now}).where(eq(schema.investmentCases.id,sourceId)).run();}for(const instrument of instruments.values())if(instrument.caseId!==target.id&&!instrumentRows.some(item=>item.caseId===target.id&&canonicalSymbol(item.symbol)===canonicalSymbol(instrument.symbol)))tx.insert(schema.caseInstruments).values({id:crypto.randomUUID(),caseId:target.id,symbol:instrument.symbol,name:instrument.name,role:input.merge.instrumentRoles[canonicalSymbol(instrument.symbol)]||instrument.role,addedAt:now,removedAt:null}).run();tx.update(schema.investmentCases).set({title:input.merge.title,caseType:input.merge.caseType,openedAt:cases.map(item=>item.openedAt).sort()[0],updatedAt:now}).where(eq(schema.investmentCases.id,target.id)).run();tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:agentClientId(request.headers["x-agent-client-id"]),operation:"investment_case.merge",idempotencyKey:input.idempotencyKey,requestHash,decisionId:null,responseJson:JSON.stringify(response),createdAt:now}).run();});return response;
  });

  app.post("/api/agent/v1/decisions/validate", async (request, reply) => {
    const parsed = agentDecisionValidationInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "决策数据不完整", code: "decision_invalid", issues: parsed.error.issues });
    try {
      return await agentDecisionPreview(db, owner, parsed.data.decision, options);
    } catch (error) {
      if (error instanceof InvestmentCaseError) return reply.code(409).send({ error: error.message, code: "investment_case_conflict" });
      throw error;
    }
  });

  app.post("/api/agent/v1/decisions", async (request, reply) => {
    const parsed = agentDecisionCommitInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Agent 决策请求不完整", code: "agent_request_invalid", issues: parsed.error.issues });
    const input = parsed.data;
    const requestHash = await sha256(stableJson(input));
    const existingRequest = await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId, owner), eq(schema.agentApiRequests.idempotencyKey, input.idempotencyKey))).limit(1).get();
    if (existingRequest) {
      if (existingRequest.requestHash !== requestHash) return reply.code(409).send({ error: "该幂等键已经用于另一份请求", code: "idempotency_conflict" });
      return reply.send({ ...JSON.parse(existingRequest.responseJson), replayed: true });
    }

    const preview = await agentDecisionPreview(db, owner, input.decision, options);
    if (input.mode === "finalized" && !preview.readiness.ready) {
      return reply.code(422).send({ error: "核心思考尚未完成", code: "decision_not_ready", ...preview.readiness });
    }

    try {
      const result = await createAgentDecision(db, owner, input, {
        clientId: agentClientId(request.headers["x-agent-client-id"]),
        requestHash,
        snapshot: preview.snapshot,
      },publicBasePath);
      return reply.code(201).send(result);
    } catch (error) {
      if (error instanceof InvestmentCaseError) return reply.code(409).send({ error: error.message, code: "investment_case_conflict" });
      const concurrentRequest = await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId, owner), eq(schema.agentApiRequests.idempotencyKey, input.idempotencyKey))).limit(1).get();
      if (concurrentRequest) {
        if (concurrentRequest.requestHash !== requestHash) return reply.code(409).send({ error: "该幂等键已经用于另一份请求", code: "idempotency_conflict" });
        return reply.send({ ...JSON.parse(concurrentRequest.responseJson), replayed: true });
      }
      throw error;
    }
  });

  app.post("/api/agent/v1/notifications", async (request, reply) => {
    if(!agentCan(agentRequestScopes.get(request),"notification:write"))return reply.code(403).send({error:"当前 Agent 授权不包含创建通知，请重新完成网页授权",code:"agent_scope_required",requiredScope:"journal:full_access"});
    const parsed=agentScheduledNotificationInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 定时提醒请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    const input=parsed.data;
    const now=options.notificationDependencies?.now?.()||new Date();
    if(new Date(input.notification.scheduledAt).getTime()<=now.getTime())return reply.code(409).send({error:"提醒时间已经过去，请重新询问用户未来时间",code:"scheduled_time_in_past"});
    if(input.notification.decisionId&&!await findDecision(db,input.notification.decisionId,owner))return reply.code(404).send({error:"关联决策不存在",code:"decision_not_found"});
    const requestHash=await sha256(stableJson(input));
    const existing=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
    if(existing){
      if(existing.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});
      return reply.send({...JSON.parse(existing.responseJson),replayed:true});
    }
    const id=crypto.randomUUID();const auditRequestId=crypto.randomUUID();
    const response={id,decisionId:input.notification.decisionId||null,created:true,status:"active",ruleType:"scheduled_once",scheduledAt:new Date(input.notification.scheduledAt).toISOString(),timeZone:input.notification.timeZone,notificationUrl:`${publicBasePath}/notifications`,auditRequestId,replayed:false};
    try{
      db.transaction(tx=>{
        insertNotificationRule(tx as AppDatabase,owner,id,input.notification,now.toISOString());
        tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:agentClientId(request.headers["x-agent-client-id"]),operation:"notification.create.scheduled_once",idempotencyKey:input.idempotencyKey,requestHash,decisionId:input.notification.decisionId||null,responseJson:JSON.stringify(response),createdAt:now.toISOString()}).run();
      });
      return reply.code(201).send(response);
    }catch(error){
      const concurrent=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
      if(concurrent&&concurrent.requestHash===requestHash)return reply.send({...JSON.parse(concurrent.responseJson),replayed:true});
      throw error;
    }
  });

  app.post<{Params:{id:string}}>("/api/agent/v1/decisions/:id/executions",async(request,reply)=>{
    if(!agentCan(agentRequestScopes.get(request),"execution:write"))return reply.code(403).send({error:"当前 Agent 授权不包含补录成交，请重新完成网页授权",code:"agent_scope_required",requiredScope:"journal:full_access"});
    const parsed=agentExecutionInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 成交请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    const input=parsed.data;
    const requestHash=await sha256(stableJson({decisionId:request.params.id,...input}));
    const existing=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
    if(existing){
      if(existing.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});
      return reply.send({...JSON.parse(existing.responseJson),replayed:true});
    }
    try{
      const result=await recordExecution(db,owner,request.params.id,input.execution,executionFxResolver,{clientId:agentClientId(request.headers["x-agent-client-id"]),idempotencyKey:input.idempotencyKey,requestHash},publicBasePath);
      return reply.code(201).send(result);
    }catch(error){
      const concurrent=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
      if(concurrent&&concurrent.requestHash===requestHash)return reply.send({...JSON.parse(concurrent.responseJson),replayed:true});
      if(error instanceof ExecutionWriteError)return reply.code(error.statusCode).send({error:error.message,code:error.code});
      throw error;
    }
  });

  app.post("/api/agent/v1/executions",async(request,reply)=>{
    if(!agentCan(agentRequestScopes.get(request),"execution:write"))return reply.code(403).send({error:"当前 Agent 授权不包含补录成交，请重新完成网页授权",code:"agent_scope_required",requiredScope:"journal:full_access"});
    const parsed=agentPostTradeExecutionInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 成交后补录请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    const input=parsed.data;
    const requestHash=await sha256(stableJson(input));
    const existing=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
    if(existing){
      if(existing.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});
      return reply.send({...JSON.parse(existing.responseJson),replayed:true});
    }
    try{
      const result=await recordPostTradeExecution(db,owner,input.trade,executionFxResolver,{clientId:agentClientId(request.headers["x-agent-client-id"]),idempotencyKey:input.idempotencyKey,requestHash},publicBasePath);
      return reply.code(201).send(result);
    }catch(error){
      const concurrent=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
      if(concurrent&&concurrent.requestHash===requestHash)return reply.send({...JSON.parse(concurrent.responseJson),replayed:true});
      if(error instanceof ExecutionWriteError)return reply.code(error.statusCode).send({error:error.message,code:error.code});
      throw error;
    }
  });

  app.post<{Params:{id:string}}>("/api/agent/v1/executions/:id/corrections",async(request,reply)=>{
    if(!agentCan(agentRequestScopes.get(request),"execution:write"))return reply.code(403).send({error:"当前 Agent 授权不包含成交更正，请重新完成网页授权",code:"agent_scope_required",requiredScope:"journal:full_access"});
    const parsed=agentExecutionCorrectionInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 成交更正请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    const input=parsed.data;const requestHash=await sha256(stableJson({executionId:request.params.id,...input}));
    const existingRequest=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
    if(existingRequest){if(existingRequest.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});return reply.send({...JSON.parse(existingRequest.responseJson),replayed:true});}
    try{
      const result=await correctExecution(db,owner,request.params.id,input,{clientId:agentClientId(request.headers["x-agent-client-id"]),requestHash});
      return reply.code(201).send(result);
    }catch(error){
      const concurrent=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
      if(concurrent&&concurrent.requestHash===requestHash)return reply.send({...JSON.parse(concurrent.responseJson),replayed:true});
      if(error instanceof ExecutionWriteError)return reply.code(error.statusCode).send({error:error.message,code:error.code});
      throw error;
    }
  });

  app.post<{Params:{id:string}}>("/api/agent/v1/executions/:id/attributions",async(request,reply)=>{
    if(!agentCan(agentRequestScopes.get(request),"execution:write"))return reply.code(403).send({error:"当前 Agent 授权不包含成交归属调整",code:"agent_scope_required",requiredScope:"journal:full_access"});
    const parsed=agentExecutionAttributionInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 成交归属请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    const input=parsed.data;const requestHash=await sha256(stableJson({executionId:request.params.id,...input}));
    const existingRequest=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
    if(existingRequest){if(existingRequest.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});return reply.send({...JSON.parse(existingRequest.responseJson),replayed:true});}
    const execution=await db.select().from(schema.executions).where(eq(schema.executions.id,request.params.id)).limit(1).get();
    if(!execution||!await findDecision(db,execution.decisionId,owner))return reply.code(404).send({error:"成交不存在",code:"execution_not_found"});
    const targetDecision=await findDecision(db,input.attribution.effectiveDecisionId,owner);if(!targetDecision)return reply.code(404).send({error:"目标决策不存在",code:"decision_not_found"});
    const targetLeg=await db.select().from(schema.decisionLegs).where(and(eq(schema.decisionLegs.id,input.attribution.effectiveDecisionLegId),eq(schema.decisionLegs.decisionId,targetDecision.id))).limit(1).get();
    if(!targetLeg)return reply.code(409).send({error:"目标 Leg 不属于目标决策",code:"decision_leg_not_found"});
    const targetCase=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,input.attribution.effectiveCaseId),eq(schema.investmentCases.userId,owner))).limit(1).get();if(!targetCase)return reply.code(404).send({error:"目标案例不存在",code:"investment_case_not_found"});
    const caseAlias=targetDecision.caseId&&targetDecision.caseId!==targetCase.id?await db.select().from(schema.investmentCaseAliases).where(and(eq(schema.investmentCaseAliases.sourceCaseId,targetDecision.caseId),eq(schema.investmentCaseAliases.targetCaseId,targetCase.id))).limit(1).get():null;
    if(targetDecision.caseId!==targetCase.id&&!caseAlias)return reply.code(409).send({error:"目标决策不属于目标案例或其已审计别名",code:"investment_case_conflict"});
    const originalDecision=await findDecision(db,execution.decisionId,owner);const originalLeg=execution.decisionLegId?await db.select().from(schema.decisionLegs).where(eq(schema.decisionLegs.id,execution.decisionLegId)).limit(1).get():null;
    const originalSymbol=originalLeg?.symbol||originalDecision!.symbol;if(canonicalSymbol(originalSymbol)!==canonicalSymbol(targetLeg.symbol))return reply.code(409).send({error:"目标 Leg 标的不匹配原成交",code:"execution_symbol_mismatch"});
    const before=execution.portfolioBeforeSnapshotId?await snapshotById(db,execution.portfolioBeforeSnapshotId,owner):null;if(!before)return reply.code(409).send({error:"找不到成交前快照，无法验证持仓影响",code:"execution_before_snapshot_missing"});
    if(!execution.accountKey)return reply.code(409).send({error:"历史成交缺少券商账户，无法验证持仓影响",code:"execution_account_missing"});
    const historicalInput={side:execution.side,accountKey:execution.accountKey,executedAt:execution.executedAt,price:execution.price,quantity:execution.quantity,instrumentType:execution.instrumentType,contractMultiplier:execution.contractMultiplier,fees:execution.fees,note:execution.note} as ExecutionInput;
    try{const derivedEffect=derivePositionEffect(before,execution.accountKey,targetLeg.symbol,historicalInput);if(derivedEffect!==input.attribution.positionEffect)throw new ExecutionWriteError(`归属声明的持仓影响 ${input.attribution.positionEffect} 与历史快照计算结果 ${derivedEffect} 不一致`,409,"position_effect_mismatch");validateLifecycle(input.attribution.lifecycleRole,derivedEffect,historicalInput);await validateExecutionPlanSource(db,targetDecision,targetLeg,input.attribution.lifecycleRole,input.attribution.planSource);}catch(error){if(error instanceof ExecutionWriteError)return reply.code(error.statusCode).send({error:error.message,code:error.code});throw error;}
    const now=new Date().toISOString(),id=crypto.randomUUID(),auditRequestId=crypto.randomUUID();
    const response={id,executionId:execution.id,...input.attribution,auditRequestId,replayed:false};
    db.transaction(tx=>{tx.insert(schema.executionAttributions).values({id,executionId:execution.id,effectiveDecisionId:targetDecision.id,effectiveDecisionLegId:targetLeg.id,effectiveCaseId:targetCase.id,lifecycleRole:input.attribution.lifecycleRole,positionEffect:input.attribution.positionEffect,planSourceType:input.attribution.planSource?.type||null,planSourceId:input.attribution.planSource?.id||null,planSourceVersion:input.attribution.planSource?.version||null,reason:input.attribution.reason,auditRequestId,createdAt:now}).run();tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:agentClientId(request.headers["x-agent-client-id"]),operation:"execution.attribution.create",idempotencyKey:input.idempotencyKey,requestHash,decisionId:targetDecision.id,responseJson:JSON.stringify(response),createdAt:now}).run();});
    return reply.code(201).send(response);
  });

  app.post("/api/agent/v1/cash-ledger/deposits",async(request,reply)=>{
    if(!agentCan(agentRequestScopes.get(request),"cash:write"))return reply.code(403).send({error:"当前 Agent 授权不包含现金流水写入，请重新完成网页授权",code:"agent_scope_required",requiredScope:"journal:full_access"});
    const parsed=agentCashDepositInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 现金入金请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    const input=parsed.data;const requestHash=await sha256(stableJson(input));
    const existing=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
    if(existing){if(existing.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});return reply.send({...JSON.parse(existing.responseJson),replayed:true});}
    try{return reply.code(201).send(await recordCashDeposit(db,owner,input.deposit,{clientId:agentClientId(request.headers["x-agent-client-id"]),idempotencyKey:input.idempotencyKey,requestHash,source:"agent_api"}));}
    catch(error){
      const concurrent=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
      if(concurrent&&concurrent.requestHash===requestHash)return reply.send({...JSON.parse(concurrent.responseJson),replayed:true});
      if(error instanceof ExecutionWriteError)return reply.code(error.statusCode).send({error:error.message,code:error.code});throw error;
    }
  });

  app.post("/api/agent/v1/decisions/archive-drafts",async(request,reply)=>{
    const parsed=agentDraftArchiveInputSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({error:"Agent 草稿归档请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    const input=parsed.data;const requestHash=await sha256(stableJson(input));const existing=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();if(existing){if(existing.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});return reply.send({...JSON.parse(existing.responseJson),replayed:true});}
    const ids=input.drafts.map(item=>item.id);if(new Set(ids).size!==ids.length)return reply.code(400).send({error:"草稿 ID 不得重复",code:"agent_request_invalid"});const rows=await db.select().from(schema.decisions).where(and(eq(schema.decisions.userId,owner),inArray(schema.decisions.id,ids))).all();if(rows.length!==ids.length)return reply.code(404).send({error:"部分待归档草稿不存在",code:"decision_not_found"});if(rows.some(row=>row.status!=="draft"))return reply.code(409).send({error:"只能归档仍为 draft 的决策",code:"draft_archive_conflict"});
    for(const row of rows){const executionRows=await db.select().from(schema.executions).where(eq(schema.executions.decisionId,row.id)).all();for(const execution of executionRows){const attribution=await db.select().from(schema.executionAttributions).where(eq(schema.executionAttributions.executionId,execution.id)).orderBy(desc(schema.executionAttributions.createdAt)).limit(1).get();if(!attribution||attribution.effectiveDecisionId===row.id)return reply.code(409).send({error:`草稿 ${row.id} 仍有未归一成交 ${execution.id}`,code:"draft_archive_execution_unattributed"});}}
    const now=new Date().toISOString(),auditRequestId=crypto.randomUUID();const response={archivedDrafts:input.drafts.map(item=>({id:item.id,status:"voided",reason:item.reason})),auditRequestId,replayed:false};
    db.transaction(tx=>{for(const item of input.drafts){const existingAmendments=tx.select().from(schema.decisionAmendments).where(eq(schema.decisionAmendments.decisionId,item.id)).all();const version=Math.max(0,...existingAmendments.map(amendment=>amendment.version))+1;tx.insert(schema.decisionAmendments).values({id:crypto.randomUUID(),decisionId:item.id,amendmentType:"draft_archived",version,payloadJson:JSON.stringify({priorStatus:"draft",status:"voided"}),reason:item.reason,auditRequestId,createdAt:now}).run();tx.update(schema.decisions).set({status:"voided",voidedAt:now,voidReason:item.reason,updatedAt:now}).where(and(eq(schema.decisions.id,item.id),eq(schema.decisions.status,"draft"))).run();}tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:agentClientId(request.headers["x-agent-client-id"]),operation:"decision.archive_drafts",idempotencyKey:input.idempotencyKey,requestHash,decisionId:null,responseJson:JSON.stringify(response),createdAt:now}).run();});return reply.code(200).send(response);
  });

  app.post("/api/agent/v1/decisions/cleanup-drafts",async(request,reply)=>{
    const parsed=agentDraftCleanupInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"Agent 草稿清理请求不完整",code:"agent_request_invalid",issues:parsed.error.issues});
    const input=parsed.data;
    const requestHash=await sha256(stableJson(input));
    const existingRequest=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,input.idempotencyKey))).limit(1).get();
    if(existingRequest){
      if(existingRequest.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份请求",code:"idempotency_conflict"});
      return reply.send({...JSON.parse(existingRequest.responseJson),replayed:true});
    }
    const requestedIds=[...new Set(input.draftIds)];
    const allDecisions=await db.select().from(schema.decisions).where(eq(schema.decisions.userId,owner)).orderBy(schema.decisions.createdAt).all();
    const rows=requestedIds.map(id=>allDecisions.find(row=>row.id===id));
    if(rows.some(row=>!row))return reply.code(404).send({error:"部分待删除草稿不存在",code:"decision_not_found"});
    if(rows.some(row=>row?.status!=="draft"))return reply.code(409).send({error:"只能删除草稿，正式或已作废决策不会被清理",code:"draft_cleanup_conflict"});
    for(const id of requestedIds){
      const [execution,review,correction,notification]=await Promise.all([
        db.select({id:schema.executions.id}).from(schema.executions).where(eq(schema.executions.decisionId,id)).limit(1).get(),
        db.select({id:schema.reviews.id}).from(schema.reviews).where(eq(schema.reviews.decisionId,id)).limit(1).get(),
        db.select({id:schema.corrections.id}).from(schema.corrections).where(eq(schema.corrections.decisionId,id)).limit(1).get(),
        db.select({id:schema.notificationRules.id}).from(schema.notificationRules).where(eq(schema.notificationRules.decisionId,id)).limit(1).get(),
      ]);
      if(execution||review||correction||notification)return reply.code(409).send({error:`草稿 ${id} 已有关联记录，不能删除`,code:"draft_cleanup_conflict"});
    }
    const deletedSet=new Set(requestedIds);
    const pointerRepairs=allDecisions.filter(row=>row.priorDecisionId&&deletedSet.has(row.priorDecisionId)&&!deletedSet.has(row.id)).map(row=>{
      const prior=allDecisions.filter(candidate=>candidate.caseId===row.caseId&&(candidate.status==="finalized"||candidate.status==="failed")&&candidate.id!==row.id&&candidate.createdAt<row.createdAt).at(-1)||null;
      return {decisionId:row.id,priorDecisionId:prior?.id||null,relationType:prior?row.relationType:"initial"};
    });
    const auditRequestId=crypto.randomUUID();const now=new Date().toISOString();
    const response={deletedDraftIds:requestedIds,pointerRepairs,auditRequestId,replayed:false};
    db.transaction(tx=>{
      for(const repair of pointerRepairs)tx.update(schema.decisions).set({priorDecisionId:repair.priorDecisionId,relationType:repair.relationType,updatedAt:now}).where(and(eq(schema.decisions.id,repair.decisionId),eq(schema.decisions.userId,owner))).run();
      for(const id of requestedIds){
        tx.delete(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.decisionId,id))).run();
        tx.delete(schema.decisionLegs).where(eq(schema.decisionLegs.decisionId,id)).run();
        tx.delete(schema.decisions).where(and(eq(schema.decisions.id,id),eq(schema.decisions.userId,owner),eq(schema.decisions.status,"draft"))).run();
      }
      tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:agentClientId(request.headers["x-agent-client-id"]),operation:"decision.cleanup_drafts",idempotencyKey:input.idempotencyKey,requestHash,decisionId:null,responseJson:JSON.stringify(response),createdAt:now}).run();
    });
    return reply.code(200).send(response);
  });

  app.get("/api/asset-accounts",async()=>{
    const portfolio=await currentPortfolio(db,owner);
    const items=await assetAccountsView(db,owner,portfolio);
    await backfillBrokerageSnapshotLinks(db,owner);
    return {items};
  });

  app.post("/api/asset-accounts",async(request,reply)=>{
    const parsed=assetAccountCreateSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"资产账户数据不完整",issues:parsed.error.issues});
    const now=new Date().toISOString();
    const accountKey=parsed.data.accountKey||`asset-${crypto.randomUUID()}`;
    const existing=await db.select().from(schema.assetAccounts).where(and(eq(schema.assetAccounts.userId,owner),eq(schema.assetAccounts.accountKey,accountKey))).limit(1).get();
    if(existing)return reply.code(409).send({error:"账户标识已存在",code:"asset_account_key_conflict"});
    const row={id:crypto.randomUUID(),userId:owner,accountKey,accountType:parsed.data.accountType,institution:parsed.data.institution,name:parsed.data.name,baseCurrency:parsed.data.baseCurrency,valuationMode:parsed.data.valuationMode,includeInTotalAssets:parsed.data.includeInTotalAssets,staleAfterDays:parsed.data.staleAfterDays??null,sortOrder:parsed.data.sortOrder,createdAt:now,updatedAt:now,archivedAt:null};
    const portfolio=await currentPortfolio(db,owner);
    const brokerageInput=parsed.data.accountType==="brokerage"
      ?portfolioInputSchema.parse({
        currency:portfolio?.currency||parsed.data.baseCurrency,
        source:"manual",
        accounts:[
          ...(portfolio?.accounts||[]).map(account=>({
            accountKey:account.account_key,
            name:account.name,
            cashValue:account.cash_value,
            cashCurrency:account.cash_currency,
            positions:account.positions.map(position=>({
              symbol:position.symbol,
              name:position.name,
              quantity:position.quantity,
              costPrice:position.cost_price,
              price:position.price,
              quoteMode:position.quote_mode,
              instrumentType:position.instrument_type,
              contractMultiplier:position.contract_multiplier,
              currency:position.currency,
              sector:position.sector||"",
            })),
          })),
          {accountKey,name:parsed.data.name,cashValue:0,cashCurrency:parsed.data.baseCurrency,positions:[]},
        ],
      })
      :null;
    const snapshotId=brokerageInput?crypto.randomUUID():null;
    db.transaction(tx=>{
      tx.insert(schema.assetAccounts).values(row).run();
      if(brokerageInput&&snapshotId){
        upsertCurrentPortfolio(tx,brokerageInput,owner,now,portfolio&&"quotes_updated_at" in portfolio?String(portfolio.quotes_updated_at||"")||null:null,snapshotId,"manual");
        insertPortfolioSnapshot(tx,brokerageInput,owner,"manual",now,snapshotId);
      }
    });
    if(snapshotId){
      await backfillBrokerageSnapshotLinks(db,owner,snapshotId);
      await recordCurrentTotalAssetsSnapshot(db,owner,marketFxNow,"brokerage_account_create");
    }
    return reply.code(201).send(row);
  });

  app.patch<{Params:{accountId:string}}>("/api/asset-accounts/:accountId",async(request,reply)=>{
    const parsed=assetAccountUpdateSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"账户修改内容不完整",issues:parsed.error.issues});
    const account=await ownedAssetAccount(db,owner,request.params.accountId);
    if(!account)return reply.code(404).send({error:"资产账户不存在"});
    const updatedAt=new Date().toISOString();
    let renamedSnapshotId:string|null=null;
    if(account.accountType==="brokerage"&&parsed.data.name&&parsed.data.name!==account.name){
      const currentRow=await db.select().from(schema.currentPortfolioStates).where(eq(schema.currentPortfolioStates.userId,owner)).limit(1).get();
      const stored=currentRow?parseCurrentPortfolioJson(currentRow.portfolioJson):null;
      if(!stored)return reply.code(409).send({error:"当前投资组合状态无法读取",code:"portfolio_state_missing"});
      const input=portfolioInputSchema.parse({...stored.input,accounts:stored.input.accounts.map(item=>item.accountKey===account.accountKey?{...item,name:parsed.data.name!}:item)});
      renamedSnapshotId=crypto.randomUUID();
      db.transaction(tx=>{
        tx.update(schema.assetAccounts).set({...parsed.data,updatedAt}).where(eq(schema.assetAccounts.id,account.id)).run();
        upsertCurrentPortfolio(tx,input,owner,updatedAt,currentRow?.quotesUpdatedAt||null,renamedSnapshotId!,"manual");
        insertPortfolioSnapshot(tx,input,owner,"manual",updatedAt,renamedSnapshotId!);
      });
      await backfillBrokerageSnapshotLinks(db,owner,renamedSnapshotId);
    }else db.update(schema.assetAccounts).set({...parsed.data,updatedAt}).where(eq(schema.assetAccounts.id,account.id)).run();
    await recordCurrentTotalAssetsSnapshot(db,owner,marketFxNow,"asset_account_settings");
    return reply.send({...account,...parsed.data,updatedAt});
  });

  app.post<{Params:{accountId:string}}>("/api/asset-accounts/:accountId/archive",async(request,reply)=>{
    const account=await ownedAssetAccount(db,owner,request.params.accountId);
    if(!account)return reply.code(404).send({error:"资产账户不存在"});
    if(account.accountType==="brokerage"){
      const portfolio=await currentPortfolio(db,owner);
      const linked=portfolio?.accounts.find(item=>item.account_key===account.accountKey);
      if(linked)return reply.code(409).send({error:"券商账户仍属于当前投资组合，请保留账户或先迁移其持仓与现金",code:"brokerage_account_still_linked"});
    }
    const archivedAt=new Date().toISOString();
    db.update(schema.assetAccounts).set({archivedAt,updatedAt:archivedAt}).where(eq(schema.assetAccounts.id,account.id)).run();
    await recordCurrentTotalAssetsSnapshot(db,owner,marketFxNow,"asset_account_archive");
    return {id:account.id,archivedAt};
  });

  app.post<{Params:{accountId:string}}>("/api/asset-accounts/:accountId/manual-assets",async(request,reply)=>{
    const parsed=manualAssetCreateSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"手工资产数据不完整",issues:parsed.error.issues});
    const account=await ownedAssetAccount(db,owner,request.params.accountId);
    if(!account)return reply.code(404).send({error:"资产账户不存在"});
    if(account.valuationMode!=="manual")return reply.code(409).send({error:"券商账户不能添加手工资产",code:"manual_asset_not_allowed"});
    const now=new Date().toISOString(),assetId=crypto.randomUUID();
    db.transaction(tx=>{
      tx.insert(schema.manualAssets).values({id:assetId,accountId:account.id,name:parsed.data.name,assetType:parsed.data.assetType,currency:parsed.data.currency,note:parsed.data.note,createdAt:now,updatedAt:now,archivedAt:null}).run();
      if(parsed.data.initialValue!=null)tx.insert(schema.manualAssetValuations).values({id:crypto.randomUUID(),manualAssetId:assetId,value:parsed.data.initialValue,currency:parsed.data.currency,asOf:parsed.data.asOf||now,recordedAt:now,source:"manual",note:"",idempotencyKey:null}).run();
    });
    if(parsed.data.initialValue!=null)await recordCurrentTotalAssetsSnapshot(db,owner,marketFxNow,"manual_asset_create");
    return reply.code(201).send({id:assetId,accountId:account.id,...parsed.data,createdAt:now,updatedAt:now});
  });

  app.patch<{Params:{assetId:string}}>("/api/manual-assets/:assetId",async(request,reply)=>{
    const parsed=manualAssetUpdateSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"手工资产修改内容不完整",issues:parsed.error.issues});
    const owned=await ownedManualAsset(db,owner,request.params.assetId);
    if(!owned)return reply.code(404).send({error:"手工资产不存在"});
    const updatedAt=new Date().toISOString();
    db.update(schema.manualAssets).set({...parsed.data,updatedAt}).where(eq(schema.manualAssets.id,owned.asset.id)).run();
    return {...owned.asset,...parsed.data,updatedAt};
  });

  app.post<{Params:{assetId:string}}>("/api/manual-assets/:assetId/archive",async(request,reply)=>{
    const owned=await ownedManualAsset(db,owner,request.params.assetId);
    if(!owned)return reply.code(404).send({error:"手工资产不存在"});
    const archivedAt=new Date().toISOString();
    db.update(schema.manualAssets).set({archivedAt,updatedAt:archivedAt}).where(eq(schema.manualAssets.id,owned.asset.id)).run();
    await recordCurrentTotalAssetsSnapshot(db,owner,marketFxNow,"manual_asset_archive");
    return {id:owned.asset.id,archivedAt};
  });

  app.post<{Params:{assetId:string}}>("/api/manual-assets/:assetId/valuations",async(request,reply)=>{
    const parsed=manualAssetValuationInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"估值数据不完整",issues:parsed.error.issues});
    const owned=await ownedManualAsset(db,owner,request.params.assetId);
    if(!owned)return reply.code(404).send({error:"手工资产不存在"});
    if(parsed.data.idempotencyKey){
      const prior=await db.select().from(schema.manualAssetValuations).where(and(eq(schema.manualAssetValuations.manualAssetId,owned.asset.id),eq(schema.manualAssetValuations.idempotencyKey,parsed.data.idempotencyKey))).limit(1).get();
      if(prior){
        const identical=prior.value===parsed.data.value&&prior.currency===parsed.data.currency&&prior.asOf===parsed.data.asOf&&prior.note===parsed.data.note;
        if(!identical)return reply.code(409).send({error:"该幂等键已经用于另一份估值",code:"idempotency_conflict"});
        return reply.send({...prior,replayed:true});
      }
    }
    const recordedAt=new Date().toISOString();
    const row={id:crypto.randomUUID(),manualAssetId:owned.asset.id,value:parsed.data.value,currency:parsed.data.currency,asOf:parsed.data.asOf,recordedAt,source:"manual",note:parsed.data.note,idempotencyKey:parsed.data.idempotencyKey||null};
    db.insert(schema.manualAssetValuations).values(row).run();
    db.update(schema.manualAssets).set({currency:parsed.data.currency,updatedAt:recordedAt}).where(eq(schema.manualAssets.id,owned.asset.id)).run();
    await recordCurrentTotalAssetsSnapshot(db,owner,marketFxNow,"manual_valuation");
    return reply.code(201).send({...row,replayed:false});
  });

  app.post("/api/assets/import/preview",async(request,reply)=>{
    const parsed=manualAssetImportPreviewSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"导入草稿内容不完整",issues:parsed.error.issues});
    const account=await ownedAssetAccount(db,owner,parsed.data.accountId);
    if(!account)return reply.code(404).send({error:"资产账户不存在"});
    if(account.valuationMode!=="manual")return reply.code(409).send({error:"券商账户不能导入手工余额",code:"manual_asset_not_allowed"});
    const draft=parseManualAssetImportText(parsed.data.text);
    return {accountId:account.id,localOnly:true,items:draft.items,warnings:draft.warnings};
  });

  app.post("/api/assets/import/commit",async(request,reply)=>{
    const parsed=manualAssetImportCommitSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"导入请求不完整或尚未确认",issues:parsed.error.issues});
    const account=await ownedAssetAccount(db,owner,parsed.data.accountId);
    if(!account)return reply.code(404).send({error:"资产账户不存在"});
    if(account.valuationMode!=="manual")return reply.code(409).send({error:"券商账户不能导入手工余额",code:"manual_asset_not_allowed"});
    const requestHash=createHash("sha256").update(stableJson({owner,accountId:account.id,items:parsed.data.items})).digest("hex");
    const priorRequest=await db.select().from(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.idempotencyKey,parsed.data.idempotencyKey))).limit(1).get();
    if(priorRequest){
      if(priorRequest.requestHash!==requestHash)return reply.code(409).send({error:"该幂等键已经用于另一份导入草稿",code:"idempotency_conflict"});
      return reply.send({...JSON.parse(priorRequest.responseJson),replayed:true,createdCount:0});
    }
    const batchHash=requestHash;
    const now=new Date().toISOString();
    const rows=parsed.data.items.map((item,index)=>({
      assetId:`asset-import-${batchHash.slice(0,20)}-${index}`,
      valuationId:`valuation-import-${batchHash.slice(0,20)}-${index}`,
      item,
      idempotencyKey:`${parsed.data.idempotencyKey}:${index}`,
    }));
    const response={accountId:account.id,batchHash,createdCount:rows.length,itemIds:rows.map(row=>row.assetId),replayed:false};
    db.transaction(tx=>{
      for(const row of rows){
        tx.insert(schema.manualAssets).values({id:row.assetId,accountId:account.id,name:row.item.name,assetType:row.item.assetType,currency:row.item.currency,note:row.item.note,createdAt:now,updatedAt:now,archivedAt:null}).onConflictDoNothing().run();
        tx.insert(schema.manualAssetValuations).values({id:row.valuationId,manualAssetId:row.assetId,value:row.item.value,currency:row.item.currency,asOf:row.item.asOf,recordedAt:now,source:"local_import",note:row.item.note,idempotencyKey:row.idempotencyKey}).onConflictDoNothing().run();
      }
      tx.insert(schema.agentApiRequests).values({id:crypto.randomUUID(),userId:owner,clientId:"local-web",operation:"manual_asset.import",idempotencyKey:parsed.data.idempotencyKey,requestHash,decisionId:null,responseJson:JSON.stringify(response),createdAt:now}).run();
    });
    await recordCurrentTotalAssetsSnapshot(db,owner,marketFxNow,"local_asset_import");
    return reply.code(201).send(response);
  });

  app.get<{Querystring:{currency?:string}}>("/api/assets/overview",async(request,reply)=>{
    const currency=normalizeAssetCurrency(request.query.currency);
    if(!currency)return reply.code(400).send({error:"展示币种必须是 CNY、HKD 或 USD"});
    const portfolio=await currentPortfolio(db,owner);
    let fx:AssetFx|null=null;
    try{fx=await cachedMarketFx(db,marketFxFetcher,marketFxNow()) as AssetFx;}catch{fx=null;}
    return totalAssetsOverview(db,owner,portfolio,fx,currency,marketFxNow());
  });

  app.get("/api/assets/history",async()=>({items:await totalAssetHistory(db,owner)}));

  app.post<{Body:{currency?:string}}>("/api/assets/snapshots",async(request,reply)=>{
    const currency=normalizeAssetCurrency(request.body?.currency);
    if(!currency)return reply.code(400).send({error:"展示币种必须是 CNY、HKD 或 USD"});
    const portfolio=await currentPortfolio(db,owner);
    let fx:AssetFx|null=null;
    try{fx=await cachedMarketFx(db,marketFxFetcher,marketFxNow()) as AssetFx;}catch{fx=null;}
    const overview=await totalAssetsOverview(db,owner,portfolio,fx,currency,marketFxNow());
    const snapshotId=db.transaction(tx=>insertTotalAssetSnapshot(tx,owner,overview,"manual_snapshot",marketFxNow().toISOString()));
    return reply.code(201).send({snapshotId,overview});
  });

  app.put<{Params:{accountId:string}}>("/api/portfolio/accounts/:accountId",async(request,reply)=>{
    const parsed=brokerageAccountUpdateSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"券商账户数据不完整",issues:parsed.error.issues});
    const target=await ownedAssetAccount(db,owner,request.params.accountId);
    if(!target)return reply.code(404).send({error:"资产账户不存在"});
    if(target.accountType!=="brokerage")return reply.code(409).send({error:"只有券商账户可以维护证券持仓",code:"brokerage_account_required"});
    const row=await db.select().from(schema.currentPortfolioStates).where(eq(schema.currentPortfolioStates.userId,owner)).limit(1).get();
    if(!row)return reply.code(409).send({error:"请先建立投资组合"});
    const stored=parseCurrentPortfolioJson(row.portfolioJson);
    if(!stored)return reply.code(409).send({error:"当前投资组合状态无法读取"});
    if(stored.snapshotId!==parsed.data.expectedPortfolioVersion)return reply.code(409).send({error:"投资组合已发生变化，请刷新后重试",code:"portfolio_version_conflict",latestPortfolioVersion:stored.snapshotId});
    const accountIndex=stored.input.accounts.findIndex(account=>account.accountKey===target.accountKey);
    if(accountIndex<0)return reply.code(409).send({error:"当前投资组合中找不到该券商账户"});
    const accounts=stored.input.accounts.map((account,index)=>index===accountIndex?{accountKey:target.accountKey,name:parsed.data.name,cashValue:parsed.data.cashValue,cashCurrency:parsed.data.cashCurrency,positions:parsed.data.positions}:account);
    const input=portfolioInputSchema.parse({...stored.input,source:"manual",accounts});
    const now=new Date().toISOString(),snapshotId=crypto.randomUUID();
    db.transaction(tx=>{upsertCurrentPortfolio(tx,input,owner,now,now,snapshotId,"manual");insertPortfolioSnapshot(tx,input,owner,"manual",now,snapshotId);});
    await ensureBrokerageAssetAccounts(db,owner,await currentPortfolio(db,owner));
    await backfillBrokerageSnapshotLinks(db,owner,snapshotId);
    await recordCurrentTotalAssetsSnapshot(db,owner,marketFxNow,"brokerage_account_update");
    return reply.send(await currentPortfolio(db,owner));
  });

  app.get("/api/portfolio/history",async()=>({items:await snapshotHistory(db,owner)}));

  app.post("/api/portfolio/history/overwrite",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"历史快照修正只能在本机执行"});
    const body=request.body as Record<string,unknown>|null;
    const sourceSnapshotId=String(body?.sourceSnapshotId||"");
    const createAt=String(body?.createAt||"");
    const confirmed=Boolean((body?.confirmation as Record<string,unknown>|undefined)?.overwrite);
    if(!sourceSnapshotId||!/^\d{4}-\d{2}-\d{2}T/.test(createAt)||!confirmed)return reply.code(400).send({error:"历史快照修正参数不完整或未确认强制覆盖"});
    const source=await snapshotById(db,sourceSnapshotId,owner);
    if(!source)return reply.code(404).send({error:"作为模板的历史快照不存在"});
    if(createAt>=source.created_at)return reply.code(400).send({error:"新增历史快照时间必须早于模板快照"});
    const existing=await db.select().from(schema.portfolioSnapshots).where(eq(schema.portfolioSnapshots.userId,owner)).all();
    if(existing.some(item=>item.createdAt===createAt))return reply.code(409).send({error:"指定时间已经存在历史快照"});
    const targetIds=existing.filter(item=>item.createdAt<source.created_at).map(item=>item.id);
    const createdSnapshotId=crypto.randomUUID();
    const cloneInto=(tx:AppDatabase,snapshotId:string,createdAt:string,sourceLabel:string)=>{
      tx.update(schema.portfolioSnapshots).set({totalValue:source.total_value,cashValue:source.cash_value,currency:source.currency,source:sourceLabel,createdAt}).where(and(eq(schema.portfolioSnapshots.id,snapshotId),eq(schema.portfolioSnapshots.userId,owner))).run();
      tx.delete(schema.snapshotPositions).where(eq(schema.snapshotPositions.snapshotId,snapshotId)).run();
      tx.delete(schema.snapshotAccounts).where(eq(schema.snapshotAccounts.snapshotId,snapshotId)).run();
      const accountIds=new Map<string,string>();
      for(const account of source.accounts){
        const id=crypto.randomUUID();accountIds.set(account.id,id);
        tx.insert(schema.snapshotAccounts).values({id,snapshotId,accountKey:account.account_key,name:account.name,cashValue:account.cash_value,cashCurrency:account.cash_currency}).run();
      }
      for(const position of source.positions)tx.insert(schema.snapshotPositions).values({id:crypto.randomUUID(),snapshotId,accountId:position.account_id?accountIds.get(position.account_id)||null:null,symbol:position.symbol,name:position.name,quantity:position.quantity,costPrice:position.cost_price??null,price:position.price,quoteMode:position.quote_mode,instrumentType:position.instrument_type,contractMultiplier:position.contract_multiplier,marketValue:position.market_value,weight:position.weight,currency:position.currency,sector:position.sector||null}).run();
    };
    db.transaction(tx=>{
      for(const target of existing.filter(item=>targetIds.includes(item.id)))cloneInto(tx,target.id,target.createdAt,"historical_correction");
      tx.insert(schema.portfolioSnapshots).values({id:createdSnapshotId,userId:owner,totalValue:source.total_value,cashValue:source.cash_value,currency:source.currency,source:"historical_correction",createdAt:createAt}).run();
      cloneInto(tx,createdSnapshotId,createAt,"historical_correction");
    });
    return reply.code(200).send({sourceSnapshotId,overwrittenSnapshotIds:targetIds,createdSnapshotId,createdAt:createAt,templateCreatedAt:source.created_at});
  });

  app.post("/api/portfolio/snapshots", async (request, reply) => {
    const parsed = portfolioInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "组合数据不完整", issues: parsed.error.issues });

    const totals = portfolioTotals(parsed.data);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.transaction((tx) => {
      upsertCurrentPortfolio(tx,parsed.data,owner,now,now,id,parsed.data.source);
      tx.insert(schema.portfolioSnapshots).values({
        id,
        userId: owner,
        totalValue: totals.totalValue,
        cashValue: parsed.data.cashValue,
        currency: parsed.data.currency,
        source: parsed.data.source,
        createdAt: now,
      }).run();
      const accountRows = totals.accounts.map((account) => ({ account, id: crypto.randomUUID() }));
      tx.insert(schema.snapshotAccounts).values(accountRows.map(({ account, id: accountId }) => ({
        id: accountId,
        snapshotId: id,
        accountKey: account.accountKey || crypto.randomUUID(),
        name: account.name,
        cashValue: account.cashValue,
        cashCurrency: account.cashCurrency,
      }))).run();
      const positionRows = accountRows.flatMap(({ account, id: accountId }) => account.positions.map((item) => ({
          id: crypto.randomUUID(),
          snapshotId: id,
          accountId,
          symbol: item.symbol,
          name: item.name,
          quantity: item.quantity,
          costPrice: item.costPrice ?? null,
          price: item.price,
          quoteMode:item.quoteMode,
          instrumentType:item.instrumentType,
          contractMultiplier:item.contractMultiplier,
          marketValue: item.marketValue,
          weight: item.weight,
          currency: item.currency,
          sector: item.sector || null,
      })));
      if (positionRows.length) tx.insert(schema.snapshotPositions).values(positionRows).run();
    });
    const portfolio=await currentPortfolio(db,owner);
    await ensureBrokerageAssetAccounts(db,owner,portfolio);
    await backfillBrokerageSnapshotLinks(db,owner,id);
    await recordCurrentTotalAssetsSnapshot(db,owner,marketFxNow,"portfolio_snapshot");
    return reply.code(201).send(portfolio);
  });

  app.post("/api/decisions", async (request, reply) => {
    const parsed = decisionInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "决策数据不完整", issues: parsed.error.issues });

    const snapshot = await latestSnapshot(db, owner);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    let caseLink:Awaited<ReturnType<typeof resolveInvestmentCase>>;
    try{caseLink=await resolveInvestmentCase(db,owner,parsed.data,now);}catch(error){if(error instanceof InvestmentCaseError)return reply.code(409).send({error:error.message});throw error;}
    await db.insert(schema.decisions).values({
      id,
      userId: owner,
      snapshotId: snapshot?.id || null,
      caseId:caseLink.caseId,
      priorDecisionId:caseLink.priorDecisionId,
      relationType:caseLink.relationType,
      status: "draft",
      company: parsed.data.company,
      symbol: parsed.data.symbol,
      action: parsed.data.action,
      decisionDate: parsed.data.decisionDate,
      targetWeight: parsed.data.targetWeight ?? null,
      planPriceMin: parsed.data.planPriceMin ?? null,
      planPriceMax: parsed.data.planPriceMax ?? null,
      planQuantity: parsed.data.planQuantity ?? null,
      executionDeadline: parsed.data.executionDeadline || null,
      cancelConditions: parsed.data.cancelConditions,
      stopLossPlanJson: parsed.data.stopLossPlan?.enabled ? JSON.stringify(parsed.data.stopLossPlan) : null,
      questionnaireVersion: QUESTIONNAIRE_VERSION,
      answersJson: JSON.stringify(parsed.data.answers),
      nextReviewAt: parsed.data.nextReviewAt || null,
      createdAt: now,
      updatedAt: now,
    }).run();
    await syncDecisionStructure(db,owner,id,caseLink.caseId,parsed.data,now);
    return reply.code(201).send({ id, status: "draft", readiness: decisionReadiness(parsed.data) });
  });

  app.put<{ Params: { id: string } }>("/api/decisions/:id", async (request, reply) => {
    const existing = await findDecision(db, request.params.id, owner);
    if (!existing) return reply.code(404).send({ error: "决策不存在" });
    if (existing.status === "voided") return reply.code(409).send({ error: "已作废决策不可修改" });
    const firstExecution=existing.recordingMode!=="post_trade"?await db.select({id:schema.executions.id}).from(schema.executions).where(eq(schema.executions.decisionId,existing.id)).limit(1).get():null;
    if(firstExecution)return reply.code(409).send({error:"已有实际成交，决策已永久锁定"});

    const parsed = decisionInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "决策数据不完整", issues: parsed.error.issues });
    const now = new Date().toISOString();
    const reopening=existing.status==="finalized";
    const snapshot = reopening||!existing.snapshotId ? await latestSnapshot(db, owner) : null;
    await db.update(schema.decisions).set({
      snapshotId: snapshot?.id || existing.snapshotId || null,
      caseId:existing.caseId,
      relationType:existing.priorDecisionId?(parsed.data.relationType==="initial"?"continuation":parsed.data.relationType):"initial",
      status:"draft",
      company: parsed.data.company,
      symbol: parsed.data.symbol,
      action: parsed.data.action,
      decisionDate: parsed.data.decisionDate,
      targetWeight: parsed.data.targetWeight ?? null,
      planPriceMin: parsed.data.planPriceMin ?? null,
      planPriceMax: parsed.data.planPriceMax ?? null,
      planQuantity: parsed.data.planQuantity ?? null,
      executionDeadline: parsed.data.executionDeadline || null,
      cancelConditions: parsed.data.cancelConditions,
      stopLossPlanJson: parsed.data.stopLossPlan?.enabled ? JSON.stringify(parsed.data.stopLossPlan) : null,
      answersJson: JSON.stringify(parsed.data.answers),
      nextReviewAt: parsed.data.nextReviewAt || null,
      contentHash:null,
      finalizedAt:null,
      updatedAt: now,
    }).where(and(eq(schema.decisions.id, request.params.id), eq(schema.decisions.userId, owner))).run();
    if(reopening)await db.update(schema.notificationRules).set({status:"cancelled",cancelledAt:now,updatedAt:now}).where(and(eq(schema.notificationRules.decisionId,existing.id),eq(schema.notificationRules.status,"active"))).run();
    await syncDecisionStructure(db,owner,existing.id,existing.caseId,parsed.data,now);
    return { id: request.params.id, status: "draft", readiness: decisionReadiness(parsed.data) };
  });

  app.delete<{Params:{id:string}}>("/api/decisions/:id",async(request,reply)=>{
    if(!isLoopbackAddress(request.ip))return reply.code(403).send({error:"草稿只能在本机删除"});
    const body=request.body as {confirmed?:boolean}|null;
    if(body?.confirmed!==true)return reply.code(400).send({error:"删除草稿前必须明确确认"});
    const row=await findDecision(db,request.params.id,owner);
    if(!row)return reply.code(404).send({error:"决策不存在"});
    if(row.status!=="draft")return reply.code(409).send({error:"只有未固化草稿可以删除；正式记录请使用作废功能"});
    const [execution,review,correction,notification,allDecisions]=await Promise.all([
      db.select({id:schema.executions.id}).from(schema.executions).where(eq(schema.executions.decisionId,row.id)).limit(1).get(),
      db.select({id:schema.reviews.id}).from(schema.reviews).where(eq(schema.reviews.decisionId,row.id)).limit(1).get(),
      db.select({id:schema.corrections.id}).from(schema.corrections).where(eq(schema.corrections.decisionId,row.id)).limit(1).get(),
      db.select({id:schema.notificationRules.id}).from(schema.notificationRules).where(eq(schema.notificationRules.decisionId,row.id)).limit(1).get(),
      db.select().from(schema.decisions).where(eq(schema.decisions.userId,owner)).orderBy(schema.decisions.createdAt).all(),
    ]);
    if(execution||review||correction||notification)return reply.code(409).send({error:"这份草稿已经关联成交或其他审计记录，不能删除"});
    const survivors=allDecisions.filter(candidate=>candidate.id!==row.id);
    const pointerRepairs=survivors.filter(candidate=>candidate.priorDecisionId===row.id).map(candidate=>{
      const prior=survivors.filter(priorCandidate=>priorCandidate.caseId===candidate.caseId&&(priorCandidate.status==="finalized"||priorCandidate.status==="failed")&&priorCandidate.createdAt<candidate.createdAt).at(-1)||null;
      return {decisionId:candidate.id,priorDecisionId:prior?.id||null,relationType:prior?candidate.relationType:"initial"};
    });
    const removeEmptyCase=Boolean(row.caseId&&!survivors.some(candidate=>candidate.caseId===row.caseId));
    const now=new Date().toISOString();
    db.transaction(tx=>{
      for(const repair of pointerRepairs)tx.update(schema.decisions).set({priorDecisionId:repair.priorDecisionId,relationType:repair.relationType,updatedAt:now}).where(and(eq(schema.decisions.id,repair.decisionId),eq(schema.decisions.userId,owner))).run();
      tx.delete(schema.agentApiRequests).where(and(eq(schema.agentApiRequests.userId,owner),eq(schema.agentApiRequests.decisionId,row.id))).run();
      tx.delete(schema.decisionLegs).where(eq(schema.decisionLegs.decisionId,row.id)).run();
      tx.delete(schema.decisions).where(and(eq(schema.decisions.id,row.id),eq(schema.decisions.userId,owner),eq(schema.decisions.status,"draft"))).run();
      if(removeEmptyCase&&row.caseId){tx.delete(schema.caseInstruments).where(eq(schema.caseInstruments.caseId,row.caseId)).run();tx.delete(schema.investmentCases).where(and(eq(schema.investmentCases.id,row.caseId),eq(schema.investmentCases.userId,owner))).run();}
    });
    return {id:row.id,status:"deleted",deleted:true,pointerRepairs,investmentCaseDeleted:removeEmptyCase};
  });

  app.post<{ Params: { id: string } }>("/api/decisions/:id/finalize", async (request, reply) => {
    const row = await findDecision(db, request.params.id, owner);
    if (!row) return reply.code(404).send({ error: "决策不存在" });
    if (row.status !== "draft") return reply.code(409).send({ error: "决策已经固化" });

    const legRows=await db.select().from(schema.decisionLegs).where(eq(schema.decisionLegs.decisionId,row.id)).orderBy(schema.decisionLegs.sequence).all();
    const input = {...rowToDecisionInput(row),legs:legRows.map(serializeDecisionLeg)};
    const readiness = decisionReadiness(input, { hasSnapshot: Boolean(row.snapshotId) });
    if (!readiness.ready) return reply.code(422).send({ error: "核心思考尚未完成", ...readiness });

    const now = new Date().toISOString();
    const summary = await snapshotSummary(db, row.snapshotId);
    const markdown = decisionMarkdown(input, summary, now);
    const contentHash = await sha256(markdown);
    await db.update(schema.decisions).set({ status: "finalized", contentHash, finalizedAt: now, updatedAt: now })
      .where(and(eq(schema.decisions.id, request.params.id), eq(schema.decisions.userId, owner)))
      .run();
    const stopLoss=input.stopLossPlan;
    if(decisionFieldProfiles[input.action].allowsStopLoss&&stopLoss?.enabled&&stopLoss.emailNotification&&stopLoss.threshold!=null){
      await db.insert(schema.notificationRules).values({id:crypto.randomUUID(),userId:owner,decisionId:row.id,company:row.company,symbol:row.symbol,ruleType:"close_below",threshold:stopLoss.threshold,actionText:stopLoss.actionText,schedule:"daily_close",startsOn:stopLoss.startsOn,expiresOn:stopLoss.expiresOn||null,emailEnabled:true,status:"active",createdAt:now,updatedAt:now}).run();
    }
    return { id: request.params.id, status: "finalized", contentHash, markdown };
  });

  app.get<{ Params: { id: string } }>("/api/decisions/:id", async (request, reply) => {
    const row = await findDecision(db, request.params.id, owner);
    if (!row) return reply.code(404).send({ error: "决策不存在" });

    const [executionRows, reviewRows, correctionRows, portfolioSummary,portfolioSnapshot,caseRow,caseDecisionRows,legRows,caseInstrumentRows,attributionRows,amendmentRows,replayRunRows] = await Promise.all([
      db.select().from(schema.executions).where(eq(schema.executions.decisionId, request.params.id))
        .orderBy(schema.executions.executedAt).all(),
      db.select().from(schema.reviews).where(eq(schema.reviews.decisionId, request.params.id))
        .orderBy(schema.reviews.reviewedAt).all(),
      db.select().from(schema.corrections).where(eq(schema.corrections.decisionId, request.params.id))
        .orderBy(schema.corrections.createdAt).all(),
      snapshotSummary(db, row.snapshotId),
      row.snapshotId?snapshotById(db,row.snapshotId,owner):null,
      row.caseId?db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,row.caseId),eq(schema.investmentCases.userId,owner))).limit(1).get():null,
      row.caseId?db.select().from(schema.decisions).where(and(eq(schema.decisions.caseId,row.caseId),eq(schema.decisions.userId,owner))).orderBy(schema.decisions.createdAt).all():[],
      db.select().from(schema.decisionLegs).where(eq(schema.decisionLegs.decisionId,row.id)).orderBy(schema.decisionLegs.sequence).all(),
      row.caseId?db.select().from(schema.caseInstruments).where(eq(schema.caseInstruments.caseId,row.caseId)).orderBy(schema.caseInstruments.addedAt).all():[],
      db.select().from(schema.executionAttributions).where(eq(schema.executionAttributions.effectiveDecisionId,row.id)).orderBy(schema.executionAttributions.createdAt).all(),
      db.select().from(schema.decisionAmendments).where(eq(schema.decisionAmendments.decisionId,row.id)).orderBy(schema.decisionAmendments.version).all(),
      db.select().from(schema.executionReplayRuns).where(eq(schema.executionReplayRuns.userId,owner)).orderBy(schema.executionReplayRuns.createdAt).all(),
    ]);
    const replayRunIds=replayRunRows.map(item=>item.id);const replayStepRows=replayRunIds.length?await db.select().from(schema.executionReplaySteps).where(inArray(schema.executionReplaySteps.replayRunId,replayRunIds)).orderBy(schema.executionReplaySteps.createdAt).all():[];
    const executions = applyCorrections(executionRows.map(serializeExecution), correctionRows, "execution");
    const reviews = applyCorrections(reviewRows.map(serializeReview), correctionRows, "review");
    return {
      ...serializeDecision(row),
      portfolioSummary,
      portfolioSnapshot,
      executions,
      reviews,
      legs:legRows.map(serializeDecisionLeg),
      corrections: correctionRows.map(serializeCorrection),
      executionAttributions:attributionRows,
      amendments:amendmentRows,
      executionReplayRuns:replayRunRows.filter(run=>executionRows.some(execution=>execution.id===run.correctedExecutionId)).map(run=>({...run,steps:replayStepRows.filter(step=>step.replayRunId===run.id)})),
      investmentCase:caseRow?serializeInvestmentCase(caseRow,caseDecisionRows.at(-1)?.id||null,caseInstrumentRows):null,
      caseDecisions:caseDecisionRows.map(serializeDecision),
      executionProgress: executionProgress(row, executions,legRows),
    };
  });

  app.post<{ Params: { id: string } }>("/api/decisions/:id/executions", async (request, reply) => {
    const parsed = executionInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "成交数据不完整", issues: parsed.error.issues });
    try{const result=await recordExecution(db,owner,request.params.id,parsed.data,executionFxResolver);return reply.code(201).send({id:result.id,portfolioSnapshotId:result.portfolioSnapshotId});}
    catch(error){if(error instanceof ExecutionWriteError)return reply.code(error.statusCode).send({error:error.message});throw error;}
  });

  app.post<{ Params: { id: string } }>("/api/decisions/:id/reviews", async (request, reply) => {
    const decision = await findDecision(db, request.params.id, owner);
    if (!decision) return reply.code(404).send({ error: "决策不存在" });
    if (decision.status === "draft") return reply.code(409).send({ error: "草稿不能追加复盘记录" });
    const parsed = reviewInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "复盘数据不完整", issues: parsed.error.issues });
    if(parsed.data.reviewType==="exit"){
      const investmentCase=decision.caseId?await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,decision.caseId),eq(schema.investmentCases.userId,owner))).limit(1).get():null;
      if(!investmentCase||investmentCase.status!=="closed")return reply.code(409).send({error:"只有用户确认结束投资案例后才能完成退出复盘"});
    }

    const id = crypto.randomUUID();
    await db.insert(schema.reviews).values({
      id,
      decisionId: request.params.id,
      reviewType: parsed.data.reviewType,
      reviewedAt: parsed.data.reviewedAt,
      thesisStatus: parsed.data.thesisStatus,
      outcome: parsed.data.outcome,
      lessons: parsed.data.lessons,
      nextAction: parsed.data.nextAction,
      judgmentScore: parsed.data.judgmentScore,
      executionScore: parsed.data.executionScore,
      resultScore: parsed.data.resultScore,
      luckScore: parsed.data.luckScore,
      nextReviewAt: parsed.data.nextReviewAt || null,
      createdAt: new Date().toISOString(),
    }).run();
    return reply.code(201).send({ id });
  });

  app.post<{ Params: { id: string } }>("/api/decisions/:id/void", async (request, reply) => {
    const decision = await findDecision(db, request.params.id, owner);
    if (!decision) return reply.code(404).send({ error: "决策不存在" });
    if (decision.status !== "finalized") return reply.code(409).send({ error: "只有正式决策可以作废" });
    const parsed = voidDecisionInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "请填写作废原因" });
    await db.update(schema.decisions).set({ status: "voided", voidedAt: new Date().toISOString(), voidReason: parsed.data.reason })
      .where(and(eq(schema.decisions.id, request.params.id), eq(schema.decisions.userId, owner))).run();
    await db.update(schema.notificationRules).set({status:"cancelled",cancelledAt:new Date().toISOString(),updatedAt:new Date().toISOString()})
      .where(and(eq(schema.notificationRules.decisionId,request.params.id),eq(schema.notificationRules.status,"active"))).run();
    return { id: request.params.id, status: "voided" };
  });

  app.post<{ Params: { id: string } }>("/api/decisions/:id/fail", async (request, reply) => {
    const decision=await findDecision(db,request.params.id,owner);
    if(!decision)return reply.code(404).send({error:"决策不存在"});
    if(decision.status!=="finalized"&&decision.status!=="voided")return reply.code(409).send({error:"只有已固化或误作废的正式决策可以标记为执行失败"});
    const parsed=failDecisionInputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"请填写执行失败原因"});
    const now=new Date().toISOString();
    await db.update(schema.decisions).set({status:"failed",failedAt:now,failureReason:parsed.data.reason}).where(and(eq(schema.decisions.id,request.params.id),eq(schema.decisions.userId,owner))).run();
    await db.update(schema.notificationRules).set({status:"cancelled",cancelledAt:now,updatedAt:now}).where(and(eq(schema.notificationRules.decisionId,request.params.id),eq(schema.notificationRules.status,"active"))).run();
    return {id:request.params.id,status:"failed",failedAt:now};
  });

  app.post<{ Params: { id: string } }>("/api/decisions/:id/corrections", async (request, reply) => {
    const decision = await findDecision(db, request.params.id, owner);
    if (!decision) return reply.code(404).send({ error: "决策不存在" });
    if (decision.status === "draft") return reply.code(409).send({ error: "草稿记录可以直接修改，无需更正" });
    const parsed = correctionInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "更正信息不完整", issues: parsed.error.issues });
    const correctedData = Object.fromEntries(Object.entries(parsed.data.correctedData).filter(([, value]) => value !== "" && value !== null));
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    if (parsed.data.recordType === "execution") {
      const execution = await db.select().from(schema.executions).where(and(eq(schema.executions.id, parsed.data.recordId), eq(schema.executions.decisionId, request.params.id))).limit(1).get();
      if (!execution) return reply.code(404).send({ error: "待更正记录不存在" });
      if (execution.portfolioSnapshotId && execution.portfolioBeforeSnapshotId) {
        const current = await latestSnapshot(db, owner);
        if (current?.id !== execution.portfolioSnapshotId) return reply.code(409).send({ error: "这笔成交之后组合已经发生变化。为避免错误重算，请先更正最新成交，或在组合页手工建立校正快照。" });
        const before = await snapshotById(db, execution.portfolioBeforeSnapshotId, owner);
        if (!before) return reply.code(409).send({ error: "找不到成交前的组合快照，无法安全重算" });
        const corrected = executionInputSchema.safeParse({ decisionLegId:execution.decisionLegId||undefined,accountKey: execution.accountKey, side: correctedData.side ?? execution.side, executedAt: correctedData.executedAt ?? correctedData.executed_at ?? correctedData.correctedAt ?? execution.executedAt, price: correctedData.price ?? execution.price, quantity: correctedData.quantity ?? execution.quantity, instrumentType:correctedData.instrumentType??correctedData.instrument_type??execution.instrumentType,contractMultiplier:correctedData.contractMultiplier??correctedData.contract_multiplier??execution.contractMultiplier,fees: correctedData.fees ?? execution.fees, quoteCurrency:correctedData.quoteCurrency??correctedData.quote_currency??execution.quoteCurrency??undefined,settlementCurrency:correctedData.settlementCurrency??correctedData.settlement_currency??execution.settlementCurrency??undefined,settlementAmount:correctedData.settlementAmount??correctedData.settlement_amount??execution.settlementAmount??undefined,settlementFxRate:correctedData.settlementFxRate??correctedData.settlement_fx_rate??execution.settlementFxRate??undefined,feesCurrency:correctedData.feesCurrency??correctedData.fees_currency??execution.feesCurrency??undefined,note: correctedData.note ?? correctedData.summary ?? execution.note });
        if (!corrected.success) return reply.code(400).send({ error: "更正后的成交数据不完整", issues: corrected.error.issues });
        let portfolio: PortfolioInput;
        try { portfolio = portfolioAfterExecution(before, decision, corrected.data).portfolio; }
        catch (error) { if (error instanceof PortfolioExecutionError) return reply.code(409).send({ error: error.message }); throw error; }
        const correctedSnapshotId = crypto.randomUUID();
        db.transaction(tx => {
          upsertCurrentPortfolio(tx,portfolio,owner,now,now,correctedSnapshotId,"execution_correction");
          insertPortfolioSnapshot(tx, portfolio, owner, "execution_correction", now, correctedSnapshotId);
          tx.insert(schema.corrections).values({ id, decisionId: request.params.id, recordType: parsed.data.recordType, recordId: parsed.data.recordId, reason: parsed.data.reason, correctedDataJson: JSON.stringify(correctedData), createdAt: now }).run();
        });
        return reply.code(201).send({ id, portfolioSnapshotId: correctedSnapshotId });
      }
    } else {
      const review = await db.select({ id: schema.reviews.id }).from(schema.reviews).where(and(eq(schema.reviews.id, parsed.data.recordId), eq(schema.reviews.decisionId, request.params.id))).limit(1).get();
      if (!review) return reply.code(404).send({ error: "待更正记录不存在" });
    }
    await db.insert(schema.corrections).values({ id, decisionId: request.params.id, recordType: parsed.data.recordType, recordId: parsed.data.recordId, reason: parsed.data.reason, correctedDataJson: JSON.stringify(correctedData), createdAt: now }).run();
    return reply.code(201).send({ id });
  });

  app.get("/api/export", async (_request, reply) => {
    const [decisionRows,snapshots,assetAccounts,totalAssetSnapshots,investmentCases,investmentDisciplines,executionReplayRuns,agentRequests,cashLedgerEntries,dividendRecords,dividendForecastInputs,exposureProfiles,dividendMarketSnapshots]=await Promise.all([
      db.select().from(schema.decisions).where(eq(schema.decisions.userId,owner)).all(),
      db.select().from(schema.portfolioSnapshots).where(eq(schema.portfolioSnapshots.userId,owner)).all(),
      db.select().from(schema.assetAccounts).where(eq(schema.assetAccounts.userId,owner)).all(),
      db.select().from(schema.totalAssetSnapshots).where(eq(schema.totalAssetSnapshots.userId,owner)).all(),
      db.select().from(schema.investmentCases).where(eq(schema.investmentCases.userId,owner)).all(),
      db.select().from(schema.investmentDisciplines).where(eq(schema.investmentDisciplines.userId,owner)).all(),
      db.select().from(schema.executionReplayRuns).where(eq(schema.executionReplayRuns.userId,owner)).all(),
      db.select().from(schema.agentApiRequests).where(eq(schema.agentApiRequests.userId,owner)).all(),
      db.select().from(schema.cashLedgerEntries).where(eq(schema.cashLedgerEntries.userId,owner)).all(),
      db.select().from(schema.dividendRecords).where(eq(schema.dividendRecords.userId,owner)).all(),
      db.select().from(schema.dividendForecastInputs).where(eq(schema.dividendForecastInputs.userId,owner)).all(),
      db.select().from(schema.exposureProfiles).where(eq(schema.exposureProfiles.userId,owner)).all(),
      db.select().from(schema.dividendMarketSnapshots).where(eq(schema.dividendMarketSnapshots.userId,owner)).all(),
    ]);
    const decisionIds=decisionRows.map(item=>item.id);
    const snapshotIds=snapshots.map(item=>item.id);
    const caseIds=investmentCases.map(item=>item.id);
    const accountIds=assetAccounts.map(item=>item.id);
    const disciplineIds=investmentDisciplines.map(item=>item.id);
    const replayRunIds=executionReplayRuns.map(item=>item.id);
    const [accounts,positions,manualAssets,totalAssetSnapshotItems,caseInstruments,caseReviews,decisionLegs,executions,reviews,corrections,decisionAmendments,investmentCaseAliases,disciplineEvidence,disciplineAssessments,executionReplaySteps]=await Promise.all([
      snapshotIds.length?db.select().from(schema.snapshotAccounts).where(inArray(schema.snapshotAccounts.snapshotId,snapshotIds)).all():Promise.resolve([]),
      snapshotIds.length?db.select().from(schema.snapshotPositions).where(inArray(schema.snapshotPositions.snapshotId,snapshotIds)).all():Promise.resolve([]),
      accountIds.length?db.select().from(schema.manualAssets).where(inArray(schema.manualAssets.accountId,accountIds)).all():Promise.resolve([]),
      totalAssetSnapshots.length?db.select().from(schema.totalAssetSnapshotItems).where(inArray(schema.totalAssetSnapshotItems.snapshotId,totalAssetSnapshots.map(item=>item.id))).all():Promise.resolve([]),
      caseIds.length?db.select().from(schema.caseInstruments).where(inArray(schema.caseInstruments.caseId,caseIds)).all():Promise.resolve([]),
      caseIds.length?db.select().from(schema.caseReviews).where(inArray(schema.caseReviews.caseId,caseIds)).all():Promise.resolve([]),
      decisionIds.length?db.select().from(schema.decisionLegs).where(inArray(schema.decisionLegs.decisionId,decisionIds)).all():Promise.resolve([]),
      decisionIds.length?db.select().from(schema.executions).where(inArray(schema.executions.decisionId,decisionIds)).all():Promise.resolve([]),
      decisionIds.length?db.select().from(schema.reviews).where(inArray(schema.reviews.decisionId,decisionIds)).all():Promise.resolve([]),
      decisionIds.length?db.select().from(schema.corrections).where(inArray(schema.corrections.decisionId,decisionIds)).all():Promise.resolve([]),
      decisionIds.length?db.select().from(schema.decisionAmendments).where(inArray(schema.decisionAmendments.decisionId,decisionIds)).all():Promise.resolve([]),
      caseIds.length?db.select().from(schema.investmentCaseAliases).where(and(inArray(schema.investmentCaseAliases.sourceCaseId,caseIds),inArray(schema.investmentCaseAliases.targetCaseId,caseIds))).all():Promise.resolve([]),
      disciplineIds.length?db.select().from(schema.disciplineEvidence).where(inArray(schema.disciplineEvidence.disciplineId,disciplineIds)).all():Promise.resolve([]),
      disciplineIds.length?db.select().from(schema.disciplineAssessments).where(inArray(schema.disciplineAssessments.disciplineId,disciplineIds)).all():Promise.resolve([]),
      replayRunIds.length?db.select().from(schema.executionReplaySteps).where(inArray(schema.executionReplaySteps.replayRunId,replayRunIds)).all():Promise.resolve([]),
    ]);
    const manualAssetIds=manualAssets.map(item=>item.id);
    const executionIds=executions.map(item=>item.id);
    const [manualAssetValuations,executionAttributions]=await Promise.all([
      manualAssetIds.length?db.select().from(schema.manualAssetValuations).where(inArray(schema.manualAssetValuations.manualAssetId,manualAssetIds)).all():Promise.resolve([]),
      executionIds.length&&decisionIds.length?db.select().from(schema.executionAttributions).where(and(inArray(schema.executionAttributions.executionId,executionIds),inArray(schema.executionAttributions.effectiveDecisionId,decisionIds))).all():Promise.resolve([]),
    ]);
    return reply.header("Content-Disposition", `attachment; filename="investrace-${new Date().toISOString().slice(0, 10)}.json"`)
      .send({exportedAt:new Date().toISOString(),version:11,portfolioSnapshots:snapshots,snapshotAccounts:accounts,snapshotPositions:positions,assetAccounts,manualAssets,manualAssetValuations,totalAssetSnapshots,totalAssetSnapshotItems,investmentCases,caseInstruments,caseReviews,investmentCaseAliases,investmentDisciplines,disciplineEvidence,disciplineAssessments,decisions:decisionRows,decisionLegs,decisionAmendments,executions,executionAttributions,executionReplayRuns,executionReplaySteps,reviews,corrections,cashLedgerEntries,dividendRecords,dividendForecastInputs,dividendMarketSnapshots,exposureProfiles,agentApiRequests:agentRequests});
  });

  app.get<{ Params: { id: string } }>("/api/decisions/:id/export", async (request, reply) => {
    const row = await findDecision(db, request.params.id, owner);
    if (!row) return reply.code(404).send({ error: "决策不存在" });
    if (row.status !== "finalized") return reply.code(409).send({ error: "草稿不能作为正式记录导出" });

    const markdown = decisionMarkdown(
      rowToDecisionInput(row),
      await snapshotSummary(db, row.snapshotId),
      String(row.finalizedAt),
    );
    return reply
      .header("Content-Type", "text/markdown; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="decision-${request.params.id}.md"`)
      .send(markdown);
  });

  const staticRoot = resolve("dist/client");
  if ((options.serveStatic ?? process.env.NODE_ENV === "production") && existsSync(staticRoot)) {
    await app.register(fastifyStatic, { root: staticRoot, wildcard: false });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/api/")) return reply.code(404).send({ error: "接口不存在" });
      return reply.sendFile("index.html");
    });
  }

  return app;
}

class InvestmentCaseError extends Error{}
const AGENT_DEFAULT_SCOPES = ["journal:full_access"] as const;

function agentCan(scopes:readonly string[]|undefined,legacyScope:string){return Boolean(scopes?.some(scope=>scope==="*"||scope==="journal:full_access"||scope===legacyScope));}

async function findAgentAccessToken(db: AppDatabase, owner: string, token: string) {
  return db.select().from(schema.agentAccessTokens).where(and(eq(schema.agentAccessTokens.userId, owner), eq(schema.agentAccessTokens.tokenHash, sha256Sync(token)), isNull(schema.agentAccessTokens.revokedAt))).limit(1).get();
}

async function findPairingByUserCode(db: AppDatabase, userCode: string) {
  return db.select().from(schema.agentPairingSessions).where(eq(schema.agentPairingSessions.userCode, userCode.trim().toUpperCase())).limit(1).get();
}

function serializePairingSession(row: typeof schema.agentPairingSessions.$inferSelect|ControlPairingSession) {
  const expired = new Date(row.expiresAt).getTime() <= Date.now();
  return { id: row.id, userCode: row.userCode, clientId: row.clientId, label: row.label, scopes: JSON.parse(row.requestedScopesJson), status: expired && row.status === "pending" ? "expired" : row.status, expiresAt: row.expiresAt, approvedAt: row.approvedAt };
}

function serializeAgentAccessToken(row: typeof schema.agentAccessTokens.$inferSelect|ControlAgentAccessToken) {
  return { id: row.id, clientId: row.clientId, label: row.label, scopes: JSON.parse(row.scopesJson), createdAt: row.createdAt, lastUsedAt: row.lastUsedAt, revokedAt: row.revokedAt, status: row.revokedAt ? "revoked" : "active" };
}

function generatePairingUserCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  const value = [...bytes].map(byte => alphabet[byte % alphabet.length]).join("");
  return `${value.slice(0, 4)}-${value.slice(4)}`;
}

function sha256Sync(value: string) { return createHash("sha256").update(value).digest("hex"); }

async function agentDecisionPreview(db: AppDatabase, owner: string, input: DecisionInput, options: BuildAppOptions) {
  const smtpEnvironment=options.smtpEnvironment??process.env;
  const [snapshot, settings, caseLink] = await Promise.all([
    latestSnapshot(db, owner),
    db.select().from(schema.notificationSettings).where(eq(schema.notificationSettings.userId, owner)).limit(1).get(),
    inspectInvestmentCaseLink(db, owner, input),
  ]);
  const stopLoss = input.stopLossPlan;
  const notificationRequested = Boolean(decisionFieldProfiles[input.action].allowsStopLoss && stopLoss?.enabled && stopLoss.emailNotification);
  const warnings: string[] = [];
  if (notificationRequested && (!settings?.emailEnabled || !settings.email)) warnings.push("邮件提醒已经请求，但接收邮箱尚未启用或配置。");
  if (notificationRequested && !notificationRuntimeStatus(Boolean(options.notificationWorker),smtpEnvironment).email.configured) warnings.push("邮件提醒规则可以保存，但当前运行环境尚未配置 SMTP，触发时无法发信。");
  return {
    normalizedDecision: { ...input, relationType: caseLink.relationType },
    readiness: decisionReadiness({ ...input, relationType: caseLink.relationType }, { hasSnapshot: Boolean(snapshot) }),
    snapshot,
    relationship: caseLink,
    notification: {
      requested: notificationRequested,
      ruleType: notificationRequested ? "close_below" : null,
      threshold: notificationRequested ? stopLoss?.threshold ?? null : null,
      emailDeliveryReady: Boolean(settings?.emailEnabled && settings.email && notificationRuntimeStatus(Boolean(options.notificationWorker),smtpEnvironment).email.configured),
    },
    warnings,
  };
}

async function inspectInvestmentCaseLink(db: AppDatabase, owner: string, input: DecisionInput) {
  if (!input.caseId) return { caseId: null, priorDecisionId: null, relationType: "initial" as const, createsNewCase: true };
  const investmentCase = await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id, input.caseId), eq(schema.investmentCases.userId, owner))).limit(1).get();
  if (!investmentCase) throw new InvestmentCaseError("关联的投资案例不存在");
  if (investmentCase.status !== "active") throw new InvestmentCaseError("该投资案例已经结束，请开始新的投资案例");
  const prior = await db.select().from(schema.decisions).where(and(eq(schema.decisions.caseId, investmentCase.id), eq(schema.decisions.userId, owner),inArray(schema.decisions.status,["finalized","failed"]))).orderBy(desc(schema.decisions.createdAt)).limit(1).get();
  return { caseId: investmentCase.id, priorDecisionId: prior?.id || null, relationType: input.relationType === "initial" ? "continuation" as const : input.relationType, createsNewCase: false };
}

async function createAgentDecision(
  db: AppDatabase,
  owner: string,
  input: AgentDecisionCommitInput,
  context: { clientId: string; requestHash: string; snapshot: Awaited<ReturnType<typeof latestSnapshot>> },
  publicBasePath="",
) {
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const auditRequestId = crypto.randomUUID();
  const caseLink = await inspectInvestmentCaseLink(db, owner, input.decision);
  const caseId = caseLink.caseId || crypto.randomUUID();
  const normalizedDecision = { ...input.decision, caseId, relationType: caseLink.relationType };
  const finalized = input.mode === "finalized";
  const summary = finalized ? await snapshotSummary(db, context.snapshot?.id || null) : "";
  const markdown = finalized ? decisionMarkdown(normalizedDecision, summary, now) : null;
  const contentHash = markdown ? await sha256(markdown) : null;
  const stopLoss = normalizedDecision.stopLossPlan;
  const createsNotification = Boolean(finalized && decisionFieldProfiles[normalizedDecision.action].allowsStopLoss && stopLoss?.enabled && stopLoss.emailNotification && stopLoss.threshold != null);
  const notificationRuleId = createsNotification ? crypto.randomUUID() : null;
  const response = {
    id,
    status: input.mode,
    decisionUrl: `${publicBasePath}/decisions/${id}`,
    snapshotId: context.snapshot?.id || null,
    contentHash,
    notification: { created: createsNotification, ruleId: notificationRuleId, emailEnabled: createsNotification },
    auditRequestId,
    replayed: false,
  };

  db.transaction(tx => {
    if (caseLink.createsNewCase) {
      tx.insert(schema.investmentCases).values({ id: caseId, userId: owner, symbol: normalizedDecision.symbol, company: normalizedDecision.company,title:normalizedDecision.caseTitle||normalizedDecision.company,thesisSummary:normalizedDecision.answers.thesis||"",caseType:normalizedDecision.caseType||"single_asset",baseCurrency:null, status: "active", openedAt: normalizedDecision.decisionDate || now.slice(0, 10), closedAt: null, createdAt: now, updatedAt: now }).run();
    } else {
      tx.update(schema.investmentCases).set({title:normalizedDecision.caseTitle||undefined,caseType:normalizedDecision.caseType||undefined,updatedAt:now}).where(eq(schema.investmentCases.id, caseId)).run();
    }
    tx.insert(schema.decisions).values({
      id, userId: owner, snapshotId: context.snapshot?.id || null, caseId, priorDecisionId: caseLink.priorDecisionId,
      relationType: caseLink.relationType, status: input.mode, company: normalizedDecision.company, symbol: normalizedDecision.symbol,
      action: normalizedDecision.action, decisionDate: normalizedDecision.decisionDate, targetWeight: normalizedDecision.targetWeight ?? null,
      planPriceMin: normalizedDecision.planPriceMin ?? null, planPriceMax: normalizedDecision.planPriceMax ?? null,
      planQuantity: normalizedDecision.planQuantity ?? null, executionDeadline: normalizedDecision.executionDeadline || null,
      cancelConditions: normalizedDecision.cancelConditions, stopLossPlanJson: normalizedDecision.stopLossPlan?.enabled ? JSON.stringify(normalizedDecision.stopLossPlan) : null,
      questionnaireVersion: QUESTIONNAIRE_VERSION, answersJson: JSON.stringify(normalizedDecision.answers), contentHash,
      nextReviewAt: normalizedDecision.nextReviewAt || null, createdAt: now, updatedAt: now, finalizedAt: finalized ? now : null,
    }).run();
    if (createsNotification && notificationRuleId && stopLoss?.threshold != null) {
      tx.insert(schema.notificationRules).values({ id: notificationRuleId, userId: owner, decisionId: id, company: normalizedDecision.company, symbol: normalizedDecision.symbol, ruleType: "close_below", threshold: stopLoss.threshold, actionText: stopLoss.actionText, schedule: "daily_close", startsOn: stopLoss.startsOn, expiresOn: stopLoss.expiresOn || null, emailEnabled: true, status: "active", createdAt: now, updatedAt: now }).run();
    }
    tx.insert(schema.agentApiRequests).values({ id: auditRequestId, userId: owner, clientId: context.clientId, operation: `decision.create.${input.mode}`, idempotencyKey: input.idempotencyKey, requestHash: context.requestHash, decisionId: id, responseJson: JSON.stringify(response), createdAt: now }).run();
  });
  await syncDecisionStructure(db,owner,id,caseId,normalizedDecision,now);
  return response;
}

async function resolveInvestmentCase(db:AppDatabase,owner:string,input:DecisionInput,now:string){
  if(input.caseId){
    const investmentCase=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.id,input.caseId),eq(schema.investmentCases.userId,owner))).limit(1).get();
    if(!investmentCase)throw new InvestmentCaseError("关联的投资案例不存在");
    if(investmentCase.status!=="active")throw new InvestmentCaseError("该投资案例已经结束，请开始新的投资案例");
    const prior=await db.select().from(schema.decisions).where(and(eq(schema.decisions.caseId,investmentCase.id),eq(schema.decisions.userId,owner),inArray(schema.decisions.status,["finalized","failed"]))).orderBy(desc(schema.decisions.createdAt)).limit(1).get();
    await db.update(schema.investmentCases).set({title:input.caseTitle||investmentCase.title,caseType:input.caseType||investmentCase.caseType,updatedAt:now}).where(eq(schema.investmentCases.id,investmentCase.id)).run();
    return {caseId:investmentCase.id,priorDecisionId:prior?.id||null,relationType:input.relationType==="initial"?"continuation":input.relationType};
  }
  const caseId=crypto.randomUUID();
  await db.insert(schema.investmentCases).values({id:caseId,userId:owner,symbol:input.symbol,company:input.company,title:input.caseTitle||input.company,thesisSummary:input.answers.thesis||"",caseType:input.caseType||"single_asset",baseCurrency:null,status:"active",openedAt:input.decisionDate||now.slice(0,10),closedAt:null,createdAt:now,updatedAt:now}).run();
  return {caseId,priorDecisionId:null,relationType:"initial"};
}

function normalizedDecisionLegs(input:DecisionInput):DecisionLegInput[]{
  return input.legs?.length?input.legs:[{symbol:input.symbol,company:input.company,action:input.action,targetWeight:input.targetWeight,planPriceMin:input.planPriceMin,planPriceMax:input.planPriceMax,planQuantity:input.planQuantity,executionDeadline:input.executionDeadline,cancelConditions:input.cancelConditions,role:"primary",fundingLegId:null}];
}

async function syncDecisionStructure(db:AppDatabase,owner:string,decisionId:string,caseId:string|null,input:DecisionInput,now:string){
  const legs=normalizedDecisionLegs(input);
  const [existing,executionRows,instruments]=await Promise.all([
    db.select().from(schema.decisionLegs).where(eq(schema.decisionLegs.decisionId,decisionId)).orderBy(schema.decisionLegs.sequence).all(),
    db.select({decisionLegId:schema.executions.decisionLegId}).from(schema.executions).where(eq(schema.executions.decisionId,decisionId)).all(),
    caseId?db.select().from(schema.caseInstruments).where(eq(schema.caseInstruments.caseId,caseId)).all():[],
  ]);
  const usedIds=new Set<string>();
  const protectedIds=new Set(executionRows.map(row=>row.decisionLegId).filter((id):id is string=>Boolean(id)));
  db.transaction(tx=>{
    legs.forEach((leg,sequence)=>{
      const prior=(leg.id?existing.find(item=>item.id===leg.id):null)||existing[sequence];
      const id=prior?.id||crypto.randomUUID();usedIds.add(id);
      const values={symbol:leg.symbol,company:leg.company,action:leg.action,sequence,targetWeight:leg.targetWeight??null,planPriceMin:leg.planPriceMin??null,planPriceMax:leg.planPriceMax??null,planQuantity:leg.planQuantity??null,executionDeadline:leg.executionDeadline||null,cancelConditions:leg.cancelConditions,fundingLegId:leg.fundingLegId||null,updatedAt:now};
      if(prior)tx.update(schema.decisionLegs).set(values).where(eq(schema.decisionLegs.id,id)).run();
      else tx.insert(schema.decisionLegs).values({id,decisionId,createdAt:now,...values}).run();
      if(caseId&&!instruments.some(item=>canonicalSymbol(item.symbol)===canonicalSymbol(leg.symbol)&&!item.removedAt))tx.insert(schema.caseInstruments).values({id:crypto.randomUUID(),caseId,symbol:leg.symbol,name:leg.company,role:leg.role||("primary" as const),addedAt:now,removedAt:null}).run();
    });
    for(const stale of existing.filter(item=>!usedIds.has(item.id)&&!protectedIds.has(item.id)))tx.delete(schema.decisionLegs).where(eq(schema.decisionLegs.id,stale.id)).run();
    if(caseId)tx.update(schema.investmentCases).set({title:input.caseTitle||undefined,caseType:input.caseType||undefined,updatedAt:now}).where(and(eq(schema.investmentCases.id,caseId),eq(schema.investmentCases.userId,owner))).run();
  });
  return db.select().from(schema.decisionLegs).where(eq(schema.decisionLegs.decisionId,decisionId)).orderBy(schema.decisionLegs.sequence).all();
}

async function backfillInvestmentCases(db:AppDatabase,owner:string){
  const rows=await db.select().from(schema.decisions).where(eq(schema.decisions.userId,owner)).orderBy(schema.decisions.createdAt).all();
  const activeBySymbol=new Map<string,{id:string;latestDecisionId:string|null}>();
  for(const row of rows){
    if(row.caseId){activeBySymbol.set(canonicalSymbol(row.symbol),{id:row.caseId,latestDecisionId:row.id});continue;}
    const key=canonicalSymbol(row.symbol);let investmentCase=activeBySymbol.get(key);
    if(!investmentCase){const id=crypto.randomUUID();await db.insert(schema.investmentCases).values({id,userId:owner,symbol:row.symbol,company:row.company,status:"active",openedAt:row.decisionDate,closedAt:null,createdAt:row.createdAt,updatedAt:row.updatedAt}).run();investmentCase={id,latestDecisionId:null};activeBySymbol.set(key,investmentCase);}
    await db.update(schema.decisions).set({caseId:investmentCase.id,priorDecisionId:investmentCase.latestDecisionId,relationType:investmentCase.latestDecisionId?"continuation":"initial"}).where(eq(schema.decisions.id,row.id)).run();
    investmentCase.latestDecisionId=row.id;
  }
}

function serializeInvestmentCase(row:typeof schema.investmentCases.$inferSelect,latestDecisionId:string|null,instruments:Array<typeof schema.caseInstruments.$inferSelect>=[]){return {id:row.id,symbol:row.symbol,company:row.company,title:row.title||row.company,thesisSummary:row.thesisSummary,caseType:row.caseType,baseCurrency:row.baseCurrency,status:row.status,openedAt:row.openedAt,closedAt:row.closedAt,latestDecisionId,instruments:instruments.map(item=>({id:item.id,symbol:item.symbol,name:item.name,role:item.role,addedAt:item.addedAt,removedAt:item.removedAt})),createdAt:row.createdAt,updatedAt:row.updatedAt};}

async function findDecision(db: AppDatabase, id: string, owner: string) {
  return db.select().from(schema.decisions)
    .where(and(eq(schema.decisions.id, id), eq(schema.decisions.userId, owner)))
    .limit(1)
    .get();
}

type DecisionRow = NonNullable<Awaited<ReturnType<typeof findDecision>>> & {
  executionCount?: number;
  reviewCount?: number;
};

function serializeDecision(row: DecisionRow) {
  return {
    id: row.id,
    user_id: row.userId,
    snapshot_id: row.snapshotId,
    case_id:row.caseId,
    prior_decision_id:row.priorDecisionId,
    relation_type:row.relationType,
    status: row.status,
    recording_mode: row.recordingMode,
    company: row.company,
    symbol: row.symbol,
    action: row.action,
    decision_date: row.decisionDate,
    target_weight: row.targetWeight,
    plan_price_min: row.planPriceMin,
    plan_price_max: row.planPriceMax,
    plan_quantity: row.planQuantity,
    execution_deadline: row.executionDeadline,
    cancel_conditions: row.cancelConditions,
    stop_loss_plan: row.stopLossPlanJson?JSON.parse(row.stopLossPlanJson):null,
    questionnaire_version: row.questionnaireVersion,
    answers: JSON.parse(row.answersJson) as Record<string, string>,
    content_hash: row.contentHash,
    next_review_at: row.nextReviewAt,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    finalized_at: row.finalizedAt,
    voided_at: row.voidedAt,
    void_reason: row.voidReason,
    failed_at: row.failedAt,
    failure_reason: row.failureReason,
    execution_count: row.executionCount,
    review_count: row.reviewCount,
  };
}

function serializeExecution(row: typeof schema.executions.$inferSelect) {
  return {
    id: row.id,
    decision_id: row.decisionId,
    decision_leg_id:row.decisionLegId,
    account_key: row.accountKey,
    portfolio_before_snapshot_id: row.portfolioBeforeSnapshotId,
    portfolio_snapshot_id: row.portfolioSnapshotId,
    side: row.side,
    lifecycle_role:row.lifecycleRole,
    position_effect:row.positionEffect,
    plan_source:row.planSourceType&&row.planSourceId?{type:row.planSourceType,id:row.planSourceId,version:row.planSourceVersion}:null,
    executed_at: row.executedAt,
    price: row.price,
    quantity: row.quantity,
    instrument_type:row.instrumentType,
    contract_multiplier:row.contractMultiplier,
    fees: row.fees,
    quote_currency: row.quoteCurrency,
    settlement_currency: row.settlementCurrency,
    settlement_amount: row.settlementAmount,
    settlement_fx_rate: row.settlementFxRate,
    fees_currency: row.feesCurrency,
    settlement_source: row.settlementSource,
    settlement_as_of: row.settlementAsOf,
    settlement_rate_type: row.settlementRateType,
    settlement_status: row.settlementStatus,
    settlement_audit: row.settlementAuditJson?JSON.parse(row.settlementAuditJson):null,
    note: row.note,
    created_at: row.createdAt,
  };
}

function serializeDecisionLeg(row:typeof schema.decisionLegs.$inferSelect){return {id:row.id,symbol:row.symbol,company:row.company,action:row.action as DecisionInput["action"],targetWeight:row.targetWeight,planPriceMin:row.planPriceMin,planPriceMax:row.planPriceMax,planQuantity:row.planQuantity,executionDeadline:row.executionDeadline,cancelConditions:row.cancelConditions,fundingLegId:row.fundingLegId};}

function serializeCashLedgerEntry(row:typeof schema.cashLedgerEntries.$inferSelect){return {id:row.id,accountKey:row.accountKey,type:row.entryType,amount:row.amount,currency:row.currency,occurredAt:row.occurredAt,note:row.note,reference:row.reference,source:row.source,reversalOfId:row.reversalOfId,portfolioBeforeSnapshotId:row.portfolioBeforeSnapshotId,portfolioSnapshotId:row.portfolioSnapshotId,auditRequestId:row.auditRequestId,createdAt:row.createdAt};}
function serializeDividendRecord(row:typeof schema.dividendRecords.$inferSelect){return {id:row.id,accountKey:row.accountKey,symbol:row.symbol,company:row.company,shares:row.shares,grossAmount:row.grossAmount,taxAmount:row.taxAmount,netAmount:row.netAmount,currency:row.currency,paidAt:row.paidAt,note:row.note,createdAt:row.createdAt};}
function serializeDividendForecastInput(row:typeof schema.dividendForecastInputs.$inferSelect){return {id:row.id,symbol:row.symbol,company:row.company,year:row.year,inputType:row.inputType,amountPerShare:row.amountPerShare,currency:row.currency,expectedPayDate:row.expectedPayDate,sourceNote:row.sourceNote,createdAt:row.createdAt,updatedAt:row.updatedAt};}
async function refreshDividendMarketSnapshot(db:AppDatabase,owner:string,symbol:string,year:number){
  const base=String(process.env.MARKET_DATA_URL||"").replace(/\/$/,"");const existing=await db.select().from(schema.dividendMarketSnapshots).where(and(eq(schema.dividendMarketSnapshots.userId,owner),eq(schema.dividendMarketSnapshots.symbol,symbol),eq(schema.dividendMarketSnapshots.fiscalYear,year))).limit(1).get();if(!base)return {symbol,year,status:"unavailable",error:"market_data_url_not_configured",cached:Boolean(existing)};
  try{const response=await fetch(`${base}/v1/dividends/${encodeURIComponent(symbol)}?fiscal_year=${year}`,{headers:{...(process.env.MARKET_DATA_TOKEN?{authorization:`Bearer ${process.env.MARKET_DATA_TOKEN}`}:{})},signal:AbortSignal.timeout(Number(process.env.MARKET_DATA_TIMEOUT_MS||8000))});if(!response.ok)return {symbol,year,status:"unavailable",error:`http_${response.status}`,cached:Boolean(existing)};const payload=await response.json() as Record<string,unknown>;return saveDividendMarketSnapshot(db,owner,symbol,year,payload,"available",existing?.id);}catch(error){return {symbol,year,status:"unavailable",error:error instanceof Error?error.name:"source_unavailable",cached:Boolean(existing)};}
}
async function refreshDividendMarketSnapshots(db:AppDatabase,owner:string,symbols:string[],year:number){
  if(!symbols.length)return [];
  const base=String(process.env.MARKET_DATA_URL||"").replace(/\/$/,"");
  if(!base)return symbols.map(symbol=>({symbol,year,status:"unavailable",error:"market_data_url_not_configured",cached:false}));
  const existingRows=await db.select().from(schema.dividendMarketSnapshots).where(and(eq(schema.dividendMarketSnapshots.userId,owner),eq(schema.dividendMarketSnapshots.fiscalYear,year),inArray(schema.dividendMarketSnapshots.symbol,symbols))).all();
  const existingBySymbol=new Map(existingRows.map(row=>[canonicalSymbol(row.symbol),row]));
  try{
    const response=await fetch(`${base}/v1/dividends/query`,{method:"POST",headers:{"content-type":"application/json",...(process.env.MARKET_DATA_TOKEN?{authorization:`Bearer ${process.env.MARKET_DATA_TOKEN}`}:{})},body:JSON.stringify({symbols,fiscal_year:year}),signal:AbortSignal.timeout(Number(process.env.MARKET_DATA_BATCH_TIMEOUT_MS||25000))});
    if(response.status===404||response.status===405)return Promise.all(symbols.map(symbol=>refreshDividendMarketSnapshot(db,owner,symbol,year)));
    if(!response.ok)return symbols.map(symbol=>({symbol,year,status:"unavailable",error:`http_${response.status}`,cached:existingBySymbol.has(symbol)}));
    const payload=await response.json() as {items?:Array<{requested_symbol?:unknown;symbol?:unknown;status?:unknown;error?:unknown;data?:unknown}>};
    const items=Array.isArray(payload.items)?payload.items:[];
    const results=[];
    for(let index=0;index<symbols.length;index++){
      const symbol=symbols[index],item=items[index],existing=existingBySymbol.get(symbol);
      if(!item||canonicalSymbol(String(item.requested_symbol||symbol))!==symbol){results.push({symbol,year,status:"unavailable",error:"batch_response_mismatch",cached:Boolean(existing)});continue;}
      const remoteStatus=String(item.status||"unavailable");
      if(item.data&&typeof item.data==="object"&&!Array.isArray(item.data))results.push(await saveDividendMarketSnapshot(db,owner,symbol,year,item.data as Record<string,unknown>,remoteStatus,existing?.id));
      else results.push({symbol,year,status:remoteStatus,error:item.error?String(item.error):undefined,cached:Boolean(existing)});
    }
    return results;
  }catch(error){
    return symbols.map(symbol=>({symbol,year,status:"unavailable",error:error instanceof Error?error.name:"source_unavailable",cached:existingBySymbol.has(symbol)}));
  }
}
async function dividendBaselineRefreshDue(db:AppDatabase,owner:string,year:number){
  const latest=await db.select({fetchedAt:schema.dividendMarketSnapshots.fetchedAt}).from(schema.dividendMarketSnapshots).where(and(eq(schema.dividendMarketSnapshots.userId,owner),eq(schema.dividendMarketSnapshots.fiscalYear,year))).orderBy(desc(schema.dividendMarketSnapshots.fetchedAt)).limit(1).get();return !latest||Date.now()-new Date(latest.fetchedAt).getTime()>24*60*60*1000;
}
async function saveDividendMarketSnapshot(db:AppDatabase,owner:string,symbol:string,year:number,payload:Record<string,unknown>,status:string,existingId?:string){
  const now=new Date().toISOString();const row={id:existingId||crypto.randomUUID(),userId:owner,symbol,fiscalYear:year,status,payloadJson:JSON.stringify(payload),source:"marketcow",fetchedAt:now};await db.insert(schema.dividendMarketSnapshots).values(row).onConflictDoUpdate({target:[schema.dividendMarketSnapshots.userId,schema.dividendMarketSnapshots.symbol,schema.dividendMarketSnapshots.fiscalYear],set:{status:row.status,payloadJson:row.payloadJson,source:row.source,fetchedAt:row.fetchedAt}}).run();return {symbol,year,status,fetchedAt:now,announcedCount:Number(payload.announced_count||0)};
}
async function buildDividendSummary(db:AppDatabase,owner:string,year:number){
  const today=new Date().toISOString().slice(0,10);const [portfolio,records,inputs,snapshots]=await Promise.all([currentPortfolio(db,owner),db.select().from(schema.dividendRecords).where(eq(schema.dividendRecords.userId,owner)).orderBy(desc(schema.dividendRecords.paidAt)).all(),db.select().from(schema.dividendForecastInputs).where(and(eq(schema.dividendForecastInputs.userId,owner),eq(schema.dividendForecastInputs.year,year))).orderBy(schema.dividendForecastInputs.symbol).all(),db.select().from(schema.dividendMarketSnapshots).where(and(eq(schema.dividendMarketSnapshots.userId,owner),inArray(schema.dividendMarketSnapshots.fiscalYear,[year-1,year]))).all()]);
  const holdings=new Map<string,{symbol:string;company:string;quantity:number;currency:string;accounts:Array<{accountKey:string;name:string;quantity:number}>}>();for(const account of portfolio?.accounts||[])for(const position of account.positions||[]){const symbol=canonicalSymbol(position.symbol),quantity=Number(position.quantity||0);if(quantity<=0)continue;const current=holdings.get(symbol)||{symbol:position.symbol,company:position.name,quantity:0,currency:position.currency,accounts:[]};current.quantity+=quantity;current.accounts.push({accountKey:account.account_key,name:account.name,quantity});holdings.set(symbol,current);}
  const historySnapshots=await db.select().from(schema.portfolioSnapshots).where(eq(schema.portfolioSnapshots.userId,owner)).orderBy(schema.portfolioSnapshots.createdAt).all();const historySnapshotIds=historySnapshots.map(item=>item.id);const historyPositions=historySnapshotIds.length?await db.select().from(schema.snapshotPositions).where(inArray(schema.snapshotPositions.snapshotId,historySnapshotIds)).all():[];
  const projections=[...holdings.values()].map(holding=>{const symbol=canonicalSymbol(holding.symbol),manual=inputs.filter(item=>canonicalSymbol(item.symbol)===symbol),snapshot=snapshots.find(item=>canonicalSymbol(item.symbol)===symbol&&item.fiscalYear===year),priorSnapshot=snapshots.find(item=>canonicalSymbol(item.symbol)===symbol&&item.fiscalYear===year-1),payload=snapshot?parseJsonObject(snapshot.payloadJson):{},priorPayload=priorSnapshot?parseJsonObject(priorSnapshot.payloadJson):{};const remoteRows=(Array.isArray(payload.announcements)?payload.announcements:[]).filter((item:any)=>item.event_status!=="cancelled");const remoteAnnouncements=remoteRows.map((item:any)=>({id:String(item.dividend_id||""),symbol,company:holding.company,year,amountPerShare:Number(item.amount_per_share),currency:String(item.currency||holding.currency).toUpperCase(),expectedPayDate:item.expected_payment_date?String(item.expected_payment_date):null,announcementDate:item.announcement_date?String(item.announcement_date):null,sourceNote:String(item.source_name||item.source_type||"MarketCow"),sourceType:String(item.source_type||""),sourceUrl:String(item.source_url||""),sourceDocumentId:String(item.source_document_id||""),confirmationStatus:item.confirmation_status==="confirmed"?"confirmed" as const:"unverified" as const,origin:"marketcow" as const}));const remoteKeys=new Set(remoteAnnouncements.map((item:any)=>dividendEventKey(item.amountPerShare,item.currency,item.expectedPayDate)));const manualAnnouncements=manual.filter(item=>item.inputType==="announced"&&!remoteKeys.has(dividendEventKey(item.amountPerShare,item.currency,item.expectedPayDate))).map(item=>({...serializeDividendForecastInput(item),announcementDate:null,sourceType:"manual",sourceUrl:"",sourceDocumentId:"",confirmationStatus:"manual" as const,origin:"manual" as const}));const announcements=[...remoteAnnouncements,...manualAnnouncements];const preferredCurrency=remoteAnnouncements[0]?.currency||String((payload.previous_complete_year as any)?.currency||priorPayload.currency||"")||manual[0]?.currency||holding.currency;const sameCurrency=announcements.filter(item=>item.currency===preferredCurrency);const announcedYearDps=sameCurrency.reduce((sum,item)=>sum+item.amountPerShare,0);const remainingAnnouncements=sameCurrency.filter(item=>Boolean(item.expectedPayDate)&&String(item.expectedPayDate)>=today&&String(item.expectedPayDate)<=`${year}-12-30`);const confirmedDps=remainingAnnouncements.reduce((sum,item)=>sum+item.amountPerShare,0);const remoteBaseline=Number((payload.previous_complete_year as any)?.confirmed_amount_per_share_total||priorPayload.amount_per_share_total||priorPayload.confirmed_amount_per_share_total||0);const manualBaseline=manual.find(item=>item.inputType==="prior_year_baseline"&&item.currency===preferredCurrency);const baselineDps=remoteBaseline>0?remoteBaseline:manualBaseline?.amountPerShare||0;const estimatedDps=Math.max(0,baselineDps-announcedYearDps);const unverified=remoteAnnouncements.filter((item:any)=>item.confirmationStatus==="unverified");return {...holding,year,currency:preferredCurrency,confirmedAmount:roundCurrency(holding.quantity*confirmedDps),estimatedAmount:roundCurrency(holding.quantity*estimatedDps),announcedYearAmount:roundCurrency(holding.quantity*announcedYearDps),totalRemainingAmount:roundCurrency(holding.quantity*(confirmedDps+estimatedDps)),confirmedDps:roundDecimal(confirmedDps),estimatedDps:roundDecimal(estimatedDps),baselineDps:baselineDps||null,hasBaseline:baselineDps>0,baselineOrigin:remoteBaseline>0?"marketcow":manualBaseline?"manual":null,announcements,unverifiedAnnouncementCount:unverified.length,marketDataStatus:snapshot?.status||"not_refreshed",marketDataFetchedAt:snapshot?.fetchedAt||null};});
  const projectionsWithActual=projections.map(projection=>{const recorded=records.filter(item=>canonicalSymbol(item.symbol)===canonicalSymbol(projection.symbol)&&item.paidAt.slice(0,4)===String(year)&&item.currency===projection.currency);if(recorded.length)return {...projection,actualAmount:roundCurrency(recorded.reduce((sum,item)=>sum+item.netAmount,0)),actualStatus:"recorded" as const,actualNote:"按已记录的券商实际到账净额汇总"};const dividendSnapshot=snapshots.find(item=>canonicalSymbol(item.symbol)===canonicalSymbol(projection.symbol)&&item.fiscalYear===year),payload=dividendSnapshot?parseJsonObject(dividendSnapshot.payloadJson):{},paidEvents=(Array.isArray(payload.announcements)?payload.announcements:[]).filter((item:any)=>item.event_status!=="cancelled"&&String(item.payment_date||"").slice(0,4)===String(year)&&String(item.payment_date)<=today&&String(item.currency||projection.currency).toUpperCase()===projection.currency);if(!paidEvents.length){if(!dividendSnapshot||!["available","fresh"].includes(dividendSnapshot.status))return {...projection,actualAmount:null,actualStatus:"market_data_unavailable" as const,actualNote:"股息事件数据不完整，无法判断今年实际入账"};return {...projection,actualAmount:0,actualStatus:"no_paid_events" as const,actualNote:"今年尚无已派发事件"};}let amount=0;for(const event of paidEvents as any[]){const recordDate=String(event.record_date||"");if(!recordDate)return {...projection,actualAmount:null,actualStatus:"missing_record_date" as const,actualNote:"缺少股权登记日，无法计算"};const eligible=[...historySnapshots].reverse().find(item=>item.createdAt.slice(0,10)<=recordDate);if(!eligible)return {...projection,actualAmount:null,actualStatus:"insufficient_history" as const,actualNote:`最早持仓快照晚于登记日 ${recordDate}`};const quantity=historyPositions.filter(item=>item.snapshotId===eligible.id&&canonicalSymbol(item.symbol)===canonicalSymbol(projection.symbol)).reduce((sum,item)=>sum+item.quantity,0);amount+=quantity*Number(event.amount_per_share||0);}return {...projection,actualAmount:roundCurrency(amount),actualStatus:"calculated" as const,actualNote:"按股权登记日历史持仓计算，税费暂按 0"};});
  const projectionsWithAnnualEstimate=projectionsWithActual.map(item=>{const knownCash=(item.actualAmount??0)+item.confirmedAmount;const baselineCash=item.quantity*(item.baselineDps||0);return {...item,annualEstimatedAmount:roundCurrency(Math.max(knownCash,baselineCash,item.announcedYearAmount))};});
  return {year,asOf:today,estimateThrough:`${year}-12-30`,records:records.map(serializeDividendRecord),inputs:inputs.map(serializeDividendForecastInput),projections:projectionsWithAnnualEstimate,marketDataConfigured:Boolean(process.env.MARKET_DATA_URL),actualByCurrency:sumAmountsByCurrency(projectionsWithAnnualEstimate.filter(item=>item.actualAmount!=null).map(item=>({currency:item.currency,amount:Number(item.actualAmount)}))),confirmedByCurrency:sumAmountsByCurrency(projectionsWithAnnualEstimate.map(item=>({currency:item.currency,amount:item.confirmedAmount}))),estimatedByCurrency:sumAmountsByCurrency(projectionsWithAnnualEstimate.map(item=>({currency:item.currency,amount:item.estimatedAmount}))),annualEstimatedByCurrency:sumAmountsByCurrency(projectionsWithAnnualEstimate.map(item=>({currency:item.currency,amount:item.annualEstimatedAmount})))};
}
function dividendEventKey(amount:number,currency:string,paymentDate:string|null|undefined){return `${roundDecimal(amount)}|${currency.toUpperCase()}|${paymentDate||""}`;}
function sumAmountsByCurrency(items:Array<{currency:string;amount:number}>){return items.reduce<Record<string,number>>((totals,item)=>{totals[item.currency]=(totals[item.currency]||0)+item.amount;return totals;},{});}
function roundCurrency(value:number){return Math.round((value+Number.EPSILON)*100)/100;}
function roundDecimal(value:number){return Math.round((value+Number.EPSILON)*1_000_000)/1_000_000;}
type ExposureAssignment={dimension:"asset_class"|"market"|"industry"|"theme"|"factor"|"currency";label:string;weight:number;source:"market_fact"|"lookthrough"|"llm"|"manual";confidence:number;evidence:string[]};
function serializeExposureProfile(row:typeof schema.exposureProfiles.$inferSelect){return {id:row.id,symbol:row.symbol,status:row.status,factsStatus:row.factsStatus,facts:parseJsonObject(row.factsJson),assignments:parseJsonArray(row.assignmentsJson),sourceSummary:row.sourceSummary,model:row.model,promptVersion:row.promptVersion,asOf:row.asOf,createdAt:row.createdAt};}
async function refreshExposureProfile(db:AppDatabase,owner:string,symbol:string,portfolio:NonNullable<Awaited<ReturnType<typeof currentPortfolio>>>,useLlm:boolean){
  const facts=await fetchExposureFacts(symbol);const position=portfolio.positions.find(item=>canonicalSymbol(item.symbol)===symbol);let assignments=await deterministicExposureAssignments(facts,position);let sourceSummary=facts.status==="available"?"MarketCow 事实":"MarketCow 暂无已验证事实";
  let model:string|null=null,promptVersion:string|null=null;
  if(useLlm){const inferred=await inferExposureWithLlm(symbol,position?.name||symbol,facts);assignments=mergeExposureAssignments(assignments,inferred.assignments);model=inferred.model;promptVersion="exposure-v1";sourceSummary+=` + ${inferred.provider}`;}
  if(!assignments.some(item=>item.dimension==="industry")&&position?.sector)assignments.push({dimension:"industry",label:position.sector,weight:100,source:"manual",confidence:1,evidence:["当前持仓手工行业字段"]});
  const parsed=assignments.map(item=>exposureAssignmentSchema.parse(item));const now=new Date().toISOString();const current=await db.select().from(schema.exposureProfiles).where(and(eq(schema.exposureProfiles.userId,owner),eq(schema.exposureProfiles.symbol,symbol),isNull(schema.exposureProfiles.supersededAt))).limit(1).get();const row={id:crypto.randomUUID(),userId:owner,symbol,status:parsed.length?"available":"unavailable",factsStatus:String(facts.status||"unavailable"),factsJson:JSON.stringify(facts),assignmentsJson:JSON.stringify(parsed),sourceSummary,model,promptVersion,asOf:String(facts.as_of||now),supersededAt:null,createdAt:now};db.transaction(tx=>{if(current)tx.update(schema.exposureProfiles).set({supersededAt:now}).where(eq(schema.exposureProfiles.id,current.id)).run();tx.insert(schema.exposureProfiles).values(row).run();});return serializeExposureProfile(row);
}
async function fetchExposureFacts(symbol:string){
  const base=String(process.env.MARKET_DATA_URL||"").replace(/\/$/,"");if(!base)return {schema:"marketcow.exposure-facts.v1",status:"unavailable",symbol,reason:"market_data_url_not_configured"};
  try{const response=await fetch(`${base}/v1/exposure-facts/${encodeURIComponent(symbol)}`,{headers:{...(process.env.MARKET_DATA_TOKEN?{authorization:`Bearer ${process.env.MARKET_DATA_TOKEN}`}:{})},signal:AbortSignal.timeout(Number(process.env.MARKET_DATA_TIMEOUT_MS||8000))});if(!response.ok)return {schema:"marketcow.exposure-facts.v1",status:"unavailable",symbol,reason:`http_${response.status}`};return await response.json() as Record<string,unknown>;}catch(error){return {schema:"marketcow.exposure-facts.v1",status:"unavailable",symbol,reason:error instanceof Error?error.name:"source_unavailable"};}
}
async function deterministicExposureAssignments(facts:Record<string,unknown>,position:any):Promise<ExposureAssignment[]>{
  const assignments:ExposureAssignment[]=[];const assetType=String(facts.asset_type||"unknown");const assetLabels:Record<string,string>={equity:"股票",etf:"ETF",fund:"基金",bond:"债券",reit:"REIT",commodity:"商品"};if(assetLabels[assetType])assignments.push({dimension:"asset_class",label:assetLabels[assetType],weight:100,source:"market_fact",confidence:.95,evidence:["MarketCow asset_type"]});
  const market=String(facts.listing_market||"");const marketLabels:Record<string,string>={CN:"A股",HK:"港股",US:"美股"};if(marketLabels[market])assignments.push({dimension:"market",label:marketLabels[market],weight:100,source:"market_fact",confidence:.98,evidence:["MarketCow listing_market"]});
  const currency=String(facts.currency||position?.currency||"").toUpperCase();if(currency)assignments.push({dimension:"currency",label:currency,weight:100,source:facts.currency?"market_fact":"manual",confidence:facts.currency?0.95:1,evidence:[facts.currency?"MarketCow currency":"当前持仓币种"]});
  const classifications=Array.isArray(facts.classifications)?facts.classifications as Array<Record<string,unknown>>:[];if(classifications[0]?.value)assignments.push({dimension:"industry",label:String(classifications[0].value),weight:100,source:"market_fact",confidence:.85,evidence:[`MarketCow ${String(classifications[0].scheme||"classification")}`]});
  const holdings=facts.holdings as Record<string,unknown>|undefined;if((assetType==="etf"||assetType==="fund")&&holdings?.status==="available"&&Array.isArray(holdings.constituents)){const industryWeights=new Map<string,number>();for(const constituent of (holdings.constituents as Array<Record<string,unknown>>).slice(0,100)){const weight=Number(constituent.weight||0)*100;if(!(weight>0))continue;const child=await fetchExposureFacts(String(constituent.symbol||""));const classification=(Array.isArray(child.classifications)?child.classifications[0]:null) as Record<string,unknown>|null;if(classification?.value)industryWeights.set(String(classification.value),(industryWeights.get(String(classification.value))||0)+weight);}for(const [label,weight] of industryWeights)assignments.push({dimension:"industry",label,weight:roundDecimal(weight),source:"lookthrough",confidence:.9,evidence:[`ETF 成分穿透 · ${String(holdings.as_of||"日期未知")}`]});}
  return assignments;
}
async function inferExposureWithLlm(symbol:string,name:string,facts:Record<string,unknown>){
  const base=String(process.env.EXPOSURE_LLM_BASE_URL||"").replace(/\/$/,""),model=String(process.env.EXPOSURE_LLM_MODEL||"");if(!base||!model)throw new ExecutionWriteError("尚未配置暴露分类 LLM Provider",409,"exposure_llm_not_configured");
  const prompt=`你是投资组合暴露分类器。只能依据给定事实，不得补造。为 ${name} (${symbol}) 输出 JSON 数组，每项字段为 dimension(theme|factor|industry)、label、weight(0-100)、confidence(0-1)、evidence(字符串数组)。同一 dimension 的 weight 总和不得超过100；事实不足则不输出。事实：${JSON.stringify(facts)}`;
  const response=await fetch(`${base}/chat/completions`,{method:"POST",headers:{"content-type":"application/json",...(process.env.EXPOSURE_LLM_API_KEY?{authorization:`Bearer ${process.env.EXPOSURE_LLM_API_KEY}`}:{})},body:JSON.stringify({model,messages:[{role:"system",content:"仅输出有效 JSON，不要 Markdown。动态概念必须有材料证据，并降低不确定判断的置信度。"},{role:"user",content:prompt}],temperature:0}),signal:AbortSignal.timeout(Number(process.env.EXPOSURE_LLM_TIMEOUT_MS||30000))});if(!response.ok)throw new ExecutionWriteError(`LLM Provider 返回 ${response.status}`,409,"exposure_llm_failed");const payload=await response.json() as any;const text=String(payload.choices?.[0]?.message?.content||"").replace(/^```json\s*|```$/g,"").trim();const rows=parseJsonArray(text).map(item=>exposureAssignmentSchema.parse({...item,source:"llm"})) as ExposureAssignment[];return {assignments:rows,model,provider:process.env.EXPOSURE_LLM_PROVIDER||"OpenAI-compatible"};}
function mergeExposureAssignments(base:ExposureAssignment[],inferred:ExposureAssignment[]){const protectedDimensions=new Set(["asset_class","market","currency"]);return [...base,...inferred.filter(item=>!protectedDimensions.has(item.dimension)&&!base.some(existing=>existing.dimension===item.dimension&&existing.label===item.label))];}
function parseJsonObject(value:string){try{const parsed=JSON.parse(value);return parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed:{};}catch{return {};}}
function parseJsonArray(value:string){try{const parsed=JSON.parse(value);return Array.isArray(parsed)?parsed:[];}catch{return [];}}

function serializeReview(row: typeof schema.reviews.$inferSelect) {
  return {
    id: row.id,
    decision_id: row.decisionId,
    review_type: row.reviewType,
    reviewed_at: row.reviewedAt,
    thesis_status: row.thesisStatus,
    outcome: row.outcome,
    lessons: row.lessons,
    next_action: row.nextAction,
    judgment_score: row.judgmentScore,
    execution_score: row.executionScore,
    result_score: row.resultScore,
    luck_score: row.luckScore,
    next_review_at: row.nextReviewAt,
    created_at: row.createdAt,
  };
}

function serializeCaseReview(row:typeof schema.caseReviews.$inferSelect){return {id:row.id,case_id:row.caseId,decision_id:row.decisionId,review_type:row.reviewType,reviewed_at:row.reviewedAt,thesis_status:row.thesisStatus,outcome:row.outcome,lessons:row.lessons,next_action:row.nextAction,judgment_score:row.judgmentScore,execution_score:row.executionScore,result_score:row.resultScore,luck_score:row.luckScore,next_review_at:row.nextReviewAt,created_at:row.createdAt};}

function serializeCorrection(row: typeof schema.corrections.$inferSelect) {
  return { id: row.id, decision_id: row.decisionId, record_type: row.recordType, record_id: row.recordId, reason: row.reason, corrected_data: JSON.parse(row.correctedDataJson), created_at: row.createdAt };
}

function serializeNotificationRule(row:typeof schema.notificationRules.$inferSelect,deliveries:Array<typeof schema.notificationDeliveries.$inferSelect>){
  return {id:row.id,decisionId:row.decisionId,company:row.company,symbol:row.symbol,ruleType:row.ruleType,threshold:row.threshold,actionText:row.actionText,schedule:row.schedule,startsOn:row.startsOn,expiresOn:row.expiresOn,scheduledAt:row.scheduledAt,timeZone:row.timeZone,title:row.title,emailEnabled:row.emailEnabled,status:row.status,lastCheckedSession:row.lastCheckedSession,triggeredAt:row.triggeredAt,triggeredPrice:row.triggeredPrice,cancelledAt:row.cancelledAt,createdAt:row.createdAt,deliveries:deliveries.map(item=>({id:item.id,channel:item.channel,recipient:item.recipient,subject:item.subject,status:item.status,error:item.error,attemptedAt:item.attemptedAt,sentAt:item.sentAt}))};
}

function insertNotificationRule(db:AppDatabase,owner:string,id:string,input:import("../packages/contracts/src").NotificationRuleInput,now:string){
  const shared={id,userId:owner,decisionId:input.decisionId||null,ruleType:input.ruleType,actionText:input.actionText,emailEnabled:input.emailEnabled,status:"active",createdAt:now,updatedAt:now};
  if(input.ruleType==="scheduled_once")return db.insert(schema.notificationRules).values({...shared,company:null,symbol:null,threshold:null,schedule:null,startsOn:null,expiresOn:null,scheduledAt:new Date(input.scheduledAt).toISOString(),timeZone:input.timeZone,title:input.title}).run();
  return db.insert(schema.notificationRules).values({...shared,company:input.company,symbol:input.symbol,threshold:input.threshold,schedule:input.schedule,startsOn:input.startsOn,expiresOn:input.expiresOn||null,scheduledAt:null,timeZone:null,title:null}).run();
}

function applyCorrections<T extends { id: string }>(records: T[], corrections: Array<typeof schema.corrections.$inferSelect>, type: string) {
  return records.map((record) => {
    const changes = corrections.filter(item => item.recordType === type && item.recordId === record.id);
    return changes.reduce((current, item) => ({ ...current, ...JSON.parse(item.correctedDataJson), corrected: true }), record as T & { corrected?: boolean });
  });
}

type ProgressPlan={id?:string|null;symbol:string;company?:string;action:string;planQuantity:number|null;planPriceMin:number|null;planPriceMax:number|null};

function lifecycleValue(item:Record<string,unknown>){return String(item.lifecycle_role??item.lifecycleRole??(item.side==="buy"?"entry":"exit"));}
function executionLegValue(item:Record<string,unknown>){return (item.decision_leg_id??item.decisionLegId??null) as string|null;}

function legExecutionProgress(plan:ProgressPlan,executions:Array<Record<string,unknown>>){
  const buys=executions.filter(item=>item.side==="buy"),sells=executions.filter(item=>item.side==="sell");
  const roleQuantity=(role:string,side?:"buy"|"sell")=>executions.filter(item=>lifecycleValue(item)===role&&(!side||item.side===side)).reduce((sum,item)=>sum+Number(item.quantity||0),0);
  const grossBuyQuantity=buys.reduce((sum,item)=>sum+Number(item.quantity||0),0),grossSellQuantity=sells.reduce((sum,item)=>sum+Number(item.quantity||0),0);
  const grossEntryQuantity=roleQuantity("entry","buy"),grossExitQuantity=roleQuantity("exit","sell");
  const hedgeBuyQuantity=roleQuantity("hedge","buy"),hedgeSellQuantity=roleQuantity("hedge","sell");
  const adjustmentBuyQuantity=roleQuantity("adjustment","buy"),adjustmentSellQuantity=roleQuantity("adjustment","sell");
  const value=buys.filter(item=>lifecycleValue(item)==="entry").reduce((sum,item)=>sum+Number(item.quantity||0)*Number(item.price||0),0);
  const planned=Number(plan.planQuantity||0),actionIsExit=plan.action==="sell"||plan.action==="reduce",plannedFlow=actionIsExit?grossExitQuantity:grossEntryQuantity;
  const averagePrice=grossEntryQuantity>0?value/grossEntryQuantity:null;
  const midpoint=plan.planPriceMin!=null&&plan.planPriceMax!=null?(plan.planPriceMin+plan.planPriceMax)/2:null;
  return {
    decisionLegId:plan.id||null,symbol:plan.symbol,action:plan.action,
    executedQuantity:plannedFlow,plannedQuantity:plan.planQuantity,remainingQuantity:planned>0?Math.max(0,planned-plannedFlow):null,
    completionPercent:planned>0?Math.min(100,plannedFlow/planned*100):null,averagePrice,
    priceDeviationPercent:averagePrice!=null&&midpoint?(averagePrice-midpoint)/midpoint*100:null,
    entryPlannedQuantity:actionIsExit?null:plan.planQuantity,grossBuyQuantity,grossSellQuantity,grossEntryQuantity,grossExitQuantity,
    openQuantity:Math.max(0,grossBuyQuantity-grossSellQuantity),hedgeBuyQuantity,hedgeSellQuantity,adjustmentBuyQuantity,adjustmentSellQuantity,
    entryCompletionPercent:planned>0&&!actionIsExit?Math.min(100,grossEntryQuantity/planned*100):null,
    exitCompletionPercent:grossEntryQuantity>0?Math.min(100,grossExitQuantity/grossEntryQuantity*100):(planned>0&&actionIsExit?Math.min(100,grossExitQuantity/planned*100):null),
  };
}

function executionProgress(row:DecisionRow,executions:Array<Record<string,unknown>>,legs:Array<typeof schema.decisionLegs.$inferSelect>=[]){
  const plans:ProgressPlan[]=legs.length?legs.map(leg=>({id:leg.id,symbol:leg.symbol,company:leg.company,action:leg.action,planQuantity:leg.planQuantity,planPriceMin:leg.planPriceMin,planPriceMax:leg.planPriceMax})):[{id:null,symbol:row.symbol,company:row.company,action:row.action,planQuantity:row.planQuantity,planPriceMin:row.planPriceMin,planPriceMax:row.planPriceMax}];
  const byLeg=plans.map(plan=>legExecutionProgress(plan,executions.filter(item=>legs.length?executionLegValue(item)===plan.id:true)));
  const unattributed=legs.length?executions.filter(item=>!plans.some(plan=>plan.id===executionLegValue(item))):[];
  if(unattributed.length)byLeg.push(legExecutionProgress({id:null,symbol:row.symbol,company:row.company,action:row.action,planQuantity:null,planPriceMin:null,planPriceMax:null},unattributed));
  const comparable=byLeg.length===1,only=byLeg[0];
  return {
    scope:comparable?"single_leg":"per_leg",comparable,byLeg,
    executedQuantity:comparable?only.executedQuantity:null,plannedQuantity:comparable?only.plannedQuantity:null,remainingQuantity:comparable?only.remainingQuantity:null,
    completionPercent:comparable?only.completionPercent:null,averagePrice:comparable?only.averagePrice:null,priceDeviationPercent:comparable?only.priceDeviationPercent:null,
    entryPlannedQuantity:comparable?only.entryPlannedQuantity:null,grossBuyQuantity:comparable?only.grossBuyQuantity:null,grossSellQuantity:comparable?only.grossSellQuantity:null,
    grossEntryQuantity:comparable?only.grossEntryQuantity:null,grossExitQuantity:comparable?only.grossExitQuantity:null,openQuantity:comparable?only.openQuantity:null,
    hedgeBuyQuantity:comparable?only.hedgeBuyQuantity:null,hedgeSellQuantity:comparable?only.hedgeSellQuantity:null,adjustmentBuyQuantity:comparable?only.adjustmentBuyQuantity:null,adjustmentSellQuantity:comparable?only.adjustmentSellQuantity:null,
    entryCompletionPercent:comparable?only.entryCompletionPercent:null,exitCompletionPercent:comparable?only.exitCompletionPercent:null,
  };
}

type PortfolioSnapshot = NonNullable<Awaited<ReturnType<typeof latestSnapshot>>>;

class PortfolioExecutionError extends Error {}
class ExecutionWriteError extends Error {constructor(message:string,readonly statusCode:400|404|409,readonly code:string){super(message);}}

function derivePositionEffect(before:PortfolioSnapshot,accountKey:string,symbol:string,input:ExecutionInput):ExecutionPositionEffect{
  const account=before.accounts.find(item=>item.account_key===accountKey);
  const current=account?.positions.find(item=>canonicalSymbol(item.symbol)===canonicalSymbol(symbol));
  const quantity=Number(current?.quantity||0);
  if(input.side==="buy")return quantity>0?"increase":"open";
  if(quantity<=0||input.quantity>quantity+1e-10)throw new ExecutionWriteError(`可卖数量不足：当前仅有 ${quantity} ${input.instrumentType==="option"?"张":"单位"}`,409,"position_quantity_insufficient");
  return Math.abs(quantity-input.quantity)<=1e-10?"close":"reduce";
}

function validateLifecycle(role:ExecutionLifecycleRole,effect:ExecutionPositionEffect,input:ExecutionInput){
  const valid=role==="entry"?input.side==="buy"&&(effect==="open"||effect==="increase"):
    role==="exit"?input.side==="sell"&&(effect==="reduce"||effect==="close"):
    role==="hedge"||role==="adjustment";
  if(!valid)throw new ExecutionWriteError(`成交方向 ${input.side}、生命周期角色 ${role} 与持仓影响 ${effect} 不一致`,409,"execution_lifecycle_mismatch");
  if(input.positionEffect&&input.positionEffect!==effect)throw new ExecutionWriteError(`声明的持仓影响 ${input.positionEffect} 与服务端计算结果 ${effect} 不一致`,409,"position_effect_mismatch");
}

async function validateExecutionPlanSource(db:AppDatabase,decision:DecisionRow,selectedLeg:typeof schema.decisionLegs.$inferSelect|null,role:ExecutionLifecycleRole,source:ExecutionInput["planSource"]){
  if(!source)return;
  const sourceNotFound=():never=>{throw new ExecutionWriteError("找不到成交引用的计划来源",409,"execution_plan_source_not_found");};
  const sourceMismatch=():never=>{throw new ExecutionWriteError("计划来源不属于当前 Decision 或所选 Leg",409,"execution_plan_source_mismatch");};
  const versionMismatch=():never=>{throw new ExecutionWriteError("计划来源版本不存在或不是请求的版本",409,"execution_plan_source_version_mismatch");};
  const incompatible=(message:string):never=>{throw new ExecutionWriteError(message,409,"execution_plan_source_incompatible");};
  const verifyOwnedDecisionOrLeg=async()=>{
    if(source.id===decision.id||source.id===selectedLeg?.id)return;
    const [otherDecision,otherLeg]=await Promise.all([db.select({id:schema.decisions.id}).from(schema.decisions).where(eq(schema.decisions.id,source.id)).limit(1).get(),db.select({id:schema.decisionLegs.id}).from(schema.decisionLegs).where(eq(schema.decisionLegs.id,source.id)).limit(1).get()]);
    if(otherDecision||otherLeg)sourceMismatch();sourceNotFound();
  };
  if(source.type==="decision_plan"){
    await verifyOwnedDecisionOrLeg();if(source.version!==1)versionMismatch();return;
  }
  if(source.type==="stop_loss"){
    if(source.id!==decision.id){const exists=await db.select({id:schema.decisions.id}).from(schema.decisions).where(eq(schema.decisions.id,source.id)).limit(1).get();if(exists)sourceMismatch();sourceNotFound();}
    if(source.version!==1)versionMismatch();
    const stopLoss=decision.stopLossPlanJson?JSON.parse(decision.stopLossPlanJson) as {enabled?:boolean}:null;
    if(!stopLoss?.enabled)incompatible("当前 Decision 没有可引用的有效止损计划");
    if(role!=="exit")incompatible("止损计划只能引用于 exit 成交");return;
  }
  if(source.type==="exit_plan"){
    await verifyOwnedDecisionOrLeg();if(source.version!==1)versionMismatch();if(role!=="exit")incompatible("退出计划只能引用于 exit 成交");
    const answers=JSON.parse(decision.answersJson) as {technicalAnalysis?:{exitPlan?:string}};
    const exists=source.id===decision.id?Boolean(answers.technicalAnalysis?.exitPlan?.trim()):Boolean(selectedLeg&&(selectedLeg.cancelConditions.trim()||selectedLeg.executionDeadline));
    if(!exists)incompatible("所选 Decision 或 Leg 没有可引用的退出计划内容");return;
  }
  if(source.type==="amendment"){
    const amendment=await db.select().from(schema.decisionAmendments).where(eq(schema.decisionAmendments.id,source.id)).limit(1).get();if(!amendment)sourceNotFound();
    if(amendment!.decisionId!==decision.id)sourceMismatch();if(amendment!.version!==source.version)versionMismatch();return;
  }
  if(source.type==="roll"){
    if(source.id!==decision.id){const exists=await db.select({id:schema.decisions.id}).from(schema.decisions).where(eq(schema.decisions.id,source.id)).limit(1).get();if(exists)sourceMismatch();sourceNotFound();}
    if(source.version!==1)versionMismatch();if(!selectedLeg||!decision.caseId)incompatible("展期计划必须引用多 Leg Decision 的明确 Leg");
    const rollLeg=selectedLeg!,caseId=decision.caseId!;
    const [investmentCase,legs,instruments]=await Promise.all([db.select().from(schema.investmentCases).where(eq(schema.investmentCases.id,caseId)).limit(1).get(),db.select().from(schema.decisionLegs).where(eq(schema.decisionLegs.decisionId,decision.id)).all(),db.select().from(schema.caseInstruments).where(eq(schema.caseInstruments.caseId,caseId)).all()]);
    if(investmentCase?.caseType!=="rotation"||legs.length<2)incompatible("roll 来源必须是包含至少两个 Leg 的 rotation Decision");
    const instrumentRole=instruments.find(item=>canonicalSymbol(item.symbol)===canonicalSymbol(rollLeg.symbol)&&!item.removedAt)?.role;
    if(role==="exit"&&instrumentRole!=="source")incompatible("roll exit 必须引用 source Leg");
    if(role==="entry"&&instrumentRole!=="destination")incompatible("roll entry 必须引用 destination Leg");
    if(role!=="entry"&&role!=="exit")incompatible("roll 来源仅兼容 entry 或 exit 成交");
  }
}

async function recordPostTradeExecution(
  db:AppDatabase,
  owner:string,
  trade:{caseId?:string;company?:string;symbol:string;execution:ExecutionInput},
  fxResolver:()=>Promise<SettlementMarketFx>,
  audit:{clientId:string;idempotencyKey:string;requestHash:string},
  publicBasePath="",
){
  const [portfolio,snapshot]=await Promise.all([currentPortfolio(db,owner),latestSnapshot(db,owner)]);
  if(!portfolio||!snapshot)throw new ExecutionWriteError("请先建立组合，再补录成交",409,"portfolio_required");
  const symbol=trade.symbol.trim();
  const accountKey=trade.execution.accountKey||(portfolio.accounts.length===1?portfolio.accounts[0].account_key:undefined);
  if(!accountKey)throw new ExecutionWriteError("组合包含多个券商账户，请提供准确的 accountKey",409,"account_required");
  const account=portfolio.accounts.find(item=>item.account_key===accountKey);
  if(!account)throw new ExecutionWriteError("所选券商账户不存在，请使用 context 返回的准确 accountKey",404,"account_not_found");
  const position=account.positions.find(item=>canonicalSymbol(item.symbol)===canonicalSymbol(symbol));
  const side=trade.execution.side;
  const action:DecisionInput["action"]=side==="buy"?(position&&position.quantity>0?"add":"buy"):(position&&trade.execution.quantity>=position.quantity?"sell":"reduce");
  const executedAt=new Date(trade.execution.executedAt);
  if(!Number.isFinite(executedAt.getTime()))throw new ExecutionWriteError("成交时间无效",400,"execution_time_invalid");
  const activeCases=await db.select().from(schema.investmentCases).where(and(eq(schema.investmentCases.userId,owner),eq(schema.investmentCases.status,"active"))).orderBy(schema.investmentCases.createdAt).all();
  const activeCaseIds=activeCases.map(item=>item.id);
  const caseInstruments=activeCaseIds.length?await db.select().from(schema.caseInstruments).where(inArray(schema.caseInstruments.caseId,activeCaseIds)).all():[];
  const containsSymbol=(candidate:typeof activeCases[number])=>canonicalSymbol(candidate.symbol)===canonicalSymbol(symbol)||caseInstruments.some(item=>item.caseId===candidate.id&&!item.removedAt&&canonicalSymbol(item.symbol)===canonicalSymbol(symbol));
  let activeCase:typeof activeCases[number]|null=null;
  if(trade.caseId){
    const selected=activeCases.find(item=>item.id===trade.caseId);
    if(!selected)throw new ExecutionWriteError("指定的投资案例不存在、已结束或不属于当前用户",409,"case_not_active");
    if(!containsSymbol(selected))throw new ExecutionWriteError("指定的投资案例不包含这项成交标的",409,"case_symbol_mismatch");
    activeCase=selected;
  }else{
    const matchingCases=activeCases.filter(containsSymbol);
    if(matchingCases.length>1)throw new ExecutionWriteError("存在多个包含该标的的活跃案例，请明确提供 caseId",409,"case_selection_required");
    activeCase=matchingCases[0]||null;
  }
  const decisionInput:DecisionInput={
    caseId:activeCase?.id||null,
    relationType:activeCase?(action==="sell"?"exit":"continuation"):"initial",
    company:trade.company?.trim()||position?.name||symbol,
    symbol,
    action,
    decisionDate:trade.execution.executedAt.slice(0,10),
    targetWeight:null,
    nextReviewAt:null,
    planPriceMin:trade.execution.price,
    planPriceMax:trade.execution.price,
    planQuantity:trade.execution.quantity,
    executionDeadline:trade.execution.executedAt.slice(0,10),
    cancelConditions:"",
    stopLossPlan:{enabled:false,threshold:null,actionText:"",startsOn:trade.execution.executedAt.slice(0,10),expiresOn:null,emailNotification:false},
    answers:{thesis:"",whyNow:"",opportunityCost:"",marketContext:"",baseCase:"",downside:"",invalidation:"",discipline:"",emotion:"平静",fundingSource:"",whatChanged:""},
  };
  const now=new Date().toISOString();
  const id=crypto.randomUUID();
  const caseLink=await resolveInvestmentCase(db,owner,decisionInput,now);const createdNewCase=!activeCase;
  await db.insert(schema.decisions).values({
    id,userId:owner,snapshotId:snapshot.id,caseId:caseLink.caseId,priorDecisionId:caseLink.priorDecisionId,relationType:caseLink.relationType,
    status:"draft",recordingMode:"post_trade",company:decisionInput.company,symbol,action,decisionDate:decisionInput.decisionDate,
    targetWeight:null,planPriceMin:trade.execution.price,planPriceMax:trade.execution.price,planQuantity:trade.execution.quantity,
    executionDeadline:decisionInput.executionDeadline,cancelConditions:"",stopLossPlanJson:null,questionnaireVersion:QUESTIONNAIRE_VERSION,
    answersJson:JSON.stringify(decisionInput.answers),contentHash:null,nextReviewAt:null,createdAt:now,updatedAt:now,finalizedAt:null,
  }).run();
  try{
    await syncDecisionStructure(db,owner,id,caseLink.caseId,decisionInput,now);
    return await recordExecution(db,owner,id,{...trade.execution,accountKey},fxResolver,{...audit,postTrade:true},publicBasePath);
  }catch(error){
    await db.delete(schema.decisionLegs).where(eq(schema.decisionLegs.decisionId,id)).run();
    await db.delete(schema.decisions).where(eq(schema.decisions.id,id)).run();
    if(createdNewCase){await db.delete(schema.caseInstruments).where(eq(schema.caseInstruments.caseId,caseLink.caseId)).run();await db.delete(schema.investmentCases).where(eq(schema.investmentCases.id,caseLink.caseId)).run();}
    throw error;
  }
}

async function recordCashDeposit(db:AppDatabase,owner:string,input:CashDepositInput,audit:{clientId:string;idempotencyKey:string;requestHash:string;source:"agent_api"|"local_ui"}){
  const [before,beforeSnapshot]=await Promise.all([currentPortfolio(db,owner),latestSnapshot(db,owner)]);
  if(!before||!beforeSnapshot)throw new ExecutionWriteError("请先建立组合，再记录现金入金",409,"portfolio_required");
  const selected=before.accounts.find(account=>account.account_key===input.accountKey);if(!selected)throw new ExecutionWriteError("所选券商账户不存在，请使用 context 返回的准确 accountKey",404,"account_not_found");
  const currency=input.currency.toUpperCase();if(currency!==selected.cash_currency.toUpperCase())throw new ExecutionWriteError(`入金币种 ${currency} 与账户现金币种 ${selected.cash_currency} 不一致；系统不会自动换汇`,409,"cash_currency_mismatch");
  const occurredAt=new Date(input.occurredAt).toISOString();const now=new Date().toISOString();const ledgerId=crypto.randomUUID();const portfolioSnapshotId=crypto.randomUUID();const auditRequestId=crypto.randomUUID();
  const accounts=before.accounts.map(account=>({accountKey:account.account_key,name:account.name,cashValue:account.cash_value+(account.account_key===input.accountKey?input.amount:0),cashCurrency:account.cash_currency,positions:account.positions.map(position=>({symbol:position.symbol,name:position.name,quantity:position.quantity,costPrice:position.cost_price??null,price:position.price,quoteMode:position.quote_mode,instrumentType:position.instrument_type,contractMultiplier:position.contract_multiplier,currency:position.currency,sector:position.sector||""}))}));
  const portfolio=portfolioInputSchema.parse({currency:before.currency,source:"manual",accounts});const afterCash=selected.cash_value+input.amount;
  const priorQuotesUpdatedAt=(before as {quotes_updated_at?:unknown}).quotes_updated_at;const quotesUpdatedAt=typeof priorQuotesUpdatedAt==="string"?priorQuotesUpdatedAt:now;
  const response={id:ledgerId,cashLedgerId:ledgerId,type:"deposit",accountKey:input.accountKey,currency,amount:input.amount,occurredAt,note:input.note,reference:input.reference??null,source:audit.source,portfolioBeforeSnapshotId:beforeSnapshot.id,portfolioSnapshotId,beforeAccountCash:selected.cash_value,afterAccountCash:afterCash,auditRequestId,replayed:false};
  db.transaction(tx=>{
    upsertCurrentPortfolio(tx,portfolio,owner,now,quotesUpdatedAt,portfolioSnapshotId,"cash_deposit");insertPortfolioSnapshot(tx,portfolio,owner,"cash_deposit",now,portfolioSnapshotId);
    tx.insert(schema.cashLedgerEntries).values({id:ledgerId,userId:owner,accountKey:input.accountKey,entryType:"deposit",amount:input.amount,currency,occurredAt,note:input.note,reference:input.reference??null,source:audit.source,reversalOfId:null,portfolioBeforeSnapshotId:beforeSnapshot.id,portfolioSnapshotId,auditRequestId,createdAt:now}).run();
    tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:audit.clientId,operation:"cash.deposit.create",idempotencyKey:audit.idempotencyKey,requestHash:audit.requestHash,decisionId:null,responseJson:JSON.stringify(response),createdAt:now}).run();
  });return response;
}

async function recordExecution(
  db:AppDatabase,
  owner:string,
  decisionId:string,
  input:ExecutionInput,
  fxResolver:()=>Promise<SettlementMarketFx>,
  audit?:{clientId:string;idempotencyKey:string;requestHash:string;postTrade?:boolean},
  publicBasePath="",
){
  const decision=await findDecision(db,decisionId,owner);
  if(!decision)throw new ExecutionWriteError("决策不存在",404,"decision_not_found");
  if(decision.status!=="finalized"&&!(decision.status==="draft"&&decision.recordingMode==="post_trade"))throw new ExecutionWriteError("草稿不能追加成交记录",409,"decision_not_finalized");
  const legRows=await db.select().from(schema.decisionLegs).where(eq(schema.decisionLegs.decisionId,decisionId)).orderBy(schema.decisionLegs.sequence).all();
  const selectedLeg=(input.decisionLegId?legRows.find(leg=>leg.id===input.decisionLegId):legRows.length===1?legRows[0]:null)??null;
  if(input.decisionLegId&&!selectedLeg)throw new ExecutionWriteError("所选决策动作不属于这份决策",404,"decision_leg_not_found");
  if(!selectedLeg&&legRows.length>1)throw new ExecutionWriteError("多动作决策必须指定准确的 decisionLegId",409,"decision_leg_required");
  const executionDecision=selectedLeg?{...decision,symbol:selectedLeg.symbol,company:selectedLeg.company,action:selectedLeg.action,planQuantity:selectedLeg.planQuantity,planPriceMin:selectedLeg.planPriceMin,planPriceMax:selectedLeg.planPriceMax}:decision;
  const [before,beforeSnapshot]=await Promise.all([currentPortfolio(db,owner),latestSnapshot(db,owner)]);
  if(!before)throw new ExecutionWriteError("请先建立组合，再记录会影响持仓的成交",409,"portfolio_required");
  if(!beforeSnapshot)throw new ExecutionWriteError("请先建立组合快照，再记录会影响持仓的成交",409,"portfolio_snapshot_required");
  const accountKey=input.accountKey||(before.accounts.length===1?before.accounts[0].account_key:undefined);
  if(!accountKey)throw new ExecutionWriteError("组合包含多个券商账户，请提供准确的 accountKey",409,"account_required");
  const lifecycleRole=input.lifecycleRole??(input.side==="buy"?"entry":"exit");
  const positionEffect=derivePositionEffect(before,accountKey,executionDecision.symbol,input);
  validateLifecycle(lifecycleRole,positionEffect,input);
  if(lifecycleRole==="hedge"){
    const hedgeInstrument=decision.caseId?await db.select().from(schema.caseInstruments).where(and(eq(schema.caseInstruments.caseId,decision.caseId),eq(schema.caseInstruments.symbol,executionDecision.symbol),eq(schema.caseInstruments.role,"hedge"))).limit(1).get():null;
    const investmentCase=decision.caseId?await db.select().from(schema.investmentCases).where(eq(schema.investmentCases.id,decision.caseId)).limit(1).get():null;
    if(!hedgeInstrument&&investmentCase?.caseType!=="hedge")throw new ExecutionWriteError("hedge 成交必须归属 hedge 案例或 hedge 标的角色",409,"execution_lifecycle_mismatch");
  }
  await validateExecutionPlanSource(db,decision,selectedLeg,lifecycleRole,input.planSource);
  let portfolio:PortfolioInput;let settlement:ExecutionSettlement;let resolvedInput:ExecutionInput;
  try{resolvedInput=await resolveStockConnectExecution(before,executionDecision,{...input,accountKey},fxResolver);({portfolio,settlement}=portfolioAfterExecution(before,executionDecision,resolvedInput));}
  catch(error){if(error instanceof PortfolioExecutionError)throw new ExecutionWriteError(error.message,409,"portfolio_execution_conflict");throw error;}
  const id=crypto.randomUUID();const portfolioSnapshotId=crypto.randomUUID();const auditRequestId=audit?crypto.randomUUID():null;const now=new Date().toISOString();
  const execution={id,decisionId,decisionLegId:selectedLeg?.id||null,accountKey,portfolioBeforeSnapshotId:beforeSnapshot.id,portfolioSnapshotId,side:input.side,lifecycleRole,positionEffect,planSourceType:input.planSource?.type||null,planSourceId:input.planSource?.id||null,planSourceVersion:input.planSource?.version||null,executedAt:input.executedAt,price:input.price,quantity:input.quantity,instrumentType:input.instrumentType,contractMultiplier:input.contractMultiplier,fees:input.fees,quoteCurrency:settlement.quoteCurrency,settlementCurrency:settlement.settlementCurrency,settlementAmount:settlement.cashPrincipal,settlementFxRate:settlement.settlementFxRate,feesCurrency:settlement.feesCurrency,settlementSource:settlement.source,settlementAsOf:settlement.asOf,settlementRateType:settlement.rateType,settlementStatus:settlement.status,settlementAuditJson:settlement.audit?JSON.stringify(settlement.audit):null,note:input.note,createdAt:now};
  const existingExecutions=await db.select().from(schema.executions).where(eq(schema.executions.decisionId,decisionId)).orderBy(schema.executions.executedAt).all();
  const response={id,decisionId,decisionLegId:selectedLeg?.id||null,execution,portfolioBeforeSnapshotId:beforeSnapshot.id,portfolioSnapshotId,portfolio:{currency:portfolio.currency,cashValue:portfolio.cashValue,accounts:portfolio.accounts},executionProgress:executionProgress(decision,[...existingExecutions.map(serializeExecution),execution],legRows),auditRequestId,replayed:false,...(audit?.postTrade?{postTrade:true,decisionStatus:"draft",decisionUrl:`${publicBasePath}/decisions/${decisionId}/edit`,recordedAt:now}:{})};
  db.transaction(tx=>{
    upsertCurrentPortfolio(tx,portfolio,owner,now,now,portfolioSnapshotId,"execution");
    insertPortfolioSnapshot(tx,portfolio,owner,"execution",now,portfolioSnapshotId);
    tx.insert(schema.executions).values(execution).run();
    tx.insert(schema.executionAttributions).values({id:crypto.randomUUID(),executionId:id,effectiveDecisionId:decisionId,effectiveDecisionLegId:selectedLeg?.id||null,effectiveCaseId:decision.caseId||null,lifecycleRole,positionEffect,planSourceType:input.planSource?.type||null,planSourceId:input.planSource?.id||null,planSourceVersion:input.planSource?.version||null,reason:"recorded_with_execution",auditRequestId,createdAt:now}).run();
    if(audit&&auditRequestId)tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:audit.clientId,operation:audit.postTrade?"execution.create.post_trade":"execution.create",idempotencyKey:audit.idempotencyKey,requestHash:audit.requestHash,decisionId,responseJson:JSON.stringify(response),createdAt:now}).run();
  });
  return response;
}

async function correctExecution(
  db:AppDatabase,
  owner:string,
  executionId:string,
  input:import("../packages/contracts/src").AgentExecutionCorrectionInput,
  audit:{clientId:string;requestHash:string},
){
  const execution=await db.select().from(schema.executions).where(eq(schema.executions.id,executionId)).limit(1).get();
  if(!execution)throw new ExecutionWriteError("待更正成交不存在",404,"execution_not_found");
  const decision=await findDecision(db,execution.decisionId,owner);
  if(!decision)throw new ExecutionWriteError("待更正成交不属于当前用户",404,"execution_not_found");
  const current=await latestSnapshot(db,owner);
  if(!execution.portfolioSnapshotId||!execution.portfolioBeforeSnapshotId||!current)throw new ExecutionWriteError("成交缺少完整快照链，无法安全重算",409,"execution_snapshot_chain_missing");
  const historical=current.id!==execution.portfolioSnapshotId;
  if(historical&&!input.expectedCurrentSnapshotId)throw new ExecutionWriteError("更正非最新成交必须提交当前组合快照 ID 作为并发保护",409,"execution_replay_expected_head_required");
  if(input.expectedCurrentSnapshotId&&input.expectedCurrentSnapshotId!==current.id)throw new ExecutionWriteError("组合已发生变化，请重新读取 context 后再确认重算",409,"execution_replay_head_changed");
  const before=await snapshotById(db,execution.portfolioBeforeSnapshotId,owner);
  if(!before)throw new ExecutionWriteError("找不到成交前的组合快照，无法安全重算",409,"execution_before_snapshot_missing");
  if(input.correctedExecution.accountKey!==execution.accountKey)throw new ExecutionWriteError("成交更正不得切换券商账户",409,"execution_account_mismatch");
  if((execution.decisionLegId||null)!==(input.correctedExecution.decisionLegId||null))throw new ExecutionWriteError("成交更正必须保留原 decisionLegId",409,"execution_leg_mismatch");
  let executionDecision=decision;let selectedLeg:typeof schema.decisionLegs.$inferSelect|null=null;
  if(execution.decisionLegId){
    const leg=await db.select().from(schema.decisionLegs).where(and(eq(schema.decisionLegs.id,execution.decisionLegId),eq(schema.decisionLegs.decisionId,decision.id))).limit(1).get();
    if(!leg)throw new ExecutionWriteError("原成交关联动作不存在",409,"decision_leg_not_found");
    selectedLeg=leg;
    executionDecision={...decision,symbol:leg.symbol,company:leg.company,action:leg.action,planQuantity:leg.planQuantity,planPriceMin:leg.planPriceMin,planPriceMax:leg.planPriceMax};
  }
  const correctedRole=input.correctedExecution.lifecycleRole??execution.lifecycleRole??(input.correctedExecution.side==="buy"?"entry":"exit");
  const correctedEffect=derivePositionEffect(before,input.correctedExecution.accountKey!,executionDecision.symbol,input.correctedExecution);
  if(input.correctedExecution.positionEffect&&input.correctedExecution.positionEffect!==correctedEffect)throw new ExecutionWriteError(`更正声明的持仓影响 ${input.correctedExecution.positionEffect} 与重算结果 ${correctedEffect} 不一致`,409,"position_effect_mismatch");
  validateLifecycle(correctedRole as ExecutionLifecycleRole,correctedEffect,input.correctedExecution);
  await validateExecutionPlanSource(db,decision,selectedLeg,correctedRole as ExecutionLifecycleRole,input.correctedExecution.planSource);
  const replayPlan=await buildExecutionReplayPlan(db,owner,execution,input.correctedExecution,current,before);
  const now=new Date().toISOString();const correctionId=crypto.randomUUID();const replayRunId=crypto.randomUUID();const auditRequestId=crypto.randomUUID();
  const replayed=executeReplayPlan(replayPlan,now);
  const correctedStep=replayed.steps[0];const correctedData=correctedStep.effectiveData;
  const response={id:correctionId,executionId,decisionId:decision.id,replayRunId,portfolioBeforeSnapshotId:before.id,portfolioSnapshotId:replayed.finalSnapshotId,correctedExecution:correctedData,replayedExecutionCount:replayed.steps.length,steps:replayed.steps.map(step=>({executionId:step.executionId,sequence:step.sequence,portfolioBeforeSnapshotId:step.beforeSnapshotId,portfolioSnapshotId:step.afterSnapshotId})),cashDeltaByAccount:replayed.cashDeltaByAccount,portfolio:{currency:replayed.portfolio.currency,cashValue:replayed.portfolio.cashValue,accounts:replayed.portfolio.accounts},auditRequestId,replayed:false};
  db.transaction(tx=>{
    const currentRow=tx.select().from(schema.currentPortfolioStates).where(eq(schema.currentPortfolioStates.userId,owner)).limit(1).get();
    const currentStored=currentRow?parseCurrentPortfolioJson(currentRow.portfolioJson):null;
    const concurrentFingerprint=createHash("sha256").update(stableJson({snapshotId:currentStored?.snapshotId||null,portfolioJson:currentRow?.portfolioJson||null,updatedAt:currentRow?.updatedAt||null})).digest("hex");
    if(concurrentFingerprint!==replayPlan.currentStateFingerprint)throw new ExecutionWriteError("组合在重算期间发生变化，未写入任何更正",409,"execution_replay_concurrent_change");
    for(const step of replayed.steps)insertPortfolioSnapshot(tx,step.portfolio,owner,"execution_replay",step.createdAt,step.afterSnapshotId);
    tx.insert(schema.executionReplayRuns).values({id:replayRunId,userId:owner,correctedExecutionId:executionId,baseSnapshotId:before.id,expectedHeadSnapshotId:current.id,finalSnapshotId:replayed.finalSnapshotId,executionCount:replayed.steps.length,stateFingerprint:replayPlan.currentStateFingerprint,auditRequestId,createdAt:now}).run();
    for(const step of replayed.steps)tx.insert(schema.executionReplaySteps).values({id:crypto.randomUUID(),replayRunId,executionId:step.executionId,sequence:step.sequence,portfolioBeforeSnapshotId:step.beforeSnapshotId,portfolioSnapshotId:step.afterSnapshotId,effectiveExecutionJson:JSON.stringify(step.effectiveData),settlementJson:JSON.stringify(step.settlement),createdAt:step.createdAt}).run();
    upsertCurrentPortfolio(tx,replayed.portfolio,owner,now,now,replayed.finalSnapshotId,"execution_replay");
    tx.insert(schema.corrections).values({id:correctionId,decisionId:decision.id,recordType:"execution",recordId:executionId,reason:input.reason,correctedDataJson:JSON.stringify(correctedData),replayRunId,createdAt:now}).run();
    tx.insert(schema.agentApiRequests).values({id:auditRequestId,userId:owner,clientId:audit.clientId,operation:"execution.correction.replay",idempotencyKey:input.idempotencyKey,requestHash:audit.requestHash,decisionId:decision.id,responseJson:JSON.stringify(response),createdAt:now}).run();
  });
  return response;
}

type ReplayPlanStep={executionId:string;decision:DecisionRow;input:ExecutionInput;role:ExecutionLifecycleRole};
type ExecutionReplayPlan={base:PortfolioSnapshot;currentInput:PortfolioInput;currentStateFingerprint:string;steps:ReplayPlanStep[]};

async function buildExecutionReplayPlan(db:AppDatabase,owner:string,target:typeof schema.executions.$inferSelect,corrected:ExecutionInput,current:PortfolioSnapshot,base:PortfolioSnapshot):Promise<ExecutionReplayPlan>{
  const currentRow=await db.select().from(schema.currentPortfolioStates).where(eq(schema.currentPortfolioStates.userId,owner)).limit(1).get();
  const currentStored=currentRow?parseCurrentPortfolioJson(currentRow.portfolioJson):null;
  if(!currentStored||currentStored.snapshotId!==current.id)throw new ExecutionWriteError("当前组合状态与最新快照不一致，无法确定性重算",409,"execution_replay_head_inconsistent");
  const currentStateFingerprint=createHash("sha256").update(stableJson({snapshotId:currentStored.snapshotId,portfolioJson:currentRow!.portfolioJson,updatedAt:currentRow!.updatedAt})).digest("hex");
  const ownedDecisionIds=(await db.select({id:schema.decisions.id}).from(schema.decisions).where(eq(schema.decisions.userId,owner)).all()).map(item=>item.id);
  const allExecutions=ownedDecisionIds.length?await db.select().from(schema.executions).where(inArray(schema.executions.decisionId,ownedDecisionIds)).all():[];
  const later=allExecutions.filter(item=>item.id===target.id||item.createdAt>target.createdAt).sort((left,right)=>left.createdAt.localeCompare(right.createdAt)||left.id.localeCompare(right.id));
  if(later[0]?.id!==target.id)throw new ExecutionWriteError("无法建立从待更正成交开始的确定顺序",409,"execution_replay_order_ambiguous");
  const ownedExecutionIds=allExecutions.map(item=>item.id);
  const [corrections,attributions,snapshots,cashEntries]=await Promise.all([
    db.select().from(schema.corrections).where(and(eq(schema.corrections.recordType,"execution"),inArray(schema.corrections.decisionId,ownedDecisionIds))).all(),
    db.select().from(schema.executionAttributions).where(inArray(schema.executionAttributions.executionId,ownedExecutionIds)).all(),
    db.select().from(schema.portfolioSnapshots).where(eq(schema.portfolioSnapshots.userId,owner)).all(),
    db.select().from(schema.cashLedgerEntries).where(eq(schema.cashLedgerEntries.userId,owner)).all(),
  ]);
  const afterTarget=snapshots.filter(item=>item.createdAt>=(snapshots.find(item=>item.id===target.portfolioSnapshotId)?.createdAt||target.createdAt)&&item.createdAt<=current.created_at);
  const unsupported=afterTarget.find(item=>!["execution","execution_correction","execution_replay"].includes(item.source));
  if(unsupported)throw new ExecutionWriteError(`后续快照 ${unsupported.id} 来自 ${unsupported.source}，无法在未知依赖下自动重算`,409,"execution_replay_unknown_dependency");
  const laterCash=cashEntries.find(item=>item.createdAt>target.createdAt);
  if(laterCash)throw new ExecutionWriteError(`后续存在现金流水 ${laterCash.id}，当前版本拒绝跨非成交现金事件重算`,409,"execution_replay_cash_dependency");
  const steps:ReplayPlanStep[]=[];
  for(const row of later){
    const latestCorrection=corrections.filter(item=>item.recordId===row.id).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id))[0];
    const latestAttribution=attributions.filter(item=>item.executionId===row.id).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id))[0];
    const decisionId=latestAttribution?.effectiveDecisionId||row.decisionId;const decision=await findDecision(db,decisionId,owner);if(!decision)throw new ExecutionWriteError(`后续成交 ${row.id} 的有效决策不存在`,409,"execution_replay_decision_missing");
    const legId=latestAttribution?.effectiveDecisionLegId||row.decisionLegId;let executionDecision=decision;
    if(legId){const leg=await db.select().from(schema.decisionLegs).where(and(eq(schema.decisionLegs.id,legId),eq(schema.decisionLegs.decisionId,decision.id))).limit(1).get();if(!leg)throw new ExecutionWriteError(`后续成交 ${row.id} 的有效 Leg 不存在`,409,"execution_replay_leg_missing");executionDecision={...decision,symbol:leg.symbol,company:leg.company,action:leg.action,planQuantity:leg.planQuantity,planPriceMin:leg.planPriceMin,planPriceMax:leg.planPriceMax};}
    const effective=row.id===target.id?corrected:executionInputFromStoredExecution(row,latestCorrection?parseJsonObject(latestCorrection.correctedDataJson):null,latestAttribution||null);
    steps.push({executionId:row.id,decision:executionDecision,input:effective,role:(latestAttribution?.lifecycleRole||effective.lifecycleRole||(effective.side==="buy"?"entry":"exit")) as ExecutionLifecycleRole});
  }
  return {base,currentInput:currentStored.input,currentStateFingerprint,steps};
}

function executionInputFromStoredExecution(row:typeof schema.executions.$inferSelect,corrected:Record<string,unknown>|null,attribution:typeof schema.executionAttributions.$inferSelect|null):ExecutionInput{
  const value=corrected||{};const plan=(value.plan_source as ExecutionInput["planSource"]|undefined)||((row.planSourceType&&row.planSourceId)?{type:row.planSourceType,id:row.planSourceId,version:row.planSourceVersion||1}:undefined);
  return executionInputSchema.parse({decisionLegId:attribution?.effectiveDecisionLegId||value.decision_leg_id||row.decisionLegId||undefined,accountKey:value.account_key||row.accountKey||undefined,side:value.side||row.side,lifecycleRole:attribution?.lifecycleRole||value.lifecycle_role||row.lifecycleRole||undefined,positionEffect:attribution?.positionEffect||value.position_effect||row.positionEffect||undefined,planSource:attribution?.planSourceType&&attribution.planSourceId?{type:attribution.planSourceType,id:attribution.planSourceId,version:attribution.planSourceVersion||1}:plan,executedAt:value.executed_at||row.executedAt,price:value.price??row.price,quantity:value.quantity??row.quantity,instrumentType:value.instrument_type||row.instrumentType,contractMultiplier:value.contract_multiplier??row.contractMultiplier,fees:value.fees??row.fees,quoteCurrency:value.quote_currency||row.quoteCurrency||undefined,settlementCurrency:value.settlement_currency||row.settlementCurrency||undefined,settlementAmount:value.settlement_amount??row.settlementAmount??undefined,settlementFxRate:value.settlement_fx_rate??row.settlementFxRate??undefined,feesCurrency:value.fees_currency||row.feesCurrency||undefined,note:value.note??row.note});
}

function executeReplayPlan(plan:ExecutionReplayPlan,createdAt:string){
  let snapshot=plan.base;let portfolio:PortfolioInput|null=null;const steps:Array<{executionId:string;sequence:number;beforeSnapshotId:string;afterSnapshotId:string;createdAt:string;portfolio:PortfolioInput;settlement:ExecutionSettlement;effectiveData:Record<string,unknown>}>=[];
  for(const [index,item] of plan.steps.entries()){
    const effect=derivePositionEffect(snapshot,item.input.accountKey!,item.decision.symbol,item.input);if(item.input.positionEffect&&item.input.positionEffect!==effect)throw new ExecutionWriteError(`重放成交 ${item.executionId} 的持仓影响 ${item.input.positionEffect} 与重算结果 ${effect} 不一致`,409,"position_effect_mismatch");validateLifecycle(item.role,effect,item.input);
    let result:{portfolio:PortfolioInput;settlement:ExecutionSettlement};try{result=portfolioAfterExecution(snapshot,item.decision,item.input);}catch(error){if(error instanceof PortfolioExecutionError)throw new ExecutionWriteError(`重放成交 ${item.executionId} 失败：${error.message}`,409,"execution_replay_execution_conflict");throw error;}
    portfolio=index===plan.steps.length-1?overlayCurrentPrices(result.portfolio,plan.currentInput):result.portfolio;const afterSnapshotId=crypto.randomUUID();const stepCreatedAt=new Date(Date.parse(createdAt)+index).toISOString();
    const effectiveData={decision_leg_id:item.input.decisionLegId||null,account_key:item.input.accountKey,side:item.input.side,lifecycle_role:item.role,position_effect:effect,plan_source:item.input.planSource||null,executed_at:item.input.executedAt,price:item.input.price,quantity:item.input.quantity,instrument_type:item.input.instrumentType,contract_multiplier:item.input.contractMultiplier,fees:item.input.fees,quote_currency:result.settlement.quoteCurrency,settlement_currency:result.settlement.settlementCurrency,settlement_amount:result.settlement.cashPrincipal,settlement_fx_rate:result.settlement.settlementFxRate,fees_currency:result.settlement.feesCurrency,note:item.input.note};
    steps.push({executionId:item.executionId,sequence:index+1,beforeSnapshotId:snapshot.id,afterSnapshotId,createdAt:stepCreatedAt,portfolio,settlement:result.settlement,effectiveData});snapshot=portfolioInputAsSnapshot(portfolio,afterSnapshotId,stepCreatedAt);
  }
  if(!portfolio||!steps.length)throw new ExecutionWriteError("重算计划为空",409,"execution_replay_empty");
  const baseCash=new Map(plan.base.accounts.map(account=>[account.account_key,account.cash_value]));const cashDeltaByAccount=Object.fromEntries(portfolio.accounts.map((account,index)=>[account.accountKey||String(index),roundCash(account.cashValue-(baseCash.get(account.accountKey||String(index))||0))]));
  return {portfolio,steps,finalSnapshotId:steps.at(-1)!.afterSnapshotId,cashDeltaByAccount};
}

function overlayCurrentPrices(replayed:PortfolioInput,current:PortfolioInput):PortfolioInput{const currentValues=new Map(current.accounts.flatMap(account=>account.positions.map(position=>[`${account.accountKey}:${canonicalSymbol(position.symbol)}`,{price:position.price,quoteMode:position.quoteMode}] as const)));return portfolioInputSchema.parse({...replayed,accounts:replayed.accounts.map(account=>({...account,positions:account.positions.map(position=>({...position,...currentValues.get(`${account.accountKey}:${canonicalSymbol(position.symbol)}`)}))}))});}

function portfolioInputAsSnapshot(input:PortfolioInput,id:string,createdAt:string):PortfolioSnapshot{const totals=portfolioTotals(input);const accounts=totals.accounts.map((account,index)=>{const accountId=`replay-${id}-${index}`;return {id:accountId,snapshot_id:id,asset_account_id:null,account_key:account.accountKey||String(index),account_type:"brokerage",institution:"",name:account.name,cash_value:account.cashValue,cash_currency:account.cashCurrency,positions:account.positions.map((position,positionIndex)=>({id:`replay-${id}-${index}-${positionIndex}`,snapshot_id:id,account_id:accountId,account_name:account.name,symbol:position.symbol,name:position.name,quantity:position.quantity,cost_price:position.costPrice??null,price:position.price,quote_mode:position.quoteMode,instrument_type:position.instrumentType,contract_multiplier:position.contractMultiplier,market_value:position.marketValue,weight:position.weight,currency:position.currency,sector:position.sector||null}))};});return {id,user_id:LOCAL_OWNER,total_value:totals.totalValue,cash_value:input.cashValue,currency:input.currency,source:"execution_replay",created_at:createdAt,totals_by_currency:totals.totalsByCurrency,accounts,positions:accounts.flatMap(account=>account.positions)};}

type SettlementAudit={stockConnect:boolean;broker:string;contractNote:NonNullable<ExecutionInput["contractNote"]>;calculation:{grossQuoteAmount:number;rounding:string}};
type ExecutionSettlement={quoteCurrency:string;settlementCurrency:string;cashPrincipal:number;cashFees:number;settlementFxRate:number|null;feesCurrency:string;source:string;asOf:string|null;rateType:string|null;status:"final"|"provisional"|"estimated";audit:SettlementAudit|null};

const roundCash=(value:number)=>Math.round((value+Number.EPSILON)*100)/100;

type SettlementMarketFx={rate:number;source:string;asOf:string;fetchedAt:string};
async function resolveStockConnectExecution(snapshot:PortfolioSnapshot,decision:DecisionRow,input:ExecutionInput,resolver:()=>Promise<SettlementMarketFx>):Promise<ExecutionInput>{
  if(!input.stockConnect)return input;
  const account=snapshot.accounts.find(item=>item.account_key===input.accountKey);
  if(!account)throw new PortfolioExecutionError("港股通成交需要选择有效的券商账户");
  const quoteCurrency=(input.quoteCurrency||inferPositionCurrency(decision.symbol,account.cash_currency)).toUpperCase();
  const settlementCurrency=(input.settlementCurrency||account.cash_currency).toUpperCase();
  if(quoteCurrency!=="HKD"||settlementCurrency!=="CNY")throw new PortfolioExecutionError("港股通模式仅接受 HKD 报价、CNY 结算的成交");
  const note=input.contractNote!;const base={...input,quoteCurrency,settlementCurrency,feesCurrency:(input.feesCurrency||(input.fees===0?"CNY":"")).toUpperCase()||undefined};
  if(note.settlementPrincipal){if(note.settlementPrincipal.currency.toUpperCase()!=="CNY")throw new PortfolioExecutionError("交割单结算本金必须是 CNY");return {...base,settlementAmount:roundCash(note.settlementPrincipal.amount),settlementFxRate:undefined};}
  if(note.netCashAmount){
    if(note.netCashAmount.currency.toUpperCase()!=="CNY")throw new PortfolioExecutionError("交割单净现金额必须是 CNY");
    if(input.fees>0&&base.feesCurrency!=="CNY")throw new PortfolioExecutionError("使用交割单净现金额时，费用须按交割单列示为 CNY");
    const principal=input.side==="buy"?note.netCashAmount.amount-input.fees:note.netCashAmount.amount+input.fees;
    if(principal<=0)throw new PortfolioExecutionError("交割单净现金额无法推导出有效结算本金，请核对费用与方向");
    return {...base,settlementAmount:roundCash(principal),settlementFxRate:undefined};
  }
  if(note.brokerSettlementRate)return {...base,settlementAmount:undefined,settlementFxRate:note.brokerSettlementRate.rate};
  let marketFx:SettlementMarketFx;try{marketFx=await resolver();}catch(error){throw new PortfolioExecutionError(`现有 HKD/CNY 汇率不可用，无法估算人民币现金：${error instanceof Error?error.message:"请稍后重试"}`);}
  return {...base,settlementAmount:undefined,settlementFxRate:marketFx.rate,contractNote:{...note,rawFields:{...note.rawFields,__resolvedRateSource:"estimated_market_fx",__resolvedRateProvider:marketFx.source,__resolvedRateAsOf:marketFx.asOf,__resolvedRateFetchedAt:marketFx.fetchedAt,__resolvedRateType:"market_hkd_cny",__resolvedRateStatus:"estimated"}}};
}
function portfolioAfterExecution(snapshot: PortfolioSnapshot, decision: DecisionRow, execution: ExecutionInput):{portfolio:PortfolioInput;settlement:ExecutionSettlement} {
  const account = execution.accountKey
    ? snapshot.accounts.find(item => item.account_key === execution.accountKey)
    : snapshot.accounts.length === 1 ? snapshot.accounts[0] : null;
  if (!account) throw new PortfolioExecutionError(execution.accountKey ? "所选券商账户不存在" : "请指定这笔成交所属的券商账户");

  const symbol = decision.symbol.trim().toUpperCase();
  if (!symbol) throw new PortfolioExecutionError("决策没有证券代码，无法自动更新组合");
  const accounts = snapshot.accounts.map(item => ({
    accountKey: item.account_key,
    name: item.name,
    cashValue: item.cash_value,
    cashCurrency: item.cash_currency,
    positions: item.positions.map(position => ({
      symbol: position.symbol,
      name: position.name,
      quantity: position.quantity,
      costPrice: position.cost_price,
      price: position.price,
      quoteMode:position.quote_mode,
      instrumentType:position.instrument_type,
      contractMultiplier:position.contract_multiplier,
      marketValue: position.market_value,
      currency: position.currency,
      sector: position.sector || "",
    })),
  }));
  const target = accounts.find(item => item.accountKey === account.account_key)!;
  const positionIndex = target.positions.findIndex(item => canonicalSymbol(item.symbol) === canonicalSymbol(symbol));
  const existing = positionIndex >= 0 ? target.positions[positionIndex] : null;
  const executionCurrency=existing?.currency||inferPositionCurrency(symbol,account.cash_currency);
  if(existing&&(existing.instrumentType!==execution.instrumentType||existing.contractMultiplier!==execution.contractMultiplier))throw new PortfolioExecutionError(`成交单位与现有持仓不一致：当前为 ${existing.instrumentType} × ${existing.contractMultiplier}`);
  const grossAmount=execution.price*execution.quantity*execution.contractMultiplier;
  const quoteCurrency=(execution.quoteCurrency||executionCurrency).toUpperCase();const cashCurrency=account.cash_currency.toUpperCase();
  if(quoteCurrency!==executionCurrency.toUpperCase())throw new PortfolioExecutionError(`报价币种必须与证券币种 ${executionCurrency} 一致`);
  let settlement:ExecutionSettlement;
  if(quoteCurrency===cashCurrency){
    if(execution.settlementCurrency&&execution.settlementCurrency.toUpperCase()!==cashCurrency)throw new PortfolioExecutionError(`结算币种必须与账户现金币种 ${cashCurrency} 一致`);
    const feesCurrency=(execution.feesCurrency||cashCurrency).toUpperCase();if(execution.fees>0&&feesCurrency!==cashCurrency)throw new PortfolioExecutionError(`费用币种 ${feesCurrency} 与账户现金币种 ${cashCurrency} 不一致`);
    settlement={quoteCurrency,settlementCurrency:cashCurrency,cashPrincipal:grossAmount,cashFees:execution.fees,settlementFxRate:null,feesCurrency,source:"same_currency",asOf:execution.executedAt,rateType:null,status:"final",audit:null};
  }else{
    if(!execution.settlementCurrency||execution.settlementCurrency.toUpperCase()!==cashCurrency)throw new PortfolioExecutionError(`成交币种 ${quoteCurrency} 与账户现金币种 ${cashCurrency} 不一致；请明确填写结算币种 ${cashCurrency}`);
    if(execution.settlementAmount==null&&execution.settlementFxRate==null)throw new PortfolioExecutionError(`成交币种 ${quoteCurrency} 与账户现金币种 ${cashCurrency} 不一致；请填写券商精确结算金额或结算汇率，系统不会自动使用市场汇率`);
    const cashPrincipal=roundCash(execution.settlementAmount??grossAmount*execution.settlementFxRate!);const feesCurrency=(execution.feesCurrency||(execution.fees===0?cashCurrency:"")).toUpperCase();
    if(execution.fees>0&&!feesCurrency)throw new PortfolioExecutionError("跨币种成交有费用时必须明确填写费用币种");
    let cashFees=0;if(execution.fees>0){if(feesCurrency===cashCurrency)cashFees=execution.fees;else if(feesCurrency===quoteCurrency&&execution.settlementFxRate!=null)cashFees=roundCash(execution.fees*execution.settlementFxRate);else throw new PortfolioExecutionError(`费用币种 ${feesCurrency} 无法安全换算为账户现金币种 ${cashCurrency}；请用结算币种填写费用，或同时提供结算汇率`);}
    const note=execution.contractNote;const resolved=note?.rawFields||{};
    const source=note?.settlementPrincipal?"broker_contract_note_principal":note?.netCashAmount?"broker_contract_note_net_cash":note?.brokerSettlementRate?"broker_contract_note_rate":String(resolved.__resolvedRateSource||"explicit_settlement");
    const asOf=note?.brokerSettlementRate?.asOf||String(resolved.__resolvedRateAsOf||execution.executedAt);
    const rateType=note?.settlementPrincipal?"exact_principal":note?.netCashAmount?"exact_net_cash":note?.brokerSettlementRate?"broker_settlement_rate":String(resolved.__resolvedRateType||((execution.settlementFxRate!=null)?"explicit_rate":"exact_principal"));
    const rawStatus=String(resolved.__resolvedRateStatus||"final");const status=(rawStatus==="estimated"?"estimated":rawStatus==="provisional"?"provisional":"final") as "final"|"provisional"|"estimated";
    const audit=note?{stockConnect:true,broker:note.broker,contractNote:note,calculation:{grossQuoteAmount:grossAmount,rounding:"CNY amounts use decimal half-up to 2 places after applying the recorded rate"}}:null;
    settlement={quoteCurrency,settlementCurrency:cashCurrency,cashPrincipal,cashFees,settlementFxRate:execution.settlementFxRate??null,feesCurrency:feesCurrency||cashCurrency,source,asOf,rateType,status,audit};
  }

  if (execution.side === "buy") {
    const cashRequired=settlement.cashPrincipal+settlement.cashFees;
    if(target.cashValue+1e-10<cashRequired)throw new PortfolioExecutionError(`现金不足：需要 ${cashRequired.toFixed(2)} ${account.cash_currency}，当前仅有 ${target.cashValue.toFixed(2)} ${account.cash_currency}`);
    const oldQuantity = Number(existing?.quantity || 0);
    const oldCost = existing?.costPrice == null ? null : Number(existing.costPrice);
    if (oldQuantity > 0 && oldCost == null) throw new PortfolioExecutionError("该持仓尚未设置成本价，请先在组合页补充成本价再记录买入");
    const quantity = oldQuantity + execution.quantity;
    const quoteFees=settlement.feesCurrency===quoteCurrency?execution.fees:0;const oldMultiplier=existing?.contractMultiplier||execution.contractMultiplier;const costPrice = ((oldCost || 0) * oldQuantity * oldMultiplier + execution.price * execution.quantity * execution.contractMultiplier + quoteFees) / (quantity * execution.contractMultiplier);
    const valuationPrice=existing?.quoteMode==="manual"?existing.price:execution.price;
    const updated = {
      symbol: existing?.symbol || symbol,
      name: existing?.name || decision.company,
      quantity,
      costPrice,
      price: valuationPrice,
      quoteMode:existing?.quoteMode||"automatic",
      instrumentType:execution.instrumentType,
      contractMultiplier:execution.contractMultiplier,
      marketValue: quantity * valuationPrice * execution.contractMultiplier,
      currency: executionCurrency,
      sector: existing?.sector || "",
    };
    if (positionIndex >= 0) target.positions[positionIndex] = updated;
    else target.positions.push(updated);
    target.cashValue-=cashRequired;
  } else {
    if (!existing || existing.quantity < execution.quantity) throw new PortfolioExecutionError(`可卖数量不足：当前仅有 ${existing?.quantity || 0} ${execution.instrumentType==="option"?"张":"单位"}`);
    const cashReceived=settlement.cashPrincipal-settlement.cashFees;
    if(cashReceived<0)throw new PortfolioExecutionError(`费用不能超过卖出结算所得 ${settlement.cashPrincipal.toFixed(2)} ${account.cash_currency}`);
    const quantity = existing.quantity - execution.quantity;
    if (quantity <= 1e-10) target.positions.splice(positionIndex, 1);
    else {const valuationPrice=existing.quoteMode==="manual"?existing.price:execution.price;target.positions[positionIndex] = { ...existing, quantity, price:valuationPrice, marketValue: quantity * valuationPrice * execution.contractMultiplier };}
    target.cashValue+=cashReceived;
  }

  return {portfolio:portfolioInputSchema.parse({ currency: snapshot.currency, source: "manual", accounts }),settlement};
}

async function currentPortfolio(db:AppDatabase,owner:string){
  let row=await db.select().from(schema.currentPortfolioStates).where(eq(schema.currentPortfolioStates.userId,owner)).limit(1).get();
  if(!row){
    const snapshot=await latestSnapshot(db,owner);if(!snapshot)return null;
    const input=portfolioInputSchema.parse({currency:snapshot.currency,source:["manual","csv","import"].includes(snapshot.source)?snapshot.source:"manual",accounts:snapshot.accounts.map(account=>({accountKey:account.account_key,name:account.name,cashValue:account.cash_value,cashCurrency:account.cash_currency,positions:account.positions.map(position=>({symbol:position.symbol,name:position.name,quantity:position.quantity,costPrice:position.cost_price??null,price:position.price,quoteMode:position.quote_mode,instrumentType:position.instrument_type,contractMultiplier:position.contract_multiplier,currency:position.currency,sector:position.sector||""}))}))});
    upsertCurrentPortfolio(db,input,owner,snapshot.created_at,snapshot.created_at,snapshot.id,snapshot.source);
    row={userId:owner,portfolioJson:JSON.stringify({input,snapshotId:snapshot.id,source:snapshot.source}),updatedAt:snapshot.created_at,quotesUpdatedAt:snapshot.created_at};
  }
  const stored=parseCurrentPortfolioJson(row.portfolioJson);if(!stored)return latestSnapshot(db,owner);
  return serializeCurrentPortfolio(stored.input,row.updatedAt,row.quotesUpdatedAt,stored.snapshotId,stored.source);
}

function serializeCurrentPortfolio(input:PortfolioInput,updatedAt:string,quotesUpdatedAt:string|null,snapshotId:string,source:string){
  const totals=portfolioTotals(input);
  const accounts=totals.accounts.map((account,index)=>{const accountId=`current-account-${account.accountKey||index}`;return {id:accountId,asset_account_id:null,account_key:account.accountKey||String(index),account_type:"brokerage",institution:account.name,name:account.name,cash_value:account.cashValue,cash_currency:account.cashCurrency,positions:account.positions.map((position,positionIndex)=>({id:`current-position-${account.accountKey||index}-${positionIndex}`,snapshot_id:"current",account_id:accountId,account_name:account.name,symbol:position.symbol,name:position.name,quantity:position.quantity,cost_price:position.costPrice??null,price:position.price,quote_mode:position.quoteMode,instrument_type:position.instrumentType,contract_multiplier:position.contractMultiplier,market_value:position.marketValue,weight:position.weight,currency:position.currency,sector:position.sector||null}))};});
  const positions=accounts.flatMap(account=>account.positions);
  return {id:snapshotId,user_id:LOCAL_OWNER,total_value:totals.totalValue,cash_value:input.cashValue,currency:input.currency,source,created_at:updatedAt,quotes_updated_at:quotesUpdatedAt,totals_by_currency:totals.totalsByCurrency,accounts,positions};
}

function upsertCurrentPortfolio(tx:any,input:PortfolioInput,owner:string,updatedAt:string,quotesUpdatedAt:string|null,snapshotId:string,source:string){
  const portfolioJson=JSON.stringify({input,snapshotId,source});
  tx.insert(schema.currentPortfolioStates).values({userId:owner,portfolioJson,updatedAt,quotesUpdatedAt}).onConflictDoUpdate({target:schema.currentPortfolioStates.userId,set:{portfolioJson,updatedAt,quotesUpdatedAt}}).run();
}

async function ownedAssetAccount(db:AppDatabase,owner:string,accountId:string){
  return db.select().from(schema.assetAccounts).where(and(eq(schema.assetAccounts.id,accountId),eq(schema.assetAccounts.userId,owner))).limit(1).get();
}

async function ownedManualAsset(db:AppDatabase,owner:string,assetId:string){
  const asset=await db.select().from(schema.manualAssets).where(eq(schema.manualAssets.id,assetId)).limit(1).get();
  if(!asset)return null;
  const account=await ownedAssetAccount(db,owner,asset.accountId);
  return account?{asset,account}:null;
}

function normalizeAssetCurrency(value:unknown):AssetCurrency|null{
  const currency=String(value||"CNY").trim().toUpperCase();
  return currency==="CNY"||currency==="HKD"||currency==="USD"?currency:null;
}

function parseManualAssetImportText(text:string){
  const lines=text.replace(/^\uFEFF/,"").split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  const warnings:string[]=[];
  if(!lines.length)return {items:[],warnings:["文件没有可读取的内容"]};
  const rows=lines.map(parseDelimitedRow);
  const headerAliases:Record<string,string>={
    name:"name",名称:"name",项目:"name",
    value:"value",amount:"value",金额:"value",余额:"value",
    currency:"currency",币种:"currency",
    asof:"asOf",date:"asOf",日期:"asOf",数据日期:"asOf",
    assettype:"assetType",type:"assetType",类型:"assetType",
    note:"note",备注:"note",
  };
  const first=rows[0].map(item=>headerAliases[item.trim().toLowerCase().replace(/[\s_-]/g,"")]||"");
  const hasHeader=first.includes("name")&&first.includes("value");
  const headers=hasHeader?first:["name","value","currency","asOf","assetType","note"];
  const dataRows=hasHeader?rows.slice(1):rows;
  const items:ManualAssetImportItem[]=[];
  for(let index=0;index<dataRows.length;index+=1){
    const record:Record<string,string>={};
    headers.forEach((header,column)=>{if(header)record[header]=dataRows[index][column]?.trim()||"";});
    const rawDate=record.asOf||new Date().toISOString();
    const asOf=/^\d{4}-\d{2}-\d{2}$/.test(rawDate)?new Date(`${rawDate}T12:00:00+08:00`).toISOString():rawDate;
    const candidate={name:record.name,assetType:record.assetType||"cash_balance",value:record.value,currency:(record.currency||"CNY").toUpperCase(),asOf,note:record.note||""};
    const parsed=manualAssetImportItemSchema.safeParse(candidate);
    if(parsed.success)items.push(parsed.data);
    else warnings.push(`第 ${index+(hasHeader?2:1)} 行未导入：${parsed.error.issues.map(issue=>issue.message).join("；")}`);
  }
  return {items,warnings};
}

function parseDelimitedRow(line:string){
  const delimiter=line.includes("\t")?"\t":",";
  const result:string[]=[];let current="";let quoted=false;
  for(let index=0;index<line.length;index+=1){
    const character=line[index];
    if(character==='"'){
      if(quoted&&line[index+1]==='"'){current+='"';index+=1;}else quoted=!quoted;
    }else if(character===delimiter&&!quoted){result.push(current);current="";}
    else current+=character;
  }
  result.push(current);
  return result;
}

async function recordCurrentTotalAssetsSnapshot(
  db:AppDatabase,
  owner:string,
  now:()=>Date,
  source:string,
){
  const portfolio=await currentPortfolio(db,owner);
  const cachedFx=await db.select().from(schema.fxRateCache).where(eq(schema.fxRateCache.id,FX_CACHE_ID)).limit(1).get();
  const at=now();
  const fx:AssetFx|null=cachedFx?{
    ratesPerUsd:{USD:cachedFx.usdPerUsd,CNY:cachedFx.cnyPerUsd,HKD:cachedFx.hkdPerUsd},
    asOf:cachedFx.quoteAsOf,
    source:cachedFx.source,
    fetchedAt:cachedFx.fetchedAt,
    cached:true,
    stale:at.getTime()-Date.parse(cachedFx.fetchedAt)>FX_CACHE_TTL_MS,
  }:null;
  const overview=await totalAssetsOverview(db,owner,portfolio,fx,"CNY",at);
  return db.transaction(tx=>insertTotalAssetSnapshot(tx,owner,overview,source,at.toISOString()));
}

function parseCurrentPortfolioJson(value:string){try{const stored=JSON.parse(value) as {input?:unknown;snapshotId?:unknown;source?:unknown};const parsed=portfolioInputSchema.safeParse(stored.input??stored);if(!parsed.success)return null;return {input:parsed.data,snapshotId:String(stored.snapshotId||"current"),source:String(stored.source||parsed.data.source)};}catch{return null;}}

async function updateCurrentPortfolioQuotes(db:AppDatabase,owner:string,quotes:Array<{symbol:string;status:string;price?:number}>,fetchedAt:string){
  if(!quotes.some(quote=>quote.status==="available"&&Number.isFinite(Number(quote.price))))return;
  await currentPortfolio(db,owner);
  const row=await db.select().from(schema.currentPortfolioStates).where(eq(schema.currentPortfolioStates.userId,owner)).limit(1).get();if(!row)return;
  const stored=parseCurrentPortfolioJson(row.portfolioJson);if(!stored)return;
  const automaticSymbols=new Set(stored.input.accounts.flatMap(account=>account.positions.filter(position=>position.quoteMode!=="manual").map(position=>canonicalSymbol(position.symbol))));
  const prices=new Map(quotes.filter(quote=>quote.status==="available"&&Number.isFinite(Number(quote.price))&&automaticSymbols.has(canonicalSymbol(quote.symbol))).map(quote=>[canonicalSymbol(quote.symbol),Number(quote.price)]));
  if(!prices.size)return;
  let changed=false;const accounts=stored.input.accounts.map(account=>({...account,positions:account.positions.map(position=>{if(position.quoteMode==="manual")return position;const price=prices.get(canonicalSymbol(position.symbol));if(price==null||price===position.price)return position;changed=true;return {...position,price};})}));
  const next=changed?portfolioInputSchema.parse({...stored.input,accounts}):stored.input;upsertCurrentPortfolio(db,next,owner,row.updatedAt,fetchedAt,stored.snapshotId,stored.source);
}

async function refreshAgentPortfolioQuotes(db:AppDatabase,owner:string,marketData:MarketDataProvider,now:()=>Date,maxAgeMs:number){
  const before=await currentPortfolio(db,owner);const requestedAt=now().toISOString();
  const symbols=[...new Set((before?.positions||[]).filter(position=>position.quote_mode!=="manual").map(position=>String(position.symbol).trim()).filter(Boolean))];
  if(!before||!symbols.length)return {portfolio:before,quoteFreshness:{status:"not_applicable",code:null,requestedAt,refreshedAt:null,maxAgeSeconds:Math.round(maxAgeMs/1000),items:[]}};
  let quotes:MarketDataQuote[];
  try{quotes=marketData.quotes?await marketData.quotes(symbols):await Promise.all(symbols.map(symbol=>marketData.quote(symbol)));}
  catch(error){const message=error instanceof Error?error.message:"行情刷新失败";quotes=symbols.map(symbol=>({symbol,status:"error",priceMode:"unavailable",error:message}));}
  const refreshedAt=now().toISOString();
  const returnedQuotes=new Map(quotes.map(quote=>[canonicalSymbol(quote.symbol),quote]));
  const evaluatedQuotes=symbols.map(symbol=>returnedQuotes.get(canonicalSymbol(symbol))||({symbol,status:"error",priceMode:"unavailable",error:"行情提供方未返回该标的"} as MarketDataQuote));
  const items=evaluatedQuotes.map(quote=>{
    const ingestedAt=quote.ingestedAt?Date.parse(quote.ingestedAt):NaN;
    const expired=Number.isFinite(ingestedAt)&&new Date(refreshedAt).getTime()-ingestedAt>maxAgeMs;
    const available=quote.status==="available"&&Number.isFinite(Number(quote.price));
    const status=available&&!expired?"fresh":expired?"stale":"unavailable";
    return {symbol:quote.symbol,status,source:quote.source||null,asOf:quote.asOf||null,ingestedAt:quote.ingestedAt||null,priceMode:quote.priceMode||"unavailable",error:expired?`行情采集时间超过 ${Math.round(maxAgeMs/1000)} 秒`:quote.error||null};
  });
  const freshSymbols=new Set(items.filter(item=>item.status==="fresh").map(item=>canonicalSymbol(item.symbol)));
  const freshQuotes=evaluatedQuotes.filter(quote=>freshSymbols.has(canonicalSymbol(quote.symbol)));
  if(freshQuotes.length)await updateCurrentPortfolioQuotes(db,owner,freshQuotes,refreshedAt);
  const portfolio=await currentPortfolio(db,owner);const freshCount=items.filter(item=>item.status==="fresh").length;
  const status=freshCount===items.length?"fresh":freshCount?"partial":"unavailable";
  const code=status==="fresh"?null:status==="partial"?"agent_context_quotes_partial":"agent_context_quotes_unavailable";
  return {portfolio,quoteFreshness:{status,code,requestedAt,refreshedAt:freshCount?refreshedAt:null,maxAgeSeconds:Math.round(maxAgeMs/1000),items}};
}

async function recordPortfolioDailyClose(db:AppDatabase,owner:string,now:Date){
  const portfolio=await currentPortfolio(db,owner);if(!portfolio)return;
  const closeDate=shanghaiDate(new Date(now.getTime()-1000));
  await db.insert(schema.portfolioValueCloses).values({id:`${owner}:${closeDate}`,userId:owner,closeDate,totalsJson:JSON.stringify(portfolio.totals_by_currency),recordedAt:now.toISOString()}).onConflictDoNothing().run();
}

function millisecondsUntilShanghaiMidnight(now:Date){const shifted=new Date(now.getTime()+8*60*60*1000);const next=Date.UTC(shifted.getUTCFullYear(),shifted.getUTCMonth(),shifted.getUTCDate()+1)-8*60*60*1000;return Math.max(1000,next-now.getTime());}
function shanghaiDate(value:Date){return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"}).format(value);}

function insertPortfolioSnapshot(tx: any, input: PortfolioInput, owner: string, source: string, createdAt: string, id = crypto.randomUUID()) {
  const totals = portfolioTotals(input);
  tx.insert(schema.portfolioSnapshots).values({ id, userId: owner, totalValue: totals.totalValue, cashValue: input.cashValue, currency: input.currency, source, createdAt }).run();
  const accountRows = totals.accounts.map(account => ({ account, id: crypto.randomUUID() }));
  tx.insert(schema.snapshotAccounts).values(accountRows.map(({ account, id: accountId }) => ({ id: accountId, snapshotId: id, accountKey: account.accountKey || crypto.randomUUID(), name: account.name, cashValue: account.cashValue, cashCurrency: account.cashCurrency }))).run();
  const positionRows = accountRows.flatMap(({ account, id: accountId }) => account.positions.map(item => ({ id: crypto.randomUUID(), snapshotId: id, accountId, symbol: item.symbol, name: item.name, quantity: item.quantity, costPrice: item.costPrice ?? null, price: item.price, quoteMode:item.quoteMode,instrumentType:item.instrumentType,contractMultiplier:item.contractMultiplier,marketValue: item.marketValue, weight: item.weight, currency: item.currency, sector: item.sector || null })));
  if (positionRows.length) tx.insert(schema.snapshotPositions).values(positionRows).run();
  return id;
}

function canonicalSymbol(symbol: string) { return symbol.trim().toUpperCase().replace(/-/g, "."); }
function inferPositionCurrency(symbol: string, fallback: string) { const value = symbol.toUpperCase(); if (/\.HK$/.test(value)) return "HKD"; if (/\.(SH|SS|SZ|BJ)$/.test(value) || /^\d{6}$/.test(value)) return "CNY"; if (/^[A-Z]/.test(value)) return "USD"; return fallback; }
function isLoopbackHost(host:string){return host==="localhost"||isLoopbackAddress(host)||host==="[::1]";}
function isLoopbackAddress(address: string) { return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1"; }
function isLocalConfigurationRequest(address:string,forwardedFor:string|string[]|undefined,realIp:string|string[]|undefined){
  if(!isLoopbackAddress(address))return false;
  const forwarded=Array.isArray(forwardedFor)?forwardedFor.join(","):forwardedFor;
  const real=Array.isArray(realIp)?realIp.join(","):realIp;
  return [forwarded,real].filter(Boolean).every(value=>String(value).split(",").every(item=>isLoopbackAddress(item.trim())));
}
function secureTokenEqual(actual: string, expected: string) {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}
function agentClientId(value: string | string[] | undefined) { return String(Array.isArray(value) ? value[0] : value || "unknown-agent").trim().slice(0, 100) || "unknown-agent"; }
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

const instrumentCatalogCaches=new WeakMap<MarketDataProvider,{expiresAt:number;items:Array<Record<string,unknown>>}>();

async function searchMarketInstruments(query: string, currentPositions: Array<Record<string, unknown>>,provider:MarketDataProvider) {
  const normalized = query.trim().toUpperCase();
  const [catalog,serviceResults] = await Promise.all([marketInstrumentCatalog(provider),provider.search(query,12).catch(()=>[])]);
  const matches = catalog.filter(item => String(item.symbol || "").toUpperCase().includes(normalized) || String(item.name || "").toUpperCase().includes(normalized)).slice(0, 12).map(catalogSearchResult);
  const searched = await Promise.all(serviceResults.map(async item => {
    const base=catalogSearchResult(item);const quote=await provider.quote(String(base.symbol));
    return quote.status==="available"?{...base,price:Number(quote.price),changePct:quote.changePct??null,source:quote.source,asOf:quote.asOf,priceMode:quote.priceMode}:base;
  }));
  const current = currentPositions.filter(item => String(item.symbol || "").toUpperCase().includes(normalized) || String(item.name || "").toUpperCase().includes(normalized)).map(item => ({ symbol: String(item.symbol), name: String(item.name), market: marketName(String(item.symbol)), currency: String(item.currency || inferPositionCurrency(String(item.symbol), "CNY")), price: Number(item.price || 0), changePct: null, source: "portfolio", asOf:"", priceMode:"saved" }));
  const exactSymbol = searchSymbolCandidate(normalized);
  const exactQuote = exactSymbol ? await provider.quote(exactSymbol) : null;
  const exact = exactQuote?.status === "available" ? [{ symbol: exactSymbol!, name: exactQuote.name || exactSymbol!, market:exactQuote.market||marketName(exactSymbol!),currency:exactQuote.currency||inferPositionCurrency(exactSymbol!,"CNY"),price:Number(exactQuote.price),changePct:exactQuote.changePct??null,source:exactQuote.source||"market",asOf:exactQuote.asOf||"",priceMode:exactQuote.priceMode }] : [];
  return mergeMarketSearchResults(exact,searched,current,matches).slice(0,12);
}

export function mergeMarketSearchResults(...groups:Array<Array<Record<string,unknown>>>) {
  const unique=new Map<string,Record<string,unknown>>();
  for(const item of groups.flat()){const key=canonicalSymbol(String(item.symbol));if(!unique.has(key))unique.set(key,item);}
  return [...unique.values()];
}

async function marketInstrumentCatalog(provider:MarketDataProvider) {
  const cached=instrumentCatalogCaches.get(provider);if(cached&&cached.expiresAt>Date.now())return cached.items;
  try {
    const items=await provider.fundamentals(5000);instrumentCatalogCaches.set(provider,{expiresAt:Date.now()+5*60_000,items});return items;
  } catch { return []; }
}

function catalogSearchResult(item: Record<string, unknown>) {
  const exchange = String(item.exchange || "").toUpperCase(); const raw = String(item.symbol || "");
  const suffix = exchange === "XSHG" ? ".SH" : exchange === "XSHE" ? ".SZ" : ["XBSE", "BSE"].includes(exchange) ? ".BJ" : "";
  const symbol = suffix && !raw.toUpperCase().endsWith(suffix) ? `${raw}${suffix}` : raw;
  const price=Number(item.price||0);const asOf=String(item.asOf||item.as_of||item.observed_at||item.quote_at||item.ingested_at||"");
  const rawChange=item.changePct??item.change_pct;
  return { symbol, name: String(item.name || symbol), market:String(item.market||marketName(symbol)),currency:String(item.currency||inferPositionCurrency(symbol,"CNY")),price,changePct:rawChange==null?null:Number(rawChange),source:String(item.source||"market"),asOf,priceMode:price>0?"snapshot":"unavailable" };
}

export function searchSymbolCandidate(query: string) { if (/^\d{4,5}(\.HK)?$/.test(query)) return query.endsWith(".HK") ? query : `${query.padStart(4,"0")}.HK`;if (/^\d{6}(\.(SH|SS|SZ|BJ))?$/.test(query)) {if (/\./.test(query))return query;return `${query}.${/^[69]/.test(query)?"SH":/^[48]/.test(query)?"BJ":"SZ"}`;}if (/^[A-Z][A-Z0-9.-]{0,11}(\.(US|NYSE|NASDAQ))?$/.test(query))return query;return null; }
function marketName(symbol: string) { const currency=inferPositionCurrency(symbol,"");return currency==="USD"?"美国":currency==="HKD"?"香港":currency==="CNY"?"中国内地":"待识别"; }

type MarketFxPayload=MarketDataFx;
const FX_CACHE_ID="global";
const FX_CACHE_TTL_MS=7*24*60*60*1000;

async function cachedMarketFx(db:AppDatabase,fetcher:()=>Promise<MarketFxPayload>,now:Date){
  const row=await db.select().from(schema.fxRateCache).where(eq(schema.fxRateCache.id,FX_CACHE_ID)).limit(1).get();
  const fetchedAt=row?new Date(row.fetchedAt).getTime():Number.NaN;
  const fresh=row&&Number.isFinite(fetchedAt)&&now.getTime()-fetchedAt<FX_CACHE_TTL_MS;
  if(fresh)return serializeFxCache(row,true,false);
  try{
    const latest=await fetcher();const refreshedAt=now.toISOString();
    await db.insert(schema.fxRateCache).values({id:FX_CACHE_ID,usdPerUsd:latest.ratesPerUsd.USD,cnyPerUsd:latest.ratesPerUsd.CNY,hkdPerUsd:latest.ratesPerUsd.HKD,quoteAsOf:latest.asOf,source:latest.source,fetchedAt:refreshedAt})
      .onConflictDoUpdate({target:schema.fxRateCache.id,set:{usdPerUsd:latest.ratesPerUsd.USD,cnyPerUsd:latest.ratesPerUsd.CNY,hkdPerUsd:latest.ratesPerUsd.HKD,quoteAsOf:latest.asOf,source:latest.source,fetchedAt:refreshedAt}}).run();
    return {...latest,fetchedAt:refreshedAt,cached:false,stale:false};
  }catch(error){
    if(row)return serializeFxCache(row,true,true);
    throw error;
  }
}

async function settlementMarketFx(db:AppDatabase,fetcher:()=>Promise<MarketFxPayload>,now:Date):Promise<SettlementMarketFx>{
  const fx=await cachedMarketFx(db,fetcher,now);
  const quoteTime=new Date(fx.asOf).getTime();
  if(fx.stale)throw new Error("汇率缓存已超过 7 天且刷新失败");
  if(!Number.isFinite(quoteTime)||now.getTime()-quoteTime>=FX_CACHE_TTL_MS)throw new Error("汇率报价时间无效或已超过 7 天");
  const rate=Math.round((fx.ratesPerUsd.CNY/fx.ratesPerUsd.HKD)*100_000_000)/100_000_000;
  if(!Number.isFinite(rate)||rate<=0)throw new Error("汇率数据无法换算 HKD/CNY");
  return {rate,source:fx.source,asOf:fx.asOf,fetchedAt:fx.fetchedAt};
}

function serializeFxCache(row:typeof schema.fxRateCache.$inferSelect,cached:boolean,stale:boolean){return {ratesPerUsd:{USD:row.usdPerUsd,CNY:row.cnyPerUsd,HKD:row.hkdPerUsd},asOf:row.quoteAsOf,source:row.source,fetchedAt:row.fetchedAt,cached,stale};}

export function marketQuoteMatches(input: string, item: Record<string, unknown>) {
  const value = input.trim().toUpperCase();
  const itemSymbol = String(item.symbol || "").toUpperCase();
  const exchange = String(item.exchange || "").toUpperCase();
  const digits = value.replace(/\D/g, "");
  const isAShare = /\.(SH|SS|SZ|BJ)$/.test(value) || /^\d{6}$/.test(value);
  if (isAShare && digits && itemSymbol.replace(/\D/g, "") !== digits.padStart(6, "0")) return false;
  if (/\.(SH|SS)$/.test(value)) return exchange === "XSHG";
  if (/\.SZ$/.test(value)) return exchange === "XSHE";
  if (/\.BJ$/.test(value)) return ["XBSE", "BSE"].includes(exchange);
  if (/\.HK$/.test(value)) return itemSymbol === value && (String(item.market || "").toUpperCase() === "HK" || ["XHKG", "HKEX", "HKG"].includes(exchange));
  if (/^[A-Z]/.test(value)) return itemSymbol.replace(/\./g, "-") === value.replace(/\.(US|NYSE|NASDAQ)$/, "").replace(/\./g, "-") && (String(item.market || "").toUpperCase() === "US" || ["XNAS", "XNYS", "ARCX", "BATS", "IEXG"].includes(exchange));
  if (/^\d{6}$/.test(value)) {
    if (/^[69]/.test(value)) return exchange === "XSHG";
    if (/^[03]/.test(value)) return exchange === "XSHE";
    if (/^[48]/.test(value)) return ["XBSE", "BSE"].includes(exchange);
  }
  return false;
}

function rowToDecisionInput(row: DecisionRow): DecisionInput {
  return decisionInputSchema.parse({
    id: row.id,
    caseId:row.caseId,
    relationType:row.relationType,
    company: row.company,
    symbol: row.symbol,
    action: row.action,
    decisionDate: row.decisionDate,
    targetWeight: row.targetWeight,
    planPriceMin: row.planPriceMin,
    planPriceMax: row.planPriceMax,
    planQuantity: row.planQuantity,
    executionDeadline: row.executionDeadline,
    cancelConditions: row.cancelConditions,
    stopLossPlan: row.stopLossPlanJson?JSON.parse(row.stopLossPlanJson):null,
    nextReviewAt: row.nextReviewAt,
    answers: JSON.parse(row.answersJson),
  });
}

async function buildActionQueue(db:AppDatabase,owner:string,rows:DecisionRow[]) {
  const today = new Date().toISOString().slice(0, 10);
  const caseRows=await db.select().from(schema.investmentCases).where(eq(schema.investmentCases.userId,owner)).all();
  const caseIds=caseRows.map(item=>item.id);
  const caseExitReviews=new Set((caseIds.length?await db.select({caseId:schema.caseReviews.caseId}).from(schema.caseReviews).where(and(eq(schema.caseReviews.reviewType,"exit"),inArray(schema.caseReviews.caseId,caseIds))).all():[]).map(item=>item.caseId));
  const latestDecisionByCase=new Map<string,string>();
  [...rows].filter(row=>row.caseId&&(row.status==="finalized"||row.status==="failed")).sort((left,right)=>left.createdAt.localeCompare(right.createdAt)).forEach(row=>latestDecisionByCase.set(row.caseId!,row.id));
  const items: Array<{ id: string; decisionId: string; company: string; type: "draft" | "execution" | "review" | "exit_review"; dueAt: string | null; overdue: boolean; progress?: number; recordingMode?:string }> = [];
  for (const row of rows) {
    if (row.status === "draft") {
      items.push({ id: `draft:${row.id}`, decisionId: row.id, company: row.company, type: "draft", dueAt: null, overdue: false, recordingMode:row.recordingMode });
      continue;
    }
    if (row.status === "voided"||row.status === "failed") continue;
    const [executionRows, correctionRows,legRows] = await Promise.all([
      db.select().from(schema.executions).where(eq(schema.executions.decisionId, row.id)).all(),
      db.select().from(schema.corrections).where(eq(schema.corrections.decisionId, row.id)).all(),
      db.select().from(schema.decisionLegs).where(eq(schema.decisionLegs.decisionId,row.id)).orderBy(schema.decisionLegs.sequence).all(),
    ]);
    const effectiveExecutions = applyCorrections(executionRows.map(serializeExecution), correctionRows, "execution");
    const expectedSide=row.action==="sell"||row.action==="reduce"?"sell":"buy";
    const executedQuantity = effectiveExecutions.filter(item=>item.side===expectedSide&&(!item.lifecycle_role||item.lifecycle_role===(expectedSide==="buy"?"entry":"exit"))).reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    const plannedQuantity = Number(row.planQuantity || 0);
    const executableLegs=legRows.filter(leg=>leg.action!=="hold");
    const legProgress=executableLegs.map(leg=>{const planned=Number(leg.planQuantity||0);const side=leg.action==="sell"||leg.action==="reduce"?"sell":"buy";const role=side==="buy"?"entry":"exit";const executed=effectiveExecutions.filter(item=>item.decision_leg_id===leg.id&&item.side===side&&(!item.lifecycle_role||item.lifecycle_role===role)).reduce((sum,item)=>sum+Number(item.quantity||0),0);return planned>0?Math.min(100,executed/planned*100):(executed>0?100:0);});
    const executionComplete=executableLegs.length>1?legProgress.every(progress=>progress>=100):plannedQuantity > 0 ? executedQuantity >= plannedQuantity : executionRows.length > 0;
    const investmentCase=caseRows.find(item=>item.id===row.caseId);
    if (investmentCase?.status!=="closed"&&row.action !== "hold" && !executionComplete) {
      const dueAt = executableLegs.map(leg=>leg.executionDeadline).filter((value):value is string=>Boolean(value)).sort()[0]||row.executionDeadline;
      items.push({ id: `execution:${row.id}`, decisionId: row.id, company: row.company, type: "execution", dueAt, overdue: Boolean(dueAt && dueAt < today), progress:executableLegs.length>1?legProgress.reduce((sum,value)=>sum+value,0)/legProgress.length:plannedQuantity > 0 ? Math.min(100, executedQuantity / plannedQuantity * 100) : 0 });
    }
    const latestReviewRow = await db.select().from(schema.reviews)
      .where(eq(schema.reviews.decisionId, row.id)).orderBy(desc(schema.reviews.reviewedAt)).limit(1).get();
    const latestReview = latestReviewRow ? applyCorrections([serializeReview(latestReviewRow)], correctionRows, "review")[0] : null;
    if (latestReview?.review_type === "exit") continue;
    if (investmentCase?.status==="closed"&&row.caseId&&!caseExitReviews.has(row.caseId)&&latestDecisionByCase.get(row.caseId)===row.id) {
      items.push({ id: `exit_review:${row.id}`, decisionId: row.id, company: row.company, type: "exit_review", dueAt: null, overdue: false });
    }
  }
  return items.sort((a, b) => Number(b.overdue) - Number(a.overdue) || String(a.dueAt || "9999").localeCompare(String(b.dueAt || "9999")));
}

function disciplineErrorReply(reply: FastifyReply, error: unknown) {
  if (error instanceof DisciplineError) {
    return reply.code(error.statusCode).send({ error: error.message, code: error.code });
  }
  throw error;
}

export function assertSafeApiPort(port:number,profile=process.env.INVESTRACE_PROFILE){
  if(profile==="development"&&port===8798)throw new Error("开发环境拒绝占用正式 API 端口 8798");
}

export function assertSafeListenBoundary(host:string,environment:Record<string,string|undefined>=process.env){
  if((environment.AUTH_MODE?.trim()||"local")==="local"&&!isLoopbackHost(host)){
    throw new Error("AUTH_MODE=local 只允许监听回环地址；非回环部署必须使用 AUTH_MODE=gateway");
  }
}

async function start() {
  const port = Number(process.env.PORT || 8798);
  assertSafeApiPort(port);
  const host = process.env.HOST || "127.0.0.1";
  assertSafeListenBoundary(host);
  const app = await buildApp({ logger: true, notificationWorker: true, portfolioCloseWorker:true });
  await app.listen({ port, host });
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntrypoint) {
  start().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
