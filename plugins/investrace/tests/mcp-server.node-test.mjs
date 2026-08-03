// Kept outside Vitest's *.test.* discovery; run with `node --test`.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import test from "node:test";

const pluginRoot = resolve(new URL("..", import.meta.url).pathname);
const sourceCheckout = resolve(pluginRoot, "..", "..");

test("workspace install is isolated and context works from an arbitrary cwd without source paths", async (t) => {
  let freshness = "fresh";
  let apiCalls = 0;
  const service = createServer((request, response) => {
    apiCalls += 1;
    assert.equal(request.headers.authorization, "Bearer test-token");
    assert.equal(request.headers["x-agent-client-id"], "codex-investrace");
    if (request.method === "GET" && request.url === "/api/agent/v1/context") {
      const items = Array.from({ length: 19 }, (_, index) => ({
        symbol: `TEST${index}`,
        status: freshness,
        source: "test",
        asOf: "2026-07-29T00:00:00Z",
      }));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        apiVersion: "v1",
        portfolio: { positions: Array.from({ length: 21 }, (_, index) => ({ symbol: `P${index}` })) },
        quoteFreshness: { status: freshness, code: freshness === "fresh" ? null : "quote_refresh_partial", items },
      }));
      return;
    }
    if (request.method === "GET" && request.url === "/api/agent/v1/disciplines?status=active&instrumentType=option") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ items: [{ id: "discipline-1", status: "active", category: "options" }], total: 1 }));
      return;
    }
    if (request.method === "POST" && request.url === "/api/agent/v1/disciplines") {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const payload = JSON.parse(Buffer.concat(chunks).toString());
        response.writeHead(201, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "discipline-2", status: "draft", request: payload }));
      });
      return;
    }
    if (request.method === "POST" && request.url === "/api/agent/v1/executions/execution-1/corrections") {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const payload = JSON.parse(Buffer.concat(chunks).toString());
        response.writeHead(201, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "correction-1", executionId: "execution-1", request: payload }));
      });
      return;
    }
    if (request.method === "POST" && request.url === "/api/agent/v1/executions/execution-1/attributions") {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const payload = JSON.parse(Buffer.concat(chunks).toString());
        response.writeHead(201, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "attribution-1", executionId: "execution-1", request: payload }));
      });
      return;
    }
    if (request.method === "POST" && request.url === "/api/agent/v1/decisions/archive-drafts") {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const payload = JSON.parse(Buffer.concat(chunks).toString());
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ archivedDrafts: payload.drafts, request: payload }));
      });
      return;
    }
    if (request.method === "POST" && request.url === "/api/agent/v1/decisions/decision-1/executions") {
      response.writeHead(201, { "content-type": "application/json" });
      response.end(JSON.stringify({
        id: "execution-2",
        decisionId: "decision-1",
        executionProgress: {
          scope: "per_leg",
          comparable: false,
          grossEntryQuantity: null,
          grossExitQuantity: null,
          openQuantity: null,
          byLeg: [
            { decisionLegId: "old-leg", symbol: "OLD", grossEntryQuantity: 0, grossExitQuantity: 10, openQuantity: 0 },
            { decisionLegId: "new-leg", symbol: "NEW", grossEntryQuantity: 2, grossExitQuantity: 0, openQuantity: 2 },
          ],
        },
      }));
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ code: "not_found", error: "not found" }));
  });
  await new Promise((resolveReady) => service.listen(0, "127.0.0.1", resolveReady));
  t.after(() => service.close());

  const workspace = mkdtempSync(join(tmpdir(), "investrace-workspace-"));
  const arbitraryCwd = mkdtempSync(join(tmpdir(), "investrace-cwd-"));
  const installedServer = join(workspace, ".codex", "plugins", "investrace", "scripts", "investrace-mcp.mjs");
  const serviceUrl = `http://127.0.0.1:${service.address().port}`;
  const install = spawnSync(process.execPath, [
    join(pluginRoot, "scripts", "install-workspace.mjs"),
    "--workspace",
    workspace,
    "--service-url",
    serviceUrl,
  ], {
    encoding: "utf8",
  });
  assert.equal(install.status, 0, install.stderr);
  const installResult = JSON.parse(install.stdout);
  assert.equal(installResult.scope, "project-only");
  assert.equal(installResult.serverPath, installedServer);
  assert.equal(installResult.serviceUrl, serviceUrl);
  const config = readFileSync(join(workspace, ".codex", "config.toml"), "utf8");
  assert.match(config, /\[mcp_servers\.investrace\]/);
  assert.match(config, /\[mcp_servers\.investrace\.env\]/);
  assert.match(config, new RegExp(`INVESTRACE_URL = ${JSON.stringify(serviceUrl)}`));
  assert.equal(scanText(join(workspace, ".codex", "plugins", "investrace")).includes(sourceCheckout), false);

  const child = spawn(process.execPath, [installedServer], {
    cwd: arbitraryCwd,
    env: {
      ...process.env,
      INVESTRACE_URL: `http://127.0.0.1:${service.address().port}`,
      INVESTRACE_TOKEN: "test-token",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  const rpc = createRpc(child);
  const initialized = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1.0.0" },
  });
  assert.equal(initialized.serverInfo.name, "investrace");
  assert.equal(initialized.serverInfo.version, "0.5.0");
  const list = await rpc("tools/list", {});
  assert.equal(list.tools.length, 23);
  assert.ok(list.tools.some((tool) => tool.name === "investrace_context"));
  assert.ok(list.tools.some((tool) => tool.name === "investrace_execute"));
  assert.ok(list.tools.some((tool) => tool.name === "investrace_disciplines"));
  assert.ok(list.tools.some((tool) => tool.name === "investrace_assess_discipline"));
  assert.ok(list.tools.some((tool) => tool.name === "investrace_correct_execution"));
  assert.ok(list.tools.some((tool) => tool.name === "investrace_attribute_execution"));
  assert.ok(list.tools.some((tool) => tool.name === "investrace_archive_drafts"));

  const context = await rpc("tools/call", { name: "investrace_context", arguments: {} });
  assert.equal(context.isError, undefined);
  assert.equal(context.structuredContent.ok, true);
  assert.equal(context.structuredContent.data.quoteFreshness.status, "fresh");
  assert.equal(context.structuredContent.data.quoteFreshness.items.length, 19);

  freshness = "partial";
  const stale = await rpc("tools/call", { name: "investrace_context", arguments: {} });
  assert.equal(stale.isError, true);
  assert.equal(stale.structuredContent.error.code, "quote_freshness_required");

  const disciplines = await rpc("tools/call", {
    name: "investrace_disciplines",
    arguments: { status: "active", instrumentType: "option" },
  });
  assert.equal(disciplines.structuredContent.data.total, 1);
  assert.equal(disciplines.structuredContent.data.items[0].id, "discipline-1");

  const callsBeforeDisciplinePreflight = apiCalls;
  const rejectedDiscipline = await rpc("tools/call", {
    name: "investrace_save_discipline",
    arguments: {
      request: {
        idempotencyKey: "discipline-save-1",
        confirmation: { saveDiscipline: false },
        discipline: { name: "fixture" },
      },
    },
  });
  assert.equal(rejectedDiscipline.isError, true);
  assert.equal(rejectedDiscipline.structuredContent.error.code, "invalid_arguments");
  assert.equal(apiCalls, callsBeforeDisciplinePreflight);

  const savedDiscipline = await rpc("tools/call", {
    name: "investrace_save_discipline",
    arguments: {
      request: {
        idempotencyKey: "discipline-save-2",
        confirmation: { saveDiscipline: true },
        discipline: { name: "fixture" },
      },
    },
  });
  assert.equal(savedDiscipline.structuredContent.data.id, "discipline-2");
  assert.equal(freshness, "partial", "discipline metadata save must not require unrelated quote freshness");

  const correctionCallsBefore = apiCalls;
  const rejectedCorrection = await rpc("tools/call", {
    name: "investrace_correct_execution",
    arguments: { executionId: "execution-1", request: { idempotencyKey: "correction-key-1", confirmation: { executionCorrection: false }, correctedExecution: {} } },
  });
  assert.equal(rejectedCorrection.isError, true);
  assert.equal(apiCalls, correctionCallsBefore);
  const corrected = await rpc("tools/call", {
    name: "investrace_correct_execution",
    arguments: { executionId: "execution-1", request: { idempotencyKey: "correction-key-2", confirmation: { executionCorrection: true }, reason: "fixture", correctedExecution: { accountKey: "broker", side: "buy", executedAt: "2026-07-31T09:30:30+08:00", price: 0.0675, quantity: 1, instrumentType: "option", contractMultiplier: 10000, fees: 6 } } },
  });
  assert.equal(corrected.structuredContent.data.id, "correction-1");

  const archiveCallsBefore = apiCalls;
  const rejectedArchive = await rpc("tools/call", { name: "investrace_archive_drafts", arguments: { request: { idempotencyKey: "archive-key-1", confirmation: { archiveDrafts: false }, drafts: [] } } });
  assert.equal(rejectedArchive.isError, true);assert.equal(apiCalls, archiveCallsBefore);
  const archived = await rpc("tools/call", { name: "investrace_archive_drafts", arguments: { request: { idempotencyKey: "archive-key-2", confirmation: { archiveDrafts: true }, drafts: [{ id: "draft-1", reason: "fixture" }] } } });
  assert.equal(archived.structuredContent.data.archivedDrafts[0].id, "draft-1");

  const attributionCallsBefore = apiCalls;
  const rejectedAttribution = await rpc("tools/call", {
    name: "investrace_attribute_execution",
    arguments: { executionId: "execution-1", request: { idempotencyKey: "attribution-key-1", confirmation: { executionAttribution: false }, attribution: {} } },
  });
  assert.equal(rejectedAttribution.isError, true);
  assert.equal(apiCalls, attributionCallsBefore);
  const attributed = await rpc("tools/call", {
    name: "investrace_attribute_execution",
    arguments: { executionId: "execution-1", request: { idempotencyKey: "attribution-key-2", confirmation: { executionAttribution: true }, attribution: { effectiveDecisionId: "decision-1", lifecycleRole: "exit", positionEffect: "close", reason: "fixture" } } },
  });
  assert.equal(attributed.structuredContent.data.id, "attribution-1");

  for (const [name, request] of [
    ["investrace_transition_discipline", {
      idempotencyKey: "discipline-transition-1",
      action: "activate",
      confirmation: { activate: false },
      reason: "fixture",
    }],
    ["investrace_link_discipline_evidence", {
      idempotencyKey: "discipline-evidence-1",
      confirmation: { linkEvidence: false },
      evidence: { evidenceType: "case", evidenceId: "fixture" },
    }],
    ["investrace_assess_discipline", {
      idempotencyKey: "discipline-assessment-1",
      confirmation: { assessment: false },
      assessment: { outcome: "compliant" },
    }],
  ]) {
    const callsBefore = apiCalls;
    const rejected = await rpc("tools/call", {
      name,
      arguments: { disciplineId: "discipline-1", request },
    });
    assert.equal(rejected.isError, true);
    assert.equal(rejected.structuredContent.error.code, "invalid_arguments");
    assert.equal(apiCalls, callsBefore);
  }

  const callsBeforePreflight = apiCalls;
  const rejectedWrite = await rpc("tools/call", {
    name: "investrace_execute",
    arguments: {
      decisionId: "decision-1",
      request: { idempotencyKey: "abcdefgh", confirmation: { execution: false }, execution: {} },
    },
  });
  assert.equal(rejectedWrite.isError, true);
  assert.equal(rejectedWrite.structuredContent.error.code, "invalid_arguments");
  assert.equal(apiCalls, callsBeforePreflight);
  const executed = await rpc("tools/call", {
    name: "investrace_execute",
    arguments: {
      decisionId: "decision-1",
      request: { idempotencyKey: "execute-multi-leg", confirmation: { execution: true }, execution: { decisionLegId: "new-leg" } },
    },
  });
  assert.equal(executed.structuredContent.data.executionProgress.scope, "per_leg");
  assert.equal(executed.structuredContent.data.executionProgress.openQuantity, null);
  assert.deepEqual(executed.structuredContent.data.executionProgress.byLeg.map((item) => [item.symbol, item.openQuantity]), [["OLD", 0], ["NEW", 2]]);

  child.kill();
  await new Promise((resolveExit) => child.once("exit", resolveExit));
  const uninstall = spawnSync(process.execPath, [
    join(workspace, ".codex", "plugins", "investrace", "scripts", "install-workspace.mjs"),
    "--workspace",
    workspace,
    "--uninstall",
  ], { encoding: "utf8" });
  assert.equal(uninstall.status, 0, uninstall.stderr);
  assert.equal(existsSync(join(workspace, ".codex", "plugins", "investrace")), false);
  assert.equal(existsSync(join(workspace, ".agents", "skills", "investrace")), false);
  assert.doesNotMatch(readFileSync(join(workspace, ".codex", "config.toml"), "utf8"), /mcp_servers\.investrace/);
});

