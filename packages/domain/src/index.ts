import type { DecisionInput, PortfolioInput } from "../../contracts/src";

export const QUESTIONNAIRE_VERSION = 2;

export const decisionFieldProfiles = {
  buy: {
    contextTitle: "这笔资金从哪里来，又替代了什么？",
    fundingLabel: "资金来源",
    fundingPlaceholder: "新增资金、账户现金，还是减持另一项资产？",
    opportunityPlaceholder: "如果不买入，最好的替代选择是什么？",
    evidenceTitle: "把买入理由写成能被事实检验的句子",
    thesisLabel: "核心投资逻辑",
    thesisPlaceholder: "这门生意为什么值得拥有？最重要的价值驱动因素是什么？",
    whyNowLabel: "为什么现在买入？",
    whyNowPlaceholder: "价格、事实变化或组合需要，哪个因素触发了今天的买入？",
    baseCaseLabel: "基准情景",
    baseCasePlaceholder: "持有期、关键经营假设与大致预期回报。",
    downsideLabel: "下行情景",
    downsidePlaceholder: "最可能错在哪里？损失大致多少，组合是否承受得起？",
    invalidationLabel: "证伪条件 / 红线",
    invalidationPlaceholder: "列出2–4个可观察条件；股价下跌本身通常不是证伪。",
    disciplineLabel: "加仓、减仓与退出纪律",
    disciplinePlaceholder: "什么情况下继续买、降低仓位或退出？尽量写成：如果……，那么……",
    executionTitle: "买入执行计划",
    priceMinLabel: "计划买入价格下限",
    priceMaxLabel: "计划买入价格上限",
    quantityLabel: "计划买入数量",
    cancelPlaceholder: "出现什么新事实时，即使价格达到也不再买入？",
    targetWeightLabel: "买入后目标仓位",
    stopLossActionPlaceholder: "例如：卖出本次买入的3股，不把事件交易改成长线持仓",
    allowsStopLoss: true,
    needsFunding: true,
    needsNextReview: true,
  },
  add: {
    contextTitle: "加仓资金从哪里来，又替代了什么？",
    fundingLabel: "加仓资金来源",
    fundingPlaceholder: "账户现金、新增资金，还是减持另一项资产？",
    opportunityPlaceholder: "如果不加仓，这笔资金最好的替代用途是什么？",
    evidenceTitle: "把加仓理由写成能被事实检验的句子",
    thesisLabel: "加仓后的核心逻辑",
    thesisPlaceholder: "原判断为何仍成立？哪些新事实或估值变化支持扩大仓位？",
    whyNowLabel: "为什么现在加仓？",
    whyNowPlaceholder: "价格、基本面变化或组合调整，哪个因素触发了这次加仓？",
    baseCaseLabel: "加仓后的基准情景",
    baseCasePlaceholder: "新增仓位对应的持有期、关键假设与预期回报。",
    downsideLabel: "加仓后的下行情景",
    downsidePlaceholder: "扩大仓位后最可能错在哪里？组合能否承受？",
    invalidationLabel: "证伪条件 / 红线",
    invalidationPlaceholder: "哪些事实会证明这次加仓是错误的？",
    disciplineLabel: "继续加仓、减仓与退出纪律",
    disciplinePlaceholder: "加仓后在什么条件下继续买、降低仓位或退出？",
    executionTitle: "加仓执行计划",
    priceMinLabel: "计划加仓价格下限",
    priceMaxLabel: "计划加仓价格上限",
    quantityLabel: "计划加仓数量",
    cancelPlaceholder: "出现什么新事实时，即使价格达到也取消加仓？",
    targetWeightLabel: "加仓后目标仓位",
    stopLossActionPlaceholder: "例如：卖出本次加仓部分，并重新评估原有仓位",
    allowsStopLoss: true,
    needsFunding: true,
    needsNextReview: true,
  },
  reduce: {
    contextTitle: "减仓释放的资金将去哪里？",
    fundingLabel: "卖出资金去向",
    fundingPlaceholder: "转为现金、投入其他资产，还是用于其他安排？",
    opportunityPlaceholder: "如果不减仓，继续占用这部分仓位的代价是什么？",
    evidenceTitle: "把减仓理由写成能被事实检验的句子",
    thesisLabel: "减仓理由",
    thesisPlaceholder: "估值、基本面、仓位或风险预算，哪一项支持降低敞口？",
    whyNowLabel: "为什么现在减仓？",
    whyNowPlaceholder: "什么价格、事实变化或组合约束触发了这次减仓？",
    baseCaseLabel: "减仓后的基准情景",
    baseCasePlaceholder: "减仓后为何仍保留部分仓位？剩余仓位对应什么预期？",
    downsideLabel: "不减仓的主要风险",
    downsidePlaceholder: "如果维持原仓位，最需要防范的损失或组合风险是什么？",
    invalidationLabel: "减仓判断的反证条件",
    invalidationPlaceholder: "哪些新事实会说明这次减仓可能过早或幅度过大？",
    disciplineLabel: "剩余仓位与后续退出纪律",
    disciplinePlaceholder: "什么情况下停止减仓、继续降低仓位或完全退出？",
    executionTitle: "减仓执行计划",
    priceMinLabel: "计划卖出价格下限",
    priceMaxLabel: "计划卖出价格上限",
    quantityLabel: "计划卖出数量",
    cancelPlaceholder: "出现什么新事实时，即使价格达到也暂停减仓？",
    targetWeightLabel: "减仓后目标仓位",
    stopLossActionPlaceholder: "",
    allowsStopLoss: false,
    needsFunding: true,
    needsNextReview: true,
  },
  sell: {
    contextTitle: "清仓后的资金将去哪里？",
    fundingLabel: "卖出资金去向",
    fundingPlaceholder: "转为现金、投入其他资产，还是用于其他安排？",
    opportunityPlaceholder: "退出后，这笔资金最好的替代用途是什么？",
    evidenceTitle: "把清仓理由写成能被事实检验的句子",
    thesisLabel: "清仓理由",
    thesisPlaceholder: "原投资逻辑、估值或组合约束发生了什么变化，为什么不再继续持有？",
    whyNowLabel: "为什么现在清仓？",
    whyNowPlaceholder: "什么事实、价格或风险约束触发了今天的退出？",
    baseCaseLabel: "退出后的观察条件",
    baseCasePlaceholder: "退出后是否继续观察？什么条件下才会重新评估？",
    downsideLabel: "继续持有的主要风险",
    downsidePlaceholder: "如果不退出，最可能承受什么损失或机会成本？",
    invalidationLabel: "清仓判断的反证条件",
    invalidationPlaceholder: "哪些新事实会说明这次退出判断可能错误？",
    disciplineLabel: "清仓执行与重新进入纪律",
    disciplinePlaceholder: "如何完成退出？未来满足什么条件才允许重新进入？",
    executionTitle: "清仓执行计划",
    priceMinLabel: "计划卖出价格下限",
    priceMaxLabel: "计划卖出价格上限",
    quantityLabel: "计划卖出数量",
    cancelPlaceholder: "出现什么新事实时，即使价格达到也暂停清仓并重新评估？",
    targetWeightLabel: "清仓后目标仓位",
    stopLossActionPlaceholder: "",
    allowsStopLoss: false,
    needsFunding: true,
    needsNextReview: false,
  },
  hold: {
    contextTitle: "继续持有占用的资金是否仍值得？",
    fundingLabel: "资金安排",
    fundingPlaceholder: "继续持有是否影响其他必要的资金安排？",
    opportunityPlaceholder: "继续持有这项资产，放弃的最佳替代选择是什么？",
    evidenceTitle: "把继续持有的理由写成能被事实检验的句子",
    thesisLabel: "继续持有的核心逻辑",
    thesisPlaceholder: "哪些核心事实仍然成立，为什么现在仍值得保留这项资产？",
    whyNowLabel: "为什么现在选择继续持有？",
    whyNowPlaceholder: "面对当前价格与新事实，为什么不加仓、减仓或退出？",
    baseCaseLabel: "继续持有的基准情景",
    baseCasePlaceholder: "接下来重点等待哪些经营结果或催化因素？",
    downsideLabel: "继续持有的下行情景",
    downsidePlaceholder: "继续持有最可能错在哪里？组合能否承受？",
    invalidationLabel: "持有逻辑的证伪条件",
    invalidationPlaceholder: "哪些可观察事实会迫使你停止继续持有？",
    disciplineLabel: "持有、加减仓与退出纪律",
    disciplinePlaceholder: "未来出现什么条件时加仓、减仓或退出？",
    executionTitle: "",
    priceMinLabel: "",
    priceMaxLabel: "",
    quantityLabel: "",
    cancelPlaceholder: "",
    targetWeightLabel: "继续持有的目标仓位",
    stopLossActionPlaceholder: "例如：先减仓一半，并立即复核持有逻辑是否仍成立",
    allowsStopLoss: true,
    needsFunding: false,
    needsNextReview: true,
  },
} as const satisfies Record<DecisionInput["action"], Record<string, string | boolean>>;

