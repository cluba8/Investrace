export type Position = { id?: string; account_id?:string|null;account_name?:string;symbol: string; name: string; quantity: number; cost_price?:number|null;costPrice?:number|null;price: number; quote_mode?:"automatic"|"manual";quoteMode?:"automatic"|"manual";instrument_type?:string;instrumentType?:string;contract_multiplier?:number;contractMultiplier?:number;market_value?: number; marketValue?: number; weight: number; currency: string; sector?: string };
export type QuotePriceMode="realtime"|"cached"|"snapshot"|"saved"|"unavailable";
export type MarketQuote = { symbol:string;status:"available"|"unavailable"|"error";price?:number;changePct?:number|null;asOf?:string;ingestedAt?:string;latencyMs?:number;name?:string;exchange?:string;source?:string;priceMode?:QuotePriceMode;error?:string };
export type MarketSearchResult = { symbol:string;name:string;market:string;currency:string;price:number;changePct:number|null;source:string;asOf?:string;priceMode?:QuotePriceMode };
export type MarketFx = { ratesPerUsd:{USD:number;CNY:number;HKD:number};asOf:string;source:string;fetchedAt:string;cached:boolean;stale:boolean };
export type MarketCapabilities={provider:string;mode:"disabled"|"http";protocolVersion:"1.0";configured:boolean;available:boolean;capabilities:{search:boolean;quotes:boolean;history:boolean;fx:boolean;fundamentals:boolean};message:string};
export type BrokerAccount = { id:string;asset_account_id?:string|null;account_key:string;account_type?:string;institution?:string;name:string;cash_value:number;cash_currency:string;positions:Position[] };
export type Portfolio = { id: string; total_value: number; cash_value: number; currency: string; source: string; created_at: string; quotes_updated_at?:string|null;totals_by_currency:Record<string,number>;accounts:BrokerAccount[];positions: Position[] };
export type PortfolioHistoryItem={id:string;createdAt:string;source:string;totalsByCurrency:Record<string,number>};
export type AssetAccountType="brokerage"|"bank"|"digital_wallet"|"wealth_management"|"other";
export type ManualAssetType="cash_balance"|"term_deposit"|"wealth_product"|"receivable"|"other";
export type ManualAssetValuation={id:string;value:number;currency:string;asOf:string;recordedAt:string;source:string;note:string};
export type ManualAsset={id:string;accountId:string;name:string;assetType:ManualAssetType;currency:string;note:string;createdAt:string;updatedAt:string;archivedAt:string|null;latestValuation:ManualAssetValuation|null};
export type ManualAssetImportItem={name:string;assetType:ManualAssetType;value:number;currency:"CNY"|"HKD"|"USD";asOf:string;note:string};
export type AssetAccount={id:string;accountKey:string;accountType:AssetAccountType;institution:string;name:string;baseCurrency:string;valuationMode:"market_mixed"|"manual";includeInTotalAssets:boolean;staleAfterDays:number|null;sortOrder:number;createdAt:string;updatedAt:string;archivedAt:string|null;manualAssets:ManualAsset[]};
export type AssetIssue={code:string;accountId:string;assetId?:string;message:string};
export type AssetAllocationItem={key:string;name:string;accountType:AssetAccountType;institution:string;value:number;missingValue:boolean};
export type TotalAssetOverview={status:"complete"|"partial"|"unavailable";displayCurrency:"CNY"|"HKD"|"USD";total:number|null;totalsByCurrency:Record<string,number>;accountTypeAllocation:AssetAllocationItem[];accountAllocation:AssetAllocationItem[];accounts:AssetAccount[];items:Array<{accountId:string;accountKey:string;accountName:string;accountType:AssetAccountType;institution:string;assetId:string|null;assetName:string;assetType:string;nativeValue:number;nativeCurrency:string;convertedValue:number|null;displayCurrency:string;valuationSource:string;asOf:string|null;recordedAt:string|null;freshnessStatus:string}>;issues:AssetIssue[];fxFreshness:{ratesPerUsd:{USD:number;CNY:number;HKD:number};source:string;asOf:string;fetchedAt:string;cached:boolean;stale:boolean}|null;calculatedAt:string;portfolioVersion:string|null};
export type TotalAssetHistoryItem={id:string;displayCurrency:string;status:string;total:number|null;totalsByCurrency:Record<string,number>;issues:unknown[];source:string;createdAt:string};
export type CashLedgerEntry={id:string;accountKey:string;type:"deposit"|"reversal";amount:number;currency:string;occurredAt:string;note:string;reference:string|null;source:string;reversalOfId:string|null;portfolioBeforeSnapshotId:string;portfolioSnapshotId:string;auditRequestId:string;createdAt:string};
export type DividendRecord={id:string;accountKey:string;symbol:string;company:string;shares:number;grossAmount:number;taxAmount:number;netAmount:number;currency:string;paidAt:string;note:string;createdAt:string};
export type DividendForecastInput={id:string;symbol:string;company:string;year:number;inputType:"announced"|"prior_year_baseline";amountPerShare:number;currency:string;expectedPayDate:string|null;sourceNote:string};
export type DividendAnnouncement={id:string;symbol:string;company:string;year:number;amountPerShare:number;currency:string;expectedPayDate:string|null;announcementDate:string|null;sourceNote:string;sourceType:string;sourceUrl:string;sourceDocumentId:string;confirmationStatus:"confirmed"|"unverified"|"manual";origin:"marketcow"|"manual"};
export type DividendProjection={symbol:string;company:string;quantity:number;currency:string;accounts:Array<{accountKey:string;name:string;quantity:number}>;actualAmount:number|null;actualStatus:"recorded"|"calculated"|"no_paid_events"|"missing_record_date"|"insufficient_history"|"market_data_unavailable";actualNote:string;confirmedAmount:number;estimatedAmount:number;annualEstimatedAmount:number;totalRemainingAmount:number;confirmedDps:number;estimatedDps:number;baselineDps:number|null;hasBaseline:boolean;baselineOrigin:"marketcow"|"manual"|null;announcements:DividendAnnouncement[];unverifiedAnnouncementCount:number;marketDataStatus:string;marketDataFetchedAt:string|null};
export type DividendSummary={year:number;asOf:string;estimateThrough:string;records:DividendRecord[];inputs:DividendForecastInput[];projections:DividendProjection[];marketDataConfigured:boolean;actualByCurrency:Record<string,number>;confirmedByCurrency:Record<string,number>;estimatedByCurrency:Record<string,number>;annualEstimatedByCurrency:Record<string,number>};
export type ExposureDimension="asset_class"|"market"|"industry"|"theme"|"factor"|"currency";
export type ExposureAssignment={dimension:ExposureDimension;label:string;weight:number;source:"market_fact"|"lookthrough"|"llm"|"manual";confidence:number;evidence:string[]};
export type ExposureProfile={id:string;symbol:string;status:"available"|"unavailable";factsStatus:string;facts:Record<string,unknown>;assignments:ExposureAssignment[];sourceSummary:string;model:string|null;promptVersion:string|null;asOf:string;createdAt:string};
export type ExposureProfilesResponse={items:ExposureProfile[];capability:{marketFactsConfigured:boolean;llmConfigured:boolean;llmProvider:string;llmModel:string|null;promptVersion:string}};
export type Decision = {
  id: string; status: "draft" | "finalized" | "voided" | "failed"; company: string; symbol: string; action: "buy" | "add" | "reduce" | "sell" | "hold"; decision_date: string;
  recording_mode:"pre_trade"|"post_trade";
  case_id:string|null;prior_decision_id:string|null;relation_type:DecisionRelation;
  target_weight: number | null; next_review_at: string | null; finalized_at?: string | null; updated_at: string;
  plan_price_min: number | null; plan_price_max: number | null; plan_quantity: number | null;
  execution_deadline: string | null; cancel_conditions: string;
  stop_loss_plan?:StopLossPlan|null;
  created_at?:string;voided_at?: string | null; void_reason?: string | null;failed_at?:string|null;failure_reason?:string|null;
  answers: DecisionAnswers; execution_count?: number; review_count?: number;
  legs?:DecisionLeg[];
};
export type DecisionLeg={id?:string;symbol:string;company:string;action:Decision["action"];targetWeight:number|null;planPriceMin:number|null;planPriceMax:number|null;planQuantity:number|null;executionDeadline:string|null;cancelConditions:string;fundingLegId?:string|null};
export type DecisionRelation="initial"|"continuation"|"stronger"|"weaker"|"invalidated"|"valuation"|"exit";
export type CaseInstrument={id:string;symbol:string;name:string;role:"primary"|"source"|"destination"|"hedge"|"benchmark"|"watch";addedAt:string;removedAt:string|null};
export type InvestmentCase={id:string;symbol:string;company:string;title:string;thesisSummary:string;caseType:"single_asset"|"rotation"|"basket"|"pair_trade"|"hedge"|"event"|"other";baseCurrency:string|null;instruments:CaseInstrument[];status:"active"|"closed";openedAt:string;closedAt:string|null;latestDecisionId:string|null;createdAt:string;updatedAt:string};
export type CaseReview={id:string;case_id:string;decision_id:string|null;review_type:"periodic"|"event"|"exit";reviewed_at:string;thesis_status:"stronger"|"unchanged"|"weaker"|"broken";outcome:string;lessons:string;next_action:string;judgment_score:number;execution_score:number;result_score:number;luck_score:number;next_review_at:string|null;created_at:string};
export type InvestmentCaseDetail={investmentCase:InvestmentCase;decisions:Decision[];reviews:CaseReview[]};
export type DisciplineStatus="draft"|"active"|"deprecated"|"superseded";
export type DisciplineCategory="entry"|"exit"|"position_sizing"|"risk"|"options"|"process"|"psychology"|"other";
export type DisciplineApplicability={scenarios:string[];instrumentTypes:Array<"equity"|"option"|"fund"|"bond"|"cash"|"crypto"|"other">;symbols:string[];caseTypes:string[]};
export type InvestmentDiscipline={id:string;lineageRootId:string;name:string;category:DisciplineCategory;normalizedRule:string;rationale:string;applicability:DisciplineApplicability;triggerConditions:string;prohibitedActions:string;exceptions:string;status:DisciplineStatus;confidence:number;version:number;supersedes:string|null;supersededBy:string|null;validationCount:number;lastValidatedAt:string|null;activatedAt:string|null;deprecatedAt:string|null;createdAt:string;updatedAt:string};
export type DisciplineEvidence={id:string;disciplineId:string;evidenceType:"case"|"decision"|"review";evidenceId:string;relation:"source"|"supports"|"contradicts"|"validation";note:string;createdAt:string};
export type DisciplineAssessment={id:string;disciplineId:string;caseId:string|null;decisionId:string|null;reviewId:string|null;outcome:"compliant"|"violated"|"not_applicable";assessmentSource:"human_confirmed"|"agent_suggestion";note:string;assessedAt:string;createdAt:string};
export type DisciplineDetail={discipline:InvestmentDiscipline;versions:InvestmentDiscipline[];evidence:DisciplineEvidence[];assessments:DisciplineAssessment[]};
export type StopLossPlan={enabled:boolean;threshold:number|null;actionText:string;startsOn:string;expiresOn:string|null;emailNotification:boolean};
export type TechnicalAnalysis={enabled:boolean;timeframe:string;marketStructure:string;keyLevels:string;triggerConditions:string;invalidationConditions:string;exitPlan:string;indicators:string};
export type DecisionAnswers={thesis:string;whyNow:string;opportunityCost:string;marketContext:string;baseCase:string;downside:string;invalidation:string;discipline:string;emotion:string;fundingSource:string;whatChanged:string;technicalAnalysis?:TechnicalAnalysis};
export type NotificationSettings={email:string;emailEnabled:boolean;runtime:{workerEnabled:boolean;email:{configured:boolean;from:string};webPush:{configured:boolean;publicKey:string;subject:string}}};
export type WebPushStatus={configured:boolean;publicKey:string;subscriptionCount:number};
export type SmtpSettings={host:string;port:number;secure:boolean;from:string;user:string;passwordConfigured:boolean;configured:boolean;writable:boolean};
export type LlmSettings={provider:string;baseUrl:string;model:string;apiKeyConfigured:boolean;timeoutMs:number;configured:boolean;writable:boolean};
export type NotificationDelivery={id:string;channel:string;recipient:string;subject:string;status:"sent"|"failed"|"skipped";error:string|null;attemptedAt:string;sentAt:string|null};
export type NotificationRule={id:string;decisionId:string|null;company:string|null;symbol:string|null;ruleType:"close_below"|"scheduled_once";threshold:number|null;actionText:string;schedule:string|null;startsOn:string|null;expiresOn:string|null;scheduledAt:string|null;timeZone:string|null;title:string|null;emailEnabled:boolean;status:"active"|"triggered"|"cancelled"|"expired";lastCheckedSession:string|null;triggeredAt:string|null;triggeredPrice:number|null;cancelledAt:string|null;createdAt:string;deliveries:NotificationDelivery[]};
export type ActionItem = { id:string;decisionId:string;company:string;type:"draft"|"execution"|"review"|"exit_review";dueAt:string|null;overdue:boolean;progress?:number;recordingMode?:"pre_trade"|"post_trade" };
export type ImportedHolding={name:string;symbol:string;quantity:number|null;costPrice:number|null;price:number;currency:string;marketValue:number|null;confidence:number;rawText:string};
export type PortfolioImageImport={positions:ImportedHolding[];warnings:string[];rawText:string;localOnly:boolean};
export type Bootstrap = { portfolio: Portfolio | null; decisions: Decision[]; investmentCases:InvestmentCase[];cashLedger:CashLedgerEntry[];actionQueue: ActionItem[] };
export type ExecutionLegProgress={decisionLegId:string|null;symbol:string;action:string;executedQuantity:number;plannedQuantity:number|null;remainingQuantity:number|null;completionPercent:number|null;averagePrice:number|null;priceDeviationPercent:number|null;entryPlannedQuantity:number|null;grossBuyQuantity:number;grossSellQuantity:number;grossEntryQuantity:number;grossExitQuantity:number;openQuantity:number;hedgeBuyQuantity:number;hedgeSellQuantity:number;adjustmentBuyQuantity:number;adjustmentSellQuantity:number;entryCompletionPercent:number|null;exitCompletionPercent:number|null};
export type ExecutionProgress={scope:"single_leg"|"per_leg";comparable:boolean;byLeg:ExecutionLegProgress[];executedQuantity:number|null;plannedQuantity:number|null;remainingQuantity:number|null;completionPercent:number|null;averagePrice:number|null;priceDeviationPercent:number|null;entryPlannedQuantity:number|null;grossBuyQuantity:number|null;grossSellQuantity:number|null;grossEntryQuantity:number|null;grossExitQuantity:number|null;openQuantity:number|null;hedgeBuyQuantity:number|null;hedgeSellQuantity:number|null;adjustmentBuyQuantity:number|null;adjustmentSellQuantity:number|null;entryCompletionPercent:number|null;exitCompletionPercent:number|null};
export type DecisionDetail = Decision & { portfolioSummary: string; portfolioSnapshot:Portfolio|null;executions: Array<Record<string, unknown>>; reviews: Array<Record<string, string | number | boolean | null>>; corrections:Array<Record<string,unknown>>;executionAttributions:Array<Record<string,unknown>>;executionReplayRuns:Array<Record<string,unknown>&{steps?:Array<Record<string,unknown>>}>;amendments:Array<Record<string,unknown>>;investmentCase:InvestmentCase|null;caseDecisions:Decision[];executionProgress:ExecutionProgress };

