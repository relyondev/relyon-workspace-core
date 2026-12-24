#!/bin/sh
# Creates the shared agent folder. Never overwrites an existing one.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
to=${AGENT_WORKSPACE:-$HOME/workspace}
if [ -e "$to" ]; then echo "$to sudah ada, tidak diubah."; else cp -R "$repo/agent-workspace" "$to"; echo "Dibuat: $to"; fi
mkdir -p "$HOME/.local/bin"
ln -sf "$repo/bin/ws.mjs" "$HOME/.local/bin/ws"
echo "Perintah ws terpasang di $HOME/.local/bin"
