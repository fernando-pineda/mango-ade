#!/usr/bin/env bash
set -euo pipefail

command -v bun >/dev/null || { echo "mango-tools: bun is required (https://bun.sh)" >&2; exit 1; }
exec bun "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/core/setup.ts" "$@"
