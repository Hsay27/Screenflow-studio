#!/usr/bin/env bash
# One command to get a fresh session, account or machine ready to build.
#
#   bash scripts/setup.sh            install + quick checks
#   bash scripts/setup.sh --full     also lint and build the web app
#
# Safe to run again at any time. It never touches projects, media or settings.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=scripts/env.sh
source scripts/env.sh

node_major=$(node -p "process.versions.node.split('.')[0]")
if [ "$node_major" -lt 22 ]; then
  echo "Node $(node -v) is too old: this repo needs Node 22.12 or newer." >&2
  exit 1
fi
if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm not found: enabling it through corepack…"
  corepack enable pnpm
fi
echo "node $(node -v) · pnpm $(pnpm -v) · $(command -v node)"

echo "── installing dependencies"
pnpm install --frozen-lockfile

echo "── typecheck"
pnpm typecheck >/dev/null && echo "ok"
echo "── unit tests"
pnpm test 2>&1 | grep -E "Tests |FAIL|failed" || true

if [ "${1:-}" = "--full" ]; then
  echo "── lint"
  pnpm lint >/dev/null && echo "ok"
  echo "── build (web)"
  pnpm --filter @screenflow/web build >/dev/null && echo "ok"
fi

cat <<'NEXT'

Ready. Next steps:
  source scripts/env.sh                             # Node on PATH in this shell
  node apps/web/mcp/sf-cli.mjs start                # web editor + connected browser tab
  node apps/web/mcp/sf-cli.mjs start --autopilot    # same, with full control (no approval clicks)
  node apps/web/mcp/sf-cli.mjs status               # what is connected right now
Read AGENTS.md first, then docs/PLAN.md for what to build next.
NEXT
