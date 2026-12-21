/**
 * PA4 concurrency test cases (NFR-05) on the Supabase test project. Parallel requests need separate connections,
 * so this file commits its data in its own team and deletes that team afterwards.
 *
 * Test hook: another connection holds the team row lock until both requests wait for it, so they always overlap.
 */
const path = require('path');
const postgres = require('postgres');
const { need, createTeam, apiFor, publishPlan } = require('./team');
const { addDays, localTime } = require('../../src/modules/scheduling/week');

const RUNS = 10;
const NAME = 'Concurrency test team';
const WEEKS = ['2027-05-03', '2027-05-10', '2027-05-17', '2027-05-24'];
const clock = { ms: Date.parse('2027-04-30T09:00:00+07:00') };
const runs = Array.from({ length: RUNS }, (_, i) => i);

let sql;
let team;
let as;

/** Deletes every row of the teams that this file created, also those of an earlier run that was interrupted. */
async function removeTeams() {
  const teams = sql`select team_id from teams where team_name = ${NAME}`;
  const slots = sql`select slot_id from staffing_slots where team_id in (${teams})`;
  const versions = sql`select version_id from published_schedule_versions where team_id in (${teams})`;
  const users = sql`select user_id from users where team_id in (${teams})`;
  await sql`delete from replacement_offers where slot_id in (${slots})`;
  await sql`delete from coverage_requests where slot_id in (${slots})`;
  await sql`delete from absence_reports where slot_id in (${slots})`;
  await sql`delete from draft_schedules where team_id in (${teams})`;
  await sql`delete from schedule_acknowledgements where version_id in (${versions})`;
  await sql`delete from shift_assignments where version_id in (${versions})`;
  await sql`delete from published_schedule_versions where team_id in (${teams})`;
  await sql`delete from staffing_slots where team_id in (${teams})`;
  await sql`delete from staffing_requirements where team_id in (${teams})`;
  await sql`delete from weekly_scheduling_cycles where team_id in (${teams})`;
  await sql`delete from employee_profiles where employee_id in (${users})`;
  await sql`delete from users where team_id in (${teams})`;
  await sql`delete from teams where team_name = ${NAME}`;
}

beforeAll(async () => {
  const env = require('dotenv').config({ path: path.join(__dirname, '../../.env.test') }).parsed || {};
  if (!env.DATABASE_URL) throw new Error('backend/.env.test with DATABASE_URL is required.');
  sql = postgres(env.DATABASE_URL, { prepare: false, ssl: 'require', max: 8 });
  await removeTeams();
  team = await createTeam(sql, {
    name: NAME,
    employees: { e1: {}, e2: {}, e3: {}, e4: {} },
    needs: [1, 2, 3, 4, 5].map((day) => need(day, 'MORNING')),
  });
  as = apiFor(team, clock, () => sql);
});
afterAll(async () => {
  await removeTeams();
  await sql.end();
});

/** Starts all requests while the team row is locked and releases the lock when all of them wait for it. */
async function together(...requests) {
  let sent;
  await sql.begin(async (tx) => {
    await tx`select 1 from teams where team_id = ${team.teamId} for update`;
    const [{ pid }] = await tx`select pg_backend_pid() as pid`;
    sent = Promise.all(requests.map((send) => send().then((res) => res)));
    for (let waiting = 0; waiting < requests.length; ) {
      [{ waiting }] = await sql`
        with recursive blocked as (
          select a.pid from pg_stat_activity a where ${pid}::int = any(pg_blocking_pids(a.pid))
          union select a.pid from pg_stat_activity a join blocked b on b.pid = any(pg_blocking_pids(a.pid))
        ) select count(*)::int as waiting from blocked`;
    }
  });
  return sent;
}
const codes = (responses) => responses.map((r) => r.status).sort();
const PLAN = { 'D1-MORNING': 'e1', 'D2-MORNING': 'e1', 'D3-MORNING': 'e1', 'D4-MORNING': 'e1', 'D5-MORNING': 'e1' };

