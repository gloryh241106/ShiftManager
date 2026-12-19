/**
 * Integration test of UC-02, UC-03, UC-04 and FR-22 through the HTTP API on the Supabase test project.
 * It uses Team B only, so it can run next to coverage.itest.js. Everything is rolled back.
 */
const crypto = require('crypto');
const request = require('supertest');
const { createApp } = require('../../src/app');
const { createAccountRepository } = require('../../src/modules/identity/accountRepository');
const { openTestTransaction } = require('./setup');

const WEEK = '2026-12-21';
const NEXT_WEEK = '2026-12-28';
const MONDAY_MORNING = { dayOfWeek: 1, shiftType: 'MORNING', position: 'MACHINE_OPERATOR' };

let db;
let tx;
let app;
let users;
let nowMs = Date.parse('2026-12-16T09:00:00+07:00'); // Wednesday; FX-BASE hours are verified through 13/12
const removed = [];
let nextAuthId;
const authAdmin = {
  invite: async () => ({ userId: nextAuthId, token: 'token-1', type: 'invite' }),
  recovery: async () => ({ token: 'token-2', type: 'recovery' }),
  remove: async (id) => removed.push(id),
};

const id = (name) => users.find((u) => u.email.startsWith(`${name}@`)).user_id;
const as = (name, method, url, body) =>
  request(app)[method](`/api${url}`).set('Authorization', `Bearer ${name.includes('-') ? name : id(name)}`).send(body);

const matrixOf = (value, changes = {}) =>
  Object.fromEntries(
    [1, 2, 3, 4, 5, 6, 7].map((d) => [d, { MORNING: value, AFTERNOON: value, NIGHT: value, ...changes[d] }]),
  );

/** All cells of the grid with 0, except the given ones. */
async function cellsWith(...changes) {
  const { body } = await as('mgr.b', 'get', `/staffing/${WEEK}`).expect(200);
  return body.week.map((c) => {
    const change = changes.find((x) => x.dayOfWeek === c.dayOfWeek && x.shiftType === c.shiftType && x.position === c.position);
    return { ...c, headcount: change ? change.headcount : 0 };
  });
}

beforeAll(async () => {
  db = await openTestTransaction();
  tx = db.tx;
  users = await tx`select user_id, email, team_id from users`;
  app = createApp({
    getSql: () => tx,
    now: () => nowMs,
    verifyToken: async (token) => ({ sub: token }),
    accounts: createAccountRepository(() => tx),
    authAdmin,
  });
});

afterAll(() => db?.close());

describe('UC-03 availability', () => {
  it('asks for confirmation when every shift is Unavailable (AC-28)', async () => {
    const body = { matrix: matrixOf('UNAVAILABLE') };
    const warned = await as('emp.b01', 'put', `/availability/${WEEK}`, body).expect(409);
    expect(warned.body.error.code).toBe('ALL_UNAVAILABLE');
    expect((await as('emp.b01', 'get', `/availability/${WEEK}`)).body.submitted).toBe(false);
    await as('emp.b01', 'put', `/availability/${WEEK}`, { ...body, confirmAllUnavailable: true }).expect(200);
    const reset = await as('emp.b01', 'delete', `/availability/${WEEK}`).expect(200); // UC-03 A1
    expect(reset.body.submitted).toBe(false);
  });

  it('rejects an incomplete matrix and roles other than Employee', async () => {
    await as('emp.b01', 'put', `/availability/${WEEK}`, { matrix: { 1: { MORNING: 'AVAILABLE' } } }).expect(400);
    await as('mgr.b', 'get', '/availability').expect(403);
  });

  it('accepts Thursday 23:59:59 and rejects Friday 00:00:00, keeping the saved declaration (AC-27, TC-60)', async () => {
    const start = nowMs;
    nowMs = Date.parse('2026-12-17T23:59:59+07:00');
    const saved = matrixOf('AVAILABLE', { 1: { MORNING: 'UNAVAILABLE' } });
    await as('emp.b02', 'put', `/availability/${WEEK}`, { matrix: saved }).expect(200);
    nowMs = Date.parse('2026-12-18T00:00:00+07:00');
    const late = await as('emp.b02', 'put', `/availability/${WEEK}`, { matrix: matrixOf('PREFER_NOT') }).expect(409);
    expect(late.body.error.code).toBe('CUTOFF_PASSED');
    const shown = (await as('emp.b02', 'get', `/availability/${WEEK}`).expect(200)).body;
    expect(shown).toMatchObject({ submitted: true, editable: false, matrix: saved });
    nowMs = start;
  });
});

