-- Review perubahan (3.4). Task dengan review = true bekerja di branch sendiri, dan hanya masuk
-- branch utama project kalau pemilik menyetujuinya. Keputusannya dicatat di sini, riwayat hanya bertambah.
alter table tasks add column review boolean not null default false;
create table task_reviews (
  id bigserial primary key,
  task_id uuid not null references tasks(id) on delete cascade,
  decision text not null check (decision in ('approved','rejected','revision')),
  note text not null default '',
  by text not null,
  merged_commit text,
  at timestamptz not null default now()
);
create index task_reviews_task_idx on task_reviews (task_id, id desc);
