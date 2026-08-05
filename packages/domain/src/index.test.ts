import { describe, expect, it } from "vitest";
import { decisionInputSchema, type DecisionInput } from "../../contracts/src";
import { decisionFieldProfiles, decisionMarkdown, decisionReadiness, portfolioTotals } from "./index";

function completeDecision(action:DecisionInput["action"]):DecisionInput{return {relationType:"initial",company:"示例公司",symbol:"TEST",action,decisionDate:"2026-07-16",targetWeight:action==="sell"?0:10,nextReviewAt:action==="sell"?null:"2026-10-16",planPriceMin:action==="hold"?null:90,planPriceMax:action==="hold"?null:100,planQuantity:action==="hold"?null:10,executionDeadline:action==="hold"?null:"2026-07-31",cancelConditions:action==="hold"?"":"事实发生变化",stopLossPlan:{enabled:false,threshold:null,actionText:"",startsOn:"2026-07-16",expiresOn:null,emailNotification:false},answers:{thesis:"动作理由",whyNow:"当前触发因素",opportunityCost:"替代选择",marketContext:"",baseCase:"基准情景",downside:"主要风险",invalidation:"反证条件",discipline:"执行纪律",emotion:"平静",fundingSource:action==="hold"?"":"资金安排",whatChanged:""}};}

describe("portfolioTotals", () => {
  it("derives weights from market values and cash", () => {
    const position = { symbol: "A", name: "A", quantity: 1, price: 100, quoteMode:"automatic" as const,instrumentType:"equity" as const,contractMultiplier:1,marketValue: 100, currency: "CNY", sector: "" };
    const result = portfolioTotals({ cashValue: 100, currency: "CNY", source: "manual", positions: [position], accounts: [{ accountKey: "test", name: "测试券商", cashValue: 100, cashCurrency: "CNY", positions: [position] }] });
    expect(result.totalValue).toBe(200);
    expect(result.positions[0].weight).toBe(50);
  });

  it("derives market value from quantity and price instead of trusting stale client data", () => {
    const position = { symbol: "EXAMPLE", name: "示例公司", quantity: 3, price: 118.5, quoteMode:"automatic" as const,instrumentType:"equity" as const,contractMultiplier:1,marketValue: 0, currency: "USD", sector: "" };
    const result = portfolioTotals({ cashValue: 0, currency: "USD", source: "manual", positions: [position], accounts: [{ accountKey: "broker-us", name: "示例券商", cashValue: 0, cashCurrency: "USD", positions: [position] }] });
    expect(result.positions[0].marketValue).toBe(355.5);
    expect(result.totalValue).toBe(355.5);
    expect(result.totalsByCurrency.USD).toBe(355.5);
  });

  it("values option quantity as contracts multiplied by the contract multiplier",()=>{
    const position={symbol:"OPT",name:"示例期权",quantity:1,price:0.0675,quoteMode:"automatic" as const,instrumentType:"option" as const,contractMultiplier:10000,marketValue:0,currency:"CNY",sector:""};
    const result=portfolioTotals({cashValue:0,currency:"CNY",source:"manual",positions:[position],accounts:[{accountKey:"broker",name:"券商",cashValue:0,cashCurrency:"CNY",positions:[position]}]});
    expect(result.positions[0].marketValue).toBe(675);
    expect(result.totalValue).toBe(675);
  });
});

