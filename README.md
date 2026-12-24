# Relyon Workspace

Pusat kendali pribadi Mike: dashboard, gateway, dan runtime agent. Terpasang di VPS Hostinger, akses lewat Tailscale. Status dan langkah berikutnya ada di `docs/HANDOFF.md`.

## Tentang repo ini

Repo ini publik dan hanya berisi kode. Dokumen operasional pribadi (serah-terima, rencana, alamat server) ada di repo privat terpisah, `relyon-workspace-docs`, yang di-clone ke `docs/` (folder itu diabaikan git di sini). `vendor/` adalah salinan lokal FounderOS (MIT) sebagai bahan porting dan tidak ikut repo ini; lihat `licenses/README.md`.

```bash
git clone https://github.com/relyondev/relyon-workspace-core.git
git clone https://github.com/relyondev/relyon-workspace-docs.git relyon-workspace-core/docs   # opsional, butuh akses ke repo privat
```

## Isi

| Folder | Isi |
|---|---|
| `contracts/` | OpenAPI v0, sumber tipe untuk UI |
| `services/gateway/` | REST + MCP, PostgreSQL, task, modul, akses, aktivitas |
| `apps/dashboard/` | Next.js: enam menu tetap, plus Terminal, Deploy, File, Machine, Secrets, Library |
| `services/mock/` | Worker simulasi; tidak menjalankan perintah apa pun |
| `agent-workspace/` | Contoh folder kerja bersama agent: aturan, Library, runbook deploy |
| `bin/ws.mjs` | CLI agent: secret, tool, dan Library |
| `integrations/` | Manifest modul. Ganti provider di sini, menu tetap |

## Jalankan (Docker)

```bash
cp .env.example .env        # isi POSTGRES_PASSWORD (huruf/angka) dan OWNER_PASSWORD (min. 12 karakter), SECRETS_KEY (openssl rand -base64 32)
docker compose up -d --build
```

1. Buka http://localhost:3000, login, lalu buat token peran **Worker** di menu Akses.
2. Isi `WORKER_TOKEN` di `.env`, lalu `docker compose --profile demo up -d`.
3. Kirim task berjudul "Deploy sesuatu". Worker akan bertanya dan menunggu jawaban.

Berhenti: `docker compose --profile demo down`. Data tetap ada di volume `postgres-data`.

## Sambungkan harness lokal

Buat token peran **Harness**, lalu untuk Claude Code:

```bash
claude mcp add --transport http workspace http://localhost:4100/mcp --header "Authorization: Bearer <token>"
```

ChatGPT dan Claude di web/HP belum bisa, karena butuh OAuth dan alamat publik.

## Machine, Terminal, dan File

1. Simpan private key tanpa passphrase di Secrets, jenis SSH key.
2. Tambah Machine. Untuk server tempat Docker ini berjalan, isi host `host.docker.internal`.
3. Cocokkan fingerprint (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` di server), lalu percayai.

Sesi terminal bertahan kalau `tmux` ada di server. Shell container butuh user SSH yang punya akses Docker.

## Agent Workspace

```bash
./bin/setup-agent-workspace.sh          # bikin ~/workspace dan memasang perintah ws
export WS_TOKEN=<token peran Agent>     # simpan di env user agent, bukan di repo
ws library collect && ws library link   # kumpulkan skill lama, lalu pasang ke semua harness
```

Agent memakai secret tanpa nilainya masuk chat: `ws secret run --project web --reason "deploy" -- docker compose up -d`. Mike mengonfirmasi di dashboard. Jalankan `ws` tanpa argumen untuk semua perintah.

## Tes

```bash
npm ci
TEST_DATABASE_URL=postgres://postgres@localhost:5432/workspace_test npm test   # database *_test dihapus dan dibuat ulang
npm run typecheck && npm run build
```

## Batas versi ini

- Task dan Deploy masih dikerjakan worker simulasi. Bridge ke herdr dan CLI asli belum dibuat.
- Belum ada OAuth untuk client web, Memory, dan pemasangan plugin lewat UI.
- Jangan dibuka ke internet. Di server, kosongkan `INSECURE_COOKIE` dan pakai HTTPS.
- Siapa pun yang bisa login ke dashboard praktis menguasai semua Machine.
