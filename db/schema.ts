import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const portfolioSnapshots = sqliteTable("portfolio_snapshots", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  totalValue: real("total_value").notNull(),
  cashValue: real("cash_value").notNull(),
  currency: text("currency").notNull(),
  source: text("source").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("snapshots_user_created_idx").on(table.userId, table.createdAt),
]);

export const currentPortfolioStates = sqliteTable("current_portfolio_states", {
  userId: text("user_id").primaryKey(),
  portfolioJson: text("portfolio_json").notNull(),
  updatedAt: text("updated_at").notNull(),
  quotesUpdatedAt: text("quotes_updated_at"),
});

export const portfolioValueCloses = sqliteTable("portfolio_value_closes", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  closeDate: text("close_date").notNull(),
  totalsJson: text("totals_json").notNull(),
  recordedAt: text("recorded_at").notNull(),
}, (table) => [
  uniqueIndex("portfolio_value_closes_user_date_idx").on(table.userId, table.closeDate),
  index("portfolio_value_closes_recorded_idx").on(table.userId, table.recordedAt),
]);

export const snapshotAccounts = sqliteTable("snapshot_accounts", {
  id: text("id").primaryKey(),
  snapshotId: text("snapshot_id").notNull().references(() => portfolioSnapshots.id),
  assetAccountId: text("asset_account_id"),
  accountKey: text("account_key").notNull(),
  name: text("name").notNull(),
  accountType: text("account_type").notNull().default("brokerage"),
  institution: text("institution").notNull().default(""),
  cashValue: real("cash_value").notNull(),
  cashCurrency: text("cash_currency").notNull(),
}, (table) => [
  index("snapshot_accounts_snapshot_idx").on(table.snapshotId, table.name),
  index("snapshot_accounts_asset_account_idx").on(table.assetAccountId),
]);

export const assetAccounts = sqliteTable("asset_accounts", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  accountKey: text("account_key").notNull(),
  accountType: text("account_type").notNull(),
  institution: text("institution").notNull().default(""),
  name: text("name").notNull(),
  baseCurrency: text("base_currency").notNull(),
  valuationMode: text("valuation_mode").notNull(),
  includeInTotalAssets: integer("include_in_total_assets", { mode: "boolean" }).notNull().default(true),
  staleAfterDays: integer("stale_after_days"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  archivedAt: text("archived_at"),
}, (table) => [
  uniqueIndex("asset_accounts_user_key_idx").on(table.userId, table.accountKey),
  index("asset_accounts_user_type_idx").on(table.userId, table.accountType, table.archivedAt),
]);

export const manualAssets = sqliteTable("manual_assets", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull().references(() => assetAccounts.id),
  name: text("name").notNull(),
  assetType: text("asset_type").notNull(),
  currency: text("currency").notNull(),
  note: text("note").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  archivedAt: text("archived_at"),
}, (table) => [
  index("manual_assets_account_idx").on(table.accountId, table.archivedAt),
]);

export const manualAssetValuations = sqliteTable("manual_asset_valuations", {
  id: text("id").primaryKey(),
  manualAssetId: text("manual_asset_id").notNull().references(() => manualAssets.id),
  value: real("value").notNull(),
  currency: text("currency").notNull(),
  asOf: text("as_of").notNull(),
  recordedAt: text("recorded_at").notNull(),
  source: text("source").notNull().default("manual"),
  note: text("note").notNull().default(""),
  idempotencyKey: text("idempotency_key"),
}, (table) => [
  index("manual_asset_valuations_asset_time_idx").on(table.manualAssetId, table.asOf, table.recordedAt),
  uniqueIndex("manual_asset_valuations_idempotency_idx").on(table.manualAssetId, table.idempotencyKey),
]);

export const totalAssetSnapshots = sqliteTable("total_asset_snapshots", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  displayCurrency: text("display_currency").notNull(),
  status: text("status").notNull(),
  totalValue: real("total_value"),
  totalsJson: text("totals_json").notNull(),
  issuesJson: text("issues_json").notNull(),
  source: text("source").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("total_asset_snapshots_user_created_idx").on(table.userId, table.createdAt),
]);