describe("decisionReadiness", () => {
  it("blocks finalization when core answers are missing", () => {
    const result = decisionReadiness({ relationType:"initial",company: "A", symbol: "A", action: "buy", decisionDate: "2026-07-14", targetWeight: 10, nextReviewAt: null, planPriceMin: null, planPriceMax: null, planQuantity: null, executionDeadline: null, cancelConditions: "", answers: { thesis: "", whyNow: "", opportunityCost: "", marketContext: "", baseCase: "", downside: "", invalidation: "", discipline: "", emotion: "平静", fundingSource: "",whatChanged:"" } }, { hasSnapshot: false });
    expect(result.ready).toBe(false);
    expect(result.missing).toContain("核心投资逻辑");
    expect(result.missing).toContain("组合快照");
  });

  it("does not require execution or funding fields for a hold decision", () => {
    const result=decisionReadiness(completeDecision("hold"),{hasSnapshot:true});
    expect(result.ready).toBe(true);
    expect(result.missing).not.toContain("资金安排");
    expect(result.missing).not.toContain("计划数量");
  });

  it("uses reduce-specific field labels and prompts", () => {
    const decision=completeDecision("reduce");decision.answers.thesis="";decision.answers.fundingSource="";
    const result=decisionReadiness(decision,{hasSnapshot:true});
    expect(result.missing).toContain("减仓理由");
    expect(result.missing).toContain("卖出资金去向");
    expect(result.prompts.some(item=>item.includes("降低已有敞口"))).toBe(true);
  });

  it("does not require a next review after a full exit and enforces zero target weight",()=>{
    const decision=completeDecision("sell");
    expect(decisionReadiness(decision,{hasSnapshot:true}).ready).toBe(true);
    decision.targetWeight=5;
    expect(decisionReadiness(decision,{hasSnapshot:true}).missing).toContain("清仓后目标仓位应为0");
  });

  it("only requires technical fields when technical analysis is enabled",()=>{
    const decision=completeDecision("buy");
    expect(decisionReadiness(decision,{hasSnapshot:true}).ready).toBe(true);
    decision.answers.technicalAnalysis={enabled:true,timeframe:"日线",marketStructure:"",keyLevels:"",triggerConditions:"",invalidationConditions:"",exitPlan:"",indicators:""};
    const incomplete=decisionReadiness(decision,{hasSnapshot:true});
    expect(incomplete.ready).toBe(false);
    expect(incomplete.missing).toContain("市场结构与趋势");
    expect(incomplete.missing).toContain("技术判断失效条件");
    decision.answers.technicalAnalysis={enabled:true,timeframe:"日线",marketStructure:"上升趋势回踩",keyLevels:"支撑 92，阻力 105",triggerConditions:"放量突破 105",invalidationConditions:"收盘跌破 92",exitPlan:"目标位分批止盈",indicators:"RSI(14)"};
    expect(decisionReadiness(decision,{hasSnapshot:true}).ready).toBe(true);
  });
});

describe("action-specific decision fields",()=>{
  it("provides distinct rationale copy for every action",()=>{
    expect(decisionFieldProfiles.buy.thesisPlaceholder).toContain("值得拥有");
    expect(decisionFieldProfiles.add.thesisLabel).toBe("加仓后的核心逻辑");
    expect(decisionFieldProfiles.reduce.thesisLabel).toBe("减仓理由");
    expect(decisionFieldProfiles.sell.thesisLabel).toBe("清仓理由");
    expect(decisionFieldProfiles.hold.thesisLabel).toBe("继续持有的核心逻辑");
  });

  it("only offers stop-loss rules for buy, add, and hold",()=>{
    expect(decisionFieldProfiles.buy.allowsStopLoss).toBe(true);
    expect(decisionFieldProfiles.add.allowsStopLoss).toBe(true);
    expect(decisionFieldProfiles.hold.allowsStopLoss).toBe(true);
    expect(decisionFieldProfiles.reduce.allowsStopLoss).toBe(false);
    expect(decisionFieldProfiles.sell.allowsStopLoss).toBe(false);
  });

  it("rejects stop-loss rules attached to reduce or sell decisions",()=>{
    for(const action of ["reduce","sell"] as const){const input=completeDecision(action);input.stopLossPlan={enabled:true,threshold:80,actionText:"卖出",startsOn:"2026-07-16",expiresOn:null,emailNotification:true};const parsed=decisionInputSchema.safeParse(input);expect(parsed.success).toBe(false);if(!parsed.success)expect(parsed.error.issues.some(issue=>issue.message.includes("不适用价格止损"))).toBe(true);}
  });

  it("uses action-specific headings in the finalized record",()=>{
    const markdown=decisionMarkdown(completeDecision("sell"),"组合快照","2026-07-16T00:00:00Z");
    expect(markdown).toContain("## 清仓理由");
    expect(markdown).toContain("## 继续持有的主要风险");
    expect(markdown).not.toContain("## 核心逻辑");
  });

  it("includes enabled technical analysis in the finalized record",()=>{
    const decision=completeDecision("buy");
    decision.answers.technicalAnalysis={enabled:true,timeframe:"日线",marketStructure:"上升趋势回踩",keyLevels:"支撑 92",triggerConditions:"突破 105",invalidationConditions:"跌破 92",exitPlan:"分批止盈",indicators:"RSI(14)"};
    const markdown=decisionMarkdown(decision,"组合快照","2026-07-16T00:00:00Z");
    expect(markdown).toContain("## 技术分析判断");
    expect(markdown).toContain("- 分析周期：日线");
    expect(markdown).toContain("- 失效条件：跌破 92");
  });
});
