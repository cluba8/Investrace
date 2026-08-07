# Security policy

## Supported versions

Security fixes are applied to the latest code on the default branch. This project is still pre-1.0 and does not currently maintain older release lines.

## Deployment boundaries

Investrace has two explicit authentication modes. `AUTH_MODE=local` preserves the original single-user behavior and has no website login; development and production commands therefore listen on `127.0.0.1` by default. `AUTH_MODE=gateway` is a resource server behind LLMAY Portal: every non-public Web request requires a short-lived, Audience-bound EdDSA JWT, and each Portal Subject is routed to a separate SQLite business database.

Local mode refuses non-loopback listen addresses. Network access must use gateway mode behind LLMAY Portal; `AGENT_API_ALLOW_REMOTE=true` changes only the separately authenticated Agent API boundary and never makes the ordinary Fastify API suitable for direct internet exposure.

Gateway mode does not trust browser-supplied identity headers or Portal cookies. It validates JWT issuer, audience, signature, `typ`, lifetime, user session and path-level Scope. The only unauthenticated endpoint is `/healthz`; Agent pairing start and polling use their separate device authorization flow. The control database stores Subject-to-database mappings and hashed Agent credentials, while business data remains in opaque, per-user SQLite directories.

Do not expose Fastify directly to the internet. The supported gateway boundary requires TLS and request controls at LLMAY Portal, with Investrace bound to loopback or a private service network. `AGENT_API_TOKEN` is prohibited in gateway mode. SMTP, LLM, VAPID and market-data credentials remain service secrets and must not be committed.

Before converting existing `local-owner` data, stop writes and use the migration command in preview mode first. `--apply` copies rather than overwrites the source database, validates integrity and foreign keys, revokes legacy Agent tokens, and emits a local audit Artifact. Production migration, Portal synchronization, service restart and deployment are separate operator actions.

## Reporting a vulnerability

Please do not include secrets, access tokens, portfolio data, or exploit details in a public issue. Use the repository's private security advisory feature when it is available, or contact the maintainer privately through the account that publishes the repository. Include affected versions, reproduction steps, impact, and any suggested mitigation.

Revoked Agent credentials remain invalid, and stored Agent tokens are hashed. OAuth bearer tokens are validated in memory and are never persisted. SMTP credentials are read from the runtime environment and must never be committed.
