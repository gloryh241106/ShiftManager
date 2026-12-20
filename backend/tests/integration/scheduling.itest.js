/**
 * PA4 test cases of F02 and the write permissions of F01, through the HTTP API on the Supabase test project.
 * Each test starts from the same team and is rolled back to a savepoint.
 */
const { openTestTransaction } = require('./setup');
const { OP, QC, need, createTeam, apiFor, publish, publishPlan, failing } = require('./team');
const { createSchedulingService } = require('../../src/modules/scheduling/service');
const { addDays, localTime } = require('../../src/modules/scheduling/week');

const WEEK = '2027-05-03';
const START = Date.parse('2027-03-20T09:00:00+07:00');
const clock = { ms: START };
const errors = jest.spyOn(console, 'error').mockImplementation(() => {});

let db;
let tx;

beforeAll(async () => {
  db = await openTestTransaction();
  tx = db.tx;
});
afterAll(async () => {
  errors.mockRestore();
  await db?.close();
});
beforeEach(async () => {
  clock.ms = START;
  await tx`savepoint test_case`;
});
afterEach(() => tx`rollback to savepoint test_case`);

const weekUrl = (week = WEEK) => `/scheduling/weeks/${week}`;
const generate = (as, week) => as('mgr', 'post', `${weekUrl(week)}/draft`);
const state = async (as, week) => (await as('mgr', 'get', weekUrl(week)).expect(200)).body;
const unavailable = (day, shift) => ({ [day]: { [shift]: 'UNAVAILABLE' } });

async function setUp(options) {
  const team = await createTeam(tx, options);
  return { team, as: apiFor(team, clock, () => tx) };
}

const versionsOf = (team) => tx`
  select version_id, version_number, is_current from published_schedule_versions where team_id = ${team.teamId} order by version_number`;
const counts = async (team) => {
  const [row] = await tx`select
    (select count(*)::int from draft_schedules where team_id = ${team.teamId}) as drafts,
    (select count(*)::int from published_schedule_versions where team_id = ${team.teamId}) as versions,
    (select count(*)::int from users where team_id = ${team.teamId}) as users`;
  return row;
};

const small = { employees: { e1: {}, e2: {}, e3: {} }, needs: [need(1, 'MORNING'), need(3, 'MORNING')] };

describe('authorization of schedule changes', () => {
  it.each([['TC-07', 'e1'], ['TC-08', 'boss']])('%s: %s cannot change schedules or accounts', async (_id, who) => {
    const { team, as } = await setUp(small);
    const { body } = await generate(as).expect(201);
    const before = await counts(team);
    const publishBody = { draftId: body.draft.draftId, draftRevision: 1, draftContentHash: body.draft.contentHash };
    for (const [method, url, payload] of [
      ['post', `${weekUrl()}/draft`],
      ['post', `${weekUrl()}/publish`, publishBody],
      ['put', `${weekUrl()}/draft/slots/${body.slots[0].slotId}`, { employeeId: null, draftRevision: 1 }],
      ['post', '/accounts', { fullName: 'X', email: 'x@example.test', qualifications: [OP], targetHoursPerWeek: 40 }],
    ]) {
      const res = await as(who, method, url, payload).expect(403);
      expect(Object.keys(res.body)).toEqual(['error']);
    }
    expect(await counts(team)).toEqual(before);
    if (who === 'boss') {
      await publish(as, WEEK);
      expect((await as('boss', 'get', `/roster/team?weekStart=${WEEK}`).expect(200)).body.assignments).toHaveLength(2);
    }
  });
});

