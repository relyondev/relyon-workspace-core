#!/usr/bin/env bash
# Mematikan dan menghapus stack uji. Hanya menyentuh yang dibuat up.sh: unit workspace-bridge-uji,
# container uji-gw dan uji-pg, serta folder ~/uji. Produksi tidak disentuh.
set -euo pipefail
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
systemctl --user stop workspace-bridge-uji 2>/dev/null || true
rm -f "$HOME/.config/systemd/user/workspace-bridge-uji.service"
systemctl --user daemon-reload
docker rm -f uji-gw uji-pg >/dev/null 2>&1 || true
if [ "${1:-}" = "--hapus-data" ]; then rm -rf "$HOME/uji"; echo "folder ~/uji dihapus"; fi
docker ps -a --format '{{.Names}}' | grep -E '^uji-' || echo "container uji sudah bersih"
