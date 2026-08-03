# Investrace MCP tool contract

All results use:

```json
{
  "ok": true,
  "httpStatus": 200,
  "data": {}
}
```

Failures set `isError: true` and add `error.code` and `error.message`. API error codes and payloads remain in `data`. `investrace_context` additionally returns `quote_freshness_required` when the API succeeds but `quoteFreshness.status` is neither `fresh` nor `not_applicable`.

## Tools

| Tool | Input | Control |
| --- | --- | --- |
| `investrace_context` | `{}` | Read-only; enforces quote freshness |
| `investrace_assets_context` | `{}` | Read-only total-assets context |
| `investrace_disciplines` | optional status/category/scenario/instrumentType/symbol filters | Read-only discipline query |
| `investrace_validate_discipline` | `{ discipline }` | Read-only validation; never activates |
| `investrace_save_discipline` | `{ disciplineId?, request }` | Requires `confirmation.saveDiscipline` |
| `investrace_transition_discipline` | `{ disciplineId, request }` | Action-specific `confirmation.activate`, `deprecate`, or `supersede` |
| `investrace_link_discipline_evidence` | `{ disciplineId, request }` | Requires `confirmation.linkEvidence` |
| `investrace_assess_discipline` | `{ disciplineId, request }` | Requires `confirmation.assessment` |
| `investrace_validate` | `{ decision }` | Read-only validation |
| `investrace_commit` | `{ request }` | API `DecisionCommit`; finalized requires `confirmation.finalize` |
| `investrace_remind` | `{ request }` | Requires `confirmation.notification` |
| `investrace_execute` | `{ decisionId, request }` | Requires `confirmation.execution` |
| `investrace_execute_post_trade` | `{ request }` | Requires `confirmation.execution` |
| `investrace_correct_execution` | `{ executionId, request }` | Requires `confirmation.executionCorrection`; append-only. Non-latest corrections also require `expectedCurrentSnapshotId` and atomically replay supported downstream executions. |
| `investrace_archive_drafts` | `{ request }` | Requires `confirmation.archiveDrafts`; preserves draft rows, appends amendments/audit, and refuses executions lacking prior effective attribution. |
| `investrace_attribute_execution` | `{ executionId, request }` | Requires `confirmation.executionAttribution`; append-only effective Decision/Leg/Case and lifecycle attribution |
| `investrace_deposit` | `{ request }` | Requires `confirmation.cashDeposit` |
| `investrace_asset_value` | `{ assetId, request }` | Requires `confirmation.record` |
| `investrace_fail_decision` | `{ decisionId, request }` | Requires `confirmation.failure` |
| `investrace_review_case` | `{ caseId, request }` | Requires `confirmation.review` |
| `investrace_close_case` | `{ caseId, request }` | Requires `confirmation.closeCase` |
| `investrace_merge_cases` | `{ caseId, request }` | Requires `confirmation.mergeCases` |
| `investrace_rename_case` | `{ caseId, request }` | Requires `confirmation.renameCase` |

The `request` object is the corresponding body in the bundled Agent API contract. The Investrace service remains authoritative for full schema, scope, confirmation, readiness, case-lifecycle, and idempotency validation.

Discipline writes are append/version oriented: editing creates a new version, deprecation and supersession preserve history, and no hard-delete tool exists. Assessments must link an exact decision or review and use `compliant`, `violated`, or `not_applicable`; accepted writes are labeled `human_confirmed`.

## Quote-freshness matrix

| Class | Operations | Rule when context is `partial`/`unavailable` |
| --- | --- | --- |
| Current-price dependent | Portfolio advice; decision validate/commit when based on current prices, weights, or live price triggers | Stop. Refresh quotes or explicitly establish `not_applicable`; never present fallback prices as current. |
| Exact historical records | Execution, post-trade execution, execution correction | May proceed from user-confirmed broker facts without a live quote. Exact price, account, side, quantity, instrument type, multiplier, fees, and time remain mandatory. |
| Non-price metadata | Discipline validate/save/transition/evidence/assessment; case review/close/merge/rename; fail decision; scheduled reminder | May proceed after operation-specific confirmation and idempotency checks. Quote failure is unrelated and must remain visible if context was read. |
| Exact ledger/manual values | Cash deposit; manual asset valuation | May proceed after operation-specific confirmation. A manual value is never labeled a real-time quote. |

For options, `quantity` is the number of contracts and `contractMultiplier` is a positive integer explicitly supplied for option records. Gross principal and market value are `price × quantity × contractMultiplier`; fees are separate. Legacy equity/ETF/cash records default to multiplier 1.

Execution `side` is the immutable broker fact. `lifecycleRole` is `entry`, `exit`, `hedge`, or `adjustment`; `positionEffect` is derived as `open`, `increase`, `reduce`, or `close`. A sell exit may explicitly reference the original buy leg. A roll uses an exit on the old leg plus an entry on the new leg, both with a `roll` plan source. Post-trade capture accepts an explicit `caseId`; without it, multiple active matching cases fail with `case_selection_required` instead of choosing one.

Plan sources are server-validated references: `decision_plan` points to the current Decision/Leg at version 1; `stop_loss` to that Decision's enabled stop-loss and an exit; `exit_plan` to existing exit content and an exit; `amendment` to an existing amendment row/exact version; and `roll` to a version-1 multi-Leg rotation with a source-exit or destination-entry Leg. Forged IDs, versions, ownership, or incompatible roles fail with `execution_plan_source_*` codes. Multi-Leg progress is returned in `executionProgress.byLeg`; Decision-level quantity scalars are null because different instruments and contract units cannot be netted. Hedge and adjustment quantities are separate from entry/exit.

## Stable configuration

- Service: `INVESTRACE_URL`, default `http://127.0.0.1:8798`.
- Client ID: `INVESTRACE_CLIENT_ID`, default `codex-investrace`.
- Credential: macOS Keychain by default, with protected credentials-file fallback.
- `INVESTRACE_TOKEN` is an automation override; users are never asked to copy or paste tokens.
- Legacy `INVESTMENT_JOURNAL_*` names and credentials remain readable for migration compatibility.
