import { describe, expect, it } from "vitest";
import { normalizeBasePath, pathWithBase } from "./base-path";

describe("public base path", () => {
  it("normalizes local and Gateway configurations", () => {
    expect(normalizeBasePath(undefined)).toBe("");
    expect(normalizeBasePath("/")).toBe("");
    expect(normalizeBasePath("//tools/investrace//")).toBe("/tools/investrace");
  });

  it("prefixes public URLs exactly once", () => {
    expect(pathWithBase("", "/api/bootstrap")).toBe("/api/bootstrap");
    expect(pathWithBase("/tools/investrace", "/api/bootstrap")).toBe("/tools/investrace/api/bootstrap");
    expect(pathWithBase("/tools/investrace", "/tools/investrace/icon-192.png")).toBe("/tools/investrace/icon-192.png");
  });
});
