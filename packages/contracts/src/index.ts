import { z } from "zod";

export const instrumentTypeSchema = z.enum(["equity", "option", "fund", "bond", "cash", "crypto", "other"]);
export const contractMultiplierSchema = z.coerce.number().int().positive().max(1_000_000_000);
export const quoteModeSchema = z.enum(["automatic", "manual"]);

export const positionSchema = z.object({
  symbol: z.string().trim().min(1),
  name: z.string().trim().min(1),
  quantity: z.coerce.number().min(0),
  costPrice: z.coerce.number().min(0).nullable().optional(),
  price: z.coerce.number().min(0),
  quoteMode: quoteModeSchema.default("automatic"),
  instrumentType: instrumentTypeSchema.default("equity"),
  contractMultiplier: contractMultiplierSchema.optional(),
  currency: z.string().trim().min(1).default("CNY"),
  sector: z.string().trim().optional().default(""),
}).superRefine((value, context) => {
  if (value.instrumentType === "option" && value.contractMultiplier == null) {
    context.addIssue({ code: "custom", path: ["contractMultiplier"], message: "期权持仓必须明确填写合约乘数" });
  }
}).transform((value) => ({ ...value, contractMultiplier: value.contractMultiplier ?? 1 }));

export const brokerAccountInputSchema = z.object({
  accountKey: z.string().optional(),
  name: z.string().trim().min(1),
  cashValue: z.coerce.number().min(0),
  cashCurrency: z.string().trim().min(1),
  positions: z.array(positionSchema),
});

export const assetAccountTypeSchema = z.enum([
  "brokerage",
  "bank",
  "digital_wallet",
  "wealth_management",
  "other",
]);
export const assetValuationModeSchema = z.enum(["market_mixed", "manual"]);
export const manualAssetTypeSchema = z.enum([
  "cash_balance",
  "term_deposit",
  "wealth_product",
  "receivable",
  "other",
]);
export const supportedAssetCurrencySchema = z.enum(["CNY", "HKD", "USD"]);

export const assetAccountCreateSchema = z.object({
  accountKey: z.string().trim().min(1).max(120).optional(),
  accountType: assetAccountTypeSchema,
  institution: z.string().trim().max(120).default(""),
  name: z.string().trim().min(1).max(120),
  baseCurrency: supportedAssetCurrencySchema.default("CNY"),
  includeInTotalAssets: z.boolean().default(true),
  staleAfterDays: z.coerce.number().int().min(1).max(3650).nullable().optional(),
  sortOrder: z.coerce.number().int().min(0).default(0),
}).transform((value) => ({
  ...value,
  valuationMode: value.accountType === "brokerage" ? "market_mixed" as const : "manual" as const,
}));

export const assetAccountUpdateSchema = z.object({
  institution: z.string().trim().max(120).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  baseCurrency: supportedAssetCurrencySchema.optional(),
  includeInTotalAssets: z.boolean().optional(),
  staleAfterDays: z.coerce.number().int().min(1).max(3650).nullable().optional(),
  sortOrder: z.coerce.number().int().min(0).optional(),
}).refine((value) => Object.keys(value).length > 0, "至少需要修改一个字段");

export const manualAssetCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  assetType: manualAssetTypeSchema,
  currency: supportedAssetCurrencySchema,
  note: z.string().trim().max(500).default(""),
  initialValue: z.coerce.number().min(0).optional(),
  asOf: z.string().datetime().optional(),
});

export const manualAssetUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  assetType: manualAssetTypeSchema.optional(),
  currency: supportedAssetCurrencySchema.optional(),
  note: z.string().trim().max(500).optional(),
}).refine((value) => Object.keys(value).length > 0, "至少需要修改一个字段");

export const manualAssetValuationInputSchema = z.object({
  value: z.coerce.number().min(0),
  currency: supportedAssetCurrencySchema,
  asOf: z.string().datetime(),
  note: z.string().trim().max(500).default(""),
  idempotencyKey: z.string().trim().min(8).max(200).optional(),
});

export const manualAssetImportItemSchema = z.object({
  name: z.string().trim().min(1).max(120),
  assetType: manualAssetTypeSchema.default("cash_balance"),
  value: z.coerce.number().min(0),
  currency: supportedAssetCurrencySchema,
  asOf: z.string().datetime(),
  note: z.string().trim().max(500).default(""),
});

