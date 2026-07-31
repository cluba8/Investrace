#!/usr/bin/env node

import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const START = "# >>> investrace-mcp workspace installation >>>";
const END = "# <<< investrace-mcp workspace installation <<<";
const args = process.argv.slice(2);
const workspaceIndex = args.indexOf("--workspace");
const workspace = resolve(workspaceIndex >= 0 ? args[workspaceIndex + 1] || "" : "");
const serviceUrlIndex = args.indexOf("--service-url");
const serviceUrl = normalizedServiceUrl(serviceUrlIndex >= 0 ? args[serviceUrlIndex + 1] : "http://127.0.0.1:8798");
const uninstall = args.includes("--uninstall");
if (workspaceIndex < 0 || !workspace || !existsSync(workspace)) {
  throw new Error("Usage: install-workspace.mjs --workspace /absolute/trusted/workspace [--service-url http://127.0.0.1:8798] [--uninstall]");
}

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const installParent = join(workspace, ".codex", "plugins");
const installRoot = join(installParent, "investrace");
const stagedRoot = join(installParent, ".investrace.installing");
const skillRoot = join(workspace, ".agents", "skills", "investrace");
const configPath = join(workspace, ".codex", "config.toml");

if (uninstall) {
  updateConfig(configPath, "");
  rmSync(installRoot, { recursive: true, force: true });
  rmSync(skillRoot, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify({ action: "uninstalled", workspace, installRoot, skillRoot, configPath }, null, 2)}\n`);
  process.exit(0);
}

mkdirSync(installParent, { recursive: true });
rmSync(stagedRoot, { recursive: true, force: true });
cpSync(pluginRoot, stagedRoot, {
  recursive: true,
  filter: (source) => !source.split("/").includes("tests"),
});
rmSync(installRoot, { recursive: true, force: true });
renameSync(stagedRoot, installRoot);

mkdirSync(dirname(skillRoot), { recursive: true });
rmSync(skillRoot, { recursive: true, force: true });
cpSync(join(installRoot, "skills", "investrace"), skillRoot, { recursive: true });

const serverPath = join(installRoot, "scripts", "investrace-mcp.mjs");
const block = [
  START,
  "[mcp_servers.investrace]",
  `command = ${JSON.stringify(process.execPath)}`,
  `args = [${JSON.stringify(serverPath)}]`,
  "enabled = true",
  "required = true",
  "tool_timeout_sec = 300",
  "default_tools_approval_mode = \"prompt\"",
  "",
  "[mcp_servers.investrace.tools.investrace_context]",
  "approval_mode = \"approve\"",
  "",
  "[mcp_servers.investrace.tools.investrace_assets_context]",
  "approval_mode = \"approve\"",
  "",
  "[mcp_servers.investrace.tools.investrace_validate]",
  "approval_mode = \"approve\"",
  "",
  "[mcp_servers.investrace.tools.investrace_disciplines]",
  "approval_mode = \"approve\"",
  "",
  "[mcp_servers.investrace.tools.investrace_validate_discipline]",
  "approval_mode = \"approve\"",
  "",
  "[mcp_servers.investrace.env]",
  `INVESTRACE_URL = ${JSON.stringify(serviceUrl)}`,
  END,
].join("\n");
updateConfig(configPath, block);

process.stdout.write(`${JSON.stringify({
  action: "installed",
  version: readFileSync(join(installRoot, "VERSION"), "utf8").trim(),
  workspace,
  installRoot,
  skillRoot,
  configPath,
  serverPath,
  serviceUrl,
  scope: "project-only",
}, null, 2)}\n`);

function normalizedServiceUrl(value) {
  if (!value) throw new Error("--service-url requires an http:// or https:// URL");
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid --service-url: ${value}`);
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("--service-url requires an http:// or https:// URL");
  }
  return parsed.toString().replace(/\/$/, "");
}

function updateConfig(path, replacement) {
  mkdirSync(dirname(path), { recursive: true });
  const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (!existing.includes(START) && /^\s*\[mcp_servers\.investrace\]\s*$/m.test(existing)) {
    throw new Error(`${path} already contains an unmanaged [mcp_servers.investrace] section`);
  }
  const escapedStart = START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedEnd = END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const marker = new RegExp(`${escapedStart}[\\s\\S]*?${escapedEnd}\\n?`, "m");
  const withoutOld = existing.replace(marker, "").trimEnd();
  const next = [withoutOld, replacement].filter(Boolean).join(withoutOld ? "\n\n" : "");
  writeFileSync(path, next ? `${next}\n` : "", "utf8");
}
