#!/bin/sh
# Absolute path and home folder: a cloned project must not be able to swap in its own server.
cd "$HOME" || exit 1
exec "$(command -v node)" "$(npm root -g)/@hostinger/mcp/src/servers/all.js"
