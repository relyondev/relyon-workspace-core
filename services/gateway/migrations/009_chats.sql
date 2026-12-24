-- Percakapan (3.6). Task hanya menyimpan jawaban terakhir, jadi tiap pesan dicatat di sini dan tidak pernah ditimpa.
create table task_messages (
  id bigserial primary key,
  task_id uuid not null references tasks(id) on delete cascade,
  role text not null check (role in ('user','agent')),
  kind text not null check (kind in ('prompt','question','answer','result','error')),
  author text not null,
  body text not null,
  at timestamptz not null default now()
);
create index task_messages_task_idx on task_messages (task_id, id);
-- Task yang dikirim bersamaan ke beberapa agent punya group_id yang sama.
alter table tasks add column group_id uuid;
-- Task lama: isi yang masih tersimpan dijadikan pesan, supaya percakapannya tidak kosong.
insert into task_messages (task_id, role, kind, author, body, at)
  select id, 'user', 'prompt', source, case when body = '' then title else title || E'\n\n' || body end, created_at from tasks;
insert into task_messages (task_id, role, kind, author, body, at)
  select id, 'agent', case when result is not null then 'result' else 'error' end, coalesce(worker, 'agent'), coalesce(result, error), updated_at from tasks where coalesce(result, error) is not null;
