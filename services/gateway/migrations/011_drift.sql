-- Drift (4.7). Hasil penilaian pasangan catatan yang mungkin bertentangan. Isi memory tidak disalin ke sini.
create table drift_verdicts (
  bank text not null, pair text not null,
  verdict text not null check (verdict in ('conflict','ok')),
  reason text not null default '', by text not null, at timestamptz not null default now(),
  primary key (bank, pair)
);
create table drift_checks (
  task_id uuid primary key references tasks(id) on delete cascade,
  bank text not null, pairs jsonb not null, applied boolean not null default false,
  at timestamptz not null default now()
);
