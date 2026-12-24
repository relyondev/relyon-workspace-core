-- Notifikasi HP (3.10). Antreannya adalah tabel activity; di sini hanya tujuan dan posisi terakhir yang sudah terkirim.
create table notify_target (
  one boolean primary key default true check (one),
  chat_id bigint not null, label text not null default '', kinds text[] not null,
  last_id bigint not null, last_sent_at timestamptz, last_error text, created_at timestamptz not null default now()
);
