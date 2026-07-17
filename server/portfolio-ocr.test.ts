import { describe, expect, it } from "vitest";
import { parseOcrTokens, type OcrToken } from "./portfolio-ocr";

function token(text:string,x:number,y:number):OcrToken{return {text,x,y,width:0.12,height:0.03,confidence:0.94};}

describe("portfolio screenshot parsing",()=>{
  it("extracts A-share ETF and numeric fields from one holding row",()=>{
    const result=parseOcrTokens([
      token("名称",0.05,0.9),token("证券代码",0.25,0.9),token("数量",0.45,0.9),token("成本价",0.58,0.9),token("最新价",0.7,0.9),
      token("恒生科技ETF华夏",0.05,0.8),token("513180",0.25,0.8),token("10000",0.45,0.8),token("0.58",0.58,0.8),token("0.603",0.7,0.8),
    ]);
    expect(result.holdings).toHaveLength(1);
    expect(result.holdings[0]).toMatchObject({symbol:"513180.SH",quantity:10000,costPrice:0.58});
  });

  it("extracts US symbols",()=>{
    const result=parseOcrTokens([token("示例公司 ACME 3 118.00",0.05,0.8)]);
    expect(result.holdings[0]).toMatchObject({symbol:"ACME",quantity:3,costPrice:118});
  });
});
