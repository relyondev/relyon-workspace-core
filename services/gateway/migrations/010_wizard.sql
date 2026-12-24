-- Wizard (3.5). Satu permintaan dipecah agent perencana, lalu dijalankan sebagai alur setelah disetujui pemilik.
create table wizard_plans (
  task_id uuid primary key references tasks(id) on delete cascade,
  request text not null,
  workflow_id uuid references workflows(id) on delete set null,
  run_id uuid references workflow_runs(id) on delete set null,
  started_at timestamptz,
  created_at timestamptz not null default now()
);
