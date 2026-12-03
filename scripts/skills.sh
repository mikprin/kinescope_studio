#!/usr/bin/env bash
# Управление скиллами репозитория. См. skills/README.md.
#   skills.sh import <git-url> <path-in-repo> [ref]
#   skills.sh link
#   skills.sh list
#   skills.sh disable <name>...
#   skills.sh enable <name>...
set -euo pipefail

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
OWN="$ROOT/skills/own"
VENDOR="$ROOT/skills/vendor"
TARGET="$ROOT/.claude/skills"
DISABLED="$ROOT/.claude/skills.disabled"  # по одному имени на строку, локальный (в .gitignore)

die() { echo "error: $*" >&2; exit 1; }

skill_name() {  # name: из frontmatter SKILL.md
  sed -n '1,/^---$/{/^name:/{s/^name:[[:space:]]*//;s/[[:space:]]*$//;p;q}}' "$1/SKILL.md"
}

is_disabled() { [[ -f "$DISABLED" ]] && grep -qxF -- "$1" "$DISABLED"; }

skill_exists() { [[ -f "$OWN/$1/SKILL.md" || -f "$VENDOR/$1/SKILL.md" ]]; }

cmd_import() {
  [[ $# -ge 2 ]] || die "usage: skills.sh import <git-url> <path-in-repo> [ref]"
  local url="$1" path="${2%/}" ref="${3:-}"
  local tmp; tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' RETURN

  git clone --quiet --depth 1 --filter=blob:none --sparse ${ref:+--branch "$ref"} "$url" "$tmp/repo"
  git -C "$tmp/repo" sparse-checkout set --no-cone "/$path/"
  local src="$tmp/repo/$path"
  [[ -f "$src/SKILL.md" ]] || die "в $url нет $path/SKILL.md"

  local name; name="$(skill_name "$src")"
  [[ "$name" =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "некорректное name: '$name'"
  [[ ! -e "$OWN/$name" ]] || die "skills/own/$name уже существует"

  rm -rf "${VENDOR:?}/$name"
  cp -r "$src" "$VENDOR/$name"
  cat > "$VENDOR/$name/SOURCE" <<EOF
url: $url
path: $path
ref: ${ref:-<default>}
commit: $(git -C "$tmp/repo" rev-parse HEAD)
imported: $(date -u +%Y-%m-%dT%H:%M:%SZ)
EOF
  echo "✓ skills/vendor/$name — прочитайте его перед 'skills.sh link'"
}

cmd_link() {
  mkdir -p "$TARGET"
  # убрать наши симлинки, которые больше никуда не ведут
  find "$TARGET" -maxdepth 1 -type l ! -exec test -e {} \; -delete
  local dir name seen=" "
  for dir in "$OWN"/*/ "$VENDOR"/*/; do
    [[ -f "$dir/SKILL.md" ]] || continue
    name="$(basename "$dir")"
    [[ "$seen" != *" $name "* ]] || die "конфликт имени '$name' между own и vendor"
    seen+="$name "
    [[ ! -e "$TARGET/$name" || -L "$TARGET/$name" ]] || die ".claude/skills/$name — не симлинк, не трогаю"
    if is_disabled "$name"; then
      rm -f "$TARGET/$name"
      echo "✗ $name (disabled)"
      continue
    fi
    ln -sfn "$(realpath --relative-to="$TARGET" "$dir")" "$TARGET/$name"
    echo "→ $name"
  done
}

cmd_list() {
  local dir name
  for dir in "$OWN"/*/ "$VENDOR"/*/; do
    [[ -f "$dir/SKILL.md" ]] || continue
    name="$(basename "$dir")"
    printf '%-8s %-30s %s\n' "$(basename "$(dirname "$dir")")" "$name" \
      "$(if is_disabled "$name"; then echo disabled; elif [[ -L "$TARGET/$name" ]]; then echo linked; else echo -; fi)"
  done
}

cmd_disable() {
  [[ $# -ge 1 ]] || die "usage: skills.sh disable <name>..."
  local name
  for name in "$@"; do skill_exists "$name" || die "скилла '$name' нет в skills/own и skills/vendor"; done
  mkdir -p "$(dirname "$DISABLED")"; touch "$DISABLED"
  for name in "$@"; do
    is_disabled "$name" || echo "$name" >> "$DISABLED"
    if [[ -L "$TARGET/$name" ]]; then rm "$TARGET/$name"
    elif [[ -e "$TARGET/$name" ]]; then echo "warning: .claude/skills/$name — не симлинк, не трогаю" >&2
    fi
    echo "✗ $name выключен (перезапустите сессию Claude Code)"
  done
}

cmd_enable() {
  [[ $# -ge 1 ]] || die "usage: skills.sh enable <name>..."
  local name
  if [[ -f "$DISABLED" ]]; then
    for name in "$@"; do
      grep -vxF -- "$name" "$DISABLED" > "$DISABLED.tmp" || true
      mv "$DISABLED.tmp" "$DISABLED"
    done
  fi
  cmd_link
}

case "${1:-}" in
  import)  shift; cmd_import "$@" ;;
  link)    cmd_link ;;
  list)    cmd_list ;;
  disable) shift; cmd_disable "$@" ;;
  enable)  shift; cmd_enable "$@" ;;
  *)       die "usage: skills.sh {import|link|list|disable|enable}" ;;
esac