test("workspace installer preserves an unmanaged same-name MCP configuration", () => {
  const workspace = mkdtempSync(join(tmpdir(), "investrace-unmanaged-"));
  const configPath = join(workspace, ".codex", "config.toml");
  const original = [
    "[mcp_servers.investrace]",
    'command = "custom-investrace"',
    "",
  ].join("\n");
  mkdirSync(join(workspace, ".codex"), { recursive: true });
  writeFileSync(configPath, original, "utf8");

  const install = spawnSync(process.execPath, [
    join(pluginRoot, "scripts", "install-workspace.mjs"),
    "--workspace",
    workspace,
  ], { encoding: "utf8" });

  assert.notEqual(install.status, 0);
  assert.match(install.stderr, /already contains an unmanaged \[mcp_servers\.investrace\] section/);
  assert.equal(readFileSync(configPath, "utf8"), original);
});

function createRpc(child) {
  let nextId = 1;
  const pending = new Map();
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  output.on("line", (line) => {
    const message = JSON.parse(line);
    const resolver = pending.get(message.id);
    if (!resolver) return;
    pending.delete(message.id);
    if (message.error) resolver.reject(new Error(message.error.message));
    else resolver.resolve(message.result);
  });
  return (method, params) => new Promise((resolveResult, reject) => {
    const id = nextId++;
    pending.set(id, { resolve: resolveResult, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

function scanText(root) {
  const chunks = [];
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    if (statSync(path).isDirectory()) chunks.push(scanText(path));
    else chunks.push(readFileSync(path, "utf8"));
  }
  return chunks.join("\n");
}