export const totalAssetSnapshotItems = sqliteTable("total_asset_snapshot_items", {
  id: text("id").primaryKey(),
  snapshotId: text("snapshot_id").notNull().references(() => totalAssetSnapshots.id),
  accountId: text("account_id").notNull(),
  accountKey: text("account_key").notNull(),
  accountName: text("account_name").notNull(),
  accountType: text("account_type").notNull(),
  institution: text("institution").notNull().default(""),
  assetId: text("asset_id"),
  assetName: text("asset_name").notNull(),
  assetType: text("asset_type").notNull(),
  nativeValue: real("native_value").notNull(),
  nativeCurrency: text("native_currency").notNull(),
  convertedValue: real("converted_value"),
  displayCurrency: text("display_currency").notNull(),
  valuationSource: text("valuation_source").notNull(),
  asOf: text("as_of"),
  recordedAt: text("recorded_at"),
  freshnessStatus: text("freshness_status").notNull(),
}, (table) => [
  index("total_asset_snapshot_items_snapshot_idx").on(table.snapshotId, table.accountId),
]);

export const snapshotPositions = sqliteTable("snapshot_positions", {
  id: text("id").primaryKey(),
  snapshotId: text("snapshot_id").notNull().references(() => portfolioSnapshots.id),
  accountId: text("account_id").references(() => snapshotAccounts.id),
  symbol: text("symbol").notNull(),
  name: text("name").notNull(),
  quantity: real("quantity").notNull(),
  costPrice: real("cost_price"),
  price: real("price").notNull(),
  quoteMode: text("quote_mode").notNull().default("automatic"),
  instrumentType: text("instrument_type").notNull().default("equity"),
  contractMultiplier: integer("contract_multiplier").notNull().default(1),
  marketValue: real("market_value").notNull(),
  weight: real("weight").notNull(),
  currency: text("currency").notNull(),
  sector: text("sector"),
}, (table) => [
  index("positions_snapshot_idx").on(table.snapshotId, table.weight),
]);

export const investmentCases = sqliteTable("investment_cases", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  symbol: text("symbol").notNull(),
  company: text("company").notNull(),
  title: text("title"),
  thesisSummary: text("thesis_summary").notNull().default(""),
  caseType: text("case_type").notNull().default("single_asset"),
  baseCurrency: text("base_currency"),
  status: text("status").notNull().default("active"),
  openedAt: text("opened_at").notNull(),
  closedAt: text("closed_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("investment_cases_user_status_idx").on(table.userId, table.status),
  index("investment_cases_user_symbol_idx").on(table.userId, table.symbol),
]);

export const caseInstruments = sqliteTable("case_instruments", {
  id: text("id").primaryKey(),
  caseId: text("case_id").notNull().references(() => investmentCases.id),
  symbol: text("symbol").notNull(),
  name: text("name").notNull(),
  role: text("role").notNull().default("primary"),
  addedAt: text("added_at").notNull(),
  removedAt: text("removed_at"),
}, (table) => [
  index("case_instruments_case_idx").on(table.caseId, table.addedAt),
  index("case_instruments_symbol_idx").on(table.symbol),
]);

