#!/bin/sh
# Dump database Workspace, dicek bisa dibaca, simpan 14 terakhir. Isi Secrets tetap terenkripsi;
# SECRETS_KEY tidak ikut dan harus disimpan terpisah.
set -eu
umask 077
cd "$(dirname "$0")/.."
to=${BACKUP_DIR:-$HOME/backups/workspace-core}
mkdir -p "$to"
file=$to/workspace-$(date -u +%Y%m%dT%H%M%SZ).dump
docker compose exec -T postgres pg_dump -U postgres -d workspace -Fc > "$file.tmp"
docker compose exec -T postgres pg_restore -l < "$file.tmp" | grep -q 'TABLE DATA public tasks' || { rm -f "$file.tmp"; echo "Backup rusak, dibuang."; exit 1; }
mv "$file.tmp" "$file"
( cd "$to" && sha256sum "$(basename "$file")" > "$(basename "$file").sha256" )
ls -1t "$to"/workspace-*.dump | tail -n +15 | while read -r old; do rm -f "$old" "$old.sha256"; done
echo "$file"
