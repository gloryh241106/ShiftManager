-- ShiftManager initial schema.
-- Source: PA3 Section 5.2 (Table 5.1, 17 tables) and Section 5.3 (Table 5.3, constraints and indexes).
-- Status values are stored in upper case, as stated in PA3 Section 5.2.
-- CHECK constraints are added only where PA3 lists the allowed values.

create extension if not exists pgcrypto;

-- Team, accounts and work-hour audit -----------------------------------------

create table teams (
  team_id    uuid primary key default gen_random_uuid(),
  team_name  varchar(100) not null,
  created_at timestamptz  not null default now()
);

-- user_id is the id of the Supabase Auth user (auth.users.id).
create table users (
  user_id   uuid primary key,
  team_id   uuid         not null references teams (team_id),
  email     varchar(255) not null unique,
  role      varchar(20)  not null check (role in ('EMPLOYEE', 'MANAGER', 'BOSS')),
  is_active boolean      not null default true
);

create table employee_profiles (
  employee_id              uuid primary key references users (user_id),
  full_name                varchar(100) not null,
  qualifications           jsonb        not null default '[]'::jsonb,
  target_hours_per_week    int          not null check (target_hours_per_week >= 0),
  history_verified_from    timestamptz  not null,
  history_verified_through timestamptz  not null,
  check (history_verified_through >= history_verified_from)
);

create table weekly_scheduling_cycles (
  cycle_id                    uuid primary key default gen_random_uuid(),
  team_id                     uuid        not null references teams (team_id),
  week_start_date             date        not null,
  thursday_cutoff_at          timestamptz not null,
  cycle_status                varchar(30) not null
    check (cycle_status in ('OPEN_FOR_AVAILABILITY', 'DRAFTING', 'PUBLISHED')),
  draft_generation_started_at timestamptz,
  unique (team_id, week_start_date)
);

create table work_hour_records (
  record_id      uuid primary key default gen_random_uuid(),
  employee_id    uuid        not null references employee_profiles (employee_id),
  interval_start timestamptz not null,
  interval_end   timestamptz not null,
  hour_type      varchar(20) not null check (hour_type in ('REGULAR', 'OVERTIME')),
  source         varchar(50) not null,
  recorded_at    timestamptz not null default now(),
  check (interval_end > interval_start)
);

-- Staffing slots and overtime consent ----------------------------------------

create table staffing_requirements (
  requirement_id     uuid primary key default gen_random_uuid(),
  team_id            uuid        not null references teams (team_id),
  week_start_date    date,
  shift_instance_id  varchar(64) not null,
  day_of_week        int         not null check (day_of_week between 1 and 7),
  shift_type         varchar(20) not null,
  shift_start_time   time        not null,
  shift_end_time     time        not null,
  position           varchar(50) not null,
  required_headcount int         not null check (required_headcount between 0 and 50),
  is_overtime        boolean     not null default false,
  location           varchar(100),
  duties             text,
  offered_terms      text
);

create table staffing_slots (
  slot_id           uuid primary key default gen_random_uuid(),
  team_id           uuid        not null references teams (team_id),
  requirement_id    uuid references staffing_requirements (requirement_id),
  shift_instance_id varchar(64) not null,
  week_start_date   date        not null,
  shift_date        date        not null,
  shift_type        varchar(20) not null,
  shift_start       timestamptz not null,
  shift_end         timestamptz not null,
  position          varchar(50) not null,
  slot_index        int         not null check (slot_index >= 0),
  is_overtime       boolean     not null default false,
  created_at        timestamptz not null default now(),
  check (shift_end > shift_start),
  unique (team_id, shift_instance_id, shift_date, shift_type, position, slot_index)
);

-- week_start_date is null for the employee's default weekly baseline (UC-03 A1).
create table availability_declarations (
  declaration_id  uuid primary key default gen_random_uuid(),
  employee_id     uuid        not null references employee_profiles (employee_id),
  week_start_date date,
  slot_matrix     jsonb       not null,
  submitted_at    timestamptz not null default now()
);

