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
| `investrace_validate` | `{ decision }` | Read-only validation |
| `investrace_commit` | `{ request }` | API `DecisionCommit`; finalized requires `confirmation.finalize` |
| `investrace_remind` | `{ request }` | Requires `confirmation.notification` |
| `investrace_execute` | `{ decisionId, request }` | Requires `confirmation.execution` |
| `investrace_execute_post_trade` | `{ request }` | Requires `confirmation.execution` |
| `investrace_deposit` | `{ request }` | Requires `confirmation.cashDeposit` |
| `investrace_asset_value` | `{ assetId, request }` | Requires `confirmation.record` |
| `investrace_fail_decision` | `{ decisionId, request }` | Requires `confirmation.failure` |
| `investrace_review_case` | `{ caseId, request }` | Requires `confirmation.review` |
| `investrace_close_case` | `{ caseId, request }` | Requires `confirmation.closeCase` |
| `investrace_merge_cases` | `{ caseId, request }` | Requires `confirmation.mergeCases` |
| `investrace_rename_case` | `{ caseId, request }` | Requires `confirmation.renameCase` |

The `request` object is the corresponding body in the bundled Agent API contract. The Investrace service remains authoritative for full schema, scope, confirmation, readiness, case-lifecycle, and idempotency validation.

## Stable configuration

- Service: `INVESTRACE_URL`, default `http://127.0.0.1:8798`.
- Client ID: `INVESTRACE_CLIENT_ID`, default `codex-investrace`.
- Credential: macOS Keychain by default, with protected credentials-file fallback.
- `INVESTRACE_TOKEN` is an automation override; users are never asked to copy or paste tokens.
- Legacy `INVESTMENT_JOURNAL_*` names and credentials remain readable for migration compatibility.
