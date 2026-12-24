#!/bin/sh
# Pasang versi terbaru Workspace di server ini. Kalau tidak sehat, versi lama dikembalikan.
# Jalankan sebagai user agent: bin/deploy-core.sh
set -eu
cd "$(dirname "$0")/.."
health() { docker compose ps --format '{{.Health}}' | grep -c '^healthy$' || true; }
ready() { i=0; while [ $i -lt 40 ]; do [ "$(health)" -ge 3 ] && return 0; i=$((i+1)); sleep 3; done; return 1; }
old=$(sed -n 's/^IMAGE_TAG=//p' .env)
git pull -q --ff-only
tag=$(git rev-parse --short=12 HEAD)
for name in gateway dashboard; do
  case $name in gateway) file=services/gateway/Dockerfile;; *) file=apps/dashboard/Dockerfile;; esac
  image=ghcr.io/relyondev/relyon-workspace-$name:$tag
  docker image inspect "$image" >/dev/null 2>&1 || nice -n 15 docker build -q -f "$file" -t "$image" .
done
use() { sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$1/" .env; docker compose up -d --no-build --remove-orphans; }
if use "$tag" && ready; then echo "Aktif: $tag"; else
  docker compose logs --tail 20 gateway dashboard || true
  if [ -n "$old" ] && [ "$old" != "$tag" ]; then echo "Gagal, kembali ke $old"; use "$old" || true; fi
  exit 1
fi
# Simpan dua versi terakhir saja.
for name in gateway dashboard; do docker images --format '{{.Tag}}' "ghcr.io/relyondev/relyon-workspace-$name" | grep -vxF -e "$tag" -e "$old" | while read -r t; do docker image rm "ghcr.io/relyondev/relyon-workspace-$name:$t" >/dev/null || true; done; done
