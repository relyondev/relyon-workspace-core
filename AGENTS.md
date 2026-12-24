# Aturan untuk coding agent

- Baca `docs/Workspace_Plan_v3.md` (repo dokumen privat yang di-clone ke `docs/`, lihat README) dan `contracts/openapi.yaml` dulu.
- Lane A (Codex): `contracts/`, `services/gateway/`. Lane B (Claude Code): `apps/dashboard/`. Lane C (Antigravity): `integrations/`, `services/bridge/`.
- Perubahan `contracts/` hanya lewat lane A. Setelahnya jalankan `npm run gen`.
- Status task hanya berubah lewat `services/gateway/src/tasks.ts`. REST dan MCP memanggil fungsi yang sama.
- Hanya pemilik yang boleh menjawab task `blocked`. Jangan beri scope itu ke client.
- Nilai secret tidak boleh keluar lewat MCP, log, activity, atau pesan error. Jalurnya hanya `redeem` ke CLI `ws` dan `reveal` untuk pemilik.
- Perintah SSH di gateway selalu teks tetap. Nilai dari request harus lolos pola ketat dulu.
- Data dummy saja. Jangan commit secret, token, atau memory pribadi.
- Sebelum PR: `npm test`, `npm run typecheck`, `npm run build`. Laporkan hasil aktual.
- Deploy Workspace ke VPS boleh lewat `bin/deploy-core.sh` selama masih di Plan v3. Selain itu butuh go-ahead Mike.
