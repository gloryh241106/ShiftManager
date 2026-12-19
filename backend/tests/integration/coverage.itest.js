/**
 * Integration test of F02 -> F03 -> F04 through the HTTP API on the Supabase test project
 * (backend/.env.test, seeded with FX-BASE). Everything runs in one transaction that is rolled back.
 * Run: npm run test:integration
 */
const path = require('path');
const postgres = require('postgres');
const request = require('supertest');

const env = require('dotenv').config({ path: path.join(__dirname, '../../.env.test') }).parsed || {};
const { createApp } = require('../../src/app');

const HOUR = 3600 * 1000;
const WEEK_1 = '2027-03-01';
const WEEK_2 = '2027-03-08';
const ms = (value) => new Date(value).getTime();

let sql;
let tx;
let rollback;
let finished;
let app;
let users;
let nowMs = Date.parse('2027-02-26T12:00:00+07:00');

const as = (user, method, url, body) =>
  request(app)[method](`/api${url}`).set('Authorization', `Bearer ${user.user_id}`).send(body);
const user = (name) => users.find((u) => u.email.startsWith(`${name}@`));
const byId = (id) => users.find((u) => u.user_id === id);

async function rowsOf(weekStart) {
  const res = await as(user('mgr.a'), 'get', `/roster/team?weekStart=${weekStart}`);
  return res.body;
}

async function publishWeek(weekStart) {
  const manager = user('mgr.a');
  const { draft } = (await as(manager, 'post', `/scheduling/weeks/${weekStart}/draft`).expect(201)).body;
  return (
    await as(manager, 'post', `/scheduling/weeks/${weekStart}/publish`, {
      draftId: draft.draftId,
      draftRevision: draft.revision,
      draftContentHash: draft.contentHash,
      shortageConfirmed: true,
    }).expect(201)
  ).body;
}

/** Reports absences of the given rows until one has an eligible candidate. */
async function absenceWithCandidate(assignments, absenceStart) {
  for (const a of assignments) {
    const report = await as(byId(a.employee_id), 'post', '/coverage/absence', {
      assignmentId: a.assignment_id,
      reasonCategory: 'ILLNESS',
      absenceStart,
    }).expect(201);
    const requestId = report.body.request.request_id;
    const { candidates } = (await as(user('mgr.a'), 'get', `/coverage/requests/${requestId}/candidates`).expect(200)).body;
    if (candidates.length > 0) return { assignment: a, requestId, candidates };
  }
  throw new Error('No absence with an eligible candidate in this schedule.');
}

async function offerAndAccept({ requestId, candidates }, start, end) {
  const { offer } = (
    await as(user('mgr.a'), 'post', `/coverage/requests/${requestId}/offers`, {
      candidateId: candidates[0].userId,
      effectiveStart: start,
      effectiveEnd: end,
    }).expect(201)
  ).body;
  await as(byId(offer.candidate_id), 'post', `/coverage/offers/${offer.offer_id}/respond`, { status: 'ACCEPTED' }).expect(200);
  return offer;
}

const currentRows = (weekStart) => tx`
  select a.* from shift_assignments a join published_schedule_versions v on v.version_id = a.version_id
  where v.is_current and v.team_id = ${user('mgr.a').team_id} and v.week_start_date = ${weekStart}
  order by a.effective_start, a.slot_id, a.employee_id`;

beforeAll(async () => {
  if (!env.DATABASE_URL) throw new Error('backend/.env.test with DATABASE_URL is required.');
  sql = postgres(env.DATABASE_URL, { prepare: false, max: 1 });
  await new Promise((ready, fail) => {
    finished = sql
      .begin((t) => {
        // The API opens its own transactions; inside this one they become savepoints.
        tx = new Proxy(t, { get: (target, key) => (key === 'begin' ? (_mode, work) => t.savepoint(work) : target[key]) });
        ready();
        return new Promise((_resolve, reject) => {
          rollback = () => reject(new Error('ROLLBACK'));
        });
      })
      .catch((error) => {
        if (error.message !== 'ROLLBACK') fail(error);
      });
  });
  users = await tx`select user_id, email, role, team_id from users where is_active`;
  app = createApp({
    getSql: () => tx,
    now: () => nowMs,
    verifyToken: async (token) => ({ sub: token }),
    accounts: {
      findById: async (id) => {
        const u = byId(id);
        return u && { userId: u.user_id, teamId: u.team_id, role: u.role, email: u.email, isActive: true };
      },
    },
  });
  await publishWeek(WEEK_1);
  await publishWeek(WEEK_2);
});

afterAll(async () => {
  if (rollback) rollback();
  await finished;
  await sql?.end();
});

describe('F03 with two published weeks', () => {
  it('shows the next week by default and any published week on request', async () => {
    const employee = user('emp.a01');
    const byDefault = await as(employee, 'get', '/roster/my').expect(200);
    expect(byDefault.body.version.week_start).toBe(WEEK_1);
    expect(byDefault.body.weeks).toEqual(expect.arrayContaining([WEEK_1, WEEK_2]));
    const second = await as(employee, 'get', `/roster/my?weekStart=${WEEK_2}`).expect(200);
    expect(second.body.version.week_start).toBe(WEEK_2);
    await as(employee, 'get', '/roster/my?weekStart=2027-03-02').expect(400);
  });
});

