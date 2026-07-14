import type { DecisionInput, PortfolioInput } from "../../contracts/src";

export const QUESTIONNAIRE_VERSION = 1;

export function portfolioTotals(input: PortfolioInput) {
  const invested = input.positions.reduce((sum, item) => sum + item.marketValue, 0);
  const totalValue = invested + input.cashValue;
  return {
    invested,
    totalValue,
    positions: input.positions.map((item) => ({
      ...item,
      weight: totalValue > 0 ? (item.marketValue / totalValue) * 100 : 0,
    })),
  };
}

export function decisionReadiness(input: DecisionInput) {
  const required = [
    ["核心逻辑", input.answers.thesis],
    ["为什么是现在", input.answers.whyNow],
    ["下行情景", input.answers.downside],
    ["证伪条件", input.answers.invalidation],
    ["执行纪律", input.answers.discipline],
  ];
  const missing = required.filter(([, value]) => !value.trim()).map(([label]) => label);
  const prompts: string[] = [];
  if ((input.targetWeight ?? 0) >= 20) prompts.push("目标仓位达到20%以上，请说明组合集中风险为何可接受。");
  if (["add", "reduce", "sell"].includes(input.action)) prompts.push("这是已有仓位的变化，请说明与上次判断相比，哪些事实发生了变化。");
  if (input.answers.emotion !== "平静") prompts.push("当前情绪可能影响执行，是否需要设置冷静期或分批执行？");
  if (!input.answers.opportunityCost.trim()) prompts.push("如果不做这笔交易，最好的替代选择是什么？");
  return { ready: missing.length === 0, missing, prompts };
}

export function decisionMarkdown(input: DecisionInput, snapshotSummary: string, finalizedAt: string) {
  const actionLabel = { buy: "新建仓", add: "加仓", reduce: "减仓", sell: "清仓", hold: "继续持有" }[input.action];
  return `# ${input.company}投资决策快照\n\n` +
    `- 标的：${input.company} ${input.symbol}\n- 动作：${actionLabel}\n- 决策日期：${input.decisionDate}\n` +
    `- 交易后目标仓位：${input.targetWeight ?? "未填写"}%\n- 固化时间：${finalizedAt}\n\n` +
    `## 决策时组合\n\n${snapshotSummary}\n\n## 核心逻辑\n\n${input.answers.thesis}\n\n` +
    `## 为什么是现在\n\n${input.answers.whyNow}\n\n## 机会成本\n\n${input.answers.opportunityCost || "待验证"}\n\n` +
    `## 市场环境\n\n${input.answers.marketContext || "未发现与本决策直接相关的市场因素"}\n\n` +
    `## 基准情景\n\n${input.answers.baseCase || "待验证"}\n\n## 下行情景\n\n${input.answers.downside}\n\n` +
    `## 证伪条件\n\n${input.answers.invalidation}\n\n## 执行纪律\n\n${input.answers.discipline}\n\n` +
    `## 当时状态\n\n- 情绪：${input.answers.emotion}\n- 资金来源：${input.answers.fundingSource || "未填写"}\n\n` +
    `---\n原始决策已经固化；后续变化只能通过成交和复盘记录追加。\n`;
}

export async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
