# Contributing

Thank you for helping improve Investrace.

## Local setup

Use Node.js 22 or later:

```bash
npm install
cp .env.example .env.local
npm run dev
```

Before submitting a change, run:

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

## Change guidelines

- Keep the default service boundary local-only. Any network exposure or authentication change needs tests and corresponding updates to `SECURITY.md`.
- Add a Drizzle migration for schema changes and keep existing immutable snapshots and finalized decisions readable.
- Update the shared contracts, API implementation, OpenAPI document, Agent client, and Skill together when changing Agent-facing behavior.
- Add focused tests for business rules, idempotency, authorization, notifications, and portfolio accounting.
- Do not commit real portfolio data, decision text, broker statements, screenshots, email addresses, tokens, SMTP credentials, database files, or local filesystem paths.
- Keep generated files deterministic and explain any new external service dependency.

By contributing, you agree that your contribution is licensed under the Apache License 2.0.