describe('draft generation', () => {
  it('TC-41: publishes a shortage only after confirmation and keeps it Uncovered', async () => {
    const off = { availability: unavailable(1, 'NIGHT') };
    const { team, as } = await setUp({ employees: { e1: {}, e2: {}, e3: off, e4: off }, needs: [need(1, 'NIGHT', 3), need(4, 'MORNING')] });
    const draft = (await generate(as).expect(201)).body;
    const [uncovered] = draft.metrics.uncoveredSlotIds;
    expect(draft.slots.find((s) => s.slotId === uncovered)).toMatchObject({ dayOfWeek: 1, shiftType: 'NIGHT' });
    const asked = await publish(as, WEEK, 409, { shortageConfirmed: false });
    expect(asked.error).toMatchObject({ code: 'SHORTAGE_CONFIRMATION_REQUIRED', details: { uncoveredPositions: 1 } });
    expect((await counts(team)).versions).toBe(0);
    await publish(as, WEEK);
    const official = await state(as);
    expect(official.showing).toBe('OFFICIAL');
    expect(official.metrics.uncoveredSlotIds).toEqual([uncovered]);
    const nights = new Set(official.slots.filter((s) => s.shiftType === 'NIGHT').map((s) => s.slotId));
    const workers = official.assignments.filter((a) => nights.has(a.slotId)).map((a) => team.keyOf(a.employeeId));
    expect(workers.sort()).toEqual(['e1', 'e2']);
  });

  it.each([true, false])('TC-43: does not publish a stale or outdated draft (publish anyway: %s)', async (shortageConfirmed) => {
    const { team, as } = await setUp(small);
    const reviewed = (await generate(as).expect(201)).body;
    await generate(as).expect(201); // another session saved a newer revision
    const stale = await publish(as, WEEK, 409, {
      draftId: reviewed.draft.draftId,
      draftRevision: reviewed.draft.revision,
      shortageConfirmed,
    });
    expect(stale.error.code).toBe('STALE_DRAFT');
    await tx`update employee_profiles set qualifications = ${tx.json([QC])} where employee_id = ${reviewed.assignments[0].employeeId}`;
    const outdated = await publish(as, WEEK, 409, { shortageConfirmed });
    expect(outdated.error.code).toBe('DRAFT_INVALID');
    expect((await counts(team)).versions).toBe(0);
  });

  it('TC-44: is blocked without staffing requirements', async () => {
    const { team, as } = await setUp({ ...small, needs: [] });
    expect((await generate(as).expect(422)).body.error.code).toBe('NO_STAFFING_REQUIREMENTS');
    expect((await counts(team)).drafts).toBe(0);
  });

  it('TC-45: is blocked at the time limit and keeps the earlier draft', async () => {
    const { team, as } = await setUp(small);
    const scheduling = createSchedulingService({ getSql: () => tx, now: () => clock.ms, budgetMs: -1 });
    const slow = apiFor(team, clock, () => tx, { scheduling });
    expect((await generate(slow).expect(503)).body.error.code).toBe('GENERATION_TIMEOUT');
    expect((await counts(team)).drafts).toBe(0);
    const { draft } = (await generate(as).expect(201)).body;
    await generate(slow).expect(503);
    expect((await state(as)).draft).toEqual(draft);
  });

  it('TC-46: rejects a draft that breaks a hard constraint', async () => {
    const { team, as } = await setUp({ employees: { e1: {}, q1: { qualifications: [QC] } }, needs: [need(1, 'MORNING', 2)] });
    const draft = (await generate(as).expect(201)).body;
    expect(draft.assignments.map((a) => team.keyOf(a.employeeId))).toEqual(['e1']); // uncovered instead of relaxed
    await tx`update draft_assignments set employee_id = ${team.id('q1')} where draft_id = ${draft.draft.draftId}`;
    const rejected = await publish(as, WEEK, 409);
    expect(rejected.error.details[0].reasons).toEqual(['QUALIFICATION']);
    expect((await counts(team)).versions).toBe(0);
  });

  it('TC-49: needs 12 hours of rest across the week boundary; 11 h 59 min is not enough', async () => {
    const before = addDays(WEEK, -7);
    const { team, as } = await setUp({
      employees: { e4: { qualifications: ['P1', OP] }, e6: { qualifications: ['P2', OP] } },
      needs: [
        need(7, 'AFTERNOON', 2, { week: before }),
        need(1, 'MORNING', 1, { position: 'P1', times: ['09:59', '17:59'], instance: 'P1', week: WEEK }),
        need(1, 'MORNING', 1, { position: 'P2', times: ['10:00', '18:00'], instance: 'P2', week: WEEK }),
      ],
    });
    await generate(as, before).expect(201);
    await publish(as, before, 201, { shortageConfirmed: false });
    const draft = (await generate(as).expect(201)).body;
    const p1 = draft.slots.find((s) => s.position === 'P1');
    const p2 = draft.slots.find((s) => s.position === 'P2');
    expect(draft.assignments).toEqual([{ slotId: p2.slotId, employeeId: team.id('e6') }]);
    expect(draft.metrics.uncoveredSlotIds).toEqual([p1.slotId]);
    const refused = await as('mgr', 'put', `${weekUrl()}/draft/slots/${p1.slotId}`, { employeeId: team.id('e4'), draftRevision: 1 }).expect(422);
    expect(refused.body.error.details.reasons).toEqual(['REST']);
  });

  it('TC-51 to TC-54: counts 0, 1, 3 and at most 4 preceding official weeks', async () => {
    const { team, as } = await setUp(small);
    const expectWindow = async (weeksUsed) => {
      const { metrics } = (await generate(as).expect(201)).body;
      expect(metrics).toMatchObject({ historyWeeksUsed: weeksUsed, missingHistoryWeeks: 4 - weeksUsed });
      const past = await tx`
        select a.employee_id, sum(extract(epoch from a.effective_end - a.effective_start))::float / 3600 as hours
        from shift_assignments a join published_schedule_versions v on v.version_id = a.version_id
        where v.team_id = ${team.teamId} and v.is_current and v.week_start_date between ${addDays(WEEK, -28)} and ${addDays(WEEK, -7)}
        group by a.employee_id`;
      for (const e of metrics.employees) {
        const pastHours = past.find((p) => p.employee_id === e.employeeId)?.hours || 0;
        expect(e.deviation).toBe(pastHours + e.weekHours - 40 * (weeksUsed + 1));
      }
    };
    const publishWeeks = async (...numbers) => {
      for (const n of numbers) {
        await publishPlan(tx, team, addDays(WEEK, -7 * n), { 'D1-MORNING': 'e1', 'D3-MORNING': n % 2 ? 'e1' : 'e2' });
      }
    };
    await expectWindow(0);
    await publishWeeks(1);
    await expectWindow(1);
    await publishWeeks(2, 3);
    await expectWindow(3);
    await publishWeeks(4, 5);
    await expectWindow(4);
  });

  it('TC-59 and TC-61: uses the weekly declaration saved before the cutoff, otherwise the baseline', async () => {
    const { team, as } = await setUp({
      employees: { e1: {}, e2: { availability: unavailable(3, 'MORNING') } },
      needs: [need(1, 'MORNING'), need(3, 'MORNING')],
    });
    const matrix = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [d, { MORNING: 'AVAILABLE', AFTERNOON: 'AVAILABLE', NIGHT: 'AVAILABLE' }]));
    matrix[1].MORNING = 'UNAVAILABLE';
    clock.ms = localTime(addDays(WEEK, -4), '23:58');
    await as('e1', 'put', `/availability/${WEEK}`, { matrix }).expect(200);
    const { slots, assignments } = (await generate(as).expect(201)).body;
    const holder = (day) => team.keyOf(assignments.find((a) => a.slotId === slots.find((s) => s.dayOfWeek === day).slotId)?.employeeId);
    expect([holder(1), holder(3)]).toEqual(['e2', 'e1']);
  });

  it('TC-65: overtime is not assigned without an approved sign-up', async () => {
    const { team, as } = await setUp({ employees: { none: {}, pending: {}, rejected: {}, withdrawn: {} }, needs: [need(1, 'MORNING')] });
    const body = { date: addDays(WEEK, 2), startTime: '14:00', endTime: '18:00', position: OP, headcount: 1, location: 'Line 1', duties: 'Operator', note: '' };
    const [offer] = (await as('mgr', 'post', '/overtime/offers', body).expect(201)).body.offers;
    for (const who of ['pending', 'rejected', 'withdrawn']) {
      await as(who, 'put', `/overtime/offers/${offer.offerId}/signup`, { agreed: true, termsHash: offer.termsHash }).expect(200);
    }
    const [{ signups }] = (await as('mgr', 'get', `/overtime/${WEEK}`).expect(200)).body.offers;
    const rejected = signups.find((s) => s.employeeId === team.id('rejected'));
    await as('mgr', 'put', `/overtime/offers/${offer.offerId}/signups/${rejected.signupId}`, { decision: 'REJECTED' }).expect(200);
    await as('withdrawn', 'delete', `/overtime/offers/${offer.offerId}/signup`).expect(200);
    const draft = (await generate(as).expect(201)).body;
    const slot = draft.slots.find((s) => s.isOvertime);
    expect(draft.metrics.uncoveredSlotIds).toEqual([slot.slotId]);
    for (const who of ['none', 'pending', 'rejected', 'withdrawn']) {
      const res = await as('mgr', 'put', `${weekUrl()}/draft/slots/${slot.slotId}`, { employeeId: team.id(who), draftRevision: 1 }).expect(422);
      expect(res.body.error.details.reasons).toEqual(['OVERTIME_CONSENT']);
    }
  });
});

