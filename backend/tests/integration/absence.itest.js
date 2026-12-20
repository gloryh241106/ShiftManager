/**
 * PA4 test cases of F04 (absence, no-show, offers, confirmation) and the object checks of NFR-04,
 * through the HTTP API on the Supabase test project. Each test is rolled back to a savepoint.
 */
const request = require('supertest');
const { openTestTransaction } = require('./setup');
const { QC, need, createTeam, apiFor, publishPlan, failing } = require('./team');
const { createApp } = require('../../src/app');
const { localTime } = require('../../src/modules/scheduling/week');

const WEEK = '2027-05-03';
const at = (time, date = WEEK) => localTime(date, time);
const clock = { ms: 0 };
const errors = jest.spyOn(console, 'error').mockImplementation(() => {});

let db;
let tx;
let team;
let as;
let shift; // Monday Morning of e1, 06:00 to 14:00

beforeAll(async () => {
  db = await openTestTransaction();
  tx = db.tx;
  team = await createTeam(tx, {
    employees: {
      e1: {}, e2: {}, e7: {}, e8: {},
      off: { availability: { 1: { MORNING: 'UNAVAILABLE' } } },
      qc: { qualifications: [QC] },
    },
    needs: [need(1, 'MORNING'), need(1, 'AFTERNOON'), need(3, 'MORNING')],
  });
  as = apiFor(team, clock, () => tx);
  await publishPlan(tx, team, WEEK, { 'D1-MORNING': 'e1', 'D1-AFTERNOON': 'e2', 'D3-MORNING': 'e2' });
  [shift] = await tx`
    select * from shift_assignments where employee_id = ${team.id('e1')}`;
});
afterAll(async () => {
  errors.mockRestore();
  await db?.close();
});
beforeEach(async () => {
  clock.ms = at('10:00');
  await tx`savepoint test_case`;
});
afterEach(() => tx`rollback to savepoint test_case`);

const report = (body = {}, who = 'e1', api = as) =>
  api(who, 'post', '/coverage/absence', { assignmentId: shift.assignment_id, reasonCategory: 'ILLNESS', ...body });
const noShow = (who = 'mgr') => as(who, 'post', '/coverage/no-show', { assignmentId: shift.assignment_id });
const saved = async () => {
  const reports = await tx`select * from absence_reports where slot_id = ${shift.slot_id}`;
  const requests = await tx`select * from coverage_requests where slot_id = ${shift.slot_id}`;
  return { reports, requests };
};
const currentRows = () => tx`
  select a.assignment_id, a.slot_id, a.employee_id, a.effective_start, a.effective_end
  from shift_assignments a join published_schedule_versions v on v.version_id = a.version_id
  where v.team_id = ${team.teamId} and v.is_current order by a.effective_start, a.employee_id`;
const statusOf = async (offerId) => {
  const [row] = await tx`
    select o.status as offer, r.status as request
    from replacement_offers o join coverage_requests r on r.request_id = o.request_id where o.offer_id = ${offerId}`;
  return row;
};

/** TC-70 and TC-80 as pre-conditions: an absence from 10:00 and a Pending offer to e7 until 14:00. */
async function openOffer() {
  const { request: coverage } = (await report({ absenceStart: new Date(at('10:00')) }).expect(201)).body;
  const offerTo = (who) =>
    as('mgr', 'post', `/coverage/requests/${coverage.request_id}/offers`, {
      candidateId: team.id(who), effectiveStart: new Date(at('10:00')), effectiveEnd: new Date(at('14:00')),
    });
  const { offer } = (await offerTo('e7').expect(201)).body;
  return { coverage, offer, offerTo, id: offer.offer_id };
}
const respond = (offerId, status, who = 'e7') => as(who, 'post', `/coverage/offers/${offerId}/respond`, { status });
const confirm = (offerId, who = 'mgr', body = {}, api = as) => api(who, 'post', `/coverage/offers/${offerId}/confirm`, body);
const cancel = (offerId, who = 'mgr') => as(who, 'post', `/coverage/offers/${offerId}/cancel`);
async function acceptedOffer() {
  const open = await openOffer();
  await respond(open.id, 'ACCEPTED').expect(200);
  return open;
}

