# Investrace MCP plugin

Version 0.5.0 exposes 23 native tools. It keeps structured option contract units and operation-level quote-freshness policy, and adds append-only historical execution correction with atomic forward replay plus audited draft archival. Option quantity is contracts and requires an explicit multiplier.

This directory is the versioned, self-contained consumer artifact. It is independent of the Investrace source checkout and caller working directory after installation.

## Start here

Follow [GETTING_STARTED.md](GETTING_STARTED.md) for the single authoritative, end-to-end workflow. It covers:

- Node.js 22+ and workspace prerequisites;
- source checkout or versioned archive entry points;
- development (`4175`/`8799`) and production (`4174`/`8798`) service startup;
- deterministic `/api/health` verification;
- project-only installation, new-session loading, browser authorization, and `investrace_context` verification;
- versioned investment-discipline query, validation, lifecycle, evidence, and compliance tools;
- safe handling of existing unmanaged MCP configuration, troubleshooting, upgrade, and uninstall.

Do not rely on an isolated command snippet without first selecting the correct service environment in that guide.

## Boundaries

- Development repository: builds and tests this artifact.
- Running service: a separate local Investrace API; production defaults to `http://127.0.0.1:8798`, development to `http://127.0.0.1:8799`.
- Installed artifact: copied into one existing, writable, trusted workspace at `.codex/plugins/investrace`.
- Agent scope: workspace `.codex/config.toml` registration applies only to new sessions rooted in that trusted workspace. No user-level or global Codex configuration is changed.
- Discipline scope: `investrace_context` includes only compact active summaries. Use `investrace_disciplines` for scenario/instrument filters; every discipline mutation remains confirmation- and idempotency-gated.
- Freshness scope: `quote_freshness_required` prevents treating fallback quotes as current; it does not block separately confirmed discipline metadata, case lifecycle, exact historical execution/correction, deposit, or manual-valuation records.
- Execution units: option `quantity` is contracts and requires explicit `instrumentType: option` plus `contractMultiplier`. `investrace_correct_execution` never overwrites the original row; non-latest corrections require the current snapshot head and append replay run/step audit records plus new derived snapshots atomically.
- Execution lifecycle: one Decision may contain multiple entry, partial/full exit, hedge, adjustment, and roll executions. Broker `side`, lifecycle purpose, and server-derived position effect are separate fields. `investrace_attribute_execution` appends a confirmed effective Decision/Leg/Case attribution without rewriting the original execution.
- Progress and plan integrity: multi-Leg quantities are returned in `executionProgress.byLeg` and are never netted across instruments; hedge/adjustment remain separate from entry/exit. Every plan source is checked for entity ownership, exact version, and lifecycle compatibility.

## Development diagnostics

`scripts/investrace-client.mjs` is a raw Agent API fallback for development diagnostics. Normal consumers use native MCP tools and never need to locate or enter the source repository.
