#!/bin/sh
# Pulihkan satu dump ke database kosong yang terpisah, bandingkan jumlah baris, lalu buang.
set -eu
cd "$(dirname "$0")/.."
dump=${1:-$(ls -1t "$HOME"/backups/workspace-core/workspace-*.dump | head -1)}
( cd "$(dirname "$dump")" && sha256sum -c --quiet "$(basename "$dump").sha256" )
name=workspace-restore-test
trap 'docker rm -f $name >/dev/null 2>&1' EXIT
docker rm -f $name >/dev/null 2>&1 || true
docker run -d --name $name --network none --memory 384m -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=workspace postgres:16-alpine >/dev/null
i=0; until docker exec $name psql -h 127.0.0.1 -U postgres -d workspace -c 'select 1' >/dev/null 2>&1; do i=$((i+1)); [ $i -lt 40 ] || exit 1; sleep 1; done
docker exec -i $name pg_restore -U postgres -d workspace --exit-on-error --no-owner < "$dump"
q="select string_agg(t||'='||n, ' ' order by t) from (select table_name t, (xpath('/row/c/text()', query_to_xml('select count(*) c from public.'||quote_ident(table_name), false, true, '')))[1]::text n from information_schema.tables where table_schema='public') x"
echo "Hasil restore: $(docker exec $name psql -U postgres -d workspace -Atc "$q")"
echo "Yang aktif   : $(docker compose exec -T postgres psql -U postgres -d workspace -Atc "$q")"
