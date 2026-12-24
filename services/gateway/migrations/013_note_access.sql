-- Note untuk agent (4.8). Satu halaman induk; hanya halaman yang ditautkan langsung di sana yang boleh dibaca agent.
create table note_access (
  one boolean primary key default true check (one),
  workspace_id uuid not null, root_id text not null, updated_at timestamptz not null default now()
);
