#!/usr/bin/env bash
set -euo pipefail

src="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
config="${XDG_CONFIG_HOME:-$HOME/.config}/bun-tools"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/bun-tools"
state="${XDG_STATE_HOME:-$HOME/.local/state}/bun-tools"

need() {
  command -v "$1" >/dev/null || { echo "bun-tools: $1 is required ($2)" >&2; exit 1; }
}

installed() {
  [ -f "$config/run.ts" ] || { echo "bun-tools is not installed; run $0" >&2; exit 1; }
}

selftest() {
  local dir
  dir="$(mktemp -d)"
  printf 'one\n' > "$dir/file.txt"
  (cd "$dir" && XDG_CACHE_HOME="$dir/cache" bun "$config/run.ts" >/dev/null <<'EOF'
await edit("file.txt", "one", "two")
if ((await read("file.txt")) !== "two") throw new Error("edit failed")
await undo()
EOF
  )
  [ "$(cat "$dir/file.txt")" = "one" ] || { echo "bun-tools: self-test failed" >&2; exit 1; }
  rm -rf "$dir"
}

case "${1:-install}" in
  install)
    need bun "https://bun.sh"
    need rg "ripgrep"
    need diff "diffutils"
    need git "git"
    need agy "Antigravity CLI"
    bun "$src/splash.ts"
    mkdir -p "$config/recipes"
    rm -rf "$config/factory" "$config/adapters"
    cp -R "$src/run.ts" "$src/lib.ts" "$src/stats.ts" "$src/SKILL.md" "$src/factory" "$src/adapters" "$config/"
    bun "$config/adapters/antigravity/install.ts"
    selftest
    echo "bun-tools installed in $config. New agy sessions use it."
    echo "  $0 --off | --on    stop or resume the rules, measurements keep running"
    echo "  $0 --stats         steps per turn with bun-tools on and off"
    echo "  $0 --uninstall     remove it, saved recipes stay; add --purge to remove them too"
    ;;
  --off)
    installed
    mkdir -p "$state"
    touch "$state/off"
    bun "$config/adapters/antigravity/install.ts" >/dev/null
    echo "bun-tools is off: nothing is blocked or injected, measurements keep running."
    ;;
  --on)
    installed
    rm -f "$state/off"
    bun "$config/adapters/antigravity/install.ts" >/dev/null
    echo "bun-tools is on."
    ;;
  --stats)
    installed
    bun "$config/stats.ts"
    ;;
  --uninstall)
    installed
    bun "$config/adapters/antigravity/install.ts" uninstall
    rm -rf "$config/run.ts" "$config/lib.ts" "$config/stats.ts" "$config/SKILL.md" "$config/factory" "$config/adapters"
    if [ "${2:-}" = "--purge" ]; then
      rm -rf "$config" "$cache" "$state"
      echo "bun-tools removed with its recipes, history and measurements."
    else
      echo "bun-tools removed. Saved recipes stay in $config/recipes."
    fi
    ;;
  *)
    echo "usage: $0 [--off | --on | --stats | --uninstall [--purge]]" >&2
    exit 1
    ;;
esac
