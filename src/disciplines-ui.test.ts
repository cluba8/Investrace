import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("investment discipline management UI",()=>{
  it("exposes lifecycle, provenance, versions, and compliance controls",()=>{
    const source=readFileSync(new URL("./disciplines-ui.tsx",import.meta.url),"utf8");
    for(const label of [
      "新建纪律",
      "创建替代版本",
      "激活",
      "废止",
      "来源证据",
      "决策与复盘验证",
      "版本历史",
      "compliant",
      "violated",
      "not_applicable",
      "人工确认",
      "自动建议",
    ])expect(source).toContain(label);
    expect(source).not.toContain("deleteDiscipline");
  });
});
