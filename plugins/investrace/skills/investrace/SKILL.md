---
name: investrace
description: Read authenticated Investrace portfolio and discipline context and manage validated, explicitly confirmed investment decisions, disciplines, executions, deposits, reminders, valuations, and investment-case lifecycle operations through native MCP tools.
---

# Investrace

Use the native `investrace_*` MCP tools. Normal use must not locate the Investrace source repository, change the caller's working directory, or run the deterministic diagnostic client.

Read `references/tool-contract.md` before a mutation.

## Required workflow

1. Call `investrace_context` before portfolio advice and price-dependent decision work. Continue with price-dependent recommendations or decision validation/commit only when `quoteFreshness.status` is `fresh` or `not_applicable`. A `quote_freshness_required` tool error means fallback prices must not be presented as current; it does not block unrelated metadata or exact historical-record operations listed in the tool contract.
2. Treat the returned portfolio, investment cases, reviews, decisions, and notification capability as authoritative.
3. Use `investrace_validate` before saving a decision and resolve every `readiness.missing` item.
4. Do not invent symbols, accounts, quantities, prices, dates, reasons, reminder times, time zones, or consent.
5. Every mutation needs a new idempotency key unless retrying the exact same uncertain request with an identical payload.
6. The one-time service access grant is separate from action authority. Obtain the exact confirmation described by the tool and API contract before each controlled write.
7. Never read the database directly or bypass `/api/agent/v1`.

## Investment disciplines

- Treat case-review `lessons` as one review's source material, not as an automatically active rule.
- Use `investrace_disciplines` to filter by status, category, scenario, instrument type, or symbol. Context includes only compact active summaries.
- Validate a candidate with `investrace_validate_discipline`. Validation never saves or activates it.
- Create a draft or a replacement draft with `investrace_save_discipline` only after confirming the exact normalized rule, rationale, scope, triggers, prohibited actions, exceptions, and confidence.
- Activation, deprecation, and atomic supersession each require separate authority through `investrace_transition_discipline`.
- Link an exact case, decision, or review only after confirmation with `investrace_link_discipline_evidence`.
- Record `compliant`, `violated`, or `not_applicable` for an exact decision or review with `investrace_assess_discipline`. The API labels accepted results `human_confirmed`; never present an Agent suggestion as a confirmed assessment.
- Never hard-delete history or silently edit an old version. Do not create real disciplines from examples or inferred lessons without the user's separate instruction and confirmation.

## Confirmation boundaries

- A finalized decision requires explicit finalization authority and `confirmation.finalize: true`. Drafts do not.
- A reminder requires an explicit reminder request and `confirmation.notification: true`.
- A trade execution requires confirmation of the exact decision, leg, account, broker `side`, lifecycle role, server-derived position effect, time, price, quantity (contracts for options), `instrumentType`, `contractMultiplier`, fees, plan source, and settlement fields, then `confirmation.execution: true`. One Decision may hold many entries, exits, hedges, adjustments, and the two sides of a roll.
- An execution correction requires separate confirmation of the original execution ID, complete corrected execution, and reason, then `confirmation.executionCorrection: true`. For a non-latest execution include `expectedCurrentSnapshotId` from current context. It appends replay audit history and derived snapshots atomically; stale state or unknown downstream dependencies are rejected without partial writes.
- Historical reassignment requires separate confirmation of the original execution and effective Decision/Leg/Case, role, effect, plan source, and reason, then `confirmation.executionAttribution: true`. It appends attribution and never rewrites the broker execution.
- Treat multi-Leg `executionProgress.byLeg` as authoritative. Never net quantities across symbols or contract units, and do not label hedge/adjustment quantities as entry/exit. Plan source IDs, versions, ownership, and lifecycle compatibility are server-validated.
- A cash deposit requires confirmation of the exact account, amount, currency, and timestamp, then `confirmation.cashDeposit: true`.
- A manual asset valuation requires confirmation of value, currency, and as-of time, then `confirmation.record: true`.
- Failure, review, close, merge, and rename operations each require separate authority and their matching confirmation field.
- Discipline save, lifecycle transition, source linkage, and compliance assessment each require their own matching confirmation field.

MCP annotations help the host frame approvals but never replace these server-enforced controls.

## Diagnostic fallback

The installed plugin includes `scripts/investrace-client.mjs` only for development diagnostics. Run it by its installed path when MCP troubleshooting requires a raw API comparison; do not `cd` to or depend on the source checkout.
