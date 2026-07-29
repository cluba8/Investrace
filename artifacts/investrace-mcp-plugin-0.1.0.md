# Investrace MCP plugin 0.1.0 — local verification artifact

Date: 2026-07-29  
Collaboration task: `285934ab-4eec-4839-b1be-49324a6b5aec`  
Target Agent: `investor_agent` (`agent-114da044-3f44-44af-85ab-3d476c5848da`)

## Deliverables

- Plugin source: `plugins/investrace`
- Versioned package: `artifacts/investrace-mcp-plugin-0.1.0.tar.gz`
- SHA-256: `ce1b356dc94a3a34ace6a89a807c9627113e75d377b0b1ef8e7c7ed0d80e091c`
- Installed plugin: `/Volumes/T9/hermes-data/investor/.codex/plugins/investrace`
- Installed Skill: `/Volumes/T9/hermes-data/investor/.agents/skills/investrace`
- Project-only MCP config: `/Volumes/T9/hermes-data/investor/.codex/config.toml`

## Architecture and boundaries

The source repository is only the development location. The workspace installer copies a self-contained consumer bundle into the target workspace. The installed stdio MCP server resolves its modules and tool schema relative to `import.meta.url`; it never resolves the source checkout or caller cwd.

The running Investrace service remains a separate local process, defaulting to `http://127.0.0.1:8798`. `INVESTRACE_URL` can select another stable service endpoint. Agent credentials remain in the operating-system credential store, with the existing protected file fallback and legacy credential migration lookup. Users are never asked to copy a Token.

Codex loads the MCP server from the trusted investor workspace project config. The host auto-approves only the read-only `context`, `assets_context`, and `validate` tools. Every mutation defaults to a tool approval prompt. The MCP server independently preflights its exact confirmation flag and idempotency key, and the Agent API remains authoritative for authentication, scopes, full schemas, confirmations, readiness, case rules, and idempotency conflicts.

No user-level or runtime-global plugin was installed. A pre-existing global legacy Skill at `/Users/androidjk/.codex/skills/investrace` has a 2026-07-20 modification time and was not changed. No `investrace` entry exists in the shared Corptie runtime plugin cache or runtime `config.toml`.

## Native tools

Fourteen tools are exposed:

- Read/compute: `investrace_context`, `investrace_assets_context`, `investrace_validate`
- Decisions/reminders: `investrace_commit`, `investrace_remind`
- Execution/cash/assets: `investrace_execute`, `investrace_execute_post_trade`, `investrace_deposit`, `investrace_asset_value`
- Lifecycle: `investrace_fail_decision`, `investrace_review_case`, `investrace_close_case`, `investrace_merge_cases`, `investrace_rename_case`

`investrace_context` converts any successful API response whose `quoteFreshness.status` is not `fresh` or `not_applicable` into an MCP `isError` result with `error.code: quote_freshness_required` and the original machine-readable freshness details.

## Isolation and regression results

Commands:

```bash
node --test plugins/investrace/tests/mcp-server.node-test.mjs
python3 /Users/androidjk/.corptie/runtimes/codex/skills/.system/plugin-creator/scripts/validate_plugin.py plugins/investrace
python3 /Users/androidjk/.corptie/runtimes/codex/skills/.system/skill-creator/scripts/quick_validate.py plugins/investrace/skills/investrace
rg -n '/Volumes/T9/projects/llmay-suite/investrace|process\.cwd|chdir' plugins/investrace
node plugins/investrace/tests/codex-host-e2e.mjs /Volumes/T9/hermes-data/investor
npm test
```

Results:

- Node isolation regression: 1 passed, 0 failed.
- Plugin validation: passed.
- Skill validation: passed.
- Source-path/cwd scan: no matches.
- Repository test suite: 9 files passed, 102 tests passed.
- A temporary workspace install launched the installed MCP server from a separate temporary cwd.
- The same test copied no tests into the installed bundle, invoked fresh and stale context branches, rejected an unconfirmed write before any HTTP call, and verified scoped uninstall cleanup.
- The installed consumer bundle contains no source-checkout absolute path.

## Real installed MCP result

The local Codex app-server was initialized without starting a model turn. It created an ephemeral thread rooted at `/Volumes/T9/hermes-data/investor`, discovered the workspace-configured `investrace` MCP server, and called `mcpServer/tool/call` for `investrace_context`.

Result at `2026-07-29T02:29:54.001Z`:

```json
{
  "server": "investrace",
  "contextOk": true,
  "quoteFreshnessStatus": "fresh",
  "quoteItemCount": 19,
  "positionCount": 21
}
```

The acceptance baseline refers to 19 quoted holdings. The live service currently returns 19 quote-freshness items and 21 portfolio position rows; the 19-item freshness contract is fresh and did not regress. No holding details or credentials are included in this artifact.

## Documentation changes

- `plugins/investrace/README.md` separates development repository, running service, installed artifact, and Agent workspace.
- The installed Skill routes normal use to native MCP tools and keeps the deterministic client only as a diagnostic fallback.
- The investor workspace `AGENTS.md` no longer hardcodes the nonexistent `/Volumes/T9/hermes-data/investor/investrace` checkout or asks the Agent to `cd` into a repository.
- The repository README and compatibility installer now document and enforce workspace-local installation.

## Upgrade and uninstall

Upgrade from a new package by rerunning:

```bash
node scripts/install-workspace.mjs --workspace /Volumes/T9/hermes-data/investor
```

Uninstall from the installed bundle:

```bash
node /Volumes/T9/hermes-data/investor/.codex/plugins/investrace/scripts/install-workspace.mjs \
  --workspace /Volumes/T9/hermes-data/investor \
  --uninstall
```

Uninstall removes only the marked project MCP block, installed plugin directory, and installed workspace Skill. It does not delete credentials, portfolio data, or the running service.

## External-action boundary

All work, installation, tests, and the Artifact are local. Nothing was pushed, published, uploaded, deployed, or sent to a remote service.
