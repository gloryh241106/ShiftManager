/** Voluntary overtime (FR-22, BR-07): the Manager posts, Employees sign up, the Manager decides. */
const crypto = require('crypto');
const { recordAudit } = require('../../audit');
const { withTeamLock } = require('../../db');
const { badRequest, conflict, notFound } = require('../../errors');
const engine = require('./engine');
const { offerTerms, readOffer, readTerms, termsHash } = require('./inputs');
const { currentVersion, ensureSlots, findDraft, loadSnapshot, requirementsFor, versionAssignments } = require('./repository');
const { shiftInterval } = require('./week');

const invalid = (errors) => badRequest(Object.values(errors).join(' '), { fields: errors });
const startOf = (terms) => shiftInterval(terms.date, terms.startTime, terms.endTime).start;

/** The offer of this team, or 404. Offers of other teams are not disclosed (NFR-04). */
async function findOffer(sql, teamId, offerId) {
  const [row] = await sql`
    select *, week_start_date::text as week_start, shift_start_time::text as start_t, shift_end_time::text as end_t
    from staffing_requirements
    where requirement_id = ${offerId} and team_id = ${teamId} and is_overtime and required_headcount > 0`;
  if (!row) throw notFound('This overtime offer no longer exists.');
  const terms = offerTerms(row);
  return { row, terms, hash: termsHash(terms) };
}

/** Employees who hold the overtime shift in the current official schedule. */
async function assignedTo(sql, teamId, shiftInstanceId) {
  const rows = await sql`
    select a.employee_id from shift_assignments a
    join published_schedule_versions v on v.version_id = a.version_id
    join staffing_slots s on s.slot_id = a.slot_id
    where v.is_current and s.team_id = ${teamId} and s.shift_instance_id = ${shiftInstanceId}`;
  return rows.map((r) => r.employee_id);
}

/** The latest sign-up of each Employee (or of one Employee) for the given overtime shifts. */
function latestSignups(sql, teamId, instances, employeeId = null) {
  return sql`
    select distinct on (s.shift_instance_id, o.employee_id)
      o.signup_id, o.employee_id, o.approval_status, o.terms_version_hash, o.consented_at, s.shift_instance_id, p.full_name
    from overtime_signups o
    join staffing_slots s on s.slot_id = o.slot_id
    join employee_profiles p on p.employee_id = o.employee_id
    where s.team_id = ${teamId} and s.shift_instance_id in ${sql(instances)}
      and (${employeeId}::uuid is null or o.employee_id = ${employeeId}::uuid)
    order by s.shift_instance_id, o.employee_id, o.consented_at desc, (o.approval_status = 'WITHDRAWN')`;
}

