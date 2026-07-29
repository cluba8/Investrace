---
name: investrace
description: Read authenticated Investrace portfolio context and manage validated, explicitly confirmed investment decisions, executions, deposits, reminders, valuations, and investment-case lifecycle operations through native MCP tools.
---

# Investrace

Use the native `investrace_*` MCP tools. Normal use must not locate the Investrace source repository, change the caller's working directory, or run the deterministic diagnostic client.

Read `references/tool-contract.md` before a mutation.

## Required workflow

1. Call `investrace_context` before portfolio advice or any write. Continue only when `quoteFreshness.status` is `fresh` or `not_applicable`. A `quote_freshness_required` tool error means fallback prices must not be presented as current.
2. Treat the returned portfolio, investment cases, reviews, decisions, and notification capability as authoritative.
3. Use `investrace_validate` before saving a decision and resolve every `readiness.missing` item.
4. Do not invent symbols, accounts, quantities, prices, dates, reasons, reminder times, time zones, or consent.
5. Every mutation needs a new idempotency key unless retrying the exact same uncertain request with an identical payload.
6. The one-time service access grant is separate from action authority. Obtain the exact confirmation described by the tool and API contract before each controlled write.
7. Never read the database directly or bypass `/api/agent/v1`.

## Confirmation boundaries

- A finalized decision requires explicit finalization authority and `confirmation.finalize: true`. Drafts do not.
- A reminder requires an explicit reminder request and `confirmation.notification: true`.
- A trade execution requires confirmation of the exact decision, leg, account, side, time, price, quantity, fees, and settlement fields, then `confirmation.execution: true`.
- A cash deposit requires confirmation of the exact account, amount, currency, and timestamp, then `confirmation.cashDeposit: true`.
- A manual asset valuation requires confirmation of value, currency, and as-of time, then `confirmation.record: true`.
- Failure, review, close, merge, and rename operations each require separate authority and their matching confirmation field.

MCP annotations help the host frame approvals but never replace these server-enforced controls.

## Diagnostic fallback

The installed plugin includes `scripts/investrace-client.mjs` only for development diagnostics. Run it by its installed path when MCP troubleshooting requires a raw API comparison; do not `cd` to or depend on the source checkout.