export const manualAssetImportPreviewSchema = z.object({
  accountId: z.string().trim().min(1),
  text: z.string().trim().min(1).max(200_000),
});

export const manualAssetImportCommitSchema = z.object({
  accountId: z.string().trim().min(1),
  items: z.array(manualAssetImportItemSchema).min(1).max(500),
  idempotencyKey: z.string().trim().min(8).max(200),
  confirmation: z.object({ import: z.literal(true) }),
});

export const brokerageAccountUpdateSchema = brokerAccountInputSchema.extend({
  expectedPortfolioVersion: z.string().trim().min(1),
});

export const portfolioInputSchema = z.object({
  cashValue: z.coerce.number().min(0).optional(),
  currency: z.string().trim().min(1).default("CNY"),
  source: z.enum(["manual", "csv", "import"]).default("manual"),
  positions: z.array(positionSchema).optional(),
  accounts: z.array(brokerAccountInputSchema).min(1).optional(),
}).superRefine((value, context) => {
  if (!value.accounts && value.cashValue == null) context.addIssue({ code: "custom", path: ["accounts"], message: "至少需要一个券商账户" });
}).transform((value) => {
  const accounts = value.accounts || [{ accountKey: "legacy", name: "原有账户", cashValue: value.cashValue || 0, cashCurrency: value.currency, positions: value.positions || [] }];
  return { ...value, accounts, cashValue: accounts.reduce((sum, account) => sum + account.cashValue, 0), positions: accounts.flatMap((account) => account.positions) };
});

export const technicalAnalysisSchema = z.object({
  enabled: z.boolean().default(false),
  timeframe: z.string().default(""),
  marketStructure: z.string().default(""),
  keyLevels: z.string().default(""),
  triggerConditions: z.string().default(""),
  invalidationConditions: z.string().default(""),
  exitPlan: z.string().default(""),
  indicators: z.string().default(""),
});

export const decisionAnswersSchema = z.object({
  thesis: z.string().default(""),
  whyNow: z.string().default(""),
  opportunityCost: z.string().default(""),
  marketContext: z.string().default(""),
  baseCase: z.string().default(""),
  downside: z.string().default(""),
  invalidation: z.string().default(""),
  discipline: z.string().default(""),
  emotion: z.string().default("平静"),
  fundingSource: z.string().default(""),
  whatChanged: z.string().default(""),
  technicalAnalysis: technicalAnalysisSchema.optional(),
});

export const decisionRelationSchema = z.enum(["initial", "continuation", "stronger", "weaker", "invalidated", "valuation", "exit"]);
export const investmentCaseTypeSchema=z.enum(["single_asset","rotation","basket","pair_trade","hedge","event","other"]);
export const caseInstrumentRoleSchema=z.enum(["primary","source","destination","hedge","benchmark","watch"]);
export const renameInvestmentCaseInputSchema=z.object({title:z.string().trim().min(2).max(200)});

export const decisionLegInputSchema=z.object({
  id:z.string().optional(),
  symbol:z.string().trim().min(1),
  company:z.string().trim().min(1),
  action:z.enum(["buy","add","reduce","sell","hold"]),
  targetWeight:z.coerce.number().min(0).max(100).nullable().optional(),
  planPriceMin:z.coerce.number().positive().nullable().optional(),
  planPriceMax:z.coerce.number().positive().nullable().optional(),
  planQuantity:z.coerce.number().positive().nullable().optional(),
  executionDeadline:z.string().nullable().optional(),
  cancelConditions:z.string().default(""),
  role:caseInstrumentRoleSchema.optional(),
  fundingLegId:z.string().nullable().optional(),
});

export const stopLossPlanSchema = z.object({
  enabled: z.boolean().default(false),
  threshold: z.coerce.number().positive().nullable().optional(),
  actionText: z.string().trim().default(""),
  startsOn: z.string().default(""),
  expiresOn: z.string().nullable().optional(),
  emailNotification: z.boolean().default(false),
}).superRefine((value, context) => {
  if (!value.enabled) return;
  if (value.threshold == null) context.addIssue({ code: "custom", path: ["threshold"], message: "请填写止损价格" });
  if (!value.actionText) context.addIssue({ code: "custom", path: ["actionText"], message: "请写明触发后的动作" });
  if (!value.startsOn) context.addIssue({ code: "custom", path: ["startsOn"], message: "请选择开始检查日期" });
});

