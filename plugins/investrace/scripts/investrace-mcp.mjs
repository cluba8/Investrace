#!/usr/bin/env node

import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { invoke } from "./investrace-api.mjs";

const schemaUrl = new URL("../tool-schemas.json", import.meta.url);
const tools = JSON.parse(readFileSync(schemaUrl, "utf8")).tools;
const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));
const protocolVersion = "2025-06-18";

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", async (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    writeError(null, -32700, "Parse error");
    return;
  }
  if (message.method?.startsWith("notifications/")) return;
  try {
    switch (message.method) {
      case "initialize":
        writeResult(message.id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "investrace", version: "0.5.0" },
          instructions: "Read context before portfolio advice and price-dependent decisions. Unrelated quote failures do not block separately confirmed non-price metadata or exact historical records. Multi-Leg execution progress is authoritative per Leg and never nets different instruments. Plan source references are server-validated. Tool invocation never substitutes for operation-specific user confirmation.",
        });
        break;
      case "ping":
        writeResult(message.id, {});
        break;
      case "tools/list":
        writeResult(message.id, { tools });
        break;
      case "tools/call":
        writeResult(message.id, await callTool(message.params?.name, message.params?.arguments || {}));
        break;
      default:
        writeError(message.id, -32601, `Method not found: ${message.method}`);
    }
  } catch (error) {
    writeResult(message.id, errorResult("mcp_tool_error", error instanceof Error ? error.message : String(error)));
  }
});

async function callTool(name, args) {
  if (!toolsByName.has(name)) return errorResult("unknown_tool", `Unknown tool: ${name}`);
  const validationError = validateArguments(name, args);
  if (validationError) return errorResult("invalid_arguments", validationError);
  const operation = name.replace(/^investrace_/, "");
  const requestArgs = {
    ...args,
    ...(args.request ? { request: args.request } : {}),
    ...(name === "investrace_validate" ? { request: { decision: args.decision } } : {}),
    ...(name === "investrace_validate_discipline" ? { request: args.discipline } : {}),
  };
  const response = await invoke(operation, requestArgs);
  if (!response.ok) {
    return {
      isError: true,
      structuredContent: {
        ok: false,
        httpStatus: response.httpStatus,
        data: response.data,
        error: {
          code: response.data?.code || "investrace_api_error",
          message: response.data?.error || `Investrace returned HTTP ${response.httpStatus}`,
        },
      },
      content: [{ type: "text", text: JSON.stringify(response.data) }],
    };
  }
  if (name === "investrace_context" && !["fresh", "not_applicable"].includes(response.data?.quoteFreshness?.status)) {
    const result = {
      ok: false,
      httpStatus: response.httpStatus,
      data: response.data,
      error: {
        code: "quote_freshness_required",
        message: "Saved position prices are stale or unavailable and must not be presented as current.",
        quoteFreshness: response.data?.quoteFreshness || null,
      },
    };
    return { isError: true, structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
  }
  const result = { ok: true, httpStatus: response.httpStatus, data: response.data };
  return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(response.data) }] };
}

function validateArguments(name, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "Arguments must be an object";
  const requiredIds = {
    investrace_asset_value: "assetId",
    investrace_execute: "decisionId",
    investrace_correct_execution: "executionId",
    investrace_attribute_execution: "executionId",
    investrace_fail_decision: "decisionId",
    investrace_review_case: "caseId",
    investrace_close_case: "caseId",
    investrace_merge_cases: "caseId",
    investrace_rename_case: "caseId",
    investrace_transition_discipline: "disciplineId",
    investrace_link_discipline_evidence: "disciplineId",
    investrace_assess_discipline: "disciplineId",
  };
  const id = requiredIds[name];
  if (id && (typeof args[id] !== "string" || !args[id].trim())) return `${id} is required`;
  if (name === "investrace_validate") {
    return args.decision && typeof args.decision === "object" && !Array.isArray(args.decision)
      ? null
      : "decision must be an object";
  }
  if (name === "investrace_validate_discipline") {
    return args.discipline && typeof args.discipline === "object" && !Array.isArray(args.discipline)
      ? null
      : "discipline must be an object";
  }
  if (["investrace_context", "investrace_assets_context", "investrace_disciplines"].includes(name)) return null;
  const request = args.request;
  if (!request || typeof request !== "object" || Array.isArray(request)) return "request must be an object";
  const controlled = {
    investrace_asset_value: "record",
    investrace_remind: "notification",
    investrace_execute: "execution",
    investrace_execute_post_trade: "execution",
    investrace_correct_execution: "executionCorrection",
    investrace_attribute_execution: "executionAttribution",
    investrace_deposit: "cashDeposit",
    investrace_archive_drafts: "archiveDrafts",
    investrace_fail_decision: "failure",
    investrace_review_case: "review",
    investrace_close_case: "closeCase",
    investrace_merge_cases: "mergeCases",
    investrace_rename_case: "renameCase",
    investrace_save_discipline: "saveDiscipline",
    investrace_link_discipline_evidence: "linkEvidence",
    investrace_assess_discipline: "assessment",
  };
  if (name !== "investrace_commit" && typeof request.idempotencyKey !== "string") {
    return "request.idempotencyKey is required";
  }
  if (typeof request.idempotencyKey === "string" && request.idempotencyKey.length < 8) {
    return "request.idempotencyKey must contain at least 8 characters";
  }
  const confirmation = controlled[name];
  if (confirmation && request.confirmation?.[confirmation] !== true) {
    return `request.confirmation.${confirmation} must be true after the user confirms this exact operation`;
  }
  if (name === "investrace_transition_discipline") {
    const field = request.action === "activate"
      ? "activate"
      : request.action === "deprecate"
        ? "deprecate"
        : request.action === "supersede"
          ? "supersede"
          : null;
    if (!field) return "request.action must be activate, deprecate, or supersede";
    if (request.confirmation?.[field] !== true) {
      return `request.confirmation.${field} must be true after the user confirms this exact status change`;
    }
  }
  if (name === "investrace_commit") {
    if (typeof request.idempotencyKey !== "string" || request.idempotencyKey.length < 8) {
      return "request.idempotencyKey must contain at least 8 characters";
    }
    if (!request.confirmation || typeof request.confirmation !== "object") {
      return "request.confirmation is required";
    }
    if (request.mode === "finalized" && request.confirmation.finalize !== true) {
      return "request.confirmation.finalize must be true after explicit finalization confirmation";
    }
  }
  return null;
}

function errorResult(code, message) {
  const result = { ok: false, httpStatus: 0, data: {}, error: { code, message } };
  return { isError: true, structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
}

function writeResult(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function writeError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}
