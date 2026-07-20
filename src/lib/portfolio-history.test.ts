import {describe,expect,it} from "vitest";
import {buildPortfolioHistorySeries,portfolioHistoryChange} from "./portfolio-history";
import type {PortfolioHistoryItem} from "./api";

const items:PortfolioHistoryItem[]=[
  {id:"old",createdAt:"2026-01-01T00:00:00.000Z",source:"manual",totalsByCurrency:{USD:100}},
  {id:"recent",createdAt:"2026-07-10T00:00:00.000Z",source:"manual",totalsByCurrency:{USD:120,CNY:720}},
];

describe("portfolio history",()=>{
  it("converts every snapshot into one display currency and calculates its change",()=>{
    const result=buildPortfolioHistorySeries(items,"CNY",{USD:1,CNY:7.2,HKD:7.8},"ALL",Date.parse("2026-07-18T00:00:00Z"));
    expect(result.missingRate).toBe(false);expect(result.points.map(point=>point.value)).toEqual([720,1584]);
    expect(portfolioHistoryChange(result.points)).toMatchObject({first:720,last:1584,amount:864,percent:120});
  });

  it("filters ranges and refuses to mix currencies without an exchange rate",()=>{
    const recent=buildPortfolioHistorySeries(items,"CNY",{USD:1,CNY:7.2,HKD:7.8},"1M",Date.parse("2026-07-18T00:00:00Z"));
    expect(recent.points.map(point=>point.id)).toEqual(["recent"]);
    expect(buildPortfolioHistorySeries(items,"CNY",undefined,"ALL").missingRate).toBe(true);
  });
});
