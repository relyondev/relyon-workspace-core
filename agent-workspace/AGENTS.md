# Agent Workspace

Folder kerja bersama untuk Claude Code, Codex, dan Antigravity di VPS Mike. Jawab Mike dalam bahasa Indonesia yang langsung.

| Folder | Isi |
|---|---|
| `projects/<nama>/` | Satu folder per project. Kerja selalu di sini |
| `library/` | Skill, plugin, dan tool bersama |
| `deploy/RUNBOOK.md` | Alur deploy yang wajib diikuti |
| `.claude/`, `.codex/`, `.agents/` | Pengaturan tiap harness. Jangan ubah milik harness lain |

## Aturan

- Dua harness tidak mengedit working tree yang sama. Pakai `git worktree` kalau project-nya sama.
- Butuh secret: `ws secret run --project <nama> --reason "<alasan>" -- <perintah>`. Mike mengonfirmasi di dashboard. Jangan mencetak nilainya ke chat, log, atau commit.
- Menemukan credential baru di repo atau env: usulkan lewat `ws secret push`, lalu hapus dari repo.
- Sebelum bikin cara sendiri, cek `list_library`. Skill baru yang berguna simpan di `library/skills/<nama>/SKILL.md`, lalu jalankan `ws library link`.
- Project yang sudah ada (Note, Traefik, Tailscale, Porto X, Arcane, Hindsight) jangan diubah tanpa diminta Mike.
- Laporkan hasil aktual. "Live" hanya kalau sudah dites dari luar.