describe('F04 replacement before the shift', () => {
  let absence;
  let offer;

  it('offers only candidates with 12 hours of rest (BR-03) and rejects the others', async () => {
    const rows = await currentRows(WEEK_1);
    absence = await absenceWithCandidate(rows);
    const { assignment, requestId, candidates } = absence;
    const rested = (id) =>
      rows
        .filter((r) => r.employee_id === id)
        .every(
          (r) =>
            ms(r.effective_start) - ms(assignment.effective_end) >= 12 * HOUR ||
            ms(assignment.effective_start) - ms(r.effective_end) >= 12 * HOUR,
        );
    expect(candidates.every((c) => rested(c.userId))).toBe(true);

    const tired = users.find((u) => u.role === 'EMPLOYEE' && u.team_id === assignment.team_id && !rested(u.user_id))
      || users.find((u) => rows.some((r) => r.employee_id === u.user_id) && !rested(u.user_id) && u.user_id !== assignment.employee_id);
    const rejected = await as(user('mgr.a'), 'post', `/coverage/requests/${requestId}/offers`, {
      candidateId: tired.user_id,
      effectiveStart: assignment.effective_start,
      effectiveEnd: assignment.effective_end,
    }).expect(422);
    expect(rejected.body.error.code).toBe('CONSTRAINT_VIOLATION');
  });

  it('publishes one new version and asks only the two affected Employees to acknowledge (BR-09)', async () => {
    const { assignment } = absence;
    offer = await offerAndAccept(absence, assignment.effective_start, assignment.effective_end);
    const confirmed = await as(user('mgr.a'), 'post', `/coverage/offers/${offer.offer_id}/confirm`, {}).expect(200);
    const repeated = await as(user('mgr.a'), 'post', `/coverage/offers/${offer.offer_id}/confirm`, {}).expect(200);
    expect(repeated.body).toEqual({ versionId: confirmed.body.versionId, idempotent: true });

    const pending = await tx`
      select employee_id from schedule_acknowledgements where version_id = ${confirmed.body.versionId} and status = 'PENDING'`;
    expect(pending.map((p) => p.employee_id).sort()).toEqual([assignment.employee_id, offer.candidate_id].sort());
    expect((await rowsOf(WEEK_1)).version.version_number).toBe(2);
  });

  it('confirms a second absence of the same week that was reported on an earlier version', async () => {
    const rows = (await currentRows(WEEK_1)).filter((r) => r.slot_id !== absence.assignment.slot_id);
    const reportedOnV2 = await absenceWithCandidate(rows.reverse());
    const third = await absenceWithCandidate(
      rows.filter((r) => ms(r.effective_start) < ms(reportedOnV2.assignment.effective_start) - 48 * HOUR
        && r.employee_id !== reportedOnV2.assignment.employee_id),
    );
    for (const item of [reportedOnV2, third]) {
      const o = await offerAndAccept(item, item.assignment.effective_start, item.assignment.effective_end);
      await as(user('mgr.a'), 'post', `/coverage/offers/${o.offer_id}/confirm`, {}).expect(200);
    }
    expect((await rowsOf(WEEK_1)).version.version_number).toBe(4);
  });

  it('shows the Employee the version that affects them and records one acknowledgement (UC-07)', async () => {
    const employee = byId(offer.candidate_id);
    const update = (await as(employee, 'get', `/roster/updates?weekStart=${WEEK_1}`).expect(200)).body;
    expect(update.acknowledgement.status).toBe('PENDING');
    const url = `/roster/versions/${update.version.version_id}/acknowledge`;
    const first = await as(employee, 'post', url).expect(200);
    nowMs += 60 * 1000;
    const again = await as(employee, 'post', url).expect(200);
    expect(again.body.acknowledged_at).toBe(first.body.acknowledged_at);
    const team = await rowsOf(WEEK_1);
    expect(team.employees.find((e) => e.user_id === employee.user_id).acknowledgement_status).toBe('ACKNOWLEDGED');
  });
});

describe('F04 during a running shift', () => {
  it('rejects a no-show before the shift starts (BR-08)', async () => {
    const [future] = await currentRows(WEEK_2);
    await as(user('mgr.a'), 'post', '/coverage/no-show', { assignmentId: future.assignment_id }).expect(400);
  });

  it('starts the replacement at the confirmation time and keeps the worked part (UC-09 A6)', async () => {
    const mornings = (await currentRows(WEEK_2)).filter((r) => r.shift_type === 'MORNING');
    let found;
    for (const day of [...new Set(mornings.map((r) => ms(r.effective_start)))]) {
      nowMs = day + 2 * HOUR; // 08:00
      const running = mornings.filter((r) => ms(r.effective_start) === day);
      found = await absenceWithCandidate(running, new Date(nowMs)).catch(() => null);
      if (found) break;
    }
    expect(found).toBeTruthy();
    const { assignment } = found;
    const offer = await offerAndAccept(found, new Date(nowMs), assignment.effective_end);
    nowMs += 2 * HOUR; // confirmed at 10:00
    await as(user('mgr.a'), 'post', `/coverage/offers/${offer.offer_id}/confirm`, {}).expect(200);

    const split = async () =>
      (await currentRows(WEEK_2))
        .filter((r) => r.slot_id === assignment.slot_id)
        .map((r) => [r.employee_id, ms(r.effective_start), ms(r.effective_end)]);
    const expected = [
      [assignment.employee_id, ms(assignment.effective_start), nowMs - 2 * HOUR],
      [offer.candidate_id, nowMs, ms(assignment.effective_end)],
    ];
    expect(await split()).toEqual(expected);

    // UC-05 A3: a later revision of the same week keeps the started shift exactly as it was.
    await publishWeek(WEEK_2);
    expect(await split()).toEqual(expected);
  });
});
