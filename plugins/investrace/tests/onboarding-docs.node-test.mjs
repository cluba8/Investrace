import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const repoRoot = resolve(new URL("../../..", import.meta.url).pathname);
const read = (path) => readFileSync(resolve(repoRoot, path), "utf8");

test("new-user guide matches service scripts, ports, health route, and installer behavior", () => {
  const packageJson = JSON.parse(read("package.json"));
  const guide = read("plugins/investrace/GETTING_STARTED.md");
  const rootReadme = read("README.md");
  const pluginReadme = read("plugins/investrace/README.md");
  const installScript = read("scripts/install.sh");
  const installer = read("plugins/investrace/scripts/install-workspace.mjs");
  const server = read("server/index.ts");

  assert.match(packageJson.scripts.dev, /4175/);
  assert.match(packageJson.scripts.dev, /8799/);
  assert.match(packageJson.scripts.dev, /data-development/);
  assert.match(packageJson.scripts.start, /4174/);
  assert.match(server, /process\.env\.PORT \|\| 8798/);
  assert.match(server, /app\.get\(["']\/api\/health["']/);

  for (const required of [
    "Node.js 22",
    "npm ci",
    "npm run dev",
    "npm start",
    "http://127.0.0.1:4175",
    "http://127.0.0.1:8799/api/health",
    "http://127.0.0.1:4174",
    "http://127.0.0.1:8798/api/health",
    "--workspace",
    "--service-url http://127.0.0.1:8799",
    "INVESTRACE_URL",
    "project-only",
    "investrace_context",
    "quoteFreshness",
    "新开",
    "授权",
    "未托管",
    "--uninstall",
  ]) {
    assert.ok(guide.includes(required), `guide is missing ${required}`);
  }

  assert.match(rootReadme, /\[新用户端到端安装指南\]\(plugins\/investrace\/GETTING_STARTED\.md\)/);
  assert.match(pluginReadme, /\[GETTING_STARTED\.md\]\(GETTING_STARTED\.md\)/);
  assert.match(installScript, /http:\/\/127\.0\.0\.1:4175/);
  assert.match(installScript, /http:\/\/127\.0\.0\.1:8799\/api\/health/);
  assert.doesNotMatch(installScript, /然后访问 http:\/\/127\.0\.0\.1:4174/);
  assert.match(installer, /"http:\/\/127\.0\.0\.1:8798"/);
  assert.match(installer, /\[mcp_servers\.investrace\.env\]/);
  assert.match(installer, /INVESTRACE_URL/);
  assert.match(installer, /already contains an unmanaged/);
});