export const decisionInputSchema = z.object({
  id: z.string().optional(),
  caseId: z.string().nullable().optional(),
  relationType: decisionRelationSchema.default("initial"),
  caseTitle:z.string().trim().optional(),
  caseType:investmentCaseTypeSchema.optional(),
  company: z.string().trim().min(1),
  symbol: z.string().trim().default(""),
  action: z.enum(["buy", "add", "reduce", "sell", "hold"]),
  decisionDate: z.string().min(1),
  targetWeight: z.coerce.number().min(0).max(100).nullable().optional(),
  nextReviewAt: z.string().nullable().optional(),
  planPriceMin: z.coerce.number().positive().nullable().optional(),
  planPriceMax: z.coerce.number().positive().nullable().optional(),
  planQuantity: z.coerce.number().positive().nullable().optional(),
  executionDeadline: z.string().nullable().optional(),
  cancelConditions: z.string().default(""),
  stopLossPlan: stopLossPlanSchema.nullable().optional(),
  answers: decisionAnswersSchema,
  legs:z.array(decisionLegInputSchema).min(1).max(12).optional(),
}).superRefine((value, context) => {
  if (["reduce", "sell"].includes(value.action) && value.stopLossPlan?.enabled) {
    context.addIssue({ code: "custom", path: ["stopLossPlan", "enabled"], message: "减仓和清仓决策不适用价格止损规则" });
  }
  if (value.stopLossPlan?.enabled && !value.symbol) {
    context.addIssue({ code: "custom", path: ["symbol"], message: "创建价格止损通知前必须填写证券代码" });
  }
  const legs=value.legs||[];
  if(legs.length>1&&value.stopLossPlan?.enabled)context.addIssue({code:"custom",path:["stopLossPlan","enabled"],message:"多动作决策暂不支持案例级价格止损，请在单独动作中管理"});
  if(value.caseType==="rotation"){
    if(!legs.some(leg=>leg.action==="sell"||leg.action==="reduce"))context.addIssue({code:"custom",path:["legs"],message:"换仓决策至少需要一个卖出或减仓动作"});
    if(!legs.some(leg=>leg.action==="buy"||leg.action==="add"))context.addIssue({code:"custom",path:["legs"],message:"换仓决策至少需要一个买入或加仓动作"});
  }
});

export const agentDecisionValidationInputSchema = z.object({
  decision: decisionInputSchema,
});

export const agentPairingStartInputSchema = z.object({
  clientId: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(100),
});

export const agentPairingTokenInputSchema = z.object({
  deviceCode: z.string().trim().min(32).max(200),
});

export const agentDecisionCommitInputSchema = z.object({
  mode: z.enum(["draft", "finalized"]).default("draft"),
  idempotencyKey: z.string().trim().min(8).max(200),
  confirmation: z.object({
    finalize: z.boolean().default(false),
    notification: z.boolean().default(false),
  }).default({ finalize: false, notification: false }),
  decision: decisionInputSchema,
}).superRefine((value, context) => {
  if (value.mode === "finalized" && !value.confirmation.finalize) {
    context.addIssue({ code: "custom", path: ["confirmation", "finalize"], message: "正式固化决策前必须取得用户明确确认" });
  }
  if (value.mode === "finalized" && value.decision.stopLossPlan?.emailNotification && !value.confirmation.notification) {
    context.addIssue({ code: "custom", path: ["confirmation", "notification"], message: "只有用户明确请求提醒时才能创建邮件提醒" });
  }
});

export const notificationSettingsInputSchema = z.object({
  email: z.string().trim().email("邮箱格式不正确").or(z.literal("")),
  emailEnabled: z.boolean().default(true),
});

export const webPushSubscriptionInputSchema = z.object({
  endpoint: z.string().url().max(2048),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    p256dh: z.string().min(1).max(1024),
    auth: z.string().min(1).max(1024),
  }),
});

export const smtpSettingsInputSchema = z.object({
  host: z.string().trim().min(1,"请填写 SMTP 服务器").max(253),
  port: z.coerce.number().int().min(1).max(65535),
  secure: z.boolean().default(false),
  from: z.string().trim().min(1,"请填写发件人").max(240),
  user: z.string().trim().max(240).default(""),
  password: z.string().max(1024).optional(),
  clearPassword: z.boolean().default(false),
});

