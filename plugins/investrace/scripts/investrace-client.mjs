#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { invoke, routes } from "./investrace-api.mjs";

const [command, ...argv] = process.argv.slice(2);
const operation = command?.replaceAll("-", "_");
if (!operation || !routes[operation]) {
  process.stderr.write(`Usage: investrace-client.mjs <${Object.keys(routes).join("|")}> [--decision-id ID] [--case-id ID] [--asset-id ID] [--file FILE]\n`);
  process.exit(1);
}
const args = {};
for (const [flag, field] of [["--decision-id", "decisionId"], ["--case-id", "caseId"], ["--asset-id", "assetId"]]) {
  const index = argv.indexOf(flag);
  if (index >= 0) args[field] = argv[index + 1];
}
if (!["context", "assets_context"].includes(operation)) {
  const fileIndex = argv.indexOf("--file");
  const raw = fileIndex >= 0 ? readFileSync(argv[fileIndex + 1], "utf8") : readFileSync(0, "utf8");
  if (!raw.trim()) throw new Error(`${command} requires a JSON request body`);
  const parsed = JSON.parse(raw);
  args.request = operation === "validate" && !parsed.decision ? { decision: parsed } : parsed;
}
const response = await invoke(operation, args);
process.stdout.write(`${JSON.stringify(response.data, null, 2)}\n`);
if (!response.ok) process.exitCode = 1;
if (response.ok && operation === "context" && !["fresh", "not_applicable"].includes(response.data?.quoteFreshness?.status)) {
  process.exitCode = 2;
}
