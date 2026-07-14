import { describe, expect, it } from "vitest";
import { decisionReadiness, portfolioTotals } from "./index";

describe("portfolioTotals", () => {
  it("derives weights from market values and cash", () => {
    const result = portfolioTotals({ cashValue: 100, currency: "CNY", source: "manual", positions: [{ symbol: "A", name: "A", quantity: 1, price: 100, marketValue: 100, currency: "CNY", sector: "" }] });
    expect(result.totalValue).toBe(200);
    expect(result.positions[0].weight).toBe(50);
  });
});

describe("decisionReadiness", () => {
  it("blocks finalization when core answers are missing", () => {
    const result = decisionReadiness({ company: "A", symbol: "A", action: "buy", decisionDate: "2026-07-14", targetWeight: 10, nextReviewAt: null, answers: { thesis: "", whyNow: "", opportunityCost: "", marketContext: "", baseCase: "", downside: "", invalidation: "", discipline: "", emotion: "平静", fundingSource: "" } });
    expect(result.ready).toBe(false);
    expect(result.missing).toContain("核心逻辑");
  });
});
