# Investrace option units and tiered quote freshness — local delivery

Date: 2026-07-31  
Source baseline: local dirty worktree based on `5a4867a940c0ab843be0d1d73db1b9fa58f12235`  
Plugin package: `artifacts/investrace-mcp-plugin-0.3.0.tar.gz`  
Package SHA-256: `eba0a9d3176be697c20f0f2fc8af3a1174c560c26135ce8537a2f5fa70c24517`

## Design and behavior

- `quantity` is contracts for options; an option must state `instrumentType: option` and a positive-integer `contractMultiplier`. Legacy/non-option records default to `equity` and `1`.
- Principal, cash, cost basis, market value, current state, and immutable snapshots use `price × quantity × contractMultiplier`; fees remain separate.
- The fixture round trip (0.0675 buy, 0.0658 sell, one contract, multiplier 10,000, CNY 6 fee per side) changes cash by CNY -29 and leaves zero position.
- Agent correction `POST /api/agent/v1/executions/{id}/corrections` / `investrace_correct_execution` is append-only, exact-confirmation gated, independently idempotent, and audited. It preserves the original row and safely recomputes only the latest execution while retaining account and decision leg.
- Explicit decision-leg selection is checked against side and ownership; an open position rejects instrument-type or multiplier mismatch.
- `investrace_context` still returns/raises machine-readable quote freshness. Current-price advice and price-dependent decisions require `fresh`/`not_applicable`; discipline metadata, case/review lifecycle, exact historical execution/correction, deposits, and manual values use their own confirmation/idempotency/audit controls and are not globally blocked by an unrelated quote.

## Persistence and interfaces

- Migration `drizzle/0028_uneven_masked_marvel.sql` only adds `instrument_type NOT NULL DEFAULT 'equity'` and `contract_multiplier NOT NULL DEFAULT 1` to `executions` and `snapshot_positions`. It contains no business-data update or discipline write.
- Shared schemas and serialized API/context records carry both fields. The Web execution/correction forms expose instrument type and multiplier.
- OpenAPI is 1.4.0. Plugin 0.3.0 exposes 21 tools, including `investrace_correct_execution`, with client preflight for `confirmation.executionCorrection`.
- The canonical policy is `OPTION_CONTRACTS_AND_FRESHNESS.md`; root/API/MCP/Skill/onboarding/discipline documents link or restate the same boundaries.

## Files changed for this delivery

- Model/migration: `packages/contracts/src/index.ts`, `packages/domain/src/index.ts`, `db/schema.ts`, `drizzle/0028_uneven_masked_marvel.sql`, `drizzle/meta/0028_snapshot.json`, `drizzle/meta/_journal.json`
- Service/UI: `server/index.ts`, `server/db.ts`, `src/lib/api.ts`, `src/ui.tsx`
- MCP/plugin: `plugins/investrace/.codex-plugin/plugin.json`, `VERSION`, `tool-schemas.json`, MCP/API/client scripts, plugin Skill/reference, README and GETTING_STARTED
- Repository Skill/client: `.agents/skills/investrace/SKILL.md`, `references/api.md`, `scripts/investrace-client.mjs`
- Contracts/docs/tests: `openapi/agent-api.yaml`, `README.md`, `INVESTMENT_DISCIPLINES.md`, `OPTION_CONTRACTS_AND_FRESHNESS.md`, domain/server/migration/MCP tests

## Verification

- `npm run typecheck`: passed.
- `npm run lint`: passed.
- `npm test`: 12 files, 110 tests passed.
- `npm run build`: Next.js production build and Vite server build passed.
- `node --test plugins/investrace/tests/*.node-test.mjs`: 3/3 passed, including arbitrary-cwd/project-only isolation, 21-tool discovery, partial-context discipline save, and correction confirmation preflight.
- Plugin validator and both Skill validators: passed.
- OpenAPI YAML parsed; tool schema JSON contains exactly 21 tools.
- Package scan: zero source-checkout absolute-path matches.

## Production isolation

No service stop/restart, production migration, workspace installation, or real business write occurred. Launchd PID remained `57007` (start time 2026-07-31 16:05:55 +08:00). Final read-only production fingerprints match the pre-development baselines:

- executions: `42630b365b87276f6f1462b2eb760053b81e68cddfa32ba1e996f38e874d5d91`
- snapshot positions ordered by snapshot/id: `504c21286711aa9f3c4b2541bc4130cad0eb62436dedfb216cf0d0952714d642`
- current portfolio state: `f6d8ed3539fd909a48f58dd92d9cd16e26258a331e90f771cabf0d889e5d19c0`
- disciplines/evidence/assessments: all zero rows

No plugin was installed into `/Volumes/T9/hermes-data/investor`; no push, PR, publication, remote upload, or deployment occurred.

## Known limitations and later controlled steps

- Automatic correction is deliberately latest-execution-only. Older mistakes must be corrected newest-first or reconciled by a separately confirmed manual snapshot.
- Migration defaults cannot infer historic option multipliers. A later production upgrade may apply 0028, then a separately authorized exact correction can add multiplier 10,000 to the old buy and record the missing sell. That action must use fresh idempotency keys and exact user confirmation; it was not performed here.
- Quote-provider outages remain visible as `partial`/`unavailable`; the tiered policy does not turn a saved fallback price into a live quote.

## Later upgrade / rollback outline

Before any production action, back up the database and current workspace plugin/config, verify this package digest, build, apply migration 0028, restart the local service, then install 0.3.0 project-only with the workspace installer and open a new Agent session. Verify health, data counts, 21 tools, context freshness details, empty discipline tables, and read-only discipline query. On failure, stop and restore both backups. No part of that outline is authorized or executed by this development delivery.