export const decisions = sqliteTable("decisions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  snapshotId: text("snapshot_id").references(() => portfolioSnapshots.id),
  caseId: text("case_id").references(() => investmentCases.id),
  priorDecisionId: text("prior_decision_id"),
  relationType: text("relation_type").notNull().default("initial"),
  status: text("status").notNull(),
  recordingMode: text("recording_mode").notNull().default("pre_trade"),
  company: text("company").notNull(),
  symbol: text("symbol").notNull(),
  action: text("action").notNull(),
  decisionDate: text("decision_date").notNull(),
  targetWeight: real("target_weight"),
  planPriceMin: real("plan_price_min"),
  planPriceMax: real("plan_price_max"),
  planQuantity: real("plan_quantity"),
  executionDeadline: text("execution_deadline"),
  cancelConditions: text("cancel_conditions").notNull().default(""),
  stopLossPlanJson: text("stop_loss_plan_json"),
  questionnaireVersion: integer("questionnaire_version").notNull(),
  answersJson: text("answers_json").notNull(),
  contentHash: text("content_hash"),
  nextReviewAt: text("next_review_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  finalizedAt: text("finalized_at"),
  voidedAt: text("voided_at"),
  voidReason: text("void_reason"),
  failedAt: text("failed_at"),
  failureReason: text("failure_reason"),
}, (table) => [
  index("decisions_user_updated_idx").on(table.userId, table.updatedAt),
  index("decisions_case_created_idx").on(table.caseId, table.createdAt),
]);

export const decisionLegs = sqliteTable("decision_legs", {
  id: text("id").primaryKey(),
  decisionId: text("decision_id").notNull().references(() => decisions.id),
  symbol: text("symbol").notNull(),
  company: text("company").notNull(),
  action: text("action").notNull(),
  sequence: integer("sequence").notNull().default(0),
  targetWeight: real("target_weight"),
  planPriceMin: real("plan_price_min"),
  planPriceMax: real("plan_price_max"),
  planQuantity: real("plan_quantity"),
  executionDeadline: text("execution_deadline"),
  cancelConditions: text("cancel_conditions").notNull().default(""),
  fundingLegId: text("funding_leg_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("decision_legs_decision_idx").on(table.decisionId, table.sequence),
  index("decision_legs_symbol_idx").on(table.symbol),
]);

export const notificationSettings = sqliteTable("notification_settings", {
  userId: text("user_id").primaryKey(),
  email: text("email").notNull().default(""),
  emailEnabled: integer("email_enabled", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const webPushSubscriptions = sqliteTable("web_push_subscriptions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  expirationTime: integer("expiration_time"),
  userAgent: text("user_agent").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  lastSuccessAt: text("last_success_at"),
  disabledAt: text("disabled_at"),
}, (table) => [
  uniqueIndex("web_push_subscriptions_endpoint_idx").on(table.endpoint),
  index("web_push_subscriptions_user_active_idx").on(table.userId, table.disabledAt),
]);

export const fxRateCache = sqliteTable("fx_rate_cache", {
  id: text("id").primaryKey(),
  usdPerUsd: real("usd_per_usd").notNull(),
  cnyPerUsd: real("cny_per_usd").notNull(),
  hkdPerUsd: real("hkd_per_usd").notNull(),
  quoteAsOf: text("quote_as_of").notNull(),
  source: text("source").notNull(),
  fetchedAt: text("fetched_at").notNull(),
});

export const notificationRules = sqliteTable("notification_rules", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  decisionId: text("decision_id").references(() => decisions.id),
  company: text("company"),
  symbol: text("symbol"),
  ruleType: text("rule_type").notNull(),
  threshold: real("threshold"),
  actionText: text("action_text").notNull(),
  schedule: text("schedule"),
  startsOn: text("starts_on"),
  expiresOn: text("expires_on"),
  scheduledAt: text("scheduled_at"),
  timeZone: text("time_zone"),
  title: text("title"),
  emailEnabled: integer("email_enabled", { mode: "boolean" }).notNull().default(true),
  status: text("status").notNull(),
  lastCheckedSession: text("last_checked_session"),
  triggeredAt: text("triggered_at"),
  triggeredPrice: real("triggered_price"),
  cancelledAt: text("cancelled_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("notification_rules_user_status_idx").on(table.userId, table.status),
  index("notification_rules_decision_idx").on(table.decisionId),
]);

export const notificationDeliveries = sqliteTable("notification_deliveries", {
  id: text("id").primaryKey(),
  ruleId: text("rule_id").notNull().references(() => notificationRules.id),
  channel: text("channel").notNull(),
  recipient: text("recipient").notNull(),
  subject: text("subject").notNull(),
  status: text("status").notNull(),
  error: text("error"),
  attemptedAt: text("attempted_at").notNull(),
  sentAt: text("sent_at"),
}, (table) => [
  index("notification_deliveries_rule_idx").on(table.ruleId, table.attemptedAt),
]);

export const agentApiRequests = sqliteTable("agent_api_requests", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  clientId: text("client_id").notNull(),
  operation: text("operation").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  requestHash: text("request_hash").notNull(),
  decisionId: text("decision_id").references(() => decisions.id),
  responseJson: text("response_json").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("agent_requests_user_idempotency_idx").on(table.userId, table.idempotencyKey),
  index("agent_requests_user_created_idx").on(table.userId, table.createdAt),
]);

export const cashLedgerEntries = sqliteTable("cash_ledger_entries", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  accountKey: text("account_key").notNull(),
  entryType: text("entry_type").notNull(),
  amount: real("amount").notNull(),
  currency: text("currency").notNull(),
  occurredAt: text("occurred_at").notNull(),
  note: text("note").notNull(),
  reference: text("reference"),
  source: text("source").notNull(),
  reversalOfId: text("reversal_of_id"),
  portfolioBeforeSnapshotId: text("portfolio_before_snapshot_id").notNull().references(() => portfolioSnapshots.id),
  portfolioSnapshotId: text("portfolio_snapshot_id").notNull().references(() => portfolioSnapshots.id),
  auditRequestId: text("audit_request_id").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("cash_ledger_user_account_occurred_idx").on(table.userId, table.accountKey, table.occurredAt),
]);

export const dividendRecords = sqliteTable("dividend_records", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  accountKey: text("account_key").notNull(),
  symbol: text("symbol").notNull(),
  company: text("company").notNull(),
  shares: real("shares").notNull(),
  grossAmount: real("gross_amount").notNull(),
  taxAmount: real("tax_amount").notNull().default(0),
  netAmount: real("net_amount").notNull(),
  currency: text("currency").notNull(),
  paidAt: text("paid_at").notNull(),
  note: text("note").notNull().default(""),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("dividend_records_user_paid_idx").on(table.userId, table.paidAt),
  index("dividend_records_symbol_idx").on(table.userId, table.symbol),
]);

