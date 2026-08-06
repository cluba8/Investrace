# Option units, execution corrections, and quote freshness

## Unit model

`quantity` is the number of tradable units. For an option it is the number of contracts, never underlying shares. `instrumentType` is `equity`, `option`, `fund`, `bond`, `cash`, `crypto`, or `other`. `contractMultiplier` is a positive integer no greater than 1,000,000,000; option inputs must state it explicitly. Existing and non-option records retain multiplier `1`.

- Gross principal = `price × quantity × contractMultiplier`.
- Market value = current unit price × open quantity × multiplier.
- Buy cash change = `-(gross principal + fees)`.
- Sell cash change = `gross principal - fees`.
- Fees remain separate audit fields; average cost is per quoted unit and includes quote-currency buy fees.

Execution rows and every derived position snapshot retain both unit fields. An open position rejects a later execution whose type or multiplier differs. Decision-leg direction, symbol, and account are checked before writing a snapshot.

Example: buy one option at CNY 0.0675 with multiplier 10,000 and CNY 6 fee (-681); sell it at 0.0658 with another CNY 6 fee (+652). The round trip is CNY -29 and leaves zero contracts.

## Append-only corrections

`POST /api/agent/v1/executions/{executionId}/corrections` and MCP `investrace_correct_execution` accept the full corrected execution, a reason, a new idempotency key, and exact `confirmation.executionCorrection: true`. They never update or delete the original execution. One transaction appends a correction, replacement derived snapshot/current state, and Agent API audit row.

Safe automatic recomputation is limited to the latest execution and preserves its account and decision leg. Older executions must be corrected newest-first or reconciled by a separately confirmed manual snapshot. Production correction requires separate user confirmation and is not part of development or migration.

## Quote-freshness policy

| Dependency | Operations | `partial` / `unavailable` behavior |
| --- | --- | --- |
| Current market price | Portfolio advice; decisions relying on current prices, weights, or live triggers | Block until `fresh` or explicitly `not_applicable`; never present fallback values as current. |
| Exact historical broker facts | Execution, post-trade execution, execution correction | Allowed with exact confirmed price, time, side, account, quantity, type, multiplier, fees, and settlement facts. |
| Non-price metadata | Discipline validate/save/transition/evidence/assessment; case/review lifecycle; failure; scheduled reminder | Allowed under the operation's own confirmation, idempotency, and audit rules. |
| Exact ledger/manual facts | Deposit; manual valuation | Allowed under their own controls; manual valuation is never a real-time quote. |

`investrace_context` still returns per-symbol freshness and MCP still emits machine-readable `quote_freshness_required`. That error prevents unsafe use of fallback prices; it is not a global authorization policy for unrelated writes.

## Migration and compatibility

Migration `0028_uneven_masked_marvel.sql` only adds non-null `instrument_type` and `contract_multiplier` columns to executions and snapshot positions, with defaults `equity` and `1`. It does not rewrite executions, positions, disciplines, or cash records. Correcting old option data is a later controlled business operation, never part of schema migration.