describe('UC-04 staffing', () => {
  it('accepts 0, 1 and 50 and names the cells with -1, 51 or 1.5 (AC-30, TC-62, TC-63)', async () => {
    for (const headcount of [0, 1, 50]) {
      const cells = await cellsWith({ ...MONDAY_MORNING, headcount });
      const { body } = await as('mgr.b', 'put', `/staffing/${NEXT_WEEK}`, { cells }).expect(200);
      expect(body.week).toContainEqual({ ...MONDAY_MORNING, headcount });
    }
    for (const headcount of [-1, 51, 1.5, null, '2']) {
      const cells = await cellsWith({ ...MONDAY_MORNING, headcount });
      const { body } = await as('mgr.b', 'put', `/staffing/${NEXT_WEEK}`, { cells }).expect(400);
      expect(body.error.details.invalidCells).toEqual([MONDAY_MORNING]);
    }
    expect((await as('mgr.b', 'get', `/staffing/${NEXT_WEEK}`)).body.week).toContainEqual({ ...MONDAY_MORNING, headcount: 50 });
    await as('emp.b01', 'get', `/staffing/${WEEK}`).expect(403);
  });

  it('keeps the slots of a week that gets its own configuration after they were created', async () => {
    const before = (await as('mgr.b', 'get', `/scheduling/weeks/${WEEK}`).expect(200)).body.slots;
    expect(before.length).toBeGreaterThan(1);
    const cells = await cellsWith({ ...MONDAY_MORNING, headcount: 1 });
    await as('mgr.b', 'put', `/staffing/${WEEK}`, { cells }).expect(200);
    const after = (await as('mgr.b', 'get', `/scheduling/weeks/${WEEK}`).expect(200)).body.slots;
    expect(after).toHaveLength(1);
    expect(before.map((s) => s.slotId)).toContain(after[0].slotId);
  });
});