export const llmSettingsInputSchema = z.object({
  provider: z.string().trim().min(1).max(120),
  baseUrl: z.string().trim().url("请填写有效的 LLM Base URL").max(2048),
  model: z.string().trim().min(1, "请填写模型名称").max(240),
  apiKey: z.string().max(4096).optional(),
  clearApiKey: z.boolean().default(false),
  timeoutMs: z.coerce.number().int().min(1000).max(120000),
});

const notificationBaseSchema = z.object({
  decisionId: z.string().nullable().optional(),
  actionText: z.string().trim().min(1),
  emailEnabled: z.boolean().default(true),
});

export const closeBelowNotificationInputSchema = notificationBaseSchema.extend({
  company: z.string().trim().min(1),
  symbol: z.string().trim().min(1),
  ruleType: z.literal("close_below"),
  threshold: z.coerce.number().positive(),
  schedule: z.literal("daily_close"),
  startsOn: z.string().min(1),
  expiresOn: z.string().nullable().optional(),
});

export const scheduledOnceNotificationInputSchema = notificationBaseSchema.extend({
  ruleType: z.literal("scheduled_once"),
  scheduledAt: z.string().datetime({ offset: true }),
  timeZone: z.string().trim().min(1).refine(isValidTimeZone, "时区必须是有效的 IANA 时区"),
  title: z.string().trim().min(1).max(200),
});

export const notificationRuleInputSchema = z.discriminatedUnion("ruleType", [
  closeBelowNotificationInputSchema,
  scheduledOnceNotificationInputSchema,
]);

export const agentScheduledNotificationInputSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(200),
  confirmation: z.object({ notification: z.boolean().default(false) }),
  notification: scheduledOnceNotificationInputSchema,
}).superRefine((value, context) => {
  if (!value.confirmation.notification) {
    context.addIssue({ code: "custom", path: ["confirmation", "notification"], message: "只有用户明确请求提醒时才能创建邮件提醒" });
  }
});

const contractNoteMoneySchema=z.object({
  fieldName:z.string().trim().min(1),
  amount:z.coerce.number().positive().optional(),
  currency:z.string().trim().min(1),
}).transform(value=>value.amount==null?undefined:{...value,amount:value.amount});

const stockConnectContractNoteSchema=z.object({
  broker:z.string().trim().min(1),
  channel:z.literal("stock_connect").default("stock_connect"),
  settlementPrincipal:contractNoteMoneySchema.optional(),
  netCashAmount:contractNoteMoneySchema.optional(),
  brokerSettlementRate:z.object({fieldName:z.string().trim().min(1),rate:z.coerce.number().positive().optional(),quoteCurrency:z.string().trim().min(1).default("HKD"),settlementCurrency:z.string().trim().min(1).default("CNY"),asOf:z.string().min(1).optional()}).transform(value=>value.rate==null?undefined:{...value,rate:value.rate}).optional(),
  rawFields:z.record(z.string(),z.union([z.string(),z.number(),z.boolean(),z.null()])).default({}),
}).superRefine((value,context)=>{
  const supplied=[value.settlementPrincipal,value.netCashAmount,value.brokerSettlementRate].filter(Boolean).length;
  if(supplied>1)context.addIssue({code:"custom",message:"交割单结算本金、净现金额与券商结算汇率最多填写一种",path:["settlementPrincipal"]});
});

export const executionLifecycleRoleSchema=z.enum(["entry","exit","hedge","adjustment"]);
export const executionPositionEffectSchema=z.enum(["open","increase","reduce","close"]);
export const executionPlanSourceSchema=z.object({
  type:z.enum(["decision_plan","stop_loss","exit_plan","amendment","roll"]),
  id:z.string().trim().min(1),
  version:z.coerce.number().int().positive().default(1),
});

