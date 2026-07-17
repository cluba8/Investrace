import {describe,expect,it} from "vitest";
import {calculatePortfolioExposure} from "./exposure";

describe("calculatePortfolioExposure",()=>{
  it("merges the same holding across brokers before grouping sector exposure",()=>{
    const result=calculatePortfolioExposure([{key:"AAPL",name:"Apple",symbol:"AAPL",value:200,currency:"USD",sector:"信息技术",market:"美股"},{key:"AAPL",name:"Apple",symbol:"AAPL",value:300,currency:"USD",sector:"信息技术",market:"美股"},{key:"cash-usd",name:"现金",symbol:"CASH",value:100,currency:"USD",cash:true}],"USD",undefined,"sector");
    expect(result.total).toBe(600);
    expect(result.buckets[0]).toMatchObject({label:"信息技术",value:500,level:"high"});
    expect(result.buckets[0].holdings).toHaveLength(1);
    expect(result.buckets[0].holdings[0].weight).toBeCloseTo(500/600*100);
    expect(result.buckets[1]).toMatchObject({label:"现金",value:100,level:"normal"});
  });

  it("groups market exposure and reports unmapped assets",()=>{
    const result=calculatePortfolioExposure([{key:"600519.SH",name:"贵州茅台",symbol:"600519.SH",value:60,currency:"CNY",market:"A股"},{key:"unknown",name:"未知资产",symbol:"unknown",value:40,currency:"CNY"}],"CNY",undefined,"market");
    expect(result.buckets.map(bucket=>bucket.label)).toEqual(["A股","未分类"]);
    expect(result.unmappedWeight).toBe(40);
  });

  it("does not mix currencies while exchange rates are unavailable",()=>{
    const result=calculatePortfolioExposure([{key:"AAPL",name:"Apple",symbol:"AAPL",value:100,currency:"USD",sector:"信息技术"},{key:"600519.SH",name:"贵州茅台",symbol:"600519.SH",value:100,currency:"CNY",sector:"日常消费"}],"CNY",undefined,"sector");
    expect(result.missingRate).toBe(true);
    expect(result.buckets).toHaveLength(0);
  });
});
