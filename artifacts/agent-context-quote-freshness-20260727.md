# Agent context quote freshness verification

- Artifact: `investrace-agent-context-quote-freshness/2`
- Date: 2026-07-27
- Scope: local Investrace implementation and verification only
- Deployment/push/publication: none

## Contract

`GET /api/agent/v1/context` now attempts to refresh every current position
before returning the portfolio. Its required top-level `quoteFreshness` object
contains:

- aggregate `fresh`, `partial`, `unavailable`, or `not_applicable` status;
- machine-readable `agent_context_quotes_partial` or
  `agent_context_quotes_unavailable` failure code;
- request and successful refresh timestamps;
- the enforced provider-ingestion maximum age;
- per-symbol status, source, market `asOf`, provider `ingestedAt`, price mode,
  and error.

Successful fresh quotes update current position price, market value, totals, and
`portfolio.quotes_updated_at`. Missing, unavailable, or expired quotes never
advance `quotes_updated_at`; their saved prices remain visible only alongside
an explicit freshness failure. The deterministic client prints the response
but exits non-zero unless freshness is `fresh` or `not_applicable`.

## Modified files

- `server/index.ts`
- `server/index.test.ts`
- `openapi/agent-api.yaml`
- `.agents/skills/investrace/scripts/investrace-client.mjs`
- `.agents/skills/investrace/references/api.md`
- `.agents/skills/investrace/SKILL.md`
- `README.md`

## Regression coverage

- `2400.HK`: saved price `44.00`, refreshed quote `44.96`; context returns
  `price=44.96`, `market_value=4496`, provider provenance, and the refresh time.
- unavailable quote: context retains `44.00` only with
  `agent_context_quotes_unavailable` and per-symbol error.
- expired provider ingestion: context rejects quote `44.80` as `stale`, retains
  `44.00`, and does not advance `quotes_updated_at`.

## Verification

```text
node --check .agents/skills/investrace/scripts/investrace-client.mjs
OK

ruby -e 'require "yaml"; YAML.load_file("openapi/agent-api.yaml")'
OpenAPI YAML OK

npm run lint
passed

npm test
9 test files passed; 95 tests passed

npm run build
TypeScript, Next.js production build, and server bundle passed

git diff --check
clean
```

## Running service verification

The local production build was regenerated and the owner-controlled launchd
service was reloaded. No remote environment was contacted for deployment, and
no push or publication occurred.

```text
previous PID: 42123
current PID:  38097
health:       {"status":"ok","database":"sqlite"}
```

The real deterministic client was then executed against
`http://127.0.0.1:8798`:

```text
node .agents/skills/investrace/scripts/investrace-client.mjs context
exit: 2

quoteFreshness.status:      partial
quoteFreshness.code:        agent_context_quotes_partial
quoteFreshness.refreshedAt: 2026-07-27T07:11:02.065Z
portfolio.quotes_updated_at: 2026-07-27T07:11:02.065Z

2400.HK status:       fresh
2400.HK source:       longbridge_openapi
2400.HK asOf:         2026-07-27T07:11:02+00:00
2400.HK ingestedAt:   2026-07-27T07:11:02+00:00
2400.HK price:        44.80
2400.HK market_value: 8960
```

Twelve CN/HK positions were fresh. Seven US symbols were explicitly
`unavailable` with `instrument_mapping_not_found` because the currently
running MarketCow instance has not loaded its separate dynamic-resolution
branch. Exit code 2 is therefore the intended deterministic-client result:
the response is machine-readable and no saved US price is silently represented
as current.
