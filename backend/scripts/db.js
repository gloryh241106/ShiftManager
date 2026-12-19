/**
 * Database tasks for the dev and test Supabase projects (PA4 Section 2.5).
 *
 *   node scripts/db.js migrate          apply supabase/migrations/*.sql not applied yet
 *   node scripts/db.js reset --yes      empty every public table and delete the @shiftmanager.test Auth users
 *   node scripts/db.js seed [fixture]   load a fixture (default tests/fixtures/fx-base.json) into an empty database
 *
 * Add "--env test" to use backend/.env.test (the Supabase test project) instead of backend/.env.
 * Needs: DATABASE_URL, SUPABASE_URL, SUPABASE_SECRET_KEY (server only) and SEED_PASSWORD.
 */
const fs = require('fs');
const path = require('path');
const postgres = require('postgres');

const [command, ...rawArgs] = process.argv.slice(2);
const envIndex = rawArgs.indexOf('--env');
const envName = envIndex >= 0 ? rawArgs[envIndex + 1] : '';
const args = envIndex >= 0 ? rawArgs.filter((_, i) => i !== envIndex && i !== envIndex + 1) : rawArgs;
const envFile = path.join(__dirname, '..', envName ? `.env.${envName}` : '.env');
if (!fs.existsSync(envFile)) {
  console.error(`ERROR: ${envFile} not found`);
  process.exit(1);
}
require('dotenv').config({ path: envFile });

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'supabase', 'migrations');
const DEFAULT_FIXTURE = path.join(__dirname, '..', 'tests', 'fixtures', 'fx-base.json');
const TEST_DOMAIN = '@shiftmanager.test';

function requireEnv(...names) {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(`Missing in backend/.env: ${missing.join(', ')}`);
  }
}

function connect() {
  requireEnv('DATABASE_URL');
  return postgres(process.env.DATABASE_URL, { prepare: false, max: 1, onnotice: () => {} });
}

// --- Supabase Auth admin API -------------------------------------------------

