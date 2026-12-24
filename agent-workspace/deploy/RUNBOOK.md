# Runbook deploy

Isi task berasal dari form Deploy: sumber, project, akses publik, domain, push GitHub, auto deploy.

## Kapan bertanya ke Mike

Hanya kalau: nama project atau domain sudah dipakai, deploy akan mengganti data atau volume yang ada, Compose meminta akses di luar project, atau ada secret yang belum tersimpan. Selain itu lanjut sampai selesai.

## Urutan

1. **Siapkan.** Buat `projects/<project>/`. Sumber GitHub: clone branch yang diminta. Sumber Compose: simpan sebagai `compose.yaml`. Baca README, Dockerfile, dan `.env.example`.
2. **Cek server.** `docker compose ls`, `docker ps`, sisa RAM dan disk. Pastikan nama project dan domain belum dipakai.
3. **Compose.** Pakai yang ada di repo kalau layak. Kalau tidak ada, buat. Wajib: `name: <project>`, image dengan tag jelas, `restart: unless-stopped`, volume bernama untuk data, `mem_limit`, dan healthcheck. Database tidak pernah membuka port ke luar.
4. **Akses.**
   - Tidak publik: tanpa `ports`, atau hanya `127.0.0.1`.
   - Publik dengan domain: tanpa `ports`; pakai label Traefik di bawah.
   - Publik tanpa domain: buka satu port aplikasi saja dan sebutkan alamatnya di hasil.
5. **DNS.** Domain di Hostinger: tambah record A lewat tool Hostinger. Tambah satu record itu saja, jangan ganti seluruh zona. Domain di luar Hostinger: tulis record yang harus Mike pasang.
6. **Secret.** Ambil lewat `ws secret run` atau `ws secret pull`. File env masuk `.gitignore`.
7. **Jalankan.** `docker compose config -q`, lalu `docker compose up -d --build`. Tunggu healthcheck.
8. **Tes.** Buka URL dari luar server, cek TLS dan halaman utama. Container hidup belum berarti berhasil.
9. **GitHub.** Kalau diminta: `gh repo create <repo> --private`, periksa tidak ada secret di commit, lalu push.
10. **Auto deploy.** Kalau diminta: workflow GitHub Actions yang masuk lewat SSH memakai kunci khusus project, lalu menjalankan `docker compose up -d --build`. Uji dengan satu push kecil.
11. **Lapor.** URL, commit atau tag, hasil tes, letak folder, dan cara rollback.

## Label Traefik

Network dan resolver ini sesuai Traefik di Hostinger per 22 Desember 2026. Cek ulang di server lain.

```yaml
services:
  web:
    networks: [default, proxy]
    labels:
      traefik.enable: "true"
      traefik.docker.network: router_proxy-net
      traefik.http.routers.<project>.rule: Host(`<domain>`)
      traefik.http.routers.<project>.entrypoints: websecure
      traefik.http.routers.<project>.tls.certresolver: letsencrypt
      traefik.http.services.<project>.loadbalancer.server.port: "<port container>"
networks:
  proxy:
    external: true
    name: router_proxy-net
```

## Rollback

Sebelum mengganti versi, catat commit dan image yang sedang jalan. Kalau tes gagal, kembalikan ke versi itu dan laporkan. Jangan pernah `docker compose down -v`.
