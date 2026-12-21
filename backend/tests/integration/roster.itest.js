/**
 * PA4 test cases of F03 through the HTTP API on the Supabase test project.
 * Each test starts from the same team and is rolled back to a savepoint.
 */
const { openTestTransaction } = require('./setup');
const { need, createTeam, apiFor, publishPlan } = require('./team');
const { changesBetween } = require('../../src/modules/roster/changes');

const WEEK = '2027-05-03';
const clock = { ms: Date.parse('2027-04-30T09:00:00+07:00') };

let db;
let tx;
let team;
let as;

beforeAll(async () => {
  db = await openTestTransaction();
  tx = db.tx;
  const employees = Object.fromEntries(['e1', 'e2', 'e3', 'e4', 'e5', 'e6'].map((key) => [key, {}]));
  team = await createTeam(tx, { employees, needs: [1, 2, 3, 4, 5].map((day) => need(day, 'MORNING')) });
  as = apiFor(team, clock, () => tx);
});
afterAll(() => db?.close());
beforeEach(() => tx`savepoint test_case`);
afterEach(() => tx`rollback to savepoint test_case`);

/** One Morning shift per weekday, Monday first. */
const plan = (...names) => Object.fromEntries(names.map((name, i) => [`D${i + 1}-MORNING`, name]));
const FIRST = plan('e1', 'e2', 'e3', 'e4', 'e5');
const publishFirst = () => publishPlan(tx, team, WEEK, FIRST);

const statuses = async (versionId) => {
  const rows = await tx`select employee_id, status from schedule_acknowledgements where version_id = ${versionId}`;
  return Object.fromEntries(rows.map((r) => [team.keyOf(r.employee_id), r.status]));
};
const updates = async (who) => (await as(who, 'get', `/roster/updates?weekStart=${WEEK}`).expect(200)).body;
const roster = async (who) => (await as(who, 'get', `/roster/team?weekStart=${WEEK}`).expect(200)).body;
const acknowledge = (who, versionId) => as(who, 'post', `/roster/versions/${versionId}/acknowledge`).expect(200);
const rowsOf = (versionId, who) => tx`
  select slot_id, position, effective_start, effective_end from shift_assignments
  where version_id = ${versionId} and employee_id = ${team.id(who)} order by effective_start`;
const times = (rows) => rows.map((r) => [r.slot_id, new Date(r.effective_start).getTime()]);

it('TC-25: an Employee sees only the own shifts of the latest official version', async () => {
  const { versionId } = await publishPlan(tx, team, WEEK, plan('e1', 'e2', 'e1', 'e2', 'e1'));
  const { body } = await as('e1', 'get', `/roster/my?weekStart=${WEEK}`).expect(200);
  expect(body.version.version_id).toBe(versionId);
  expect(body.assignments).toHaveLength(3);
  expect(times(body.assignments)).toEqual(times(await rowsOf(versionId, 'e1')));
});

it('TC-26: a Manager sees the roster of the own team only', async () => {
  const other = await createTeam(tx, { name: 'Other team', employees: { o1: {} }, needs: [need(1, 'MORNING')] });
  await publishPlan(tx, other, WEEK, { 'D1-MORNING': 'o1' });
  await publishFirst();
  for (const query of ['', `&teamId=${other.teamId}`]) {
    const { body } = await as('mgr', 'get', `/roster/team?weekStart=${WEEK}${query}`).expect(200);
    expect(body.employees.map((e) => team.keyOf(e.user_id)).sort()).toEqual(['e1', 'e2', 'e3', 'e4', 'e5', 'e6']);
    expect(body.assignments.every((a) => team.keyOf(a.employee_id))).toBe(true);
  }
  await as('mgr', 'get', '/roster/boss-overview').expect(403);
});

it('TC-28: a draft is not shown to Employees', async () => {
  await as('mgr', 'post', `/scheduling/weeks/${WEEK}/draft`).expect(201);
  for (const who of ['e1', 'e2', 'e3', 'e4', 'e5', 'e6']) {
    const { body } = await as(who, 'get', `/roster/my?weekStart=${WEEK}`).expect(200);
    expect(body).toMatchObject({ weeks: [], version: null, assignments: [] });
  }
});

