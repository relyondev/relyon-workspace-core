# Kode pihak ketiga

| Bagian | Sumber | Lisensi |
| --- | --- | --- |
| `apps/dashboard/app/glass.css`, `apps/dashboard/components/dot-number.tsx` | [Bennettxai/FounderOS](https://github.com/Bennettxai/FounderOS), tag `v3-nextjs` (commit `aa85483`), `app/globals.css` dan `components/g/` | MIT, teks di `FounderOS-MIT.txt` |
| `services/gateway/src/workflow-graph.ts`, aturan versi di `services/gateway/src/workflows.ts` | Aturannya diadaptasi dari `lib/workflow-graph.ts` dan `lib/db.ts` (`workflowVersions.record`) di repo yang sama, tag `v3-nextjs`: satu langkah awal, semua langkah tersambung, satu induk per langkah, versi hanya bertambah kalau isinya berubah. Kodenya ditulis ulang, bukan disalin | MIT, teks di `FounderOS-MIT.txt` |
| Font Geist dan Geist Mono | `@fontsource-variable/*` | OFL-1.1 |
| `vendor/founderos-v3/` (salinan lokal, tidak ikut repo publik) | Repo dan tag yang sama, tanpa font Brockmann dan logo | MIT, `vendor/founderos-v3/LICENSE` |

Jangan mengambil file dari branch `main` repo itu. Komponen Glass di sana ditandai "All rights reserved. Proprietary", terpisah dari versi MIT ini. Logo dan nama FounderOS juga tidak dipakai.
