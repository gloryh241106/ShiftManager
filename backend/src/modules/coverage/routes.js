const express = require('express');
const { requireRole } = require('../../middleware/authenticate');
const { HttpError, badRequest, conflict, forbidden, notFound } = require('../../errors');
const { withTeamLock } = require('../../db');
const { isUuid } = require('../../ids');
const { REASONS } = require('../scheduling/engine');
const repo = require('../scheduling/repository');
const { replacementReasons, applyReplacement } = require('./replacement');

const ABSENCE_REASONS = ['ILLNESS', 'FAMILY', 'TRANSPORT', 'OTHER']; // the options of S-06

const ms = (value) => new Date(value).getTime();

async function coverageRequest(sql, requestId) {
  const rows = await sql`
    select cr.*, a.employee_id as absent_employee_id, s.team_id, s.week_start_date::text as week_start,
           s.shift_date::text as shift_date, s.shift_type, s.position, s.is_overtime, s.shift_start, s.shift_end
    from coverage_requests cr
    join staffing_slots s on s.slot_id=cr.slot_id
    join shift_assignments a on a.assignment_id=cr.origin_assignment_id
    where cr.request_id=${requestId}`;
  return rows[0] || null;
}

function requireTeam(request, teamId) {
  if (!request) throw notFound('Coverage request not found.');
  if (request.team_id !== teamId) {
    throw forbidden('This request belongs to another team.');
  }
}

const slotOf = (request) => ({
  slotId: request.slot_id,
  shiftDate: request.shift_date,
  shiftType: request.shift_type,
  position: request.position,
  isOvertime: request.is_overtime,
});

/** The error for a candidate who would break a hard constraint, or null (FR-15, UC-09 E2). */
function ineligible(loaded, request, interval, candidateId) {
  const reasons = replacementReasons(loaded.snapshot, loaded.versionAssignments, slotOf(request), interval, candidateId);
  if (reasons.length === 0) return null;
  return new HttpError(422, 'CONSTRAINT_VIOLATION', reasons.map((r) => REASONS[r] || r).join(' '), { reasons });
}

/**
 * Records the outcome of intervals that have ended: offers Expired, requests Unresolved at Shift End (BR-06, UC-09 E5).
 * There is no background job, so this runs before coverage data is read or changed (PA3 Section 4.5).
 */
async function closeEnded(sql, teamId, nowMs) {
  const at = new Date(nowMs);
  await sql`
    update replacement_offers o set status='EXPIRED'
    from staffing_slots s
    where s.slot_id=o.slot_id and s.team_id=${teamId} and o.status in ('PENDING','ACCEPTED') and o.effective_end <= ${at}`;
  await sql`
    update coverage_requests cr set status='UNRESOLVED_AT_SHIFT_END'
    from staffing_slots s
    where s.slot_id=cr.slot_id and s.team_id=${teamId} and cr.status='UNRESOLVED' and cr.uncovered_end <= ${at}`;
}

/** The assignment in the current official version of its week, or undefined. */
async function currentAssignment(sql, assignmentId) {
  const rows = await sql`
    select a.*, s.team_id
    from shift_assignments a
    join staffing_slots s on s.slot_id=a.slot_id
    join published_schedule_versions v on v.version_id=a.version_id
    where a.assignment_id=${assignmentId} and v.is_current`;
  return rows[0];
}

/** The request for the same shift and Employee, also when it was reported on an earlier version (BR-08). */
async function existingCoverage(sql, assignment) {
  const [request] = await sql`
    select cr.* from coverage_requests cr
    join shift_assignments a on a.assignment_id=cr.origin_assignment_id
    where cr.origin_assignment_id=${assignment.assignment_id}
       or (a.slot_id=${assignment.slot_id} and a.employee_id=${assignment.employee_id} and cr.status='UNRESOLVED')
    order by cr.created_at desc limit 1`;
  if (!request) return null;
  const [report] = await sql`
    select * from absence_reports where origin_assignment_id=${request.origin_assignment_id}
    order by reported_at desc limit 1`;
  return { report, request, reused: true };
}

/**
 * Saves an absence or no-show together with its coverage request, or returns the existing ones (BR-08, AC-34).
 * The team lock makes simultaneous identical reports run one after the other (NFR-05).
 * `check` rejects an assignment that cannot be reported and returns the fields of the report.
 */