describe('absence reports', () => {
  it('TC-70: an ongoing shift can be reported and creates one Unresolved request without a replacement', async () => {
    const before = await currentRows();
    await report({ notes: 'fever', absenceStart: new Date(at('10:00')) }).expect(201);
    const { reports, requests } = await saved();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ report_type: 'ABSENCE', reason_category: 'ILLNESS', notes: 'fever', reported_by: team.id('e1') });
    expect(requests.map((r) => r.status)).toEqual(['UNRESOLVED']);
    expect(await currentRows()).toEqual(before);
    const listed = (await as('mgr', 'get', '/coverage/requests').expect(200)).body.requests;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ status: 'UNRESOLVED', absent_full_name: 'e1' });
    const mine = (await as('e1', 'get', '/coverage/my-absences').expect(200)).body.absences;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ reason_category: 'ILLNESS', notes: 'fever', status: 'UNRESOLVED' });
  });

  it('TC-71: a report without a valid reason category is rejected and saves nothing', async () => {
    for (const reasonCategory of [undefined, '', 'NOT_A_REASON']) {
      const { body } = await report({ reasonCategory, notes: 'fever' }).expect(400);
      expect(body.error.message).toContain('reason');
    }
    expect(await saved()).toEqual({ reports: [], requests: [] });
  });

  it('TC-72 and TC-75: is rejected from the end of the shift and accepted one minute before', async () => {
    for (const time of ['14:00', '15:00']) {
      clock.ms = at(time);
      await report().expect(400);
    }
    expect((await saved()).reports).toHaveLength(0);
    clock.ms = at('13:59');
    await report({ absenceStart: new Date(clock.ms) }).expect(201);
    expect((await saved()).requests).toHaveLength(1);
  });

  it('TC-73: an Employee cannot report the absence of another Employee', async () => {
    await report({}, 'e2').expect(403);
    expect((await saved()).reports).toHaveLength(0);
  });

  it('TC-74: a second report reuses the open request', async () => {
    const first = (await report().expect(201)).body;
    const second = (await report({ reasonCategory: 'FAMILY' }).expect(200)).body;
    expect(second).toEqual({ ...first, reused: true });
    const { reports, requests } = await saved();
    expect([reports.length, requests.length]).toEqual([1, 1]);
  });

  it('TC-76, TC-78 and TC-79: a Manager records one no-show after the start; an Employee cannot', async () => {
    clock.ms = at('05:59');
    await noShow().expect(400);
    clock.ms = at('06:00');
    await noShow('e2').expect(403);
    expect((await saved()).reports).toHaveLength(0);
    const first = (await noShow().expect(201)).body;
    expect(first.request.status).toBe('UNRESOLVED');
    expect((await noShow().expect(200)).body).toEqual({ ...first, reused: true });
    const { reports, requests } = await saved();
    expect(reports.map((r) => r.report_type)).toEqual(['NO_SHOW']);
    expect(requests).toHaveLength(1);
  });

  it('TC-99: an injected failure leaves no partial record', async () => {
    await report({}, 'e1', apiFor(team, clock, () => failing(tx, 'insert into coverage_requests'))).expect(500);
    expect(await saved()).toEqual({ reports: [], requests: [] });
    await report().expect(201);
  });
});

describe('offers', () => {
  it('TC-80 and TC-81: one Pending offer per position; the schedule does not change', async () => {
    const before = await currentRows();
    const { id, offerTo } = await openOffer();
    expect(await statusOf(id)).toEqual({ offer: 'PENDING', request: 'UNRESOLVED' });
    const mine = (await as('e7', 'get', '/coverage/offers/me').expect(200)).body.offers;
    expect(mine.map((o) => [o.offer_id, o.status])).toEqual([[id, 'PENDING']]);
    expect((await offerTo('e8').expect(409)).body.error.code).toBe('ACTIVE_OFFER');
    expect(await currentRows()).toEqual(before);
    await cancel(id).expect(200);
    await offerTo('e8').expect(201); // the position is free again (AC-35)
  });

  it('TC-82: lists only eligible candidates and rejects the absent and ineligible Employees', async () => {
    const { coverage, offerTo, id } = await openOffer();
    await cancel(id).expect(200);
    const { candidates } = (await as('mgr', 'get', `/coverage/requests/${coverage.request_id}/candidates`).expect(200)).body;
    expect(candidates.map((c) => c.fullName).sort()).toEqual(['e7', 'e8']);
    for (const who of ['e1', 'e2', 'off', 'qc']) await offerTo(who).expect(422);
  });

  it.each([['TC-83', 'ACCEPTED'], ['TC-84', 'DECLINED']])('%s: the candidate can answer %s', async (_id, answer) => {
    const before = await currentRows();
    const { id, offerTo } = await openOffer();
    await respond(id, answer).expect(200);
    expect(await statusOf(id)).toEqual({ offer: answer, request: 'UNRESOLVED' });
    expect(await currentRows()).toEqual(before);
    await offerTo('e8').expect(answer === 'DECLINED' ? 201 : 409);
  });

  it('TC-85: another Employee cannot accept the offer', async () => {
    const { id } = await openOffer();
    await respond(id, 'ACCEPTED', 'e8').expect(403);
    expect((await statusOf(id)).offer).toBe('PENDING');
  });

  it('TC-86: a Cancelled, Expired or Declined offer cannot be accepted', async () => {
    const { id, offerTo } = await openOffer();
    await cancel(id).expect(200);
    await respond(id, 'ACCEPTED').expect(409);
    expect((await statusOf(id)).offer).toBe('CANCELLED');

    const declined = (await offerTo('e7').expect(201)).body.offer.offer_id;
    await respond(declined, 'DECLINED').expect(200);
    await respond(declined, 'ACCEPTED').expect(409);

    const late = (await offerTo('e7').expect(201)).body.offer.offer_id;
    clock.ms = at('14:00');
    await respond(late, 'ACCEPTED').expect(409);
    expect(await statusOf(late)).toEqual({ offer: 'EXPIRED', request: 'UNRESOLVED_AT_SHIFT_END' });
  });

  it('TC-92: the Manager can cancel an accepted offer; the schedule does not change', async () => {
    const before = await currentRows();
    const { id } = await acceptedOffer();
    await cancel(id, 'e7').expect(403);
    await cancel(id).expect(200);
    await cancel(id).expect(200); // repeated request
    expect(await statusOf(id)).toEqual({ offer: 'CANCELLED', request: 'UNRESOLVED' });
    await confirm(id).expect(409);
    expect(await currentRows()).toEqual(before);
    const [own] = (await as('e7', 'get', '/coverage/offers/me').expect(200)).body.offers;
    expect(own.status).toBe('CANCELLED');
  });
});

