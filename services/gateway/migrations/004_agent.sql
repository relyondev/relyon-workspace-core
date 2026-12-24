alter table tasks add column agent text check (agent in ('claude','codex','antigravity'));