describe('manual changes', () => {
  it('TC-55 and TC-56: accepts a valid change and rejects one that breaks rest or 48 hours', async () => {
    const mornings = [1, 2, 3, 4, 5, 6, 7].map((d) => need(d, 'MORNING'));
    const { team, as } = await setUp({ employees: { e1: {}, e2: {} }, needs: [...mornings, need(1, 'NIGHT')] });
    let week = (await generate(as).expect(201)).body;
    const slot = (day, shift = 'MORNING') => week.slots.find((s) => s.dayOfWeek === day && s.shiftType === shift).slotId;
    const assign = (slotId, who) =>
      as('mgr', 'put', `${weekUrl()}/draft/slots/${slotId}`, { employeeId: team.id(who) || null, draftRevision: week.draft.revision });
    await tx`delete from draft_assignments where draft_id = ${week.draft.draftId}`; // start from an empty draft
    const { revision } = week.draft;
    week = (await assign(slot(1), 'e1').expect(200)).body;
    expect(week.draft.revision).toBe(revision + 1);
    expect(week.metrics.assignedPositions).toBe(1);

    const rest = await assign(slot(1, 'NIGHT'), 'e1').expect(422);
    expect(rest.body.error.details.reasons).toContain('REST');
    expect(rest.body.error.message).toContain('12 hours of rest');
    await tx`
      insert into draft_assignments (draft_id, slot_id, employee_id, shift_date, shift_type, position, effective_start, effective_end)
      select ${week.draft.draftId}, slot_id, ${team.id('e1')}, shift_date, shift_type, position, shift_start, shift_end
      from staffing_slots where slot_id in ${tx([2, 3, 4, 5, 6].map((day) => slot(day)))}`; // 48 hours with Monday
    const tooLong = await assign(slot(7), 'e1').expect(422);
    expect(tooLong.body.error.details.reasons).toEqual(['WEEKLY_HOURS']);
    expect((await state(as)).draft).toEqual(week.draft); // the last valid draft stays
  });
});

