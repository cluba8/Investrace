#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE_DIR="$ROOT_DIR/.agents/skills/investrace"
CODEX_SKILLS_ROOT="${INVESTRACE_CODEX_SKILLS_ROOT:-$HOME/.codex/skills}"
TARGET_DIR="$CODEX_SKILLS_ROOT/investrace"

install -d "$TARGET_DIR/agents" "$TARGET_DIR/references" "$TARGET_DIR/scripts"
install -m 0644 "$SOURCE_DIR/SKILL.md" "$TARGET_DIR/SKILL.md"
install -m 0644 "$SOURCE_DIR/agents/openai.yaml" "$TARGET_DIR/agents/openai.yaml"
install -m 0644 "$SOURCE_DIR/references/api.md" "$TARGET_DIR/references/api.md"
install -m 0755 "$SOURCE_DIR/scripts/investrace-client.mjs" "$TARGET_DIR/scripts/investrace-client.mjs"

cmp -s "$SOURCE_DIR/SKILL.md" "$TARGET_DIR/SKILL.md"
cmp -s "$SOURCE_DIR/references/api.md" "$TARGET_DIR/references/api.md"

printf 'Investrace Skill 已同步到 %s\n' "$TARGET_DIR"
