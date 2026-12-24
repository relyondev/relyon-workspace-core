-- Alur kerja (3.7): definisi berversi, run, dan status tiap langkah.
-- Tiap langkah dijalankan sebagai task biasa, jadi status task tetap hanya berubah lewat tasks.ts.
create table workflows (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text not null default '',
  project text,
  steps jsonb not null,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Riwayat hanya bertambah. Memulihkan versi lama dicatat sebagai versi baru.
create table workflow_versions (
  workflow_id uuid not null references workflows(id) on delete cascade,
  version int not null,
  snapshot jsonb not null,
  note text not null default '',
  by text not null,
  created_at timestamptz not null default now(),
  primary key (workflow_id, version)
);
-- Run menyimpan salinan definisi, jadi mengubah alur saat run berjalan tidak mengacaukannya.
create table workflow_runs (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references workflows(id) on delete cascade,
  name text not null,
  version int not null,
  project text,
  steps jsonb not null,
  status text not null default 'running' check (status in ('running','completed','failed','cancelled')),
  by text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index workflow_runs_recent_idx on workflow_runs (workflow_id, started_at desc);
create index workflow_runs_active_idx on workflow_runs (status) where status = 'running';
create table workflow_run_steps (
  run_id uuid not null references workflow_runs(id) on delete cascade,
  step_id text not null,
  status text not null default 'pending' check (status in ('pending','running','completed','failed','skipped','cancelled')),
  task_id uuid references tasks(id) on delete set null,
  detail text not null default '',
  primary key (run_id, step_id)
);
