-- Pemakaian token per hari (3.1). Tiap mesin mengirim rangkuman dari log lokalnya, hanya angka.
create table usage_daily (
  machine text not null,
  day date not null,
  harness text not null check (harness in ('claude','codex')),
  model text not null,
  input bigint not null default 0,
  output bigint not null default 0,
  cache_read bigint not null default 0,
  cache_write bigint not null default 0,
  requests int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (machine, day, harness, model)
);
create index usage_daily_day_idx on usage_daily (day);