async function authAdmin(method, route, body) {
  requireEnv('SUPABASE_URL', 'SUPABASE_SECRET_KEY');
  const key = process.env.SUPABASE_SECRET_KEY;
  const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin${route}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  if (!response.ok) {
    const message = (data && (data.msg || data.message || data.error_description)) || response.statusText;
    const error = new Error(`Auth admin ${method} ${route}: ${response.status} ${message}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function listTestAuthUsers() {
  const found = [];
  for (let page = 1; ; page += 1) {
    const data = await authAdmin('GET', `/users?page=${page}&per_page=200`);
    const users = data.users || [];
    found.push(...users.filter((u) => (u.email || '').endsWith(TEST_DOMAIN)));
    if (users.length < 200) return found;
  }
}

// --- Commands -----------------------------------------------------------------

async function migrate() {
  const sql = connect();
  try {
    await sql`create schema if not exists supabase_migrations`;
    await sql`create table if not exists supabase_migrations.schema_migrations (
      version text primary key, statements text[], name text)`;
    const applied = new Set((await sql`select version from supabase_migrations.schema_migrations`).map((r) => r.version));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const [version, ...rest] = file.replace(/\.sql$/, '').split('_');
      if (applied.has(version)) continue;
      const ddl = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await sql.begin(async (tx) => {
        await tx.unsafe(ddl);
        await tx`insert into supabase_migrations.schema_migrations (version, name) values (${version}, ${rest.join('_')})`;
      });
      console.log(`applied ${file}`);
    }
    console.log('migrations up to date');
  } finally {
    await sql.end();
  }
}

async function reset(args) {
  if (!args.includes('--yes')) {
    throw new Error('reset deletes all data. Run it again with --yes to confirm.');
  }
  const sql = connect();
  try {
    const tables = await sql`select tablename from pg_tables where schemaname = 'public' order by tablename`;
    if (tables.length > 0) {
      const list = tables.map((t) => `public."${t.tablename}"`).join(', ');
      await sql.unsafe(`truncate ${list} restart identity cascade`);
    }
    console.log(`emptied ${tables.length} tables`);
  } finally {
    await sql.end();
  }
  const users = await listTestAuthUsers();
  for (const user of users) {
    await authAdmin('DELETE', `/users/${user.id}`);
  }
  console.log(`deleted ${users.length} Auth users (*${TEST_DOMAIN})`);
}

async function createOrUpdateAuthUser(email, password, existing) {
  const current = existing.get(email);
  if (current) {
    await authAdmin('PUT', `/users/${current.id}`, { password, email_confirm: true });
    return current.id;
  }
  const created = await authAdmin('POST', '/users', { email, password, email_confirm: true });
  return created.id;
}

async function seedPublishedSchedules(tx) {
  // F03/F04 fallback only: F02 normally supplies the published schedules.
  // This is a hard-coded ISO date (YYYY-MM-DD) and should be changed as a unit with
  // the fallback published timestamps below.
  const weekStart = '2026-12-21';
  const teams = await tx`select team_id, team_name from teams order by team_name`;
  const managers = await tx`select user_id, team_id from users where role='MANAGER'`;
  const employees = await tx`
    select u.user_id,u.team_id,p.full_name
    from users u join employee_profiles p on p.employee_id=u.user_id
    where u.role='EMPLOYEE' and u.is_active=true
    order by u.team_id,p.full_name`;
  const requirements = await tx`
    select * from staffing_requirements where week_start_date is null order by team_id,day_of_week,shift_start_time`;

  function timeText(value) {
    if (!value) return '00:00';
    const text = String(value);
    return text.includes(':') ? text.slice(0, 5) : text;
  }

  for (const team of teams) {
    const manager = managers.find((row) => row.team_id === team.team_id);
    if (!manager) continue;
    const teamEmployees = employees.filter((row) => row.team_id === team.team_id);
    if (teamEmployees.length === 0) continue;
    const teamRequirements = requirements.filter((row) => row.team_id === team.team_id);

    const slots = [];
    for (const requirement of teamRequirements) {
      const dayOffset = requirement.day_of_week - 1;
      const shiftDate = new Date(`${weekStart}T00:00:00+07:00`);
      shiftDate.setDate(shiftDate.getDate() + dayOffset);
      const dateText = shiftDate.toISOString().slice(0, 10);
      const startText = timeText(requirement.shift_start_time);
      const endText = timeText(requirement.shift_end_time);
      const start = new Date(`${dateText}T${startText}:00+07:00`);
      const end = new Date(`${dateText}T${endText}:00+07:00`);
      if (end <= start) end.setDate(end.getDate() + 1);
      for (let slotIndex = 0; slotIndex < requirement.required_headcount; slotIndex += 1) {
        const [slot] = await tx`
          insert into staffing_slots (
            team_id,requirement_id,shift_instance_id,week_start_date,shift_date,
            shift_type,shift_start,shift_end,position,slot_index,is_overtime
          ) values (
            ${team.team_id},${requirement.requirement_id},${requirement.shift_instance_id},
            ${weekStart},${dateText},${requirement.shift_type},${start},${end},
            ${requirement.position},${slotIndex},${requirement.is_overtime}
          ) returning slot_id`;
        slots.push({
          ...slot,
          requirement,
          shift_date: dateText,
          effective_start: start,
          effective_end: end,
        });
      }
    }

    const [previousVersion] = await tx`
      insert into published_schedule_versions (
        team_id,week_start_date,version_number,published_by,published_at,is_current
      ) values (${team.team_id},${weekStart},1,${manager.user_id},${new Date('2026-12-18T17:00:00+07:00')},false)
      returning version_id`;
    const [currentVersion] = await tx`
      insert into published_schedule_versions (
        team_id,week_start_date,version_number,published_by,published_at,is_current
      ) values (${team.team_id},${weekStart},2,${manager.user_id},${new Date('2026-12-19T17:00:00+07:00')},true)
      returning version_id`;

    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      const previousEmployee = teamEmployees[i % teamEmployees.length];
      await tx`
        insert into shift_assignments (
          version_id,slot_id,employee_id,shift_date,shift_type,position,effective_start,effective_end,is_overtime,status
        ) values (
          ${previousVersion.version_id},${slot.slot_id},${previousEmployee.user_id},
          ${slot.shift_date},${slot.requirement.shift_type},${slot.requirement.position},
          ${slot.effective_start},${slot.effective_end},${slot.requirement.is_overtime},'PUBLISHED'
        )`;
    }

    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      const employee = i === 0 ? teamEmployees[0] : teamEmployees[(i + 1) % teamEmployees.length];
      const assignmentPosition = i === 0 ? 'QC_INSPECTOR' : slot.requirement.position;
      await tx`
        insert into shift_assignments (
          version_id,slot_id,employee_id,shift_date,shift_type,position,effective_start,effective_end,is_overtime,status
        ) values (
          ${currentVersion.version_id},${slot.slot_id},${employee.user_id},
          ${slot.shift_date},${slot.requirement.shift_type},${assignmentPosition},
          ${slot.effective_start},${slot.effective_end},${slot.requirement.is_overtime},'PUBLISHED'
        )`;
    }
    for (const employee of teamEmployees) {
      await tx`
        insert into schedule_acknowledgements (version_id,employee_id,status,acknowledged_at)
        values (${previousVersion.version_id},${employee.user_id},'ACKNOWLEDGED',${new Date('2026-12-18T18:00:00+07:00')})`;
      await tx`
        insert into schedule_acknowledgements (version_id,employee_id,status)
        values (${currentVersion.version_id},${employee.user_id},'PENDING')`;
    }
  }
}

async function seed(args) {
  requireEnv('SEED_PASSWORD');
  const fixturePath = args.find((a) => !a.startsWith('--')) || DEFAULT_FIXTURE;
  const fx = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  const sql = connect();
  try {
    const [{ count }] = await sql`select count(*)::int as count from teams`;
    if (count > 0) {
      throw new Error('The database already has data. Run "npm run db:reset -- --yes" first.');
    }

    const existing = new Map((await listTestAuthUsers()).map((u) => [u.email, u]));
    const userIds = new Map();
    for (const account of fx.accounts) {
      userIds.set(account.email, await createOrUpdateAuthUser(account.email, process.env.SEED_PASSWORD, existing));
    }
    console.log(`Auth users ready: ${userIds.size}`);

    await sql.begin(async (tx) => {
      const teamIds = new Map();
      for (const team of fx.teams) {
        const [row] = await tx`insert into teams (team_name) values (${team.team_name}) returning team_id`;
        teamIds.set(team.ref, row.team_id);
      }
      const appUsers = fx.accounts.filter((a) => a.role).map((a) => ({
        user_id: userIds.get(a.email),
        team_id: teamIds.get(a.team),
        email: a.email,
        role: a.role,
        is_active: a.is_active,
      }));
      await tx`insert into users ${tx(appUsers)}`;

      const profiles = fx.employee_profiles.map(({ email, qualifications, ...rest }) => ({
        employee_id: userIds.get(email),
        qualifications: tx.json(qualifications),
        ...rest,
      }));
      await tx`insert into employee_profiles ${tx(profiles)}`;

      const requirements = fx.staffing_requirements.map(({ team, ...rest }) => ({ team_id: teamIds.get(team), ...rest }));
      await tx`insert into staffing_requirements ${tx(requirements)}`;

      const declarations = fx.availability_declarations.map(({ email, slot_matrix, ...rest }) => ({
        employee_id: userIds.get(email),
        slot_matrix: tx.json(slot_matrix),
        ...rest,
      }));
      await tx`insert into availability_declarations ${tx(declarations)}`;
      await seedPublishedSchedules(tx);
    });

    // PA4 Section 2.5 entry criterion: row counts match the fixture file.
    const expected = {
      teams: fx.teams.length,
      users: fx.accounts.filter((a) => a.role).length,
      employee_profiles: fx.employee_profiles.length,
      staffing_requirements: fx.staffing_requirements.length,
      availability_declarations: fx.availability_declarations.length,
    };
    let ok = true;
    for (const [table, want] of Object.entries(expected)) {
      const [{ n }] = await sql`select count(*)::int as n from ${sql(table)}`;
      console.log(`${n === want ? 'OK  ' : 'FAIL'} ${table}: ${n} rows (fixture ${want})`);
      ok = ok && n === want;
    }
    if (!ok) throw new Error('Row counts do not match the fixture.');
    console.log(`${fx.id} seeded`);
  } finally {
    await sql.end();
  }
}

const commands = { migrate, reset, seed };
if (!commands[command]) {
  console.error('Usage: node scripts/db.js <migrate|reset|seed> [--env test] [options]');
  process.exit(1);
}
const projectRef = (process.env.SUPABASE_URL || '').replace(/^https:\/\//, '').split('.')[0];
console.log(`target: ${path.basename(envFile)} (project ${projectRef || 'unknown'})`);
commands[command](args).catch((error) => {
  console.error(`ERROR: ${error.message}`);
  process.exit(1);
});
