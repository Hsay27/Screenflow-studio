#!/usr/bin/env bash
# Put Node.js and pnpm on PATH for this shell:   source scripts/env.sh
# On this machine Node lives in ~/.local/node/bin, which is NOT on PATH by default.
for dir in "$HOME/.local/node/bin" /opt/homebrew/bin /usr/local/bin "$HOME/.volta/bin"; do
  if [ -x "$dir/node" ]; then
    case ":$PATH:" in *":$dir:"*) ;; *) export PATH="$dir:$PATH" ;; esac
    break
  fi
done
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js not found. Install Node 22.12+ (https://nodejs.org) and run this again." >&2
  return 1 2>/dev/null || exit 1
fi
