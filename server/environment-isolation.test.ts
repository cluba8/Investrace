import { describe, expect, it } from "vitest";
import { assertSafeDatabaseForProfile } from "./db";
import { assertSafeApiPort } from "./index";

describe("development environment isolation",()=>{
  it("rejects known production databases in development",()=>{
    expect(()=>assertSafeDatabaseForProfile("data/investrace.sqlite","development")).toThrow("开发环境拒绝连接正式数据库");
    expect(()=>assertSafeDatabaseForProfile("data/investment-journal.sqlite","development")).toThrow("开发环境拒绝连接正式数据库");
  });

  it("allows the isolated development database and in-memory tests",()=>{
    expect(()=>assertSafeDatabaseForProfile("data-development/investrace.sqlite","development")).not.toThrow();
    expect(()=>assertSafeDatabaseForProfile(":memory:","development")).not.toThrow();
  });

  it("rejects the production API port only for development",()=>{
    expect(()=>assertSafeApiPort(8798,"development")).toThrow("开发环境拒绝占用正式 API 端口");
    expect(()=>assertSafeApiPort(8799,"development")).not.toThrow();
    expect(()=>assertSafeApiPort(8798,"production")).not.toThrow();
  });
});
