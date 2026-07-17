# Security policy

## Supported versions

Security fixes are applied to the latest code on the default branch. This project is still pre-1.0 and does not currently maintain older release lines.

## Deployment boundary

Investrace is designed for one person on a trusted computer. The normal website and `/api/*` routes do not have user authentication. Development and production commands therefore listen on `127.0.0.1` by default.

The `dev:lan`, `start:lan`, and `start:api:lan` commands deliberately expose the service to the local network. Use them only on a trusted network and never expose these ports directly to the public internet. `AGENT_API_ALLOW_REMOTE=true` changes only the authenticated Agent API boundary; it does not add authentication to the website or the rest of the API.

A cloud or multi-user deployment requires an authentication and authorization layer, TLS, CSRF protection appropriate to the chosen architecture, rate limiting, encrypted secret management, and a review of data isolation. Those controls are outside the current threat model.

## Reporting a vulnerability

Please do not include secrets, access tokens, portfolio data, or exploit details in a public issue. Use the repository's private security advisory feature when it is available, or contact the maintainer privately through the account that publishes the repository. Include affected versions, reproduction steps, impact, and any suggested mitigation.

Revoked Agent credentials remain invalid, and stored Agent tokens are hashed. SMTP credentials are read from the runtime environment and must never be committed.
