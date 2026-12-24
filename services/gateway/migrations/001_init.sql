create table tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null default '',
  project text,
  status text not null default 'queued'
    check (status in ('queued','running','blocked','completed','failed','cancelled')),
  question text,
  answer text,
  result text,
  error text,
  source text not null,
  worker text,
  idempotency_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, idempotency_key)
);
create index tasks_status_idx on tasks (status, created_at);

create table activity (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text not null,
  action text not null,
  target text,
  detail text,
  outcome text not null check (outcome in ('ok','denied','error'))
);

create table clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  token_hash text not null unique,
  scopes text[] not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create unique index clients_active_name_idx on clients (name) where revoked_at is null;

create table owner_sessions (
  token_hash text primary key,
  expires_at timestamptz not null
);

create table module_state (
  id text primary key,
  enabled boolean not null default true
);

create table runtime_sessions (
  id text primary key,
  worker text not null,
  harness text not null,
  state text not null check (state in ('working','blocked','idle')),
  task_id uuid references tasks(id) on delete set null,
  last_output text not null default '',
  seen_at timestamptz not null default now()
);
