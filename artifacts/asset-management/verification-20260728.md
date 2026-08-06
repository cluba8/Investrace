# Investrace asset-management implementation verification

- Date: 2026-07-28 (Asia/Shanghai)
- Scope: local implementation and verification only
- Remote push/deployment/publication: none

## Implemented contract

- Stable `asset_accounts` identity for brokerage, bank, digital-wallet, wealth-management and other accounts.
- Append-only `manual_asset_valuations` with explicit `as_of`, `recorded_at`, source and idempotency.
- Separate total-assets snapshots/history; existing portfolio snapshots remain investment-only.
- Brokerage values are referenced from current portfolio state and are not duplicated as manual assets.
- Manual accounts never invoke securities quote lookup.
- Missing FX and stale manual valuations produce machine-readable issues and partial/unavailable status.
- Account-scoped brokerage update uses `expectedPortfolioVersion` and preserves other accounts.
- Total-assets pie can switch between account type and account; it is separate from the investment allocation chart.
- Local CSV import produces a preview and requires explicit confirmation before append-only persistence.
- Agent API includes separate total-assets context and confirmed/idempotent manual valuation append.
- Full export version 8 preserves accounts, every manual valuation and total-assets snapshots/items.

## Automated verification

```text
npm run lint
All checks passed

npm run typecheck
Passed

npm test
9 test files passed
102 tests passed

npm run build
Next.js production build passed
Vite server production build passed
```

Focused asset scenarios cover:

- legacy brokerage account migration and historical snapshot links;
- manual account append-only valuation and staleness;
- single-broker optimistic-concurrency update;
- Agent total-assets read and confirmed/idempotent write;
- local CSV preview, confirmation and idempotent commit;
- audited FX conversion and missing-FX failure;
- archive exclusion without rewriting prior history;
- export version and new tables.

## Runtime and browser verification

A temporary development database and loopback-only API/web pair were used, then stopped and moved to Trash after verification.

Observed flow:

1. Open `/assets`.
2. Create bank account “工资卡” at “招商银行”.
3. Open account detail.
4. Add manual asset “活期余额” with CNY 50,000.
5. Return to total assets.
6. Confirm total CNY 50,000, complete status, bank-account allocation at 100%, total-assets history node and account card.
7. Inspect desktop at 1440×1100 and mobile at 390×844.

Screenshots:

- `assets-desktop.png`
- `assets-mobile.png`

No production database was used or modified during browser verification.