create table overtime_signups (
  signup_id              uuid primary key default gen_random_uuid(),
  slot_id                uuid        not null references staffing_slots (slot_id),
  employee_id            uuid        not null references employee_profiles (employee_id),
  shift_date             date        not null,
  interval_start         timestamptz not null,
  interval_end           timestamptz not null,
  offered_terms_snapshot text        not null,
  terms_version_hash     varchar(64) not null,
  consented_at           timestamptz not null,
  approval_status        varchar(20) not null
    check (approval_status in ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
  check (interval_end > interval_start)
);

-- Drafts, official versions and acknowledgements -----------------------------

create table published_schedule_versions (
  version_id      uuid primary key default gen_random_uuid(),
  team_id         uuid        not null references teams (team_id),
  week_start_date date        not null,
  version_number  int         not null check (version_number >= 1),
  published_by    uuid        not null references users (user_id),
  published_at    timestamptz not null default now(),
  is_current      boolean     not null default true,
  unique (team_id, week_start_date, version_number)
);

create table draft_schedules (
  draft_id           uuid primary key default gen_random_uuid(),
  team_id            uuid        not null references teams (team_id),
  week_start_date    date        not null,
  base_version_id    uuid references published_schedule_versions (version_id),
  draft_revision     int         not null check (draft_revision >= 1),
  draft_content_hash varchar(64) not null,
  snapshot_hash      varchar(64) not null,
  shortage_count     int         not null check (shortage_count >= 0),
  generated_at       timestamptz not null default now()
);

create table draft_assignments (
  draft_assignment_id uuid primary key default gen_random_uuid(),
  draft_id            uuid        not null references draft_schedules (draft_id) on delete cascade,
  slot_id             uuid        not null references staffing_slots (slot_id),
  employee_id         uuid        not null references employee_profiles (employee_id),
  shift_date          date        not null,
  shift_type          varchar(20) not null,
  position            varchar(50) not null,
  effective_start     timestamptz not null,
  effective_end       timestamptz not null,
  is_overtime         boolean     not null default false,
  check (effective_end > effective_start)
);

-- Assignments use half-open intervals [effective_start, effective_end).
create table shift_assignments (
  assignment_id   uuid primary key default gen_random_uuid(),
  version_id      uuid        not null references published_schedule_versions (version_id),
  slot_id         uuid        not null references staffing_slots (slot_id),
  employee_id     uuid        not null references employee_profiles (employee_id),
  shift_date      date        not null,
  shift_type      varchar(20) not null,
  position        varchar(50) not null,
  effective_start timestamptz not null,
  effective_end   timestamptz not null,
  is_overtime     boolean     not null default false,
  status          varchar(25) not null,
  check (effective_end > effective_start)
);

create table schedule_acknowledgements (
  ack_id          uuid primary key default gen_random_uuid(),
  version_id      uuid        not null references published_schedule_versions (version_id),
  employee_id     uuid        not null references employee_profiles (employee_id),
  status          varchar(20) not null
    check (status in ('PENDING', 'ACKNOWLEDGED', 'SUPERSEDED', 'NOT_REQUIRED')),
  acknowledged_at timestamptz,
  unique (version_id, employee_id)
);

-- Absence, coverage and replacement ------------------------------------------

create table absence_reports (
  report_id            uuid primary key default gen_random_uuid(),
  origin_assignment_id uuid        not null references shift_assignments (assignment_id),
  slot_id              uuid        not null references staffing_slots (slot_id),
  reported_by          uuid        not null references users (user_id),
  report_type          varchar(25) not null,
  absence_start        timestamptz not null,
  reason_category      varchar(50) not null,
  notes                text,
  reported_at          timestamptz not null default now()
);

create table coverage_requests (
  request_id           uuid primary key default gen_random_uuid(),
  origin_assignment_id uuid        not null unique references shift_assignments (assignment_id),
  slot_id              uuid        not null references staffing_slots (slot_id),
  uncovered_start      timestamptz not null,
  uncovered_end        timestamptz not null,
  status               varchar(30) not null
    check (status in ('UNRESOLVED', 'RESOLVED', 'CANCELLED', 'UNRESOLVED_AT_SHIFT_END')),
  created_at           timestamptz not null default now(),
  check (uncovered_end > uncovered_start)
);

create table replacement_offers (
  offer_id                uuid primary key default gen_random_uuid(),
  request_id              uuid        not null references coverage_requests (request_id),
  slot_id                 uuid        not null references staffing_slots (slot_id),
  candidate_id            uuid        not null references employee_profiles (employee_id),
  effective_start         timestamptz not null,
  effective_end           timestamptz not null,
  offered_terms_snapshot  text,
  terms_version_hash      varchar(64),
  consented_at            timestamptz,
  status                  varchar(20) not null
    check (status in ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'EXPIRED', 'CONFIRMED')),
  offered_at              timestamptz not null default now(),
  confirm_idempotency_key varchar(100),
  confirm_payload_hash    varchar(64),
  resulting_version_id    uuid references published_schedule_versions (version_id),
  check (effective_end > effective_start)
);

-- Indexes (PA3 Table 5.3) -----------------------------------------------------

create index idx_versions_team_week on published_schedule_versions (team_id, week_start_date);
create unique index uq_team_week_current_version
  on published_schedule_versions (team_id, week_start_date) where is_current;

create index idx_assignments_version_employee on shift_assignments (version_id, employee_id);
create index idx_acknowledgements_version_status on schedule_acknowledgements (version_id, status);

create unique index uq_open_coverage_per_slot_interval
  on coverage_requests (slot_id, uncovered_start, uncovered_end) where status = 'UNRESOLVED';

create index idx_offers_request on replacement_offers (request_id);
create index idx_offers_slot on replacement_offers (slot_id);
create unique index uq_single_active_offer_per_slot
  on replacement_offers (slot_id) where status in ('PENDING', 'ACCEPTED');
create unique index uq_offer_confirm_idempotency
  on replacement_offers (confirm_idempotency_key) where confirm_idempotency_key is not null;

-- The browser never reads business tables directly; only the Express API does (PA3 ADR-001).
-- Row level security with no policies blocks the anon and authenticated roles of the Supabase Data API.
alter table teams enable row level security;
alter table users enable row level security;
alter table employee_profiles enable row level security;
alter table weekly_scheduling_cycles enable row level security;
alter table work_hour_records enable row level security;
alter table staffing_requirements enable row level security;
alter table staffing_slots enable row level security;
alter table availability_declarations enable row level security;
alter table overtime_signups enable row level security;
alter table published_schedule_versions enable row level security;
alter table draft_schedules enable row level security;
alter table draft_assignments enable row level security;
alter table shift_assignments enable row level security;
alter table schedule_acknowledgements enable row level security;
alter table absence_reports enable row level security;
alter table coverage_requests enable row level security;
alter table replacement_offers enable row level security;