function saveReport(sql, user, assignmentId, check) {
  return withTeamLock(sql, user.teamId, async (tx) => {
    const assignment = await currentAssignment(tx, assignmentId);
    if (!assignment) throw notFound('Assignment not found.');
    const { type, start, reason, notes } = check(assignment);
    const existing = await existingCoverage(tx, assignment);
    if (existing) return existing;
    const [report] = await tx`
      insert into absence_reports (
        origin_assignment_id, slot_id, reported_by, report_type, absence_start, reason_category, notes
      ) values (
        ${assignmentId}, ${assignment.slot_id}, ${user.userId}, ${type}, ${start}, ${reason}, ${notes || null}
      ) returning *`;
    const [request] = await tx`
      insert into coverage_requests (origin_assignment_id, slot_id, uncovered_start, uncovered_end, status)
      values (${assignmentId}, ${assignment.slot_id}, ${start}, ${assignment.effective_end}, 'UNRESOLVED')
      returning *`;
    return { report, request, reused: false };
  });
}

/** The offer, locked for a change, with its request. Both must belong to the Manager's team. */
async function lockOffer(tx, user, offerId) {
  const [offer] = await tx`select * from replacement_offers where offer_id=${offerId} for update`;
  if (!offer) throw notFound('Offer not found.');
  const request = await coverageRequest(tx, offer.request_id);
  requireTeam(request, user.teamId);
  return { offer, request };
}

const setOfferStatus = (tx, offer, status) =>
  tx`update replacement_offers set status=${status} where offer_id=${offer.offer_id}`;

/** UC-09 steps 10-12: revalidate the candidate and publish the replacement as a new version (FR-18, ADR-002). */
async function confirmReplacement(sql, req, now) {
  const idempotencyKey = req.body?.idempotencyKey || req.get('Idempotency-Key') || null;
  // A returned `error` is thrown after the commit, so that the Expired or Cancelled offer is kept.
  const { error, ...result } = await withTeamLock(sql, req.user.teamId, async (tx) => {
    const nowMs = now();
    await closeEnded(tx, req.user.teamId, nowMs);
    const { offer, request } = await lockOffer(tx, req.user, req.params.offerId);
    if (offer.resulting_version_id) {
      // A retry with the same key gets the recorded result; another confirmation is a conflict (AC-37).
      if (offer.confirm_idempotency_key === idempotencyKey) return { versionId: offer.resulting_version_id, idempotent: true };
      throw conflict('ALREADY_CONFIRMED', 'This replacement is already confirmed.');
    }
    if (offer.status === 'EXPIRED') return { error: conflict('OFFER_EXPIRED', 'The offered interval has already ended.') };
    if (offer.status !== 'ACCEPTED') throw conflict('OFFER_NOT_ACCEPTED', 'Offer must be accepted before confirmation.');
    if (request.status !== 'UNRESOLVED') throw conflict('REQUEST_CLOSED', 'Coverage request is not unresolved.');

    // During an ongoing shift the replacement starts at the confirmation time at the earliest (UC-09 A6).
    const interval = { start: Math.max(ms(offer.effective_start), nowMs), end: ms(offer.effective_end) };
    const loaded = await repo.loadSnapshot(tx, req.user.teamId, request.week_start, nowMs);
    const violation = ineligible(loaded, request, interval, offer.candidate_id);
    if (violation) {
      await setOfferStatus(tx, offer, 'CANCELLED'); // UC-09 E2: another candidate can be considered
      return { error: violation };
    }
    // UC-09 E4: the Manager confirms against the official version shown on S-07, or reviews the new one first.
    if (req.body?.reviewedVersionId && req.body.reviewedVersionId !== loaded.version.version_id) {
      throw conflict('SCHEDULE_CHANGED', 'The official schedule changed since you opened this offer. Review it and confirm again.');
    }
    const rows = applyReplacement(
      loaded.versionAssignments,
      {
        slotId: request.slot_id,
        absentEmployeeId: request.absent_employee_id,
        uncoveredStart: ms(request.uncovered_start),
      },
      offer.candidate_id,
      interval,
    );
    if (!rows) {
      throw conflict('ASSIGNMENT_CHANGED', 'The absent employee no longer holds this shift in the official schedule.');
    }
    const version = await repo.publishVersion(tx, {
      teamId: req.user.teamId,
      weekStart: request.week_start,
      managerId: req.user.userId,
      rows,
      previous: loaded.version,
      previousAssignments: loaded.versionAssignments,
    });

    await tx`
      update replacement_offers
      set status='CONFIRMED', resulting_version_id=${version.version_id}, confirm_idempotency_key=${idempotencyKey}
      where offer_id=${offer.offer_id}`;
    await tx`update coverage_requests set status='RESOLVED' where request_id=${request.request_id}`;
    return { versionId: version.version_id, idempotent: false };
  });
  if (error) throw error;
  return result;
}

