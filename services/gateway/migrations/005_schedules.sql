create table schedules (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  kind text not null check (kind in ('agent','backup','server','summary')),
  cron text not null,
  timezone text not null default 'Asia/Jakarta',
  title text,
  body text not null default '',
  project text,
  agent text check (agent in ('claude','codex','antigravity')),
  enabled boolean not null default true,
  next_at timestamptz,
  created_at timestamptz not null default now(),
  check (kind <> 'agent' or title is not null)
);
create table schedule_runs (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null references schedules(id) on delete cascade,
  due_at timestamptz not null,
  trigger text not null check (trigger in ('jadwal','susulan','manual')),
  status text not null default 'running' check (status in ('running','ok','failed')),
  detail text not null default '',
  task_id uuid references tasks(id) on delete set null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (schedule_id, due_at)
);
create index schedule_runs_recent_idx on schedule_runs (schedule_id, started_at desc);
insert into schedules (name, kind, cron) values
  ('Cek backup', 'backup', '15 8 * * *'), ('Cek kesehatan server', 'server', '*/30 * * * *'), ('Ringkasan pagi', 'summary', '0 7 * * *');