export const dividendForecastInputs = sqliteTable("dividend_forecast_inputs", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  symbol: text("symbol").notNull(),
  company: text("company").notNull(),
  year: integer("year").notNull(),
  inputType: text("input_type").notNull(),
  amountPerShare: real("amount_per_share").notNull(),
  currency: text("currency").notNull(),
  expectedPayDate: text("expected_pay_date"),
  sourceNote: text("source_note").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("dividend_forecast_user_year_idx").on(table.userId, table.year),
  index("dividend_forecast_symbol_idx").on(table.userId, table.symbol),
]);

export const dividendMarketSnapshots = sqliteTable("dividend_market_snapshots", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  symbol: text("symbol").notNull(),
  fiscalYear: integer("fiscal_year").notNull(),
  status: text("status").notNull(),
  payloadJson: text("payload_json").notNull(),
  source: text("source").notNull(),
  fetchedAt: text("fetched_at").notNull(),
}, (table) => [
  uniqueIndex("dividend_market_snapshot_unique_idx").on(table.userId, table.symbol, table.fiscalYear),
  index("dividend_market_snapshot_fetched_idx").on(table.userId, table.fetchedAt),
]);

export const exposureProfiles = sqliteTable("exposure_profiles", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  symbol: text("symbol").notNull(),
  status: text("status").notNull(),
  factsStatus: text("facts_status").notNull(),
  factsJson: text("facts_json").notNull(),
  assignmentsJson: text("assignments_json").notNull(),
  sourceSummary: text("source_summary").notNull(),
  model: text("model"),
  promptVersion: text("prompt_version"),
  asOf: text("as_of").notNull(),
  supersededAt: text("superseded_at"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("exposure_profiles_user_symbol_idx").on(table.userId, table.symbol, table.createdAt),
  index("exposure_profiles_current_idx").on(table.userId, table.supersededAt),
]);