function createOvertimeService({ getSql, now }) {
  function requireNotStarted(terms) {
    if (startOf(terms) <= now()) throw conflict('SHIFT_STARTED', 'This overtime shift has already started.');
  }

  /** Constraints that an assignment would break now, given the draft or else the official schedule (AC-47). */
  async function eligibility(sql, teamId, weekStart, official) {
    const { snapshot } = await loadSnapshot(sql, teamId, weekStart, now());
    const draft = await findDraft(sql, teamId, weekStart);
    const assignments = draft ? draft.assignments : official;
    const index = engine.indexSnapshot(snapshot);
    return (slotIds, employeeId) => {
      const held = assignments.find((a) => a.employeeId === employeeId && slotIds.includes(a.slotId));
      return engine
        .checkEligibility(snapshot, index, assignments, held ? held.slotId : slotIds[0], employeeId)
        .filter((code) => code !== 'OVERTIME_CONSENT') // already visible as the sign-up status
        .map((code) => engine.REASONS[code]);
    };
  }

  /** Offers of one week. An Employee sees only their own sign-up; the Manager sees all, with eligibility. */
  async function list(user, weekStart) {
    const sql = getSql();
    const isManager = user.role === 'MANAGER';
    const requirements = await requirementsFor(sql, user.teamId, weekStart);
    const rows = requirements.filter((r) => r.is_overtime && r.required_headcount > 0);
    if (rows.length === 0) return { weekStart, offers: [] };
    const instances = rows.map((r) => r.shift_instance_id);
    const signups = await latestSignups(sql, user.teamId, instances, isManager ? null : user.userId);
    const version = await currentVersion(sql, user.teamId, weekStart);
    const official = version ? await versionAssignments(sql, version.version_id) : [];
    const slots = await sql`
      select slot_id, shift_instance_id from staffing_slots
      where team_id = ${user.teamId} and shift_instance_id in ${sql(instances)}
      order by slot_index`;
    const reasonsFor =
      isManager && signups.length > 0 ? await eligibility(sql, user.teamId, weekStart, official) : () => [];

    const offers = rows.map((row) => {
      const terms = offerTerms(row);
      const hash = termsHash(terms);
      const slotIds = slots.filter((s) => s.shift_instance_id === row.shift_instance_id).map((s) => s.slot_id);
      const holders = new Set(official.filter((a) => slotIds.includes(a.slotId)).map((a) => a.employeeId));
      const view = signups
        .filter((s) => s.shift_instance_id === row.shift_instance_id)
        .map((s) => ({
          signupId: s.signup_id,
          employeeId: s.employee_id,
          fullName: s.full_name,
          status: s.approval_status,
          consentedAt: s.consented_at,
          termsCurrent: s.terms_version_hash === hash,
          assigned: holders.has(s.employee_id),
          ...(isManager ? { reasons: reasonsFor(slotIds, s.employee_id) } : {}),
        }));
      return {
        offerId: row.requirement_id,
        ...terms,
        termsHash: hash,
        started: startOf(terms) <= now(),
        ...(isManager ? { headcount: row.required_headcount, signups: view } : { signup: view[0] || null }),
      };
    });
    return { weekStart, offers: offers.sort((a, b) => startOf(a) - startOf(b)) };
  }

  async function post(user, body) {
    const { offer, errors } = readOffer(body, now());
    if (errors) throw invalid(errors);
    await withTeamLock(getSql(), user.teamId, async (tx) => {
      const [row] = await tx`
        insert into staffing_requirements ${tx({
          team_id: user.teamId,
          week_start_date: offer.weekStart,
          shift_instance_id: `OT-${crypto.randomUUID()}`,
          day_of_week: offer.dayOfWeek,
          shift_type: offer.shiftType,
          shift_start_time: offer.startTime,
          shift_end_time: offer.endTime,
          position: offer.position,
          required_headcount: offer.headcount,
          is_overtime: true,
          location: offer.location,
          duties: offer.duties,
          offered_terms: offer.note,
        })} returning requirement_id`;
      // Sign-ups refer to a slot, so the slots must exist before the week is scheduled.
      await ensureSlots(tx, user.teamId, offer.weekStart, await requirementsFor(tx, user.teamId, offer.weekStart));
      await recordAudit(tx, {
        teamId: user.teamId,
        actorId: user.userId,
        action: 'OVERTIME_POSTED',
        targetId: row.requirement_id,
        details: offer,
      });
    });
    return list(user, offer.weekStart);
  }

  /** Shared checks of a Manager change to an offer: not started and nobody officially assigned yet. */
  async function changeOffer(user, offerId, audit, change) {
    const weekStart = await withTeamLock(getSql(), user.teamId, async (tx) => {
      const offer = await findOffer(tx, user.teamId, offerId);
      requireNotStarted(offer.terms);
      if ((await assignedTo(tx, user.teamId, offer.row.shift_instance_id)).length > 0) {
        throw conflict('ALREADY_ASSIGNED', 'This overtime shift is already in the published schedule and cannot be changed here.');
      }
      await change(tx);
      await recordAudit(tx, { teamId: user.teamId, actorId: user.userId, targetId: offerId, ...audit });
      return offer.row.week_start;
    });
    return list(user, weekStart);
  }

  /** Changed terms invalidate earlier consent, because the stored hash no longer matches (BR-07). */
  async function changeTerms(user, offerId, body) {
    const { terms, errors } = readTerms(body);
    if (errors) throw invalid(errors);
    return changeOffer(
      user,
      offerId,
      { action: 'OVERTIME_TERMS_CHANGED', details: terms },
      (tx) => tx`
        update staffing_requirements
        set location = ${terms.location}, duties = ${terms.duties}, offered_terms = ${terms.note}
        where requirement_id = ${offerId}`,
    );
  }

  /** A cancelled offer keeps its rows for traceability but needs nobody any more. */
  const cancel = (user, offerId) =>
    changeOffer(
      user,
      offerId,
      { action: 'OVERTIME_CANCELLED' },
      (tx) => tx`update staffing_requirements set required_headcount = 0 where requirement_id = ${offerId}`,
    );

  async function signUp(user, offerId, { agreed, termsHash: seenHash }) {
    if (agreed !== true) throw badRequest('Agree to the offered terms before signing up.');
    const weekStart = await withTeamLock(getSql(), user.teamId, async (tx) => {
      const { row, terms, hash } = await findOffer(tx, user.teamId, offerId);
      requireNotStarted(terms);
      if (seenHash !== hash) throw conflict('TERMS_CHANGED', 'The offered terms changed. Review them and sign up again.');
      const [last] = await latestSignups(tx, user.teamId, [row.shift_instance_id], user.userId);
      if (last && last.terms_version_hash === hash) {
        if (last.approval_status === 'REJECTED') {
          throw conflict('SIGNUP_REJECTED', 'The Manager rejected your sign-up for this shift.');
        }
        if (last.approval_status !== 'WITHDRAWN') return row.week_start; // a repeated request (NFR-05)
      }
      if (last && ['PENDING', 'APPROVED'].includes(last.approval_status)) {
        // The new consent replaces the one for the earlier terms.
        await tx`update overtime_signups set approval_status = 'WITHDRAWN' where signup_id = ${last.signup_id}`;
      }
      const [slot] = await tx`
        select slot_id, shift_start, shift_end from staffing_slots
        where team_id = ${user.teamId} and shift_instance_id = ${row.shift_instance_id} and slot_index = 0`;
      await tx`
        insert into overtime_signups ${tx({
          slot_id: slot.slot_id,
          employee_id: user.userId,
          shift_date: terms.date,
          interval_start: slot.shift_start,
          interval_end: slot.shift_end,
          offered_terms_snapshot: JSON.stringify(terms),
          terms_version_hash: hash,
          consented_at: new Date(now()),
          approval_status: 'PENDING',
        })}`;
      return row.week_start;
    });
    return list(user, weekStart);
  }

  async function withdraw(user, offerId) {
    const weekStart = await withTeamLock(getSql(), user.teamId, async (tx) => {
      const { row } = await findOffer(tx, user.teamId, offerId);
      const [last] = await latestSignups(tx, user.teamId, [row.shift_instance_id], user.userId);
      if (!last) throw notFound('You have not signed up for this shift.');
      if ((await assignedTo(tx, user.teamId, row.shift_instance_id)).includes(user.userId)) {
        throw conflict('ALREADY_ASSIGNED', 'You are already assigned to this shift. Report an absence if you cannot work.');
      }
      if (last.approval_status === 'REJECTED') throw conflict('SIGNUP_REJECTED', 'The Manager already rejected this sign-up.');
      await tx`update overtime_signups set approval_status = 'WITHDRAWN' where signup_id = ${last.signup_id}`;
      return row.week_start;
    });
    return list(user, weekStart);
  }

  async function decide(user, offerId, signupId, decision) {
    if (!['APPROVED', 'REJECTED'].includes(decision)) throw badRequest('The decision must be APPROVED or REJECTED.');
    const weekStart = await withTeamLock(getSql(), user.teamId, async (tx) => {
      const { row, terms, hash } = await findOffer(tx, user.teamId, offerId);
      requireNotStarted(terms);
      const signup = (await latestSignups(tx, user.teamId, [row.shift_instance_id])).find((s) => s.signup_id === signupId);
      if (!signup) throw notFound('This sign-up no longer exists.');
      if (signup.approval_status === decision) return row.week_start; // a repeated request (NFR-05)
      if (signup.approval_status !== 'PENDING') {
        throw conflict('SIGNUP_NOT_PENDING', `This sign-up is already ${signup.approval_status.toLowerCase()}.`);
      }
      if (decision === 'APPROVED' && signup.terms_version_hash !== hash) {
        throw conflict('TERMS_CHANGED', 'The terms changed after this sign-up. The Employee must sign up again.');
      }
      await tx`update overtime_signups set approval_status = ${decision} where signup_id = ${signupId}`;
      await recordAudit(tx, {
        teamId: user.teamId,
        actorId: user.userId,
        action: `OVERTIME_SIGNUP_${decision}`,
        targetId: signupId,
        details: { employeeId: signup.employee_id },
      });
      return row.week_start;
    });
    return list(user, weekStart);
  }

  return { list, post, changeTerms, cancel, signUp, withdraw, decide };
}

module.exports = { createOvertimeService };