export const executionInputSchema = z.object({
  decisionLegId:z.string().trim().min(1).optional(),
  accountKey: z.string().trim().min(1).optional(),
  side: z.enum(["buy", "sell"]),
  lifecycleRole:executionLifecycleRoleSchema.optional(),
  positionEffect:executionPositionEffectSchema.optional(),
  planSource:executionPlanSourceSchema.optional(),
  executedAt: z.string().min(1),
  price: z.coerce.number().positive(),
  quantity: z.coerce.number().positive(),
  instrumentType: instrumentTypeSchema.default("equity"),
  contractMultiplier: contractMultiplierSchema.optional(),
  fees: z.coerce.number().min(0).default(0),
  quoteCurrency: z.string().trim().min(1).optional(),
  settlementCurrency: z.string().trim().min(1).optional(),
  settlementAmount: z.coerce.number().positive().optional(),
  settlementFxRate: z.coerce.number().positive().optional(),
  feesCurrency: z.string().trim().min(1).optional(),
  stockConnect: z.boolean().default(false),
  contractNote: stockConnectContractNoteSchema.optional(),
  note: z.string().default(""),
}).superRefine((value,context)=>{
  if(value.instrumentType==="option"&&value.contractMultiplier==null)context.addIssue({code:"custom",path:["contractMultiplier"],message:"期权成交必须明确填写合约乘数"});
  if(value.settlementAmount!=null&&value.settlementFxRate!=null)context.addIssue({code:"custom",path:["settlementAmount"],message:"精确结算金额与结算汇率只能填写一种"});
  if(value.stockConnect&&!value.contractNote)context.addIssue({code:"custom",path:["contractNote"],message:"港股通成交需要填写券商和交割单原始字段"});
  if(value.contractNote&&!value.stockConnect)context.addIssue({code:"custom",path:["stockConnect"],message:"提交港股通交割单时必须启用港股通模式"});
}).transform(value=>({...value,contractMultiplier:value.contractMultiplier??1}));

export const agentExecutionInputSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(200),
  confirmation: z.object({ execution: z.boolean().default(false) }),
  execution: executionInputSchema,
}).superRefine((value, context) => {
  if (!value.confirmation.execution) {
    context.addIssue({ code: "custom", path: ["confirmation", "execution"], message: "补录成交并更新持仓前必须取得用户明确确认" });
  }
});

export const agentPostTradeExecutionInputSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(200),
  confirmation: z.object({ execution: z.boolean().default(false) }),
  trade: z.object({
    caseId:z.string().trim().min(1).optional(),
    company: z.string().trim().optional(),
    symbol: z.string().trim().min(1),
    execution: executionInputSchema,
  }),
}).superRefine((value, context) => {
  if (!value.confirmation.execution) {
    context.addIssue({ code: "custom", path: ["confirmation", "execution"], message: "补录成交并更新持仓前必须取得用户明确确认" });
  }
});

export const agentExecutionAttributionInputSchema=z.object({
  idempotencyKey:z.string().trim().min(8).max(200),
  confirmation:z.object({executionAttribution:z.literal(true)}),
  attribution:z.object({
    effectiveDecisionId:z.string().trim().min(1),
    effectiveDecisionLegId:z.string().trim().min(1),
    effectiveCaseId:z.string().trim().min(1),
    lifecycleRole:executionLifecycleRoleSchema,
    positionEffect:executionPositionEffectSchema,
    planSource:executionPlanSourceSchema.optional(),
    reason:z.string().trim().min(1).max(1000),
  }),
});

export const agentExecutionCorrectionInputSchema=z.object({
  idempotencyKey:z.string().trim().min(8).max(200),
  confirmation:z.object({executionCorrection:z.literal(true)}),
  reason:z.string().trim().min(1).max(1000),
  expectedCurrentSnapshotId:z.string().trim().min(1).optional(),
  correctedExecution:executionInputSchema.superRefine((value,context)=>{
    if(!value.accountKey)context.addIssue({code:"custom",path:["accountKey"],message:"成交更正必须明确券商账户"});
  }),
});

export const cashDepositInputSchema=z.object({
  accountKey:z.string().trim().min(1),
  occurredAt:z.string().trim().min(1).refine(value=>Number.isFinite(new Date(value).getTime()),"入金时间无效"),
  amount:z.coerce.number().positive(),
  currency:z.string().trim().min(1),
  note:z.string().default(""),
  reference:z.string().trim().min(1).optional(),
});

export const agentCashDepositInputSchema=z.object({
  idempotencyKey:z.string().trim().min(8).max(200),
  confirmation:z.object({cashDeposit:z.boolean().default(false)}),
  deposit:cashDepositInputSchema,
}).superRefine((value,context)=>{if(!value.confirmation.cashDeposit)context.addIssue({code:"custom",path:["confirmation","cashDeposit"],message:"记录现金入金并更新组合前必须取得用户明确确认"});});
export type CashDepositInput=z.infer<typeof cashDepositInputSchema>;

