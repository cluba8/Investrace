import { describe,expect,it } from "vitest";
import { formatScheduledAt,zonedLocalToUtc } from "./notifications-ui";

describe("scheduled notification time zones",()=>{
  it("converts a local wall-clock time to UTC and formats it in the retained zone",()=>{
    const utc=zonedLocalToUtc("2026-07-17T08:00","Asia/Shanghai");
    expect(utc).toBe("2026-07-17T00:00:00.000Z");
    expect(formatScheduledAt(utc,"Asia/Shanghai")).toContain("08:00");
  });

  it("rejects a wall-clock time skipped by daylight saving time",()=>{
    expect(()=>zonedLocalToUtc("2026-03-08T02:30","America/Los_Angeles")).toThrow("不存在");
  });
});