describe('confirmation', () => {
  it('TC-87: changes the assignment, offer, request, version and acknowledgements together', async () => {
    const { id } = await acceptedOffer();
    const { versionId } = (await confirm(id).expect(200)).body;
    expect(await statusOf(id)).toEqual({ offer: 'CONFIRMED', request: 'RESOLVED' });
    const rows = (await currentRows()).filter((r) => r.slot_id === shift.slot_id);
    expect(rows.map((r) => [team.keyOf(r.employee_id), r.effective_start.getTime(), r.effective_end.getTime()])).toEqual([
      ['e1', at('06:00'), at('10:00')],
      ['e7', at('10:00'), at('14:00')],
    ]);
    const versions = await tx`select version_id from published_schedule_versions where team_id = ${team.teamId} and is_current`;
    expect(versions).toEqual([{ version_id: versionId }]);
    const pending = await tx`select employee_id from schedule_acknowledgements where version_id = ${versionId} and status = 'PENDING'`;
    expect(pending.map((p) => team.keyOf(p.employee_id)).sort()).toEqual(['e1', 'e7']);
  });

  it('TC-88: cancels the offer when the candidate is no longer eligible', async () => {
    const before = await currentRows();
    const { id, offerTo } = await acceptedOffer();
    await tx`update employee_profiles set qualifications = ${tx.json([QC])} where employee_id = ${team.id('e7')}`;
    const { body } = await confirm(id).expect(422);
    expect(body.error.details.reasons).toEqual(['QUALIFICATION']);
    expect(await statusOf(id)).toEqual({ offer: 'CANCELLED', request: 'UNRESOLVED' });
    expect(await currentRows()).toEqual(before);
    await offerTo('e8').expect(201);
  });

  it('TC-89: is rejected after the schedule version changed, until the Manager reviews the new version', async () => {
    const { id, coverage } = await acceptedOffer();
    const offers = async () => (await as('mgr', 'get', `/coverage/requests/${coverage.request_id}/offers`).expect(200)).body;
    const seen = (await offers()).versionId;
    await publishPlan(tx, team, WEEK, { 'D1-MORNING': 'e1', 'D1-AFTERNOON': 'e2', 'D3-MORNING': 'e8' });
    const before = await currentRows();
    expect((await confirm(id, 'mgr', { reviewedVersionId: seen }).expect(409)).body.error.code).toBe('SCHEDULE_CHANGED');
    expect(await statusOf(id)).toEqual({ offer: 'ACCEPTED', request: 'UNRESOLVED' });
    expect(await currentRows()).toEqual(before);
    await confirm(id, 'mgr', { reviewedVersionId: (await offers()).versionId }).expect(200);
  });

  it('TC-90: after the shift end the offer is Expired and the request Unresolved at Shift End', async () => {
    const before = await currentRows();
    const { id } = await acceptedOffer();
    clock.ms = at('14:00');
    expect((await confirm(id).expect(409)).body.error.code).toBe('OFFER_EXPIRED');
    expect(await statusOf(id)).toEqual({ offer: 'EXPIRED', request: 'UNRESOLVED_AT_SHIFT_END' });
    expect(await currentRows()).toEqual(before);
  });

  it('TC-90: one minute before the shift end it is still confirmed', async () => {
    const { id } = await acceptedOffer();
    clock.ms = at('13:59');
    await confirm(id).expect(200);
    expect(await statusOf(id)).toEqual({ offer: 'CONFIRMED', request: 'RESOLVED' });
  });

  it('TC-91: an injected failure rolls every change back', async () => {
    const { id } = await acceptedOffer();
    const before = await currentRows();
    const versions = () => tx`select version_id, is_current from published_schedule_versions where team_id = ${team.teamId}`;
    const versionsBefore = await versions();
    const broken = apiFor(team, clock, () => failing(tx, 'update coverage_requests set status=\'RESOLVED\''));
    await confirm(id, 'mgr', {}, broken).expect(500);
    expect(await statusOf(id)).toEqual({ offer: 'ACCEPTED', request: 'UNRESOLVED' });
    expect(await currentRows()).toEqual(before);
    expect(await versions()).toEqual(versionsBefore);
  });

  it('TC-97: is rejected for a Pending offer and for a Resolved request', async () => {
    const { id, coverage } = await openOffer();
    await confirm(id).expect(409);
    expect(await statusOf(id)).toEqual({ offer: 'PENDING', request: 'UNRESOLVED' });
    await respond(id, 'ACCEPTED').expect(200);
    await tx`update coverage_requests set status = 'RESOLVED' where request_id = ${coverage.request_id}`;
    expect((await confirm(id).expect(409)).body.error.code).toBe('REQUEST_CLOSED');
    expect((await statusOf(id)).offer).toBe('ACCEPTED');
  });

  it('TC-98: needs a Manager of the team', async () => {
    const { id } = await acceptedOffer();
    const app = createApp({ getSql: () => tx, verifyToken: async () => ({ sub: null }) });
    await request(app).post(`/api/coverage/offers/${id}/confirm`).expect(401);
    await confirm(id, 'e7').expect(403);
    await confirm(id, 'boss').expect(403);
    expect((await statusOf(id)).offer).toBe('ACCEPTED');
  });
});