describe.each([
  ['TC-93', 'two simultaneous confirmations commit one replacement', WEEKS[0], WEEKS[1]],
  ['TC-94', 'of a confirmation and a cancellation only one takes effect', WEEKS[2], WEEKS[3]],
])('TC-113 and %s: %s', (testCase, _title, ...weeks) => {
  beforeAll(async () => {
    for (const week of weeks) await publishPlan(sql, team, week, PLAN);
  });

  it.each(runs)('run %i', async (run) => {
    const week = weeks[Math.floor(run / 5)];
    const shiftDate = addDays(week, run % 5);
    const rows = () => sql`
      select a.* from shift_assignments a join published_schedule_versions v on v.version_id = a.version_id
      where v.team_id = ${team.teamId} and v.is_current and a.shift_date = ${shiftDate}`;
    const [shift] = await rows();

    // TC-113: simultaneous and repeated identical reports.
    const report = () => as('e1', 'post', '/coverage/absence', { assignmentId: shift.assignment_id, reasonCategory: 'ILLNESS' });
    expect(codes(await together(report, report))).toEqual([200, 201]);
    const { request } = (await report().expect(200)).body;
    const [saved] = await sql`select
      (select count(*)::int from absence_reports where slot_id = ${shift.slot_id}) as reports,
      (select count(*)::int from coverage_requests where slot_id = ${shift.slot_id}) as requests`;
    expect(saved).toEqual({ reports: 1, requests: 1 });

    const candidateId = team.id('e2');
    const { offer } = (
      await as('mgr', 'post', `/coverage/requests/${request.request_id}/offers`, {
        candidateId,
        effectiveStart: new Date(localTime(shiftDate, '06:00')),
        effectiveEnd: new Date(localTime(shiftDate, '14:00')),
      }).expect(201)
    ).body;
    await as('e2', 'post', `/coverage/offers/${offer.offer_id}/respond`, { status: 'ACCEPTED' }).expect(200);
    const confirmWith = (idempotencyKey) => () =>
      as('mgr', 'post', `/coverage/offers/${offer.offer_id}/confirm`, { idempotencyKey });
    const keys = [`${offer.offer_id}-1`, `${offer.offer_id}-2`]; // two Manager sessions
    const cancel = () => as('mgr', 'post', `/coverage/offers/${offer.offer_id}/cancel`);

    const responses = await together(confirmWith(keys[0]), testCase === 'TC-93' ? confirmWith(keys[1]) : cancel);
    expect(codes(responses)).toEqual([200, 409]);
    const [{ status }] = await sql`select status from replacement_offers where offer_id = ${offer.offer_id}`;
    const holders = (await rows()).map((r) => r.employee_id);
    const replaced = await sql`
      select a.version_id from shift_assignments a join published_schedule_versions v on v.version_id = a.version_id
      where v.team_id = ${team.teamId} and v.is_current and a.slot_id = ${shift.slot_id} and a.employee_id = ${candidateId}`;
    if (testCase === 'TC-93') {
      expect(replaced).toHaveLength(1);
      // A retry of the request that succeeded returns the recorded result (PA3 Section 4.5).
      const winner = responses.findIndex((r) => r.status === 200);
      const retried = await confirmWith(keys[winner])().expect(200);
      expect(retried.body).toEqual({ versionId: responses[winner].body.versionId, idempotent: true });
    } else {
      expect(['CONFIRMED', 'CANCELLED']).toContain(status);
    }
    expect(holders).toEqual([status === 'CONFIRMED' ? candidateId : team.id('e1')]);
  });
});

it('TC-112: of two competing publications one becomes the only current version', async () => {
  const week = '2027-06-07';
  for (const number of [1, 2, 3]) {
    const { draft } = (await as('mgr', 'post', `/scheduling/weeks/${week}/draft`).expect(201)).body;
    const publish = () =>
      as('mgr', 'post', `/scheduling/weeks/${week}/publish`, {
        draftId: draft.draftId, draftRevision: draft.revision, draftContentHash: draft.contentHash, shortageConfirmed: true,
      });
    expect(codes(await together(publish, publish))).toEqual([201, 409]);
    const versions = await sql`
      select version_number from published_schedule_versions
      where team_id = ${team.teamId} and week_start_date = ${week} and is_current`;
    expect(versions).toEqual([{ version_number: number }]);
  }
});

it('TC-111: repeated and simultaneous acknowledgements keep one acknowledgement', async () => {
  const { versionId } = await publishPlan(sql, team, '2027-06-14', PLAN);
  const acknowledge = () => as('e1', 'post', `/roster/versions/${versionId}/acknowledge`).expect(200);
  const answers = await Promise.all([acknowledge(), acknowledge(), acknowledge(), acknowledge()]);
  clock.ms += 60 * 1000;
  answers.push(await acknowledge());
  expect(new Set(answers.map((r) => r.body.acknowledged_at)).size).toBe(1);
  const rows = await sql`
    select status from schedule_acknowledgements where version_id = ${versionId} and employee_id = ${team.id('e1')}`;
  expect(rows).toEqual([{ status: 'ACKNOWLEDGED' }]);
});
