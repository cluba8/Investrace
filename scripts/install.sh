#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/.env.local"
WITH_MARKETCOW=true
MARKETCOW_ARCHIVE="${MARKETCOW_ARCHIVE:-https://github.com/soapjk/MarketCow/archive/fa63e7fc867d808db434f5ae840bf8dcd6cbb560.tar.gz}"
INVESTRACE_TOOLS_HOME="${INVESTRACE_TOOLS_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/investrace}"
MARKETCOW_VENV="$INVESTRACE_TOOLS_HOME/marketcow"
USER_BIN_DIR="${XDG_BIN_HOME:-$HOME/.local/bin}"

usage() {
  cat <<'EOF'
Usage: ./scripts/install.sh [--without-marketcow]

Installs Investrace and, by default, its recommended MarketCow data provider.

Options:
  --without-marketcow  Install Investrace without the MarketCow provider.
  -h, --help           Show this help message.
EOF
}

fail() {
  printf '安装失败：%s\n' "$1" >&2
  exit 1
}

command_exists() {
  command -v "$1" >/dev/null 2>&1
}

version_at_least() {
  local actual="$1" required_major="$2" required_minor="${3:-0}"
  local major minor
  major="${actual%%.*}"
  minor="${actual#*.}"
  minor="${minor%%.*}"
  [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] || return 1
  (( major > required_major || (major == required_major && minor >= required_minor) ))
}

set_env_value() {
  local key="$1" value="$2" temp_file
  temp_file="$(mktemp "${ENV_FILE}.XXXXXX")"
  awk -v key="$key" -v value="$value" '
    BEGIN { found=0 }
    index($0, key "=")==1 { print key "=" value; found=1; next }
    { print }
    END { if (!found) print key "=" value }
  ' "$ENV_FILE" > "$temp_file"
  mv "$temp_file" "$ENV_FILE"
}

for argument in "$@"; do
  case "$argument" in
    --without-marketcow) WITH_MARKETCOW=false ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "未知参数：$argument" ;;
  esac
done

command_exists node || fail "需要 Node.js 22 或更高版本：https://nodejs.org/"
command_exists npm || fail "未找到 npm，请重新安装 Node.js 22 或更高版本。"
node_version="$(node --version | sed 's/^v//')"
version_at_least "$node_version" 22 || fail "当前 Node.js 为 $node_version，需要 22 或更高版本。"

if [[ "$WITH_MARKETCOW" == true ]]; then
  command_exists python3 || fail "MarketCow 需要 Python 3.11 或更高版本。"
  python_version="$(python3 -c 'import sys; print(".".join(map(str, sys.version_info[:3])))')"
  version_at_least "$python_version" 3 11 || fail "当前 Python 为 $python_version，MarketCow 需要 3.11 或更高版本。"
fi

printf '→ 安装投轨依赖\n'
cd "$ROOT_DIR"
npm ci

if [[ ! -f "$ENV_FILE" ]]; then
  cp "$ROOT_DIR/.env.example" "$ENV_FILE"
  printf '→ 已创建 .env.local\n'
else
  printf '→ 保留现有 .env.local\n'
fi

if [[ "$WITH_MARKETCOW" == true ]]; then
  if command_exists marketcow; then
    printf '→ 检测到现有 MarketCow，保留现有安装\n'
  elif [[ -x "$MARKETCOW_VENV/bin/marketcow" ]]; then
    printf '→ MarketCow 已安装在用户目录中，保留现有版本\n'
  else
    printf '→ 即将为当前用户安装 MarketCow\n'
    printf '  安装目录：%s\n' "$MARKETCOW_VENV"
    printf '  命令目录：%s\n' "$USER_BIN_DIR"
    printf '  MarketCow 将访问公开市场数据源，但默认只在本机 127.0.0.1:8790 提供服务。\n'
    mkdir -p "$INVESTRACE_TOOLS_HOME" "$USER_BIN_DIR"
    python3 -m venv "$MARKETCOW_VENV" || fail "无法创建 Python venv；请安装包含 venv 模块的 Python 3.11+。"
    "$MARKETCOW_VENV/bin/python" -m pip install --disable-pip-version-check "$MARKETCOW_ARCHIVE"
  fi

  if [[ -x "$MARKETCOW_VENV/bin/marketcow" ]]; then
    mkdir -p "$USER_BIN_DIR"
    ln -sfn "$MARKETCOW_VENV/bin/marketcow" "$USER_BIN_DIR/marketcow"
    if [[ ":$PATH:" != *":$USER_BIN_DIR:"* ]]; then
      printf '  提示：%s 尚未加入 PATH；仍可使用 ./scripts/marketcow.sh 启动。\n' "$USER_BIN_DIR"
    fi
  fi

  set_env_value MARKET_DATA_PROVIDER http
  set_env_value MARKET_DATA_URL http://127.0.0.1:8790
  set_env_value MARKET_DATA_TIMEOUT_MS 8000

  cat <<'EOF'

安装完成。请分别启动：

  # 终端 1：市场数据服务
  ./scripts/marketcow.sh start

  # 终端 2：投轨
  npm run dev

然后访问开发 Web：http://127.0.0.1:4175
验证开发 API：curl --fail http://127.0.0.1:8799/api/health
EOF
else
  set_env_value MARKET_DATA_PROVIDER disabled
  set_env_value MARKET_DATA_URL ''

  cat <<'EOF'

投轨安装完成，MarketCow 已跳过。运行：

  npm run dev

然后访问开发 Web：http://127.0.0.1:4175
验证开发 API：curl --fail http://127.0.0.1:8799/api/health
EOF
fi
