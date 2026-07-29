# Investrace MCP plugin

This directory is the versioned, self-contained consumer artifact. It is independent of the Investrace source checkout and caller working directory after installation.

## Boundaries

- Development repository: builds and tests this artifact.
- Running service: the separately running local Investrace API, normally `http://127.0.0.1:8798`.
- Installed artifact: copied into one trusted workspace at `.codex/plugins/investrace`.
- Agent scope: the workspace `.codex/config.toml` registers the MCP server only for sessions rooted in that trusted workspace. No user-level or global Codex configuration is changed.

## Install or upgrade one workspace

```bash
node scripts/install-workspace.mjs --workspace /absolute/path/to/trusted/workspace
```

The command atomically replaces the workspace copy, installs its Skill at `.agents/skills/investrace`, and manages one marked `[mcp_servers.investrace]` block in the project `.codex/config.toml`. The host auto-approves only `context`, `assets_context`, and `validate`; every mutation defaults to a tool approval prompt and still requires its API confirmation field. Restart or open a new Agent conversation in that workspace after installation.

## Uninstall

```bash
node /absolute/path/to/installed/.codex/plugins/investrace/scripts/install-workspace.mjs \
  --workspace /absolute/path/to/trusted/workspace \
  --uninstall
```

This removes only the installed Investrace plugin, its workspace Skill, and the marked project MCP block. It does not remove credentials or modify the running service.

## Development diagnostics

`scripts/investrace-client.mjs` is a raw Agent API fallback for development diagnostics. Normal consumers use native MCP tools and never need to locate or enter the source repository.
