import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir, platform } from "node:os";

const configured = (name, legacy) => process.env[name] || process.env[legacy];
export const baseUrl = String(configured("INVESTRACE_URL", "INVESTMENT_JOURNAL_URL") || "http://127.0.0.1:8798").replace(/\/$/, "");
const clientId = String(configured("INVESTRACE_CLIENT_ID", "INVESTMENT_JOURNAL_CLIENT_ID") || "codex-investrace");
const clientLabel = String(configured("INVESTRACE_CLIENT_LABEL", "INVESTMENT_JOURNAL_CLIENT_LABEL") || "Codex · Investrace MCP");
const serviceSuffix = createHash("sha256").update(baseUrl).digest("hex").slice(0, 12);
const keychainService = `investrace-${serviceSuffix}`;
const legacyKeychainService = `investment-journal-${serviceSuffix}`;
const legacyClientId = "codex-investment-journal";
const legacyCredentialsFile = join(homedir(), ".config", "investment-journal", "credentials.json");
const defaultCredentialsFile = existsSync(legacyCredentialsFile)
  ? legacyCredentialsFile
  : join(homedir(), ".config", "investrace", "credentials.json");
const credentialsFile = String(configured("INVESTRACE_CREDENTIALS_FILE", "INVESTMENT_JOURNAL_CREDENTIALS_FILE") || defaultCredentialsFile);
const useKeychain = platform() === "darwin"
  && configured("INVESTRACE_CREDENTIALS_BACKEND", "INVESTMENT_JOURNAL_CREDENTIALS_BACKEND") !== "file";

export const routes = {
  context: { method: "GET", path: "/api/agent/v1/context" },
  assets_context: { method: "GET", path: "/api/agent/v1/assets/context" },
  disciplines: {
    method: "GET",
    path: (args) => {
      const query = new URLSearchParams();
      for (const key of ["status", "category", "scenario", "instrumentType", "symbol"]) {
        if (args[key]) query.set(key, String(args[key]));
      }
      return `/api/agent/v1/disciplines${query.size ? `?${query}` : ""}`;
    },
  },
  validate_discipline: { method: "POST", path: "/api/agent/v1/disciplines/validate" },
  save_discipline: {
    method: (args) => args.disciplineId ? "PUT" : "POST",
    path: (args) => args.disciplineId
      ? `/api/agent/v1/disciplines/${encodeURIComponent(args.disciplineId)}`
      : "/api/agent/v1/disciplines",
  },
  transition_discipline: { method: "POST", path: ({ disciplineId }) => `/api/agent/v1/disciplines/${encodeURIComponent(disciplineId)}/transition` },
  link_discipline_evidence: { method: "POST", path: ({ disciplineId }) => `/api/agent/v1/disciplines/${encodeURIComponent(disciplineId)}/evidence` },
  assess_discipline: { method: "POST", path: ({ disciplineId }) => `/api/agent/v1/disciplines/${encodeURIComponent(disciplineId)}/assessments` },
  asset_value: { method: "POST", path: ({ assetId }) => `/api/agent/v1/manual-assets/${encodeURIComponent(assetId)}/valuations` },
  validate: { method: "POST", path: "/api/agent/v1/decisions/validate" },
  commit: { method: "POST", path: "/api/agent/v1/decisions" },
  remind: { method: "POST", path: "/api/agent/v1/notifications" },
  execute: { method: "POST", path: ({ decisionId }) => `/api/agent/v1/decisions/${encodeURIComponent(decisionId)}/executions` },
  correct_execution: { method: "POST", path: ({ executionId }) => `/api/agent/v1/executions/${encodeURIComponent(executionId)}/corrections` },
  attribute_execution: { method: "POST", path: ({ executionId }) => `/api/agent/v1/executions/${encodeURIComponent(executionId)}/attributions` },
  execute_post_trade: { method: "POST", path: "/api/agent/v1/executions" },
  deposit: { method: "POST", path: "/api/agent/v1/cash-ledger/deposits" },
  archive_drafts: { method: "POST", path: "/api/agent/v1/decisions/archive-drafts" },
  fail_decision: { method: "POST", path: ({ decisionId }) => `/api/agent/v1/decisions/${encodeURIComponent(decisionId)}/fail` },
  review_case: { method: "POST", path: ({ caseId }) => `/api/agent/v1/investment-cases/${encodeURIComponent(caseId)}/reviews` },
  close_case: { method: "POST", path: ({ caseId }) => `/api/agent/v1/investment-cases/${encodeURIComponent(caseId)}/close` },
  merge_cases: { method: "POST", path: ({ caseId }) => `/api/agent/v1/investment-cases/${encodeURIComponent(caseId)}/merge` },
  rename_case: { method: "PUT", path: ({ caseId }) => `/api/agent/v1/investment-cases/${encodeURIComponent(caseId)}` },
};