/** UC-09 A4 and A5: the Manager ends a Pending or Accepted offer; the schedule does not change (FR-16). */
function cancelOffer(sql, req, now) {
  return withTeamLock(sql, req.user.teamId, async (tx) => {
    await closeEnded(tx, req.user.teamId, now());
    const { offer } = await lockOffer(tx, req.user, req.params.offerId);
    if (offer.status !== 'CANCELLED') { // a repeated request changes nothing (NFR-05)
      if (!['PENDING', 'ACCEPTED'].includes(offer.status)) {
        throw conflict('OFFER_CLOSED', `This offer is already ${offer.status.toLowerCase()}.`);
      }
      await setOfferStatus(tx, offer, 'CANCELLED');
    }
    return { offer: { ...offer, status: 'CANCELLED' } };
  });
}

// F04 routes are grouped by: read, report, candidates/offers, and confirmation.
function coverageRoutes(getSql, now) {
  const router = express.Router();
  for (const name of ['requestId', 'offerId']) {
    router.param(name, (_req, _res, next, value) => next(isUuid(value) ? undefined : notFound()));
  }

  router.get('/coverage/my-assignments', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      // Every published week counts; shifts that have ended can no longer be reported (BR-08).
      const rows = await sql`
        select a.assignment_id, a.slot_id, a.shift_date::text as shift_date, a.shift_type, a.position,
               a.effective_start, a.effective_end, a.status
        from shift_assignments a
        join published_schedule_versions v on v.version_id=a.version_id
        where v.is_current and a.employee_id=${req.user.userId} and a.effective_end > ${new Date(now())}
        order by a.effective_start`;
      res.json({ assignments: rows });
    } catch (error) { next(error); }
  });

  router.post('/coverage/absence', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const { assignmentId, reasonCategory, notes, absenceStart } = req.body || {};
      if (!isUuid(assignmentId)) throw badRequest('Select the assigned shift.');
      if (!ABSENCE_REASONS.includes(reasonCategory)) throw badRequest('Select a reason for the absence.'); // AC-33
      const saved = await saveReport(getSql(), req.user, assignmentId, (assignment) => {
        if (assignment.employee_id !== req.user.userId) throw forbidden('You can only report your own absence.');
        if (ms(assignment.effective_end) <= now()) throw badRequest('Cannot report absence for completed shifts.');
        const start = new Date(absenceStart || assignment.effective_start);
        if (Number.isNaN(start.getTime())) throw badRequest('absenceStart is invalid.');
        if (start < assignment.effective_start || start >= assignment.effective_end) {
          throw badRequest('absenceStart must be inside the assigned interval.');
        }
        return { type: 'ABSENCE', start, reason: reasonCategory, notes };
      });
      res.status(saved.reused ? 200 : 201).json(saved);
    } catch (error) { next(error); }
  });

  // The Employee's own reports and the no-shows recorded for them (S-06).
  router.get('/coverage/my-absences', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      await closeEnded(sql, req.user.teamId, now());
      const absences = await sql`
        select r.report_id, r.report_type, r.reason_category, r.notes, r.absence_start, r.reported_at,
               s.shift_date::text as shift_date, s.shift_type, s.position, cr.status
        from absence_reports r
        join shift_assignments a on a.assignment_id=r.origin_assignment_id
        join staffing_slots s on s.slot_id=r.slot_id
        join coverage_requests cr on cr.origin_assignment_id=r.origin_assignment_id
        where a.employee_id=${req.user.userId}
        order by r.absence_start desc`;
      res.json({ absences });
    } catch (error) { next(error); }
  });

  router.post('/coverage/no-show', requireRole('MANAGER'), async (req, res, next) => {
    try {
      const { assignmentId, notes } = req.body || {};
      if (!isUuid(assignmentId)) throw badRequest('Select the assignment.');
      const saved = await saveReport(getSql(), req.user, assignmentId, (assignment) => {
        if (assignment.team_id !== req.user.teamId) throw forbidden('This assignment belongs to another team.');
        if (ms(assignment.effective_start) > now()) {
          throw badRequest('A no-show can only be recorded after the shift has started.');
        }
        return { type: 'NO_SHOW', start: assignment.effective_start, reason: 'NO_SHOW', notes };
      });
      res.status(saved.reused ? 200 : 201).json(saved);
    } catch (error) { next(error); }
  });

  router.get('/coverage/requests', requireRole('MANAGER'), async (req, res, next) => {
    try {
      const sql = getSql();
      await closeEnded(sql, req.user.teamId, now());
      const rows = await sql`
        select cr.*, a.employee_id as absent_employee_id, p.full_name as absent_full_name,
               s.shift_date::text as shift_date, s.shift_type, s.position, s.shift_start, s.shift_end
        from coverage_requests cr
        join shift_assignments a on a.assignment_id=cr.origin_assignment_id
        join staffing_slots s on s.slot_id=cr.slot_id
        left join employee_profiles p on p.employee_id=a.employee_id
        where s.team_id=${req.user.teamId}
        order by cr.created_at desc`;
      res.json({ requests: rows });
    } catch (error) { next(error); }
  });

  router.get('/coverage/team-assignments', requireRole('MANAGER'), async (req, res, next) => {
    try {
      const sql = getSql();
      // For the no-show form: only shifts that are running now can be a no-show that still needs cover (FR-14).
      const rows = await sql`
        select a.assignment_id, a.slot_id, a.employee_id, p.full_name, a.shift_date::text as shift_date,
               a.shift_type, a.position, a.effective_start, a.effective_end
        from shift_assignments a
        join published_schedule_versions v on v.version_id=a.version_id
        left join employee_profiles p on p.employee_id=a.employee_id
        where v.is_current and v.team_id=${req.user.teamId}
          and a.effective_start <= ${new Date(now())} and a.effective_end > ${new Date(now())}
        order by a.effective_start, p.full_name`;
      res.json({ assignments: rows });
    } catch (error) { next(error); }
  });

  router.get('/coverage/requests/:requestId/offers', requireRole('MANAGER'), async (req, res, next) => {
    try {
      const sql = getSql();
      const request = await coverageRequest(sql, req.params.requestId);
      requireTeam(request, req.user.teamId);
      await closeEnded(sql, req.user.teamId, now());
      const version = await repo.currentVersion(sql, request.team_id, request.week_start);
      const offers = await sql`
        select o.*, p.full_name
        from replacement_offers o
        left join employee_profiles p on p.employee_id=o.candidate_id
        where o.request_id=${req.params.requestId}
        order by o.offered_at desc`;
      res.json({ offers, versionId: version.version_id });
    } catch (error) { next(error); }
  });

  router.get('/coverage/requests/:requestId/candidates', requireRole('MANAGER'), async (req, res, next) => {
    try {
      const sql = getSql();
      const request = await coverageRequest(sql, req.params.requestId);
      requireTeam(request, req.user.teamId);
      const nowMs = now();
      const interval = { start: Math.max(ms(request.uncovered_start), nowMs), end: ms(request.uncovered_end) };
      if (interval.end <= nowMs) return res.json({ candidates: [] });

      const { snapshot, versionAssignments } = await repo.loadSnapshot(sql, request.team_id, request.week_start, nowMs);
      const candidates = snapshot.employees
        .filter((e) => replacementReasons(snapshot, versionAssignments, slotOf(request), interval, e.employeeId).length === 0)
        .map((e) => ({ userId: e.employeeId, fullName: e.fullName, qualifications: e.qualifications }));
      res.json({ candidates });
    } catch (error) { next(error); }
  });

  router.post('/coverage/requests/:requestId/offers', requireRole('MANAGER'), async (req, res, next) => {
    try {
      const { candidateId, effectiveStart, effectiveEnd } = req.body || {};
      if (!isUuid(candidateId) || !effectiveStart || !effectiveEnd) {
        throw badRequest('candidateId, effectiveStart and effectiveEnd are required.');
      }
      const start = new Date(effectiveStart);
      const end = new Date(effectiveEnd);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
        throw badRequest('Invalid effective interval.');
      }
      if (end.getTime() <= now()) throw badRequest('The offered interval has already ended.');

      const offer = await withTeamLock(getSql(), req.user.teamId, async (tx) => {
        const request = await coverageRequest(tx, req.params.requestId);
        requireTeam(request, req.user.teamId);
        if (request.status !== 'UNRESOLVED') throw conflict('REQUEST_CLOSED', 'Coverage request is not unresolved.');
        if (start < request.uncovered_start || end > request.uncovered_end) {
          throw badRequest('Effective interval must stay within the uncovered part of the shift.');
        }
        await closeEnded(tx, req.user.teamId, now());
        const active = await tx`
          select offer_id from replacement_offers
          where slot_id=${request.slot_id} and status in ('PENDING','ACCEPTED') limit 1`;
        if (active[0]) throw conflict('ACTIVE_OFFER', 'An active offer already exists for this position. Cancel it first.');

        const loaded = await repo.loadSnapshot(tx, request.team_id, request.week_start, now());
        const violation = ineligible(loaded, request, { start: start.getTime(), end: end.getTime() }, candidateId);
        if (violation) throw violation;
        const [created] = await tx`
          insert into replacement_offers (request_id, slot_id, candidate_id, effective_start, effective_end, status)
          values (${request.request_id}, ${request.slot_id}, ${candidateId}, ${start}, ${end}, 'PENDING')
          returning *`;
        return created;
      });
      res.status(201).json({ offer });
    } catch (error) { next(error); }
  });

  router.get('/coverage/offers/me', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      await closeEnded(sql, req.user.teamId, now());
      const rows = await sql`
        select o.*, s.shift_date::text as shift_date, s.shift_type, s.position, s.shift_start, s.shift_end
        from replacement_offers o
        join staffing_slots s on s.slot_id=o.slot_id
        where o.candidate_id=${req.user.userId} and s.team_id=${req.user.teamId}
        order by o.offered_at desc`;
      res.json({ offers: rows });
    } catch (error) { next(error); }
  });

  router.post('/coverage/offers/:offerId/respond', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      const response = String(req.body?.status || '').toUpperCase();
      if (!['ACCEPTED', 'DECLINED'].includes(response)) {
        throw badRequest('status must be ACCEPTED or DECLINED.');
      }
      await closeEnded(sql, req.user.teamId, now());
      const [offer] = await sql`select candidate_id from replacement_offers where offer_id=${req.params.offerId}`;
      if (!offer) throw notFound('Offer not found.');
      if (offer.candidate_id !== req.user.userId) throw forbidden('This offer is addressed to another Employee.'); // AC-36
      const [updated] = await sql`
        update replacement_offers
        set status=${response}, consented_at=${response === 'ACCEPTED' ? new Date(now()) : null}
        where offer_id=${req.params.offerId} and status='PENDING'
        returning *`;
      if (updated) return res.json({ offer: updated });
      const [closed] = await sql`select * from replacement_offers where offer_id=${req.params.offerId}`;
      if (closed.status !== response) {
        throw conflict('OFFER_CLOSED', `This offer is already ${closed.status.toLowerCase()}.`);
      }
      res.json({ offer: closed }); // the same response sent again (NFR-05)
    } catch (error) { next(error); }
  });

  router.post('/coverage/offers/:offerId/cancel', requireRole('MANAGER'), async (req, res, next) => {
    try {
      res.json(await cancelOffer(getSql(), req, now));
    } catch (error) { next(error); }
  });

  router.post('/coverage/offers/:offerId/confirm', requireRole('MANAGER'), async (req, res, next) => {
    try {
      res.status(200).json(await confirmReplacement(getSql(), req, now));
    } catch (error) { next(error); }
  });

  return router;
}

module.exports = coverageRoutes;
