create table terminals (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  machine_id uuid not null references machines(id) on delete cascade,
  container text,
  created_at timestamptz not null default now()
);
create table deployments (
  id uuid primary key default gen_random_uuid(),
  project text not null,
  machine_id uuid references machines(id) on delete set null,
  machine text not null,
  source text not null check (source in ('github','compose')),
  repo text,
  branch text,
  compose text,
  public boolean not null,
  domain text,
  push_repo text,
  auto_deploy boolean not null,
  task_id uuid not null references tasks(id),
  created_at timestamptz not null default now()
);
