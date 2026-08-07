import { afterEach, describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet } from "jose";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./index";
import { DatabaseManager } from "./database-manager";

const apps: FastifyInstance[] = [];
const managers: DatabaseManager[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const manager of managers.splice(0)) manager.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function gatewayFixture() {
  const directory = mkdtempSync(join(tmpdir(), "investrace-gateway-"));
  directories.push(directory);
  const manager = new DatabaseManager({
    controlDatabasePath: join(directory, "control.sqlite"),
    userDatabaseRoot: join(directory, "users"),
    maxOpenDatabases: 4,
  });
  managers.push(manager);

  const issuer = "https://llmay.test";
  const audience = "https://llmay.test/resources/investrace";
  const now = 1_786_089_600;
  const { privateKey, publicKey } = await generateKeyPair("EdDSA");
  const publicJwk = await exportJWK(publicKey);
  const keySet = { keys: [{ ...publicJwk, kid: "gateway-key", alg: "EdDSA", use: "sig" }] } as JSONWebKeySet;
  const token = (subjectId: string, scopes = "investrace:use investrace:write investrace:export") =>
    new SignJWT({ scope: scopes, client_id: "portal-client", sid: `session-${subjectId}` })
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt", kid: "gateway-key" })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(subjectId)
      .setJti(`request-${subjectId}`)
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(privateKey);

  const app = await buildApp({
    databaseManager: manager,
    authEnvironment: {
      AUTH_MODE: "gateway",
      OAUTH_ISSUER: issuer,
      OAUTH_AUDIENCE: audience,
      OAUTH_JWKS_URL: `${issuer}/api/auth/better/jwks`,
      NODE_ENV: "test",
    },
    authKeySet: keySet,
    authNow: now,
    basePath: "/tools/investrace",
  });
  apps.push(app);
  return { app, manager, token };
}

