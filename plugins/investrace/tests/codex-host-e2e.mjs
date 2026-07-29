#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolve } from "node:path";

const workspace = resolve(process.argv[2] || "");
if (!process.argv[2]) throw new Error("Usage: codex-host-e2e.mjs /absolute/workspace");

const child = spawn("codex", ["app-server", "--stdio"], {
  cwd: workspace,
  stdio: ["pipe", "pipe", "inherit"],
});
const rpc = createRpc(child);

try {
  await rpc("initialize", {
    clientInfo: { name: "investrace-local-e2e", version: "1.0.0" },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} })}\n`);
  const started = await rpc("thread/start", { cwd: workspace, ephemeral: true });
  const threadId = started.thread?.id || started.threadId;
  if (!threadId) throw new Error(`thread/start returned no thread id: ${JSON.stringify(started)}`);
  const inventory = await rpc("mcpServerStatus/list", { threadId, detail: "full" });
  const servers = inventory.data || inventory.servers || [];
  const investrace = servers.find((server) => server.name === "investrace" || server.id === "investrace");
  if (!investrace) throw new Error(`Investrace not found in Codex MCP inventory: ${JSON.stringify(inventory)}`);
  const result = await rpc("mcpServer/tool/call", {
    threadId,
    server: "investrace",
    tool: "investrace_context",
    arguments: {},
  });
  const structured = result.structuredContent || result.structured_content || result.result?.structuredContent;
  const data = structured?.data;
  process.stdout.write(`${JSON.stringify({
    threadId,
    server: investrace.name || investrace.id,
    startupStatus: investrace.status || investrace.startupStatus || null,
    toolCount: investrace.tools?.length || null,
    contextOk: structured?.ok,
    quoteFreshnessStatus: data?.quoteFreshness?.status,
    quoteItemCount: data?.quoteFreshness?.items?.length,
    positionCount: data?.portfolio?.positions?.length,
    refreshedAt: data?.quoteFreshness?.refreshedAt,
  }, null, 2)}\n`);
} finally {
  child.kill();
}

function createRpc(processHandle) {
  let nextId = 1;
  const pending = new Map();
  const output = createInterface({ input: processHandle.stdout, crlfDelay: Infinity });
  output.on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id === undefined) return;
    const resolver = pending.get(String(message.id));
    if (!resolver) return;
    pending.delete(String(message.id));
    if (message.error) resolver.reject(new Error(`${message.error.code}: ${message.error.message}`));
    else resolver.resolve(message.result);
  });
  return (method, params) => new Promise((resolveResult, reject) => {
    const id = String(nextId++);
    pending.set(id, { resolve: resolveResult, reject });
    processHandle.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}
