#!/usr/bin/env bash
# Starts the ScreenFlow MCP server (stdio) with whatever Node this machine has.
# Used by .mcp.json so every account and agent gets the editor tools.
cd "$(dirname "$0")/.." || exit 1
# shellcheck source=scripts/env.sh
source scripts/env.sh || exit 1
exec node apps/web/mcp/screenflow-mcp.mjs
