#!/usr/bin/env bash

set -euo pipefail

SERVICE_LABEL="${INVESTRACE_SERVICE_LABEL:-com.investrace.app}"
SERVICE_DOMAIN="gui/$(id -u)"
SERVICE_TARGET="$SERVICE_DOMAIN/$SERVICE_LABEL"
PLIST_PATH="${INVESTRACE_SERVICE_PLIST:-$HOME/Library/LaunchAgents/$SERVICE_LABEL.plist}"

usage() {
  cat <<EOF
Usage: ./scripts/service.sh <start|stop|restart|status>

Controls the Investrace launchd service:
  start    Load and start the service
  stop     Stop and unload the service
  restart  Restart the service, or start it if currently stopped
  status   Show whether the service is running

Service: $SERVICE_LABEL
Plist:   $PLIST_PATH
EOF
}

fail() {
  printf '操作失败：%s\n' "$1" >&2
  exit 1
}

is_loaded() {
  launchctl print "$SERVICE_TARGET" >/dev/null 2>&1
}

require_plist() {
  [[ -f "$PLIST_PATH" ]] ||
    fail "未找到服务配置 $PLIST_PATH，请先安装 Investrace 服务。"
}

start_service() {
  if is_loaded; then
    launchctl kickstart "$SERVICE_TARGET"
    printf 'Investrace 已启动（服务原本已加载）。\n'
    return
  fi

  require_plist
  launchctl bootstrap "$SERVICE_DOMAIN" "$PLIST_PATH"
  printf 'Investrace 已启动。\n'
}

stop_service() {
  if ! is_loaded; then
    printf 'Investrace 已经处于停止状态。\n'
    return
  fi

  launchctl bootout "$SERVICE_TARGET"
  printf 'Investrace 已停止。\n'
}

restart_service() {
  if is_loaded; then
    launchctl kickstart -k "$SERVICE_TARGET"
  else
    require_plist
    launchctl bootstrap "$SERVICE_DOMAIN" "$PLIST_PATH"
  fi
  printf 'Investrace 已重启。\n'
}

status_service() {
  if ! is_loaded; then
    printf 'Investrace：已停止\n'
    return 1
  fi

  local state pid
  state="$(launchctl print "$SERVICE_TARGET" | awk -F' = ' '/^[[:space:]]*state = / { print $2; exit }')"
  pid="$(launchctl print "$SERVICE_TARGET" | awk -F' = ' '/^[[:space:]]*pid = / { print $2; exit }')"
  printf 'Investrace：%s' "${state:-已加载}"
  [[ -n "$pid" ]] && printf '（PID %s）' "$pid"
  printf '\n'
}

case "${1:-}" in
  start) start_service ;;
  stop) stop_service ;;
  restart) restart_service ;;
  status) status_service ;;
  -h|--help|help) usage ;;
  *) usage >&2; exit 2 ;;
esac