export const dividendRecordInputSchema=z.object({
  accountKey:z.string().trim().min(1),symbol:z.string().trim().min(1),company:z.string().trim().min(1),
  shares:z.coerce.number().positive(),grossAmount:z.coerce.number().nonnegative(),taxAmount:z.coerce.number().nonnegative().default(0),
  netAmount:z.coerce.number().positive(),currency:z.string().trim().min(1),
  paidAt:z.string().trim().min(1).refine(value=>Number.isFinite(new Date(value).getTime()),"到账时间无效"),note:z.string().default(""),
}).superRefine((value,context)=>{if(value.netAmount>value.grossAmount)context.addIssue({code:"custom",path:["netAmount"],message:"实际到账不能高于税前金额"});});
export const dividendForecastInputSchema=z.object({
  symbol:z.string().trim().min(1),company:z.string().trim().min(1),year:z.coerce.number().int().min(2000).max(2200),
  inputType:z.enum(["announced","prior_year_baseline"]),amountPerShare:z.coerce.number().positive(),currency:z.string().trim().min(1),
  expectedPayDate:z.string().nullable().optional(),sourceNote:z.string().default(""),
}).superRefine((value,context)=>{if(value.inputType==="announced"&&!value.expectedPayDate)context.addIssue({code:"custom",path:["expectedPayDate"],message:"已公告股息需要预计派发日"});if(value.expectedPayDate&&!/^\d{4}-\d{2}-\d{2}$/.test(value.expectedPayDate))context.addIssue({code:"custom",path:["expectedPayDate"],message:"派发日格式无效"});});
export const dividendMarketRefreshInputSchema=z.object({year:z.coerce.number().int().min(2000).max(2200),symbols:z.array(z.string().trim().min(1)).min(1).max(100).optional(),forceBaseline:z.boolean().default(false)});
export type DividendRecordInput=z.infer<typeof dividendRecordInputSchema>;
export type DividendForecastInput=z.infer<typeof dividendForecastInputSchema>;

export const exposureDimensionSchema=z.enum(["asset_class","market","industry","theme","factor","currency"]);
export const exposureAssignmentSchema=z.object({
  dimension:exposureDimensionSchema,label:z.string().trim().min(1).max(100),weight:z.coerce.number().min(0).max(100),
  source:z.enum(["market_fact","lookthrough","llm","manual"]),confidence:z.coerce.number().min(0).max(1),
  evidence:z.array(z.string().trim().min(1)).max(20).default([]),
});
export const exposureRefreshInputSchema=z.object({
  symbols:z.array(z.string().trim().min(1)).min(1).max(100),useLlm:z.boolean().default(false),
  confirmedExternal:z.boolean().default(false),
}).superRefine((value,context)=>{if(value.useLlm&&!value.confirmedExternal)context.addIssue({code:"custom",path:["confirmedExternal"],message:"发送事实资料到外部 LLM 前必须明确确认"});});
export const exposureOverrideInputSchema=z.object({
  assignments:z.array(exposureAssignmentSchema).min(1).max(100),
});

export const agentDraftCleanupInputSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(200),
  confirmation: z.object({ cleanup: z.boolean().default(false) }),
  draftIds: z.array(z.string().uuid()).min(1).max(100),
}).superRefine((value, context) => {
  if (!value.confirmation.cleanup) {
    context.addIssue({ code: "custom", path: ["confirmation", "cleanup"], message: "删除草稿并修复前序关系前必须取得用户明确确认" });
  }
});

export const agentDraftArchiveInputSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(200),
  confirmation: z.object({ archiveDrafts: z.literal(true) }),
  drafts: z.array(z.object({ id: z.string().uuid(), reason: z.string().trim().min(1).max(1000) })).min(1).max(100),
});

export const reviewInputSchema = z.object({
  reviewType: z.enum(["periodic", "event", "exit"]),
  reviewedAt: z.string().min(1),
  thesisStatus: z.enum(["stronger", "unchanged", "weaker", "broken"]),
  outcome: z.string().trim().min(1),
  lessons: z.string().default(""),
  nextAction: z.enum(["hold", "add", "reduce", "exit", "observe"]),
  judgmentScore: z.coerce.number().int().min(1).max(5),
  executionScore: z.coerce.number().int().min(1).max(5),
  resultScore: z.coerce.number().int().min(1).max(5),
  luckScore: z.coerce.number().int().min(1).max(5),
  nextReviewAt: z.string().nullable().optional(),
}).superRefine((value, context) => {
  if (value.reviewType !== "exit" && !value.nextReviewAt) {
    context.addIssue({ code: "custom", path: ["nextReviewAt"], message: "非退出复盘必须安排下次复查" });
  }
});