describe("gateway request isolation", () => {
  it("requires Portal identity while keeping healthz public", async () => {
    const { app } = await gatewayFixture();
    expect((await app.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
    const missing = await app.inject({ method: "GET", url: "/api/bootstrap" });
    expect(missing.statusCode).toBe(401);
    expect(missing.headers["cache-control"]).toBe("no-store");
    expect(missing.json()).toMatchObject({ code: "missing_identity_token" });
  });

  it("echoes the Portal request id without accepting identity headers", async () => {
    const { app, token } = await gatewayFixture();
    const jwt = await token("usr_header_test");
    const response = await app.inject({
      method: "GET",
      url: "/api/bootstrap",
      headers: {
        authorization: `Bearer ${jwt}`,
        "x-llmay-request-id": "portal-request-123",
        "x-user-id": "attacker",
        "x-auth-subject": "attacker",
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["x-llmay-request-id"]).toBe("portal-request-123");
  });

  it("routes concurrent users to independent business databases", async () => {
    const { app, manager, token } = await gatewayFixture();
    const [firstToken, secondToken] = await Promise.all([token("usr_first"), token("usr_second")]);
    const headers = (value: string) => ({ authorization: `Bearer ${value}` });

    const [firstWrite, secondWrite] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/portfolio/snapshots",
        headers: headers(firstToken),
        payload: { cashValue: 100, currency: "USD", source: "manual", positions: [] },
      }),
      app.inject({
        method: "POST",
        url: "/api/portfolio/snapshots",
        headers: headers(secondToken),
        payload: { cashValue: 200, currency: "USD", source: "manual", positions: [] },
      }),
    ]);
    expect(firstWrite.statusCode, firstWrite.body).toBe(201);
    expect(secondWrite.statusCode, secondWrite.body).toBe(201);

    const [firstRead, secondRead] = await Promise.all([
      app.inject({ method: "GET", url: "/api/bootstrap", headers: headers(firstToken) }),
      app.inject({ method: "GET", url: "/api/bootstrap", headers: headers(secondToken) }),
    ]);
    expect(firstRead.json().portfolio).toMatchObject({ cash_value: 100, source: "manual" });
    expect(secondRead.json().portfolio).toMatchObject({ cash_value: 200, source: "manual" });
    expect(manager.resolveUser("usr_first")?.databaseId).not.toBe(manager.resolveUser("usr_second")?.databaseId);
  });

  it("enforces path-level export scope before opening user data", async () => {
    const { app, manager, token } = await gatewayFixture();
    const readOnly = await token("usr_reader", "investrace:use");
    const denied = await app.inject({
      method: "GET",
      url: "/api/export",
      headers: { authorization: `Bearer ${readOnly}` },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ code: "insufficient_scope" });
    expect(manager.resolveUser("usr_reader")).toBeNull();
  });

  it("separates read, write, export and administrative scopes",async()=>{
    const {app,token}=await gatewayFixture();const readOnly=await token("usr_scopes","investrace:use");const headers={authorization:`Bearer ${readOnly}`};
    expect((await app.inject({method:"GET",url:"/api/bootstrap",headers})).statusCode).toBe(200);
    expect((await app.inject({method:"POST",url:"/api/portfolio/snapshots",headers,payload:{cashValue:1,currency:"USD",source:"manual",positions:[]}})).statusCode).toBe(403);
    expect((await app.inject({method:"GET",url:"/api/export",headers})).statusCode).toBe(403);
    expect((await app.inject({method:"GET",url:"/api/smtp-settings",headers})).statusCode).toBe(403);
  });

  it("returns controlled errors for disabled or failed user databases",async()=>{
    const {app,manager,token}=await gatewayFixture();const jwt=await token("usr_state");const headers={authorization:`Bearer ${jwt}`};expect((await app.inject({method:"GET",url:"/api/bootstrap",headers})).statusCode).toBe(200);
    manager.control.prepare("UPDATE service_users SET status = 'disabled' WHERE subject_id = ?").run("usr_state");const disabled=await app.inject({method:"GET",url:"/api/bootstrap",headers});expect(disabled.statusCode).toBe(403);expect(disabled.json()).toMatchObject({code:"user_database_unavailable"});
    manager.control.prepare("UPDATE service_users SET status = 'migration_failed' WHERE subject_id = ?").run("usr_state");const failed=await app.inject({method:"GET",url:"/api/bootstrap",headers});expect(failed.statusCode).toBe(503);expect(failed.json()).toMatchObject({code:"user_database_unavailable"});
  });

  it("keeps service credentials read-only even for a gateway administrator", async () => {
    const { app, token } = await gatewayFixture();
    const admin = await token("usr_admin", "investrace:use investrace:write investrace:admin");
    const headers = { authorization: `Bearer ${admin}` };
    const view = await app.inject({ method: "GET", url: "/api/smtp-settings", headers });
    expect(view.statusCode, view.body).toBe(200);
    expect(view.json()).toMatchObject({ writable: false });

    for (const request of [
      { method: "PUT" as const, url: "/api/smtp-settings", payload: {} },
      { method: "PUT" as const, url: "/api/llm-settings", payload: {} },
      { method: "POST" as const, url: "/api/llm-settings/test" },
      { method: "POST" as const, url: "/api/web-push/configure" },
    ]) {
      const response = await app.inject({ ...request, headers });
      expect(response.statusCode, response.body).toBe(403);
      expect(response.json()).toMatchObject({ code: "service_configuration_read_only" });
    }
  });

  it("binds paired Agent access to the approving Portal user's database", async () => {
    const { app, token } = await gatewayFixture();
    const [firstJwt, secondJwt] = await Promise.all([token("usr_first"), token("usr_second")]);
    const firstHeaders = { authorization: `Bearer ${firstJwt}` };
    const secondHeaders = { authorization: `Bearer ${secondJwt}` };
    const portfolio = await app.inject({
      method: "POST",
      url: "/api/portfolio/snapshots",
      headers: firstHeaders,
      payload: { cashValue: 111, currency: "USD", source: "manual", positions: [] },
    });
    expect(portfolio.statusCode, portfolio.body).toBe(201);

    const started = await app.inject({
      method: "POST",
      url: "/api/agent/v1/pairing/start",
      payload: { clientId: "codex-gateway", label: "Codex Gateway" },
    });
    expect(started.statusCode, started.body).toBe(201);
    const { deviceCode, userCode } = started.json();
    expect(started.json().verificationUri).toContain("/tools/investrace/agent-access?code=");
    const approved = await app.inject({
      method: "POST",
      url: `/api/agent-access/pairings/${userCode}/approve`,
      headers: firstHeaders,
    });
    expect(approved.statusCode, approved.body).toBe(200);
    expect((await app.inject({method:"GET",url:`/api/agent-access/pairings/${userCode}`,headers:secondHeaders})).statusCode).toBe(404);
    expect((await app.inject({method:"POST",url:`/api/agent-access/pairings/${userCode}/approve`,headers:secondHeaders})).statusCode).toBe(409);

    const exchanged = await app.inject({
      method: "POST",
      url: "/api/agent/v1/pairing/token",
      payload: { deviceCode },
    });
    expect(exchanged.statusCode, exchanged.body).toBe(200);
    const agentHeaders = { authorization: `Bearer ${exchanged.json().accessToken}` };
    const context = await app.inject({ method: "GET", url: "/api/agent/v1/context", headers: agentHeaders });
    expect(context.statusCode, context.body).toBe(200);
    expect(context.json().portfolio).toMatchObject({ cash_value: 111 });

    const firstTokens = await app.inject({ method: "GET", url: "/api/agent-access/tokens", headers: firstHeaders });
    const secondTokens = await app.inject({ method: "GET", url: "/api/agent-access/tokens", headers: secondHeaders });
    expect(firstTokens.json().items).toEqual([expect.objectContaining({ clientId: "codex-gateway", status: "active" })]);
    expect(secondTokens.json()).toEqual({ items: [] });
    const tokenId = firstTokens.json().items[0].id;
    expect((await app.inject({ method: "POST", url: `/api/agent-access/tokens/${tokenId}/revoke`, headers: secondHeaders })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/agent-access/tokens/${tokenId}/revoke`, headers: firstHeaders })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/agent/v1/context", headers: agentHeaders })).statusCode).toBe(401);
  });
});