it('TC-36 and TC-37: the first publication is Pending for assigned Employees and Not Required for the others', async () => {
  const { versionId } = await publishFirst();
  expect(await statuses(versionId)).toEqual({
    e1: 'PENDING', e2: 'PENDING', e3: 'PENDING', e4: 'PENDING', e5: 'PENDING', e6: 'NOT_REQUIRED',
  });
  const { employees } = await roster('mgr');
  expect(employees.filter((e) => e.acknowledgement_status === 'PENDING')).toHaveLength(5);
  const boss = (await as('boss', 'get', `/roster/boss-overview?weekStart=${WEEK}`).expect(200)).body;
  expect(boss.teams.find((t) => t.team_id === team.teamId)).toMatchObject({ pending_acknowledgements: 5, assigned_slots: 5, required_slots: 5, absences: 0,
  });
  const workload = boss.workload.filter((w) => w.team_id === team.teamId).map((w) => [w.full_name, w.hours, w.nights]);
  expect(workload).toEqual([['e1', 8, 0], ['e2', 8, 0], ['e3', 8, 0], ['e4', 8, 0], ['e5', 8, 0], ['e6', 0, 0]]);

  // Rule c-03: a second version that changes only e5 and e6 leaves the others Not Required.
  const second = await publishPlan(tx, team, WEEK, plan('e1', 'e2', 'e3', 'e4', 'e6'));
  expect(await statuses(second.versionId)).toEqual({
    e1: 'NOT_REQUIRED', e2: 'NOT_REQUIRED', e3: 'NOT_REQUIRED', e4: 'NOT_REQUIRED', e5: 'PENDING', e6: 'PENDING',
  });
});

it('TC-35: viewing the schedule does not acknowledge it', async () => {
  const { versionId } = await publishFirst();
  await as('e1', 'get', `/roster/my?weekStart=${WEEK}`).expect(200);
  expect((await updates('e1')).acknowledgement.status).toBe('PENDING');
  expect((await statuses(versionId)).e1).toBe('PENDING');
});

it('TC-38 and TC-39: a later change is Pending, and the older unacknowledged version is Superseded', async () => {
  const first = await publishFirst();
  await acknowledge('e1', first.versionId);
  const second = await publishPlan(tx, team, WEEK, plan('e2', 'e1', 'e3', 'e4', 'e5')); // e1 and e2 exchange shifts
  expect(await statuses(second.versionId)).toMatchObject({ e1: 'PENDING', e2: 'PENDING', e3: 'NOT_REQUIRED' });
  expect(await statuses(first.versionId)).toMatchObject({ e1: 'ACKNOWLEDGED', e2: 'SUPERSEDED', e3: 'PENDING' });
  const { employees } = await roster('mgr');
  expect(employees.find((e) => e.user_id === team.id('e1')).acknowledgement_status).toBe('PENDING');
  await as('e2', 'post', `/roster/versions/${first.versionId}/acknowledge`).expect(409);
});

it('TC-32: shows the cumulative changes since the acknowledged version and keeps version 2 in the history', async () => {
  const first = await publishFirst();
  await acknowledge('e3', first.versionId);
  const second = await publishPlan(tx, team, WEEK, plan('e1', 'e2', 'e6', 'e3', 'e5')); // Wednesday moves to Thursday
  const third = await publishPlan(tx, team, WEEK, plan('e1', 'e2', 'e6', 'e4', 'e3')); // Thursday moves to Friday
  const shown = await updates('e3');
  expect(shown).toMatchObject({ comparedWithVersion: 1, version: { version_number: 3 }, acknowledgement: { status: 'PENDING' } });
  const expected = changesBetween(await rowsOf(first.versionId, 'e3'), await rowsOf(third.versionId, 'e3'));
  expect(shown.changes.map((c) => [c.slot_id, c.type])).toEqual(expected.map((c) => [c.slot_id, c.type]));
  expect(shown.changes.map((c) => c.type)).toEqual(['CANCELLED', 'NEW']);

  const history = (await as('e3', 'get', `/roster/my?weekStart=${WEEK}&version=2`).expect(200)).body;
  expect(history.versions.map((v) => v.version_number)).toEqual([3, 2, 1]);
  expect(history.version).toMatchObject({ version_id: second.versionId, is_current: false });
  expect(times(history.assignments)).toEqual(times(await rowsOf(second.versionId, 'e3')));
  await as('e3', 'get', `/roster/my?weekStart=${WEEK}&version=9`).expect(404);
});

it('TC-33: an Employee without a change sees an empty list for the latest version', async () => {
  const first = await publishFirst();
  await acknowledge('e1', first.versionId);
  await publishPlan(tx, team, WEEK, plan('e1', 'e2', 'e3', 'e4', 'e6'));
  expect(await updates('e1')).toMatchObject({
    version: { version_number: 2 }, changes: [], comparedWithVersion: 1, acknowledgement: { status: 'NOT_REQUIRED' },
  });
  // e2 still has to acknowledge version 1, so that update stays visible.
  expect(await updates('e2')).toMatchObject({ version: { version_number: 1 }, acknowledgement: { status: 'PENDING' } });
});