import { publicPath } from "./base-path";

const API_BASE_URL = String(process.env.NEXT_PUBLIC_API_BASE_URL || "").replace(/\/$/, "");

export function apiUrl(path: string) { return API_BASE_URL?`${API_BASE_URL}${path}`:publicPath(path); }

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body != null && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(apiUrl(path), { ...init, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: "请求失败" })) as { error?: string; message?: string; missing?: string[] };
    throw new Error(body.missing?.length ? `${body.error}：${body.missing.join("、")}` : body.message || body.error || `请求失败 (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export const api = {
  bootstrap: () => request<Bootstrap>("/api/bootstrap"),
  disciplines:(filters:Record<string,string>={})=>request<{items:InvestmentDiscipline[];total:number}>(`/api/disciplines${new URLSearchParams(filters).size?`?${new URLSearchParams(filters)}`:""}`),
  discipline:(id:string)=>request<DisciplineDetail>(`/api/disciplines/${encodeURIComponent(id)}`),
  validateDiscipline:(body:unknown)=>request<{valid:true;discipline:unknown;automaticActivation:false}>("/api/disciplines/validate",{method:"POST",body:JSON.stringify(body)}),
  createDiscipline:(body:unknown)=>request<Record<string,unknown>>("/api/disciplines",{method:"POST",body:JSON.stringify(body)}),
  updateDiscipline:(id:string,body:unknown)=>request<Record<string,unknown>>(`/api/disciplines/${encodeURIComponent(id)}`,{method:"PUT",body:JSON.stringify(body)}),
  transitionDiscipline:(id:string,body:unknown)=>request<Record<string,unknown>>(`/api/disciplines/${encodeURIComponent(id)}/transition`,{method:"POST",body:JSON.stringify(body)}),
  linkDisciplineEvidence:(id:string,body:unknown)=>request<Record<string,unknown>>(`/api/disciplines/${encodeURIComponent(id)}/evidence`,{method:"POST",body:JSON.stringify(body)}),
  assessDiscipline:(id:string,body:unknown)=>request<Record<string,unknown>>(`/api/disciplines/${encodeURIComponent(id)}/assessments`,{method:"POST",body:JSON.stringify(body)}),
  investmentCase:(id:string)=>request<InvestmentCaseDetail>(`/api/investment-cases/${id}`),
  renameInvestmentCase:(id:string,title:string)=>request<{id:string;title:string;updatedAt:string}>(`/api/investment-cases/${id}`,{method:"PUT",body:JSON.stringify({title})}),
  closeInvestmentCase:(id:string)=>request<{id:string;status:"closed";closedAt:string;reviewRequired:true}>(`/api/investment-cases/${id}/close`,{method:"POST",body:JSON.stringify({confirmed:true})}),
  addCaseReview:(id:string,body:unknown)=>request<{id:string;caseId:string;decisionId:string|null}>(`/api/investment-cases/${id}/reviews`,{method:"POST",body:JSON.stringify(body)}),
  mergeInvestmentCases:(id:string,body:unknown)=>request<{id:string;mergedCaseIds:string[];decisionCount:number;instrumentCount:number}>(`/api/investment-cases/${id}/merge`,{method:"POST",body:JSON.stringify(body)}),
  marketCapabilities:()=>request<MarketCapabilities>("/api/market/capabilities"),
  marketQuotes: (symbols:string[]) => request<{quotes:MarketQuote[];fetchedAt:string}>(`/api/market/quotes?symbols=${encodeURIComponent(symbols.join(","))}`),
  marketFx: () => request<MarketFx>("/api/market/fx"),
  marketSearch: (query:string) => request<{items:MarketSearchResult[]}>(`/api/market/search?q=${encodeURIComponent(query)}`),
  importPortfolioImage:async(file:File)=>{
    const response=await fetch(apiUrl(`/api/portfolio/import-image?filename=${encodeURIComponent(file.name)}`),{method:"POST",headers:{"Content-Type":file.type||"image/png"},body:file});
    if(!response.ok){const body=await response.json().catch(()=>({error:"截图识别失败"})) as {error?:string};throw new Error(body.error||"截图识别失败");}
    return response.json() as Promise<PortfolioImageImport>;
  },
  assetAccounts:()=>request<{items:AssetAccount[]}>(`/api/asset-accounts`),
  createAssetAccount:(body:unknown)=>request<AssetAccount>(`/api/asset-accounts`,{method:"POST",body:JSON.stringify(body)}),
  updateAssetAccount:(accountId:string,body:unknown)=>request<AssetAccount>(`/api/asset-accounts/${encodeURIComponent(accountId)}`,{method:"PATCH",body:JSON.stringify(body)}),
  archiveAssetAccount:(accountId:string)=>request<{id:string;archivedAt:string}>(`/api/asset-accounts/${encodeURIComponent(accountId)}/archive`,{method:"POST"}),
  addManualAsset:(accountId:string,body:unknown)=>request<ManualAsset>(`/api/asset-accounts/${encodeURIComponent(accountId)}/manual-assets`,{method:"POST",body:JSON.stringify(body)}),
  updateManualAsset:(assetId:string,body:unknown)=>request<ManualAsset>(`/api/manual-assets/${encodeURIComponent(assetId)}`,{method:"PATCH",body:JSON.stringify(body)}),
  archiveManualAsset:(assetId:string)=>request<{id:string;archivedAt:string}>(`/api/manual-assets/${encodeURIComponent(assetId)}/archive`,{method:"POST"}),
  addManualAssetValuation:(assetId:string,body:unknown)=>request<ManualAssetValuation>(`/api/manual-assets/${encodeURIComponent(assetId)}/valuations`,{method:"POST",body:JSON.stringify(body)}),
  previewManualAssetImport:(body:unknown)=>request<{accountId:string;localOnly:true;items:ManualAssetImportItem[];warnings:string[]}>(`/api/assets/import/preview`,{method:"POST",body:JSON.stringify(body)}),
  commitManualAssetImport:(body:unknown)=>request<{accountId:string;batchHash:string;createdCount:number;itemIds:string[];replayed:boolean}>(`/api/assets/import/commit`,{method:"POST",body:JSON.stringify(body)}),
  totalAssets:(currency="CNY")=>request<TotalAssetOverview>(`/api/assets/overview?currency=${encodeURIComponent(currency)}`),
  totalAssetHistory:()=>request<{items:TotalAssetHistoryItem[]}>(`/api/assets/history`),
  saveTotalAssetSnapshot:(currency="CNY")=>request<{snapshotId:string;overview:TotalAssetOverview}>(`/api/assets/snapshots`,{method:"POST",body:JSON.stringify({currency})}),
  updateBrokerageAccount:(accountId:string,body:unknown)=>request<Portfolio>(`/api/portfolio/accounts/${encodeURIComponent(accountId)}`,{method:"PUT",body:JSON.stringify(body)}),
  savePortfolio: (body: unknown) => request<Portfolio>("/api/portfolio/snapshots", { method: "POST", body: JSON.stringify(body) }),
  portfolioHistory:()=>request<{items:PortfolioHistoryItem[]}>("/api/portfolio/history"),
  cashLedger:(accountKey?:string)=>request<{items:CashLedgerEntry[]}>(`/api/cash-ledger${accountKey?`?accountKey=${encodeURIComponent(accountKey)}`:""}`),
  addCashDeposit:(body:unknown)=>request<Record<string,unknown>>("/api/cash-ledger/deposits",{method:"POST",body:JSON.stringify(body)}),
  dividends:(year:number)=>request<DividendSummary>(`/api/dividends?year=${year}`),
  refreshDividends:(body:unknown)=>request<{items:Array<Record<string,unknown>>;summary:DividendSummary}>("/api/dividends/refresh",{method:"POST",body:JSON.stringify(body)}),
  addDividendRecord:(body:unknown)=>request<DividendRecord>("/api/dividends/records",{method:"POST",body:JSON.stringify(body)}),
  addDividendForecast:(body:unknown)=>request<DividendForecastInput>("/api/dividends/forecast-inputs",{method:"POST",body:JSON.stringify(body)}),
  exposureProfiles:()=>request<ExposureProfilesResponse>("/api/exposure-profiles"),
  refreshExposureProfiles:(body:unknown)=>request<{items:ExposureProfile[]}>("/api/exposure-profiles/refresh",{method:"POST",body:JSON.stringify(body)}),
  saveExposureOverride:(symbol:string,body:unknown)=>request<ExposureProfile>(`/api/exposure-profiles/${encodeURIComponent(symbol)}`,{method:"PUT",body:JSON.stringify(body)}),
  createDecision: (body: unknown) => request<{id:string;status:string}>("/api/decisions", { method: "POST", body: JSON.stringify(body) }),
  updateDecision: (id: string, body: unknown) => request<{id:string;status:string}>(`/api/decisions/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  deleteDecisionDraft:(id:string)=>request<{id:string;status:"deleted";deleted:true}>(`/api/decisions/${id}`,{method:"DELETE",body:JSON.stringify({confirmed:true})}),
  finalizeDecision: (id: string) => request<{id:string;status:string;markdown:string}>(`/api/decisions/${id}/finalize`, { method: "POST" }),
  decision: (id: string) => request<DecisionDetail>(`/api/decisions/${id}`),
  addExecution: (id: string, body: unknown) => request<{id:string}>(`/api/decisions/${id}/executions`, { method: "POST", body: JSON.stringify(body) }),
  addReview: (id: string, body: unknown) => request<{id:string}>(`/api/decisions/${id}/reviews`, { method: "POST", body: JSON.stringify(body) }),
  voidDecision: (id: string, reason: string) => request<{id:string;status:string}>(`/api/decisions/${id}/void`, { method: "POST", body: JSON.stringify({reason}) }),
  failDecision: (id:string,reason:string)=>request<{id:string;status:"failed";failedAt:string}>(`/api/decisions/${id}/fail`,{method:"POST",body:JSON.stringify({reason})}),
  addCorrection: (id: string, body: unknown) => request<{id:string}>(`/api/decisions/${id}/corrections`, { method: "POST", body: JSON.stringify(body) }),
  notificationSettings:()=>request<NotificationSettings>("/api/notification-settings"),
  saveNotificationSettings:(body:unknown)=>request<NotificationSettings>("/api/notification-settings",{method:"PUT",body:JSON.stringify(body)}),
  smtpSettings:()=>request<SmtpSettings>("/api/smtp-settings"),
  saveSmtpSettings:(body:unknown)=>request<SmtpSettings>("/api/smtp-settings",{method:"PUT",body:JSON.stringify(body)}),
  llmSettings:()=>request<LlmSettings>("/api/llm-settings"),
  saveLlmSettings:(body:unknown)=>request<LlmSettings>("/api/llm-settings",{method:"PUT",body:JSON.stringify(body)}),
  testLlmSettings:()=>request<{connected:true;provider:string;model:string}>("/api/llm-settings/test",{method:"POST"}),
  testNotificationEmail:()=>request<{sent:boolean;recipient:string}>("/api/notification-settings/test",{method:"POST"}),
  webPushStatus:()=>request<WebPushStatus>("/api/web-push"),
  configureWebPush:()=>request<{configured:boolean;publicKey:string}>("/api/web-push/configure",{method:"POST"}),
  subscribeWebPush:(body:unknown)=>request<{id:string;subscribed:true}>("/api/web-push/subscriptions",{method:"POST",body:JSON.stringify(body)}),
  unsubscribeWebPush:(endpoint:string)=>request<{subscribed:false}>("/api/web-push/subscriptions",{method:"DELETE",body:JSON.stringify({endpoint})}),
  testWebPush:()=>request<{sent:number;failed:number}>("/api/web-push/test",{method:"POST"}),
  notifications:()=>request<{items:NotificationRule[];runtime:NotificationSettings["runtime"]}>("/api/notifications"),
  createNotification:(body:unknown)=>request<{id:string;status:string}>("/api/notifications",{method:"POST",body:JSON.stringify(body)}),
  cancelNotification:(id:string)=>request<{id:string;status:string}>(`/api/notifications/${id}/cancel`,{method:"POST"}),
  checkNotifications:()=>request<{results:Array<{id:string;status:string;price?:number}>}>("/api/notifications/check",{method:"POST"}),
};