export async function invoke(operation, args = {}) {
  const route = routes[operation];
  if (!route) throw new Error(`Unknown Investrace operation: ${operation}`);
  const path = typeof route.path === "function" ? route.path(args) : route.path;
  const method = typeof route.method === "function" ? route.method(args) : route.method;
  const payload = args.request;
  let token = loadCredential();
  if (!token) token = await pairInteractively();
  let result = await callApi(method, path, payload, token);
  if ((result.httpStatus === 401 && result.data?.code === "agent_pairing_required")
    || (result.httpStatus === 403 && result.data?.code === "agent_scope_required")) {
    deleteCredential();
    token = await pairInteractively();
    result = await callApi(method, path, payload, token);
  }
  return result;
}

async function callApi(method, path, body, accessToken) {
  const hasBody = method !== "GET";
  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${accessToken}`,
        "x-agent-client-id": clientId,
        ...(hasBody ? { "content-type": "application/json" } : {}),
      },
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    return {
      ok: false,
      httpStatus: 0,
      data: {
        code: "investrace_unreachable",
        error: error instanceof Error ? error.message : String(error),
        serviceUrl: baseUrl,
      },
    };
  }
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { code: "investrace_invalid_response", error: text || `HTTP ${response.status}` };
  }
  return { ok: response.ok, httpStatus: response.status, data };
}

async function pairInteractively() {
  let started;
  try {
    started = await fetch(`${baseUrl}/api/agent/v1/pairing/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId, label: clientLabel }),
    });
  } catch (error) {
    throw new Error(`Cannot connect to Investrace at ${baseUrl}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const pairing = await started.json().catch(() => ({}));
  if (!started.ok) throw new Error(pairing.error || "Unable to start Investrace Agent pairing");
  process.stderr.write(`Investrace authorization required. Opening ${pairing.verificationUri}\n`);
  openBrowser(pairing.verificationUri);
  const deadline = new Date(pairing.expiresAt).getTime();
  while (Date.now() < deadline) {
    await sleep(Math.max(1, Number(pairing.pollIntervalSeconds || 2)) * 1000);
    const response = await fetch(`${baseUrl}/api/agent/v1/pairing/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceCode: pairing.deviceCode }),
    });
    const result = await response.json().catch(() => ({}));
    if (response.status === 202) continue;
    if (!response.ok) throw new Error(result.error || "Investrace Agent pairing failed");
    if (!result.accessToken) throw new Error("Investrace Agent pairing returned no credential");
    storeCredential(result.accessToken);
    process.stderr.write("Investrace Agent access authorized; resuming the tool call.\n");
    return result.accessToken;
  }
  throw new Error("Investrace Agent pairing timed out");
}

function loadCredential() {
  const configuredToken = configured("INVESTRACE_TOKEN", "INVESTMENT_JOURNAL_TOKEN");
  if (configuredToken) return String(configuredToken);
  if (useKeychain) {
    const result = spawnSync("security", ["find-generic-password", "-s", keychainService, "-a", clientId, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (result.status === 0 && result.stdout.trim()) return result.stdout.trim();
    const legacy = spawnSync("security", ["find-generic-password", "-s", legacyKeychainService, "-a", legacyClientId, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (legacy.status === 0 && legacy.stdout.trim()) return legacy.stdout.trim();
  }
  try {
    const stored = JSON.parse(readFileSync(credentialsFile, "utf8"));
    return stored[credentialKey()] || stored[`${baseUrl}|${legacyClientId}`] || "";
  } catch {
    return "";
  }
}

function storeCredential(value) {
  if (useKeychain) {
    const result = spawnSync("security", ["add-generic-password", "-U", "-s", keychainService, "-a", clientId, "-w", value], {
      stdio: "ignore",
    });
    if (result.status === 0) return;
  }
  let stored = {};
  try {
    stored = JSON.parse(readFileSync(credentialsFile, "utf8"));
  } catch {}
  stored[credentialKey()] = value;
  mkdirSync(dirname(credentialsFile), { recursive: true, mode: 0o700 });
  writeFileSync(credentialsFile, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
  chmodSync(credentialsFile, 0o600);
}

function deleteCredential() {
  if (useKeychain) {
    spawnSync("security", ["delete-generic-password", "-s", keychainService, "-a", clientId], { stdio: "ignore" });
    spawnSync("security", ["delete-generic-password", "-s", legacyKeychainService, "-a", legacyClientId], { stdio: "ignore" });
  }
  try {
    const stored = JSON.parse(readFileSync(credentialsFile, "utf8"));
    delete stored[credentialKey()];
    writeFileSync(credentialsFile, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
    chmodSync(credentialsFile, 0o600);
  } catch {}
}

function credentialKey() {
  return `${baseUrl}|${clientId}`;
}

function openBrowser(url) {
  const custom = configured("INVESTRACE_BROWSER_COMMAND", "INVESTMENT_JOURNAL_BROWSER_COMMAND");
  const invocation = custom
    ? [custom, [url]]
    : platform() === "darwin"
      ? ["open", [url]]
      : platform() === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  const result = spawnSync(invocation[0], invocation[1], { stdio: "ignore" });
  if (result.status !== 0) process.stderr.write(`Open this URL to authorize Investrace: ${url}\n`);
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
