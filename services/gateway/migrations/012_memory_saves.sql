-- Memory bersama (4.2, 4.3). Riwayat simpan. Teks yang ditolak tidak disimpan di sini, hanya alasannya.
create table memory_saves (
  id uuid primary key default gen_random_uuid(),
  task_id uuid references tasks(id) on delete set null,
  by text not null, project text not null, kind text not null check (kind in ('keputusan','fakta')),
  document_id text, status text not null check (status in ('saved','rejected','failed','deleted')),
  reason text not null default '', at timestamptz not null default now()
);
create index memory_saves_at on memory_saves (at desc);
