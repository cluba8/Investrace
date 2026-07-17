#!/usr/bin/env bash

set -euo pipefail

INVESTRACE_TOOLS_HOME="${INVESTRACE_TOOLS_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/investrace}"
USER_MARKETCOW="$INVESTRACE_TOOLS_HOME/marketcow/bin/marketcow"

if command -v marketcow >/dev/null 2>&1; then
  exec marketcow "$@"
fi

if [[ -x "$USER_MARKETCOW" ]]; then
  exec "$USER_MARKETCOW" "$@"
fi

printf '未找到 MarketCow。请先运行 ./scripts/install.sh。\n' >&2
exit 1
