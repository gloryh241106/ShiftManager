-- Audit trail of Manager actions on accounts, staffing and overtime offers.
-- UC-02 (BR 6: actor, affected account, action, timestamp) and UC-04 (post-condition 3) need it,
-- but PA3 Table 5.1 has no table for it.

create table audit_logs (
  audit_id   uuid primary key default gen_random_uuid(),
  team_id    uuid        not null references teams (team_id),
  actor_id   uuid        not null references users (user_id),
  action     varchar(40) not null,
  target_id  uuid,
  details    jsonb       not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index idx_audit_team_time on audit_logs (team_id, created_at desc);

alter table audit_logs enable row level security;