describe('publication', () => {
  it('TC-57 and TC-58: a revision creates version 2, keeps version 1 unchanged and only one is current', async () => {
    const { team } = await setUp(small);
    const rowsOf = (versionId) => tx`select * from shift_assignments where version_id = ${versionId} order by assignment_id`;
    const first = await publishPlan(tx, team, WEEK, { 'D1-MORNING': 'e1', 'D3-MORNING': 'e1' });
    const before = await rowsOf(first.versionId);
    const second = await publishPlan(tx, team, WEEK, { 'D1-MORNING': 'e1', 'D3-MORNING': 'e2' });
    expect(await rowsOf(first.versionId)).toEqual(before);
    expect(second.versionNumber).toBe(2);
    expect((await versionsOf(team)).map((v) => v.is_current)).toEqual([false, true]);
  });

  it('TC-47: an injected failure rolls the publication back', async () => {
    const { team, as } = await setUp(small);
    const first = await publishPlan(tx, team, WEEK, { 'D1-MORNING': 'e1', 'D3-MORNING': 'e1' });
    const acks = () => tx`select employee_id, status from schedule_acknowledgements where version_id = ${first.versionId} order by employee_id`;
    const before = await acks();
    await generate(as).expect(201);
    const broken = apiFor(team, clock, () => failing(tx, 'insert into schedule_acknowledgements'));
    await publish(broken, WEEK, 500);
    expect(await versionsOf(team)).toEqual([{ version_id: first.versionId, version_number: 1, is_current: true }]);
    expect(await acks()).toEqual(before);
    expect((await counts(team)).drafts).toBe(1);
  });

  it('TC-103: a failed generation leaves the official schedule and the saved draft unchanged', async () => {
    const { team, as } = await setUp(small);
    const first = await publishPlan(tx, team, WEEK, { 'D1-MORNING': 'e1', 'D3-MORNING': 'e1' });
    const { draft } = (await generate(as).expect(201)).body;
    const broken = apiFor(team, clock, () => failing(tx, 'insert into draft_assignments'));
    await generate(broken).expect(500);
    const after = await state(as);
    expect(after.draft).toEqual(draft);
    expect(after.currentVersion.versionId).toBe(first.versionId);
  });
});