describe('FR-22 voluntary overtime', () => {
  const offerBody = {
    date: WEEK, startTime: '14:00', endTime: '18:00', position: 'MACHINE_OPERATOR', headcount: 1,
    location: 'Line 2', duties: 'Machine Operator', note: '300% (example)',
  };
  let offer;
  let slotId;
  let draft;

  const offersOf = async (name) => (await as(name, 'get', `/overtime/${WEEK}`).expect(200)).body.offers;
  const assign = (employee, slot) =>
    as('mgr.b', 'put', `/scheduling/weeks/${WEEK}/draft/slots/${slot}`, { employeeId: employee && id(employee), draftRevision: draft.draft.revision });
  const signUp = (name, body = { agreed: true, termsHash: offer.termsHash }) =>
    as(name, 'put', `/overtime/offers/${offer.offerId}/signup`, body);
  const decide = (signup, decision) =>
    as('mgr.b', 'put', `/overtime/offers/${offer.offerId}/signups/${signup.signupId}`, { decision });

  it('posts an offer next to the ordinary shifts and rejects one over 4 hours', async () => {
    const long = await as('mgr.b', 'post', '/overtime/offers', { ...offerBody, endTime: '18:01' }).expect(400);
    expect(Object.keys(long.body.error.details.fields)).toEqual(['endTime']);
    await as('emp.b01', 'post', '/overtime/offers', offerBody).expect(403);
    await as('mgr.b', 'post', '/overtime/offers', offerBody).expect(201);
    [offer] = await offersOf('emp.b01');
    const terms = { ...offerBody };
    delete terms.headcount; // only the Manager sees it
    expect(offer).toMatchObject({ ...terms, signup: null });
    expect(await offersOf('emp.a01')).toEqual([]); // another team
  });

  it('records consent once and shows it to the Manager, not to other Employees (AC-44)', async () => {
    await signUp('emp.b01', { agreed: false, termsHash: offer.termsHash }).expect(400);
    await signUp('emp.b01').expect(200);
    await signUp('emp.b01').expect(200);
    const [row] = await tx`select * from overtime_signups where employee_id = ${id('emp.b01')}`;
    expect(JSON.parse(row.offered_terms_snapshot)).toMatchObject({ location: 'Line 2', note: '300% (example)' });
    const [{ signups }] = await offersOf('mgr.b');
    expect(signups).toHaveLength(1);
    expect(signups[0]).toMatchObject({ status: 'PENDING', termsCurrent: true, assigned: false, reasons: [] });
    expect((await offersOf('emp.b02'))[0].signup).toBeNull();
  });

  it('blocks a pending sign-up, then assigns the approved one right after the Morning shift (AC-45, AC-46, TC-69)', async () => {
    draft = (await as('mgr.b', 'post', `/scheduling/weeks/${WEEK}/draft`).expect(201)).body;
    slotId = draft.slots.find((s) => s.isOvertime).slotId;
    const morning = draft.slots.find((s) => !s.isOvertime).slotId;
    expect(draft.metrics.uncoveredSlotIds).toContain(slotId);
    const blocked = await assign('emp.b01', slotId).expect(422);
    expect(blocked.body.error.details.reasons).toEqual(['OVERTIME_CONSENT']);

    const [{ signups }] = await offersOf('mgr.b');
    await decide(signups[0], 'APPROVED').expect(200);
    draft = (await assign('emp.b01', morning).expect(200)).body;
    draft = (await assign('emp.b01', slotId).expect(200)).body; // 8 + 4 hours in one working period
    expect(draft.metrics.uncoveredSlotIds).toEqual([]);
  });

  it('needs a new sign-up and approval after the terms changed (BR-07, TC-68)', async () => {
    const old = offer;
    await as('mgr.b', 'put', `/overtime/offers/${offer.offerId}`, { ...offerBody, location: 'Line 3' }).expect(200);
    const stale = await as('mgr.b', 'post', `/scheduling/weeks/${WEEK}/publish`, {
      draftId: draft.draft.draftId, draftRevision: draft.draft.revision, draftContentHash: draft.draft.contentHash,
    }).expect(409);
    expect(stale.body.error.code).toBe('DRAFT_INVALID');
    [offer] = await offersOf('emp.b01');
    expect(offer.signup.termsCurrent).toBe(false);
    expect((await signUp('emp.b01', { agreed: true, termsHash: old.termsHash }).expect(409)).body.error.code).toBe('TERMS_CHANGED');
    await signUp('emp.b01').expect(200);
    const [{ signups }] = await offersOf('mgr.b');
    expect(signups).toHaveLength(1);
    expect(signups[0].status).toBe('PENDING');
    await decide(signups[0], 'APPROVED').expect(200);
  });

  it('lets a Withdrawn Employee sign up again but not a Rejected one (AC-46)', async () => {
    await signUp('emp.b03').expect(200);
    await as('emp.b03', 'delete', `/overtime/offers/${offer.offerId}/signup`).expect(200);
    expect((await offersOf('emp.b03'))[0].signup.status).toBe('WITHDRAWN');
    nowMs += 1000;
    await signUp('emp.b03').expect(200);
    const signup = (await offersOf('mgr.b'))[0].signups.find((s) => s.employeeId === id('emp.b03'));
    await decide(signup, 'REJECTED').expect(200);
    await signUp('emp.b03').expect(409);
  });

  it('cannot be withdrawn, changed or cancelled once published', async () => {
    await as('mgr.b', 'post', `/scheduling/weeks/${WEEK}/publish`, {
      draftId: draft.draft.draftId, draftRevision: draft.draft.revision, draftContentHash: draft.draft.contentHash,
    }).expect(201);
    await as('emp.b01', 'delete', `/overtime/offers/${offer.offerId}/signup`).expect(409);
    await as('mgr.b', 'put', `/overtime/offers/${offer.offerId}`, offerBody).expect(409);
    await as('mgr.b', 'delete', `/overtime/offers/${offer.offerId}`).expect(409);
    const late = await as('emp.b04', 'put', `/availability/${WEEK}`, { matrix: matrixOf('AVAILABLE') }).expect(409);
    expect(late.body.error.code).toBe('SCHEDULING_STARTED');
  });

  it('counts published overtime of another week in the month and reports missing hour records (AC-47)', async () => {
    const body = { ...offerBody, date: NEXT_WEEK };
    await as('mgr.b', 'post', '/overtime/offers', body).expect(201);
    const nextOffers = async () => (await as('mgr.b', 'get', `/overtime/${NEXT_WEEK}`).expect(200)).body.offers;
    const [next] = await nextOffers();
    await as('emp.b01', 'put', `/overtime/offers/${next.offerId}/signup`, { agreed: true, termsHash: next.termsHash }).expect(200);
    const addHours = (n) => tx`
      insert into work_hour_records (employee_id, interval_start, interval_end, hour_type, source)
      values (${id('emp.b01')}, '2026-12-01T00:00:00+07:00', ${new Date(Date.parse('2026-12-01T00:00:00+07:00') + n * 3600000)}, 'OVERTIME', 'TEST')`;
    await addHours(32); // 32 + 4 published + 4 new = 40
    expect((await nextOffers())[0].signups[0].reasons).toEqual([]);
    await addHours(1);
    expect((await nextOffers())[0].signups[0].reasons).toEqual(['More than 40 overtime hours in the month.']);
    await tx`update employee_profiles set history_verified_through = '2026-12-01T00:00:00+07:00' where employee_id = ${id('emp.b01')}`;
    expect((await nextOffers())[0].signups[0].reasons.join()).toContain('Hour records are incomplete');
    const cancelled = await as('mgr.b', 'delete', `/overtime/offers/${next.offerId}`).expect(200);
    expect(cancelled.body.offers).toEqual([]);
  });

  it('leaves a published week unchanged when the template changes (AC-29, TC-63)', async () => {
    await tx`delete from staffing_requirements r where week_start_date = ${WEEK} and not is_overtime
      and team_id = (select team_id from users where user_id = ${id('mgr.b')})
      and not exists (select 1 from staffing_slots s where s.requirement_id = r.requirement_id)`;
    const slots = async () => (await as('mgr.b', 'get', `/scheduling/weeks/${WEEK}`).expect(200)).body.slots.map((s) => s.slotId);
    const before = await slots();
    const cells = await cellsWith({ ...MONDAY_MORNING, headcount: 5 });
    await as('mgr.b', 'put', `/staffing/${WEEK}`, { cells }).expect(409);
    await as('mgr.b', 'put', `/staffing/${WEEK}/template`, { cells }).expect(200);
    expect(await slots()).toEqual(before);
  });
});

