#!/usr/bin/env bash
# Menyalakan stack uji terisolasi di server (user agent): Postgres sementara, gateway di 127.0.0.1:4199,
# dan satu bridge uji. Tidak menyentuh database atau gateway produksi.
# Kredensial uji dibuat acak, disimpan di ~/uji/uji.env (mode 600), dan tidak pernah dicetak.
set -euo pipefail
U="$HOME/uji"; mkdir -p "$U/workspace" "$HOME/.config/systemd/user"; umask 077
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
IMG=$(docker inspect workspace-core-gateway-1 --format '{{.Config.Image}}')

if [ ! -f "$U/uji.env" ]; then
  printf 'PGPASS=%s\nOWNER_PASSWORD=%s\nSECRETS_KEY=%s\n' "$(openssl rand -hex 16)" "$(openssl rand -hex 16)" "$(openssl rand -base64 32)" > "$U/uji.env"
fi
set -a; . "$U/uji.env"; set +a

systemctl --user stop workspace-bridge-uji 2>/dev/null || true
docker rm -f uji-gw uji-pg >/dev/null 2>&1 || true
docker run -d --name uji-pg --memory 256m -e POSTGRES_PASSWORD="$PGPASS" -e POSTGRES_DB=workspace_uji \
  -p 127.0.0.1:55432:5432 postgres:16-alpine >/dev/null
# -h 127.0.0.1: saat init Postgres hanya mendengar di socket unix, jadi cek TCP menunggu server yang sebenarnya.
for _ in $(seq 1 40); do docker exec uji-pg pg_isready -h 127.0.0.1 -U postgres -d workspace_uji >/dev/null 2>&1 && break; sleep 1; done

docker run -d --name uji-gw --memory 256m --network host \
  -e PORT=4199 -e INSECURE_COOKIE=1 -e LIBRARY_DIR=/library \
  -e DATABASE_URL="postgres://postgres:$PGPASS@127.0.0.1:55432/workspace_uji" \
  -e OWNER_PASSWORD="$OWNER_PASSWORD" -e SECRETS_KEY="$SECRETS_KEY" \
  -v /docker/workspace-core/agent-workspace/library:/library:ro "$IMG" >/dev/null
for _ in $(seq 1 40); do curl -fsS -m 2 http://127.0.0.1:4199/health >/dev/null 2>&1 && break; sleep 1; done
curl -fsS -m 2 http://127.0.0.1:4199/health >/dev/null || { echo "gateway uji tidak sehat"; docker logs --tail 15 uji-gw 2>&1 | grep -viE 'password|secret|key' ; exit 1; }

# BRIDGE_JS=/path/bridge.mjs menguji bridge yang belum di-merge. Bawaannya: bridge di checkout produksi.
# Worker uji: client dengan scope minimum, token ditulis ke bridge.env.
node "$U/tests/uji/mkworker.mjs"

cat > "$HOME/.config/systemd/user/workspace-bridge-uji.service" <<UNIT
[Unit]
Description=Bridge uji (gateway uji terisolasi, bukan produksi)
After=paseo.service
Wants=paseo.service
[Service]
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
EnvironmentFile=%h/uji/bridge.env
ExecStart=/usr/bin/node ${BRIDGE_JS:-/docker/workspace-core/services/bridge/bridge.mjs}
Restart=always
RestartSec=3
UNIT
systemctl --user daemon-reload
systemctl --user start workspace-bridge-uji
sleep 2
printf 'bridge uji: '; systemctl --user is-active workspace-bridge-uji
echo "stack uji siap (gateway 127.0.0.1:4199)"
