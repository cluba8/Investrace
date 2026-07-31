#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKSPACE="${1:-}"
SERVICE_URL="${2:-http://127.0.0.1:8798}"

if [[ -z "$WORKSPACE" ]]; then
  printf 'Usage: %s /absolute/path/to/trusted/agent/workspace [service-url]\n' "$0" >&2
  printf 'This installer is workspace-local and never writes a global Codex Skill directory.\n' >&2
  printf 'See plugins/investrace/GETTING_STARTED.md for the end-to-end setup and verification flow.\n' >&2
  exit 2
fi

exec node "$ROOT_DIR/plugins/investrace/scripts/install-workspace.mjs" \
  --workspace "$WORKSPACE" \
  --service-url "$SERVICE_URL"