describe('UC-02 accounts', () => {
  const profile = { fullName: 'New Employee', email: 'New.B99@shiftmanager.test', qualifications: ['QC_INSPECTOR'], targetHoursPerWeek: 40 };
  const list = async () => (await as('mgr.b', 'get', '/accounts').expect(200)).body.accounts;
  const account = async (userId) => (await list()).find((a) => a.userId === userId);

  it('creates an Employee of the own team with an audit record and a password link (AC-24, TC-11)', async () => {
    nextAuthId = crypto.randomUUID();
    const { body } = await as('mgr.b', 'post', '/accounts', profile).expect(201);
    expect(body.passwordLink).toEqual({ token: 'token-1', type: 'invite' });
    expect(await account(nextAuthId)).toMatchObject({ email: 'new.b99@shiftmanager.test', isActive: true });
    const [audit] = await tx`select * from audit_logs where action = 'ACCOUNT_CREATED' and target_id = ${nextAuthId}`;
    expect(audit.actor_id).toBe(id('mgr.b'));
    expect((await as(nextAuthId, 'get', '/me').expect(200)).body.role).toBe('EMPLOYEE');
  });

  it('rejects a duplicate email, invalid input, other roles and other teams (AC-25, TC-12 to TC-15)', async () => {
    expect((await as('mgr.b', 'post', '/accounts', profile).expect(409)).body.error.code).toBe('EMAIL_IN_USE');
    const invalid = await as('mgr.b', 'post', '/accounts', { email: 'x' }).expect(400);
    expect(Object.keys(invalid.body.error.details.fields).sort()).toEqual(['email', 'fullName', 'qualifications', 'targetHoursPerWeek']);
    for (const role of ['MANAGER', 'BOSS']) await as('mgr.b', 'post', '/accounts', { ...profile, email: 'm@shiftmanager.test', role }).expect(403);
    await as('emp.b01', 'get', '/accounts').expect(403);
    const { revision } = await account(id('emp.b02'));
    await as('mgr.b', 'put', `/accounts/${id('emp.a01')}`, { ...profile, revision }).expect(403);
    await as('mgr.b', 'put', `/accounts/${id('emp.b02')}`, { ...profile, revision, role: 'MANAGER' }).expect(403);
    await as('mgr.b', 'put', `/accounts/${id('mgr.b')}/status`, { isActive: false, revision }).expect(403);
  });

  it('does not overwrite a newer change (UC-02 E5, TC-18)', async () => {
    const { revision } = await account(id('emp.b05'));
    await as('mgr.b', 'put', `/accounts/${id('emp.b05')}`, { ...profile, fullName: 'First change', revision }).expect(200);
    const second = await as('mgr.b', 'put', `/accounts/${id('emp.b05')}`, { ...profile, fullName: 'Outdated', revision }).expect(409);
    expect(second.body.error.code).toBe('STALE_ACCOUNT');
    expect((await account(id('emp.b05'))).fullName).toBe('First change');
  });

  it('blocks a deactivated Employee, keeps the history and restores access (TC-16, TC-17)', async () => {
    const shifts = () => tx`select assignment_id from shift_assignments where employee_id = ${id('emp.b01')}`;
    const before = (await shifts()).length;
    let { revision } = await account(id('emp.b01'));
    const off = await as('mgr.b', 'put', `/accounts/${id('emp.b01')}/status`, { isActive: false, revision }).expect(200);
    expect(off.body.upcomingShifts).toBe(before);
    expect(before).toBeGreaterThan(0);
    await as('emp.b01', 'get', '/me').expect(403);
    await as('mgr.b', 'post', `/accounts/${id('emp.b01')}/password-link`).expect(409);
    expect(await shifts()).toHaveLength(before);
    ({ revision } = await account(id('emp.b01')));
    await as('mgr.b', 'put', `/accounts/${id('emp.b01')}/status`, { isActive: true, revision }).expect(200);
    await as('emp.b01', 'get', '/me').expect(200);
  });

  it('removes the login when the profile cannot be saved (UC-02 E4, TC-23)', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    nextAuthId = 'not-a-uuid'; // makes the insert fail
    const failed = await as('mgr.b', 'post', '/accounts', { ...profile, email: 'broken@shiftmanager.test' }).expect(502);
    log.mockRestore();
    expect(failed.body.error.code).toBe('PROVISIONING_FAILED');
    expect(removed).toEqual(['not-a-uuid']);
    expect((await list()).some((a) => a.email === 'broken@shiftmanager.test')).toBe(false);
  });
});