export const caseReviewInputSchema = reviewInputSchema.and(z.object({
  decisionId: z.string().uuid().nullable().optional(),
}));

export const mergeInvestmentCasesInputSchema = z.object({
  sourceCaseIds: z.array(z.string().uuid()).min(1).max(20),
  title: z.string().trim().min(1).max(200),
  caseType: investmentCaseTypeSchema,
  instrumentRoles: z.record(z.string(), caseInstrumentRoleSchema).default({}),
  confirmed: z.literal(true),
});

export const disciplineCategorySchema = z.enum([
  "entry",
  "exit",
  "position_sizing",
  "risk",
  "options",
  "process",
  "psychology",
  "other",
]);
export const disciplineApplicabilitySchema = z.object({
  scenarios: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  instrumentTypes: z.array(z.enum(["equity", "option", "fund", "bond", "cash", "crypto", "other"])).max(20).default([]),
  symbols: z.array(z.string().trim().min(1).max(40)).max(50).default([]),
  caseTypes: z.array(investmentCaseTypeSchema).max(20).default([]),
});
export const disciplineContentSchema = z.object({
  name: z.string().trim().min(2).max(160),
  category: disciplineCategorySchema,
  normalizedRule: z.string().trim().min(5).max(4000),
  rationale: z.string().trim().min(1).max(8000),
  applicability: disciplineApplicabilitySchema.default({
    scenarios: [],
    instrumentTypes: [],
    symbols: [],
    caseTypes: [],
  }),
  triggerConditions: z.string().trim().min(1).max(4000),
  prohibitedActions: z.string().trim().min(1).max(4000),
  exceptions: z.string().trim().max(4000).default(""),
  confidence: z.coerce.number().min(0).max(1),
});
export const disciplineEvidenceInputSchema = z.object({
  evidenceType: z.enum(["case", "decision", "review"]),
  evidenceId: z.string().uuid(),
  relation: z.enum(["source", "supports", "contradicts", "validation"]).default("source"),
  note: z.string().trim().max(2000).default(""),
});
export const disciplineAssessmentInputSchema = z.object({
  caseId: z.string().uuid().nullable().optional(),
  decisionId: z.string().uuid().nullable().optional(),
  reviewId: z.string().uuid().nullable().optional(),
  outcome: z.enum(["compliant", "violated", "not_applicable"]),
  note: z.string().trim().min(1).max(4000),
  assessedAt: z.string().datetime({ offset: true }),
}).superRefine((value, context) => {
  if (!value.decisionId && !value.reviewId) {
    context.addIssue({ code: "custom", path: ["decisionId"], message: "纪律检查必须关联决策或复盘" });
  }
});

const agentMutationBaseSchema=z.object({idempotencyKey:z.string().trim().min(8).max(200)});
export const agentCaseReviewInputSchema=agentMutationBaseSchema.extend({confirmation:z.object({review:z.literal(true)}),review:caseReviewInputSchema});
export const agentFailDecisionInputSchema=agentMutationBaseSchema.extend({confirmation:z.object({failure:z.literal(true)}),reason:z.string().trim().min(1)});
export const agentCloseInvestmentCaseInputSchema=agentMutationBaseSchema.extend({confirmation:z.object({closeCase:z.literal(true)})});
export const agentMergeInvestmentCasesInputSchema=agentMutationBaseSchema.extend({confirmation:z.object({mergeCases:z.literal(true)}),merge:mergeInvestmentCasesInputSchema.omit({confirmed:true})});
export const agentRenameInvestmentCaseInputSchema=agentMutationBaseSchema.extend({confirmation:z.object({renameCase:z.literal(true)}),title:z.string().trim().min(2).max(200)});
export const agentDisciplineSaveInputSchema=agentMutationBaseSchema.extend({
  confirmation:z.object({saveDiscipline:z.literal(true)}),
  discipline:disciplineContentSchema,
});
export const agentDisciplineTransitionInputSchema=agentMutationBaseSchema.extend({
  confirmation:z.object({
    activate:z.boolean().optional(),
    deprecate:z.boolean().optional(),
    supersede:z.boolean().optional(),
  }),
  action:z.enum(["activate","deprecate","supersede"]),
  reason:z.string().trim().min(1).max(2000),
  replacement:disciplineContentSchema.optional(),
}).superRefine((value,context)=>{
  const field=value.action==="activate"?"activate":value.action==="deprecate"?"deprecate":"supersede";
  if(value.confirmation[field]!==true)context.addIssue({code:"custom",path:["confirmation",field],message:"变更纪律状态前必须取得该操作的明确确认"});
  if(value.action==="supersede"&&!value.replacement)context.addIssue({code:"custom",path:["replacement"],message:"替代纪律必须提供新版本内容"});
  if(value.action!=="supersede"&&value.replacement)context.addIssue({code:"custom",path:["replacement"],message:"只有替代操作可以提供新版本内容"});
});
export const agentDisciplineEvidenceInputSchema=agentMutationBaseSchema.extend({
  confirmation:z.object({linkEvidence:z.literal(true)}),
  evidence:disciplineEvidenceInputSchema,
});
export const agentDisciplineAssessmentInputSchema=agentMutationBaseSchema.extend({
  confirmation:z.object({assessment:z.literal(true)}),
  assessment:disciplineAssessmentInputSchema,
});

