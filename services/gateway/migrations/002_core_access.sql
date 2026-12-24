create table vault_check (only_row boolean primary key default true check (only_row), sealed bytea not null);

create table secrets (
  id uuid primary key default gen_random_uuid(),
  project text not null,
  name text not null,
  kind text not null check (kind in ('api_key','env','token','password','ssh_key')),
  sealed bytea not null,
  note text not null default '',
  version int not null default 1,
  updated_by text not null,
  updated_at timestamptz not null default now(),
  unique (project, name)
);

create table secret_requests (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients(id),
  client text not null,
  action text not null check (action in ('read','push')),
  project text not null,
  names text[] not null,
  reason text not null,
  sealed bytea,
  status text not null default 'pending' check (status in ('pending','approved','denied','used','saved')),
  once boolean,
  expires_at timestamptz not null default now() + interval '1 day',
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index secret_requests_pending_idx on secret_requests (created_at) where status = 'pending';

create table machines (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  host text not null,
  port int not null default 22 check (port between 1 and 65535),
  username text not null,
  secret_id uuid not null references secrets(id) on delete restrict,
  fingerprint text,
  created_at timestamptz not null default now()
);
