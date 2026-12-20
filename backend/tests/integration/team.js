/** A separate test team, so that these tests do not wait for the row locks of Team A and Team B in other files. */
const crypto = require('crypto');
const request = require('supertest');
const { createApp } = require('../../src/app');
const repo = require('../../src/modules/scheduling/repository');
const { createAccountRepository } = require('../../src/modules/identity/accountRepository');

const OP = 'MACHINE_OPERATOR';
const QC = 'QC_INSPECTOR';
const SHIFTS = { MORNING: ['06:00', '14:00'], AFTERNOON: ['14:00', '22:00'], NIGHT: ['22:00', '06:00'] };

/** One staffing requirement of the weekly template, or of one week when `week` is given. */
const need = (day, shift, headcount = 1, extra = {}) => ({ day, shift, headcount, position: OP, times: SHIFTS[shift], week: null, ...extra });

async function createTeam(sql, { name = 'Test team', employees, needs }) {
  const [{ team_id: teamId }] = await sql`insert into teams (team_name) values (${name}) returning team_id`;
  const tag = teamId.slice(0, 8);
  const accounts = [
    { key: 'mgr', role: 'MANAGER' },
    { key: 'boss', role: 'BOSS' },
    ...Object.entries(employees).map(([key, options]) => ({ key, role: 'EMPLOYEE', ...options })),
  ].map((a) => ({ ...a, userId: crypto.randomUUID() }));
  await sql`insert into users ${sql(
    accounts.map((a) => ({ user_id: a.userId, team_id: teamId, email: `${a.key}.${tag}@example.test`, role: a.role })),
  )}`;
  const people = accounts.filter((a) => a.role === 'EMPLOYEE');
  await sql`insert into employee_profiles ${sql(
    people.map((a) => ({
      employee_id: a.userId,
      full_name: a.key,
      qualifications: sql.json(a.qualifications || [OP]),
      target_hours_per_week: 40,
      history_verified_from: '2026-01-01T00:00:00+07:00',
      history_verified_through: a.verified || '2027-12-31T00:00:00+07:00',
    })),
  )}`;
  const declared = people.filter((a) => a.availability);
  if (declared.length > 0) {
    await sql`insert into availability_declarations ${sql(
      declared.map((a) => ({ employee_id: a.userId, week_start_date: null, slot_matrix: sql.json(a.availability) })),
    )}`;
  }
  if (needs.length > 0) {
    await sql`insert into staffing_requirements ${sql(
      needs.map((n) => ({
        team_id: teamId,
        week_start_date: n.week,
        shift_instance_id: n.instance || `D${n.day}-${n.shift}`,
        day_of_week: n.day,
        shift_type: n.shift,
        shift_start_time: n.times[0],
        shift_end_time: n.times[1],
        position: n.position,
        required_headcount: n.headcount,
      })),
    )}`;
  }
  const ids = new Map(accounts.map((a) => [a.key, a.userId]));
  return { teamId, id: (key) => ids.get(key), keyOf: (userId) => accounts.find((a) => a.userId === userId)?.key };
}

/** Calls the API as a member of the team. `clock.ms` is the server time. */
function apiFor(team, clock, getSql, deps = {}) {
  const app = createApp({
    getSql,
    now: () => clock.ms,
    verifyToken: async (token) => ({ sub: token }),
    accounts: createAccountRepository(getSql),
    ...deps,
  });
  return (who, method, url, body) =>
    request(app)[method](`/api${url}`).set('Authorization', `Bearer ${team.id(who)}`).send(body);
}

/** Publishes the saved draft of the week and expects `status`; the shortage is confirmed unless `body` says otherwise. */
async function publish(as, week, status = 201, body = {}) {
  const { draft } = (await as('mgr', 'get', `/scheduling/weeks/${week}`).expect(200)).body;
  const res = await as('mgr', 'post', `/scheduling/weeks/${week}/publish`, {
    draftId: draft.draftId,
    draftRevision: draft.revision,
    draftContentHash: draft.contentHash,
    shortageConfirmed: true,
    ...body,
  }).expect(status);
  return res.body;
}

/**
 * Pre-condition: an official version with exactly the given people, { 'D1-MORNING': 'e1', ... }; other positions stay
 * uncovered. It uses the code of the publication service without generating a draft, which saves many requests.
 */
async function publishPlan(sql, team, week, plan) {
  const slots = await repo.ensureSlots(sql, team.teamId, week, await repo.requirementsFor(sql, team.teamId, week));
  const rows = slots
    .map((slot) => ({ ...slot, employeeId: team.id(plan[`D${slot.dayOfWeek}-${slot.shiftType}`]) }))
    .filter((row) => row.employeeId);
  const previous = await repo.currentVersion(sql, team.teamId, week);
  const version = await repo.publishVersion(sql, {
    teamId: team.teamId,
    weekStart: week,
    managerId: team.id('mgr'),
    rows,
    previous,
    previousAssignments: previous ? await repo.versionAssignments(sql, previous.version_id) : [],
  });
  return { versionId: version.version_id, versionNumber: version.version_number };
}

/** A client on which every statement that contains `text` fails with a database error (fault injection). */
function failing(sql, text) {
  return new Proxy(sql, {
    apply: (target, self, args) =>
      args[0]?.raw && args[0].join('?').includes(text) ? target`select 1/0` : Reflect.apply(target, self, args),
    get: (target, key) =>
      key === 'begin' ? (mode, work) => target.begin(mode, (inner) => work(failing(inner, text))) : target[key],
  });
}

module.exports = { OP, QC, need, createTeam, apiFor, publish, publishPlan, failing };