export function portfolioTotals(input: PortfolioInput) {
  const normalizedAccounts = input.accounts.map((account) => ({
    ...account,
    positions: account.positions.map((item) => ({ ...item, marketValue: item.quantity * item.price * item.contractMultiplier })),
  }));
  const totalsByCurrency = normalizedAccounts.reduce<Record<string, number>>((totals, account) => {
    totals[account.cashCurrency] = (totals[account.cashCurrency] || 0) + account.cashValue;
    for (const item of account.positions) totals[item.currency] = (totals[item.currency] || 0) + item.marketValue;
    return totals;
  }, {});
  const accounts = normalizedAccounts.map((account) => ({ ...account, positions: account.positions.map((item) => ({ ...item, weight: totalsByCurrency[item.currency] > 0 ? item.marketValue / totalsByCurrency[item.currency] * 100 : 0 })) }));
  const positions = accounts.flatMap((account) => account.positions);
  const invested = positions.reduce((sum, item) => sum + item.marketValue, 0);
  const totalValue = invested + input.cashValue;
  return {
    invested,
    totalValue,
    totalsByCurrency,
    accounts,
    positions,
  };
}

export function decisionReadiness(input: DecisionInput, context: { hasSnapshot?: boolean } = {}) {
  const profile = decisionFieldProfiles[input.action];
  const required = [
    [profile.thesisLabel, input.answers.thesis],
    [profile.whyNowLabel, input.answers.whyNow],
    [profile.downsideLabel, input.answers.downside],
    [profile.invalidationLabel, input.answers.invalidation],
    [profile.disciplineLabel, input.answers.discipline],
    ["机会成本", input.answers.opportunityCost],
    ["目标仓位", input.targetWeight == null ? "" : String(input.targetWeight)],
  ];
  if(profile.needsNextReview)required.push(["下次复查日期",input.nextReviewAt||""]);
  const needsExecution = input.action !== "hold";
  if (needsExecution) {
    required.push(
      ["计划价格下限", input.planPriceMin == null ? "" : String(input.planPriceMin)],
      ["计划价格上限", input.planPriceMax == null ? "" : String(input.planPriceMax)],
      ["计划数量", input.planQuantity == null ? "" : String(input.planQuantity)],
      ["执行期限", input.executionDeadline || ""],
      ["取消条件", input.cancelConditions],
      [profile.fundingLabel, input.answers.fundingSource],
    );
  }
  if (context.hasSnapshot === false) required.push(["组合快照", ""]);
  if(input.caseId&&input.relationType!=="initial")required.push(["与上次决策相比的事实变化",input.answers.whatChanged]);
  const technical=input.answers.technicalAnalysis;
  if(technical?.enabled)required.push(
    ["技术分析周期",technical.timeframe],
    ["市场结构与趋势",technical.marketStructure],
    ["关键价位",technical.keyLevels],
    ["技术触发条件",technical.triggerConditions],
    ["技术判断失效条件",technical.invalidationConditions],
    ["技术退出计划",technical.exitPlan],
  );
  const missing = required.filter(([, value]) => !value.trim()).map(([label]) => label);
  const prompts: string[] = [];
  if ((input.targetWeight ?? 0) >= 20) prompts.push("目标仓位达到20%以上，请说明组合集中风险为何可接受。");
  if (input.action === "add") prompts.push("这是已有仓位的加码，请区分原判断延续与支持扩大仓位的新事实。");
  if (input.action === "reduce") prompts.push("这是降低已有敞口，请说明减仓后为何仍保留剩余仓位。");
  if (input.action === "sell") prompts.push("这是完全退出，请说明原判断失效、估值兑现或组合约束中哪一项起主导作用。");
  if (input.answers.emotion !== "平静") prompts.push("当前情绪可能影响执行，是否需要设置冷静期或分批执行？");
  if (!input.answers.opportunityCost.trim()) prompts.push("如果不做这笔交易，最好的替代选择是什么？");
  if (input.planPriceMin != null && input.planPriceMax != null && input.planPriceMin > input.planPriceMax) {
    missing.push("计划价格区间");
  }
  if(input.action==="sell"&&input.targetWeight!==0)missing.push("清仓后目标仓位应为0");
  if(input.legs&&input.legs.length>1){
    input.legs.forEach((leg,index)=>{
      const prefix=`动作 ${index+1}（${leg.symbol}）`;
      if(leg.planPriceMin!=null&&leg.planPriceMax!=null&&leg.planPriceMin>leg.planPriceMax)missing.push(`${prefix}计划价格区间`);
      if(leg.action==="sell"&&leg.targetWeight!==0)missing.push(`${prefix}清仓后目标仓位应为0`);
    });
    prompts.push(`这是包含 ${input.legs.length} 个动作的整体决策，请确认各动作必须在同一投资逻辑下理解。`);
  }
  return { ready: missing.length === 0, missing, prompts };
}