export const correctionInputSchema = z.object({
  recordType: z.enum(["execution", "review"]),
  recordId: z.string().min(1),
  reason: z.string().trim().min(1),
  correctedData: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
});

export const voidDecisionInputSchema = z.object({ reason: z.string().trim().min(1) });
export const failDecisionInputSchema = z.object({ reason: z.string().trim().min(1) });

export type PortfolioInput = z.infer<typeof portfolioInputSchema>;
export type AssetAccountCreateInput = z.infer<typeof assetAccountCreateSchema>;
export type AssetAccountUpdateInput = z.infer<typeof assetAccountUpdateSchema>;
export type ManualAssetCreateInput = z.infer<typeof manualAssetCreateSchema>;
export type ManualAssetValuationInput = z.infer<typeof manualAssetValuationInputSchema>;
export type ManualAssetImportItem = z.infer<typeof manualAssetImportItemSchema>;
export type ManualAssetImportPreview = z.infer<typeof manualAssetImportPreviewSchema>;
export type ManualAssetImportCommit = z.infer<typeof manualAssetImportCommitSchema>;
export type DecisionInput = z.infer<typeof decisionInputSchema>;
export type DecisionLegInput = z.infer<typeof decisionLegInputSchema>;
export type AgentDecisionCommitInput = z.infer<typeof agentDecisionCommitInputSchema>;
export type ExecutionInput = z.infer<typeof executionInputSchema>;
export type AgentExecutionCorrectionInput = z.infer<typeof agentExecutionCorrectionInputSchema>;
export type AgentExecutionInput = z.infer<typeof agentExecutionInputSchema>;
export type AgentPostTradeExecutionInput = z.infer<typeof agentPostTradeExecutionInputSchema>;
export type ExecutionLifecycleRole = z.infer<typeof executionLifecycleRoleSchema>;
export type ExecutionPositionEffect = z.infer<typeof executionPositionEffectSchema>;
export type AgentExecutionAttributionInput = z.infer<typeof agentExecutionAttributionInputSchema>;
export type AgentDraftCleanupInput = z.infer<typeof agentDraftCleanupInputSchema>;
export type ReviewInput = z.infer<typeof reviewInputSchema>;
export type CaseReviewInput = z.infer<typeof caseReviewInputSchema>;
export type AgentCaseReviewInput = z.infer<typeof agentCaseReviewInputSchema>;
export type DisciplineContent = z.infer<typeof disciplineContentSchema>;
export type DisciplineEvidenceInput = z.infer<typeof disciplineEvidenceInputSchema>;
export type DisciplineAssessmentInput = z.infer<typeof disciplineAssessmentInputSchema>;
export type CorrectionInput = z.infer<typeof correctionInputSchema>;
export type NotificationRuleInput = z.infer<typeof notificationRuleInputSchema>;
export type ScheduledOnceNotificationInput = z.infer<typeof scheduledOnceNotificationInputSchema>;
export type AgentScheduledNotificationInput = z.infer<typeof agentScheduledNotificationInputSchema>;

function isValidTimeZone(value: string) {
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(); return true; } catch { return false; }
}
