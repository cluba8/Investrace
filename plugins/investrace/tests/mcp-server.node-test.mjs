// Kept outside Vitest's *.test.* discovery; run with `node --test`.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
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
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ code: "not_found", error: "not found" }));
  });
  await new Promise((resolveReady) => service.listen(0, "127.0.0.1", resolveReady));
  t.after(() => service.close());

  const workspace = mkdtempSync(join(tmpdir(), "investrace-workspace-"));
  const arbitraryCwd = mkdtempSync(join(tmpdir(), "investrace-cwd-"));
  const installedServer = join(workspace, ".codex", "plugins", "investrace", "scripts", "investrace-mcp.mjs");
  const install = spawnSync(process.execPath, [join(pluginRoot, "scripts", "install-workspace.mjs"), "--workspace", workspace], {
    encoding: "utf8",
  });
  assert.equal(install.status, 0, install.stderr);
  const installResult = JSON.parse(install.stdout);
  assert.equal(installResult.scope, "project-only");
  assert.equal(installResult.serverPath, installedServer);
  assert.match(readFileSync(join(workspace, ".codex", "config.toml"), "utf8"), /\[mcp_servers\.investrace\]/);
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
  const list = await rpc("tools/list", {});
  assert.equal(list.tools.length, 14);
  assert.ok(list.tools.some((tool) => tool.name === "investrace_context"));
  assert.ok(list.tools.some((tool) => tool.name === "investrace_execute"));

  const context = await rpc("tools/call", { name: "investrace_context", arguments: {} });
  assert.equal(context.isError, undefined);
  assert.equal(context.structuredContent.ok, true);
  assert.equal(context.structuredContent.data.quoteFreshness.status, "fresh");
  assert.equal(context.structuredContent.data.quoteFreshness.items.length, 19);

  freshness = "partial";
  const stale = await rpc("tools/call", { name: "investrace_context", arguments: {} });
  assert.equal(stale.isError, true);
  assert.equal(stale.structuredContent.error.code, "quote_freshness_required");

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