export function decisionMarkdown(input: DecisionInput, snapshotSummary: string, finalizedAt: string) {
  const actionLabel = { buy: "新建仓", add: "加仓", reduce: "减仓", sell: "清仓", hold: "继续持有" }[input.action];
  const profile=decisionFieldProfiles[input.action];
  const stopLoss=profile.allowsStopLoss&&input.stopLossPlan?.enabled?`\n## 结构化止损计划\n\n- 规则：每个交易日正式收盘价低于 ${input.stopLossPlan.threshold ?? "—"}\n- 触发动作：${input.stopLossPlan.actionText}\n- 开始日期：${input.stopLossPlan.startsOn}\n- 到期日期：${input.stopLossPlan.expiresOn || "长期有效"}\n- 邮件通知：${input.stopLossPlan.emailNotification?"已加入":"未加入"}\n`:"";
  const execution=input.action==="hold"?"":`- 执行价格区间：${input.planPriceMin ?? "—"}–${input.planPriceMax ?? "—"}\n- 计划数量：${input.planQuantity ?? "—"}\n- 执行期限：${input.executionDeadline ?? "—"}\n- 取消条件：${input.cancelConditions || "—"}\n\n`;
  const technical=input.answers.technicalAnalysis?.enabled?`## 技术分析判断\n\n- 分析周期：${input.answers.technicalAnalysis.timeframe}\n- 市场结构与趋势：${input.answers.technicalAnalysis.marketStructure}\n- 关键价位：${input.answers.technicalAnalysis.keyLevels}\n- 触发条件：${input.answers.technicalAnalysis.triggerConditions}\n- 失效条件：${input.answers.technicalAnalysis.invalidationConditions}\n- 退出计划：${input.answers.technicalAnalysis.exitPlan}\n- 指标与参数：${input.answers.technicalAnalysis.indicators || "未使用或未填写"}\n\n`:"";
  const legs=input.legs&&input.legs.length>1?`## 决策动作\n\n${input.legs.map((leg,index)=>`${index+1}. ${leg.company}（${leg.symbol}）· ${{buy:"新建仓",add:"加仓",reduce:"减仓",sell:"清仓",hold:"继续持有"}[leg.action]}\n   - 目标仓位：${leg.targetWeight??"—"}%\n   - 计划价格：${leg.planPriceMin??"—"}–${leg.planPriceMax??"—"}\n   - 计划数量：${leg.planQuantity??"—"}\n   - 执行期限：${leg.executionDeadline??"—"}\n   - 取消条件：${leg.cancelConditions||"—"}`).join("\n")}\n\n`:"";
  return `# ${input.company}投资决策快照\n\n` +
    `- 标的：${input.company} ${input.symbol}\n- 动作：${actionLabel}\n- 决策日期：${input.decisionDate}\n` +
    `- 案例关系：${input.relationType}\n- 相对上次变化：${input.answers.whatChanged || "首次决策"}\n` +
    `- 交易后目标仓位：${input.targetWeight ?? "未填写"}%\n- 固化时间：${finalizedAt}\n\n` +
    execution + legs +
    `## 决策时组合\n\n${snapshotSummary}\n\n## ${profile.thesisLabel}\n\n${input.answers.thesis}\n\n` +
    `## ${profile.whyNowLabel}\n\n${input.answers.whyNow}\n\n${technical}## 机会成本\n\n${input.answers.opportunityCost || "待验证"}\n\n` +
    `## 市场环境\n\n${input.answers.marketContext || "未发现与本决策直接相关的市场因素"}\n\n` +
    `## ${profile.baseCaseLabel}\n\n${input.answers.baseCase || "待验证"}\n\n## ${profile.downsideLabel}\n\n${input.answers.downside}\n\n` +
    `## ${profile.invalidationLabel}\n\n${input.answers.invalidation}\n\n## ${profile.disciplineLabel}\n\n${input.answers.discipline}\n${stopLoss}\n` +
    `## 当时状态\n\n- 情绪：${input.answers.emotion}\n- ${profile.fundingLabel}：${profile.needsFunding?input.answers.fundingSource || "未填写":"不适用"}\n\n` +
    `---\n原始决策已经固化；后续变化只能通过成交和复盘记录追加。\n`;
}

export async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