export const agentAccessTokens = sqliteTable("agent_access_tokens", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  clientId: text("client_id").notNull(),
  label: text("label").notNull(),
  tokenHash: text("token_hash").notNull(),
  scopesJson: text("scopes_json").notNull(),
  createdAt: text("created_at").notNull(),
  lastUsedAt: text("last_used_at"),
  revokedAt: text("revoked_at"),
}, (table) => [
  uniqueIndex("agent_tokens_hash_idx").on(table.tokenHash),
  index("agent_tokens_user_created_idx").on(table.userId, table.createdAt),
]);

export const agentPairingSessions = sqliteTable("agent_pairing_sessions", {
  id: text("id").primaryKey(),
  deviceCodeHash: text("device_code_hash").notNull(),
  userCode: text("user_code").notNull(),
  clientId: text("client_id").notNull(),
  label: text("label").notNull(),
  requestedScopesJson: text("requested_scopes_json").notNull(),
  status: text("status").notNull(),
  expiresAt: text("expires_at").notNull(),
  approvedAt: text("approved_at"),
  consumedAt: text("consumed_at"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("agent_pairing_device_code_idx").on(table.deviceCodeHash),
  uniqueIndex("agent_pairing_user_code_idx").on(table.userCode),
  index("agent_pairing_status_expires_idx").on(table.status, table.expiresAt),
]);

export const executions = sqliteTable("executions", {
  id: text("id").primaryKey(),
  decisionId: text("decision_id").notNull().references(() => decisions.id),
  decisionLegId: text("decision_leg_id").references(() => decisionLegs.id),
  accountKey: text("account_key"),
  portfolioBeforeSnapshotId: text("portfolio_before_snapshot_id").references(() => portfolioSnapshots.id),
  portfolioSnapshotId: text("portfolio_snapshot_id").references(() => portfolioSnapshots.id),
  side: text("side").notNull(),
  lifecycleRole: text("lifecycle_role"),
  positionEffect: text("position_effect"),
  planSourceType: text("plan_source_type"),
  planSourceId: text("plan_source_id"),
  planSourceVersion: integer("plan_source_version"),
  executedAt: text("executed_at").notNull(),
  price: real("price").notNull(),
  quantity: real("quantity").notNull(),
  instrumentType: text("instrument_type").notNull().default("equity"),
  contractMultiplier: integer("contract_multiplier").notNull().default(1),
  fees: real("fees").notNull(),
  quoteCurrency: text("quote_currency"),
  settlementCurrency: text("settlement_currency"),
  settlementAmount: real("settlement_amount"),
  settlementFxRate: real("settlement_fx_rate"),
  feesCurrency: text("fees_currency"),
  settlementSource: text("settlement_source"),
  settlementAsOf: text("settlement_as_of"),
  settlementRateType: text("settlement_rate_type"),
  settlementStatus: text("settlement_status"),
  settlementAuditJson: text("settlement_audit_json"),
  note: text("note").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("executions_decision_idx").on(table.decisionId, table.executedAt),
]);

export const executionAttributions = sqliteTable("execution_attributions", {
  id: text("id").primaryKey(),
  executionId: text("execution_id").notNull().references(() => executions.id),
  effectiveDecisionId: text("effective_decision_id").notNull().references(() => decisions.id),
  effectiveDecisionLegId: text("effective_decision_leg_id").references(() => decisionLegs.id),
  effectiveCaseId: text("effective_case_id").references(() => investmentCases.id),
  lifecycleRole: text("lifecycle_role").notNull(),
  positionEffect: text("position_effect").notNull(),
  planSourceType: text("plan_source_type"),
  planSourceId: text("plan_source_id"),
  planSourceVersion: integer("plan_source_version"),
  reason: text("reason").notNull(),
  auditRequestId: text("audit_request_id"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("execution_attributions_execution_idx").on(table.executionId, table.createdAt),
  index("execution_attributions_decision_idx").on(table.effectiveDecisionId, table.createdAt),
  index("execution_attributions_case_idx").on(table.effectiveCaseId, table.createdAt),
]);

export const decisionAmendments = sqliteTable("decision_amendments", {
  id: text("id").primaryKey(),
  decisionId: text("decision_id").notNull().references(() => decisions.id),
  amendmentType: text("amendment_type").notNull(),
  version: integer("version").notNull(),
  payloadJson: text("payload_json").notNull(),
  reason: text("reason").notNull(),
  auditRequestId: text("audit_request_id"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("decision_amendments_version_idx").on(table.decisionId, table.version),
]);

export const investmentCaseAliases = sqliteTable("investment_case_aliases", {
  id: text("id").primaryKey(),
  sourceCaseId: text("source_case_id").notNull().references(() => investmentCases.id),
  targetCaseId: text("target_case_id").notNull().references(() => investmentCases.id),
  reason: text("reason").notNull(),
  auditRequestId: text("audit_request_id"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("investment_case_aliases_source_idx").on(table.sourceCaseId),
  index("investment_case_aliases_target_idx").on(table.targetCaseId, table.createdAt),
]);

export const reviews = sqliteTable("reviews", {
  id: text("id").primaryKey(),
  decisionId: text("decision_id").notNull().references(() => decisions.id),
  reviewType: text("review_type").notNull(),
  reviewedAt: text("reviewed_at").notNull(),
  thesisStatus: text("thesis_status").notNull(),
  outcome: text("outcome").notNull(),
  lessons: text("lessons").notNull(),
  nextAction: text("next_action").notNull().default("observe"),
  judgmentScore: integer("judgment_score"),
  executionScore: integer("execution_score"),
  resultScore: integer("result_score"),
  luckScore: integer("luck_score"),
  nextReviewAt: text("next_review_at"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("reviews_decision_idx").on(table.decisionId, table.reviewedAt),
]);

export const caseReviews = sqliteTable("case_reviews", {
  id: text("id").primaryKey(),
  caseId: text("case_id").notNull().references(() => investmentCases.id),
  decisionId: text("decision_id").references(() => decisions.id),
  reviewType: text("review_type").notNull(),
  reviewedAt: text("reviewed_at").notNull(),
  thesisStatus: text("thesis_status").notNull(),
  outcome: text("outcome").notNull(),
  lessons: text("lessons").notNull(),
  nextAction: text("next_action").notNull().default("observe"),
  judgmentScore: integer("judgment_score"),
  executionScore: integer("execution_score"),
  resultScore: integer("result_score"),
  luckScore: integer("luck_score"),
  nextReviewAt: text("next_review_at"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("case_reviews_case_idx").on(table.caseId, table.reviewedAt),
  index("case_reviews_decision_idx").on(table.decisionId),
]);

export const investmentDisciplines = sqliteTable("investment_disciplines", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  lineageRootId: text("lineage_root_id").notNull(),
  name: text("name").notNull(),
  category: text("category").notNull(),
  normalizedRule: text("normalized_rule").notNull(),
  rationale: text("rationale").notNull(),
  applicabilityJson: text("applicability_json").notNull(),
  triggerConditions: text("trigger_conditions").notNull(),
  prohibitedActions: text("prohibited_actions").notNull(),
  exceptions: text("exceptions").notNull(),
  status: text("status").notNull().default("draft"),
  confidence: real("confidence").notNull().default(0.5),
  version: integer("version").notNull().default(1),
  supersedesId: text("supersedes_id"),
  validationCount: integer("validation_count").notNull().default(0),
  lastValidatedAt: text("last_validated_at"),
  activatedAt: text("activated_at"),
  deprecatedAt: text("deprecated_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("investment_disciplines_lineage_version_idx").on(table.userId, table.lineageRootId, table.version),
  index("investment_disciplines_user_status_idx").on(table.userId, table.status, table.updatedAt),
  index("investment_disciplines_supersedes_idx").on(table.supersedesId),
]);

export const disciplineEvidence = sqliteTable("discipline_evidence", {
  id: text("id").primaryKey(),
  disciplineId: text("discipline_id").notNull().references(() => investmentDisciplines.id),
  evidenceType: text("evidence_type").notNull(),
  evidenceId: text("evidence_id").notNull(),
  relation: text("relation").notNull().default("source"),
  note: text("note").notNull().default(""),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("discipline_evidence_unique_idx").on(table.disciplineId, table.evidenceType, table.evidenceId, table.relation),
  index("discipline_evidence_discipline_idx").on(table.disciplineId, table.createdAt),
  index("discipline_evidence_source_idx").on(table.evidenceType, table.evidenceId),
]);

export const disciplineAssessments = sqliteTable("discipline_assessments", {
  id: text("id").primaryKey(),
  disciplineId: text("discipline_id").notNull().references(() => investmentDisciplines.id),
  caseId: text("case_id").references(() => investmentCases.id),
  decisionId: text("decision_id").references(() => decisions.id),
  reviewId: text("review_id").references(() => caseReviews.id),
  outcome: text("outcome").notNull(),
  assessmentSource: text("assessment_source").notNull().default("human_confirmed"),
  note: text("note").notNull().default(""),
  assessedAt: text("assessed_at").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("discipline_assessments_discipline_idx").on(table.disciplineId, table.assessedAt),
  index("discipline_assessments_decision_idx").on(table.decisionId),
  index("discipline_assessments_review_idx").on(table.reviewId),
]);

export const corrections = sqliteTable("corrections", {
  id: text("id").primaryKey(),
  decisionId: text("decision_id").notNull().references(() => decisions.id),
  recordType: text("record_type").notNull(),
  recordId: text("record_id").notNull(),
  reason: text("reason").notNull(),
  correctedDataJson: text("corrected_data_json").notNull(),
  replayRunId: text("replay_run_id"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("corrections_decision_idx").on(table.decisionId, table.createdAt),
]);

export const executionReplayRuns = sqliteTable("execution_replay_runs", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  correctedExecutionId: text("corrected_execution_id").notNull().references(() => executions.id),
  baseSnapshotId: text("base_snapshot_id").notNull().references(() => portfolioSnapshots.id),
  expectedHeadSnapshotId: text("expected_head_snapshot_id").notNull().references(() => portfolioSnapshots.id),
  finalSnapshotId: text("final_snapshot_id").notNull().references(() => portfolioSnapshots.id),
  executionCount: integer("execution_count").notNull(),
  stateFingerprint: text("state_fingerprint").notNull(),
  auditRequestId: text("audit_request_id").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("execution_replay_user_created_idx").on(table.userId, table.createdAt),
  index("execution_replay_execution_idx").on(table.correctedExecutionId, table.createdAt),
]);

export const executionReplaySteps = sqliteTable("execution_replay_steps", {
  id: text("id").primaryKey(),
  replayRunId: text("replay_run_id").notNull().references(() => executionReplayRuns.id),
  executionId: text("execution_id").notNull().references(() => executions.id),
  sequence: integer("sequence").notNull(),
  portfolioBeforeSnapshotId: text("portfolio_before_snapshot_id").notNull().references(() => portfolioSnapshots.id),
  portfolioSnapshotId: text("portfolio_snapshot_id").notNull().references(() => portfolioSnapshots.id),
  effectiveExecutionJson: text("effective_execution_json").notNull(),
  settlementJson: text("settlement_json").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  uniqueIndex("execution_replay_steps_sequence_idx").on(table.replayRunId, table.sequence),
  index("execution_replay_steps_execution_idx").on(table.executionId, table.createdAt),
]);