describe('object checks (NFR-04)', () => {
  it('TC-109: an Employee cannot read the data of another Employee', async () => {
    const { id, coverage } = await openOffer();
    for (const [method, url, body] of [
      ['get', `/roster/team?weekStart=${WEEK}`], // the only roster API that returns other Employees
      ['get', `/staffing/${WEEK}`],
      ['get', '/coverage/requests'],
      ['get', `/coverage/requests/${coverage.request_id}/offers`],
      ['post', '/coverage/absence', { assignmentId: shift.assignment_id, reasonCategory: 'ILLNESS' }],
      ['post', `/coverage/offers/${id}/respond`, { status: 'ACCEPTED' }],
    ]) {
      const res = await as('e2', method, url, body).expect(403);
      expect(Object.keys(res.body)).toEqual(['error']);
    }
    // The other Employee APIs take no Employee id: they always answer for the signed-in account.
    const other = `employeeId=${team.id('e1')}`;
    const mine = (await as('e2', 'get', `/roster/my?weekStart=${WEEK}&${other}`).expect(200)).body.assignments;
    const own = (await currentRows()).filter((r) => r.employee_id === team.id('e2')).map((r) => r.slot_id);
    expect(mine.map((a) => a.slot_id)).toEqual(own);
    await as('e2', 'get', `/availability?${other}`).expect(200);
    expect((await as('e2', 'get', `/coverage/offers/me?${other}`).expect(200)).body.offers).toEqual([]);
    expect((await as('e2', 'get', `/coverage/my-absences?${other}`).expect(200)).body.absences).toEqual([]);
  });

  it('TC-110: the Boss reads team data but never an absence explanation', async () => {
    const { coverage } = (await report({ notes: 'private explanation' }).expect(201).then((r) => ({ coverage: r.body.request })));
    const texts = [];
    for (const url of [`/roster/team?weekStart=${WEEK}`, `/roster/boss-overview?weekStart=${WEEK}`]) {
      texts.push(JSON.stringify((await as('boss', 'get', url).expect(200)).body));
    }
    expect(JSON.parse(texts[1]).teams.find((t) => t.team_id === team.teamId).absences).toBe(1);
    for (const url of ['/coverage/requests', '/coverage/team-assignments', `/coverage/requests/${coverage.request_id}/offers`]) {
      texts.push(JSON.stringify((await as('boss', 'get', url).expect(403)).body));
    }
    await as('boss', 'post', '/coverage/no-show', { assignmentId: shift.assignment_id }).expect(403);
    expect(texts.join()).not.toMatch(/private explanation|ILLNESS/);
  });
});
