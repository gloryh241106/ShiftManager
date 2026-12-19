const express = require('express');
const { requireRole } = require('../../middleware/authenticate');
const { HttpError, badRequest, conflict, notFound } = require('../../errors');
const { withTeamLock } = require('../../db');
const { REASONS } = require('../scheduling/engine');
const repo = require('../scheduling/repository');
const { replacementReasons, applyReplacement } = require('./replacement');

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
    throw new HttpError(403, 'FORBIDDEN', 'This request belongs to another team.');
  }
}

const slotOf = (request) => ({
  slotId: request.slot_id,
  shiftDate: request.shift_date,
  shiftType: request.shift_type,
  position: request.position,
  isOvertime: request.is_overtime,
});

/** Rejects a candidate who would break a hard constraint and names the constraints (FR-15, UC-09 E2). */
function requireEligible(loaded, request, interval, candidateId) {
  const reasons = replacementReasons(loaded.snapshot, loaded.versionAssignments, slotOf(request), interval, candidateId);
  if (reasons.length > 0) {
    throw new HttpError(422, 'CONSTRAINT_VIOLATION', reasons.map((r) => REASONS[r] || r).join(' '), { reasons });
  }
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

/** An open absence for the same shift and Employee, also when it was reported on an earlier version (BR-08). */
async function alreadyReported(sql, assignment) {
  const rows = await sql`
    select 1 from absence_reports r
    left join coverage_requests cr on cr.origin_assignment_id=r.origin_assignment_id
    join shift_assignments a on a.assignment_id=r.origin_assignment_id
    where r.origin_assignment_id=${assignment.assignment_id}
       or (a.slot_id=${assignment.slot_id} and a.employee_id=${assignment.employee_id} and cr.status='UNRESOLVED')
    limit 1`;
  return rows.length > 0;
}

/** UC-09 steps 10-12: revalidate the candidate and publish the replacement as a new version (FR-18, ADR-002). */
async function confirmReplacement(sql, req, now) {
  const idempotencyKey = req.body?.idempotencyKey || req.get('Idempotency-Key') || null;
  return withTeamLock(sql, req.user.teamId, async (tx) => {
    const [offer] = await tx`select * from replacement_offers where offer_id=${req.params.offerId} for update`;
    if (!offer) throw notFound('Offer not found.');
    const request = await coverageRequest(tx, offer.request_id);
    requireTeam(request, req.user.teamId);
    if (offer.resulting_version_id) return { versionId: offer.resulting_version_id, idempotent: true };
    if (offer.status !== 'ACCEPTED') throw badRequest('Offer must be accepted before confirmation.');
    if (request.status !== 'UNRESOLVED') throw conflict('REQUEST_CLOSED', 'Coverage request is not unresolved.');

    // During an ongoing shift the replacement starts at the confirmation time at the earliest (UC-09 A6).
    const nowMs = now();
    const interval = { start: Math.max(ms(offer.effective_start), nowMs), end: ms(offer.effective_end) };
    if (interval.end <= nowMs) throw conflict('OFFER_EXPIRED', 'The offered interval has already ended.');

    const loaded = await repo.loadSnapshot(tx, req.user.teamId, request.week_start, nowMs);
    requireEligible(loaded, request, interval, offer.candidate_id);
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
}

// F04 routes are grouped by: read, report, candidates/offers, and confirmation.
function coverageRoutes(getSql, now) {
  const router = express.Router();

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
      const sql = getSql();
      const { assignmentId, reasonCategory, notes, absenceStart } = req.body;
      if (!assignmentId || !reasonCategory) throw badRequest('assignmentId and reasonCategory are required.');

      const assignment = await currentAssignment(sql, assignmentId);
      if (!assignment || assignment.employee_id !== req.user.userId) throw notFound('Assignment not found.');
      if (ms(assignment.effective_end) <= now()) throw badRequest('This shift has already ended.');
      const start = absenceStart ? new Date(absenceStart) : new Date(assignment.effective_start);
      if (Number.isNaN(start.getTime())) throw badRequest('absenceStart is invalid.');
      if (start < new Date(assignment.effective_start) || start >= new Date(assignment.effective_end)) {
        throw badRequest('absenceStart must be inside the assigned interval.');
      }

      if (await alreadyReported(sql, assignment)) throw badRequest('Absence already reported for this assignment.');

      const [report] = await sql`
        insert into absence_reports (
          origin_assignment_id, slot_id, reported_by, report_type,
          absence_start, reason_category, notes
        ) values (
          ${assignmentId}, ${assignment.slot_id}, ${req.user.userId}, 'ABSENCE',
          ${start}, ${reasonCategory}, ${notes || null}
        ) returning *`;
      const [request] = await sql`
        insert into coverage_requests (
          origin_assignment_id, slot_id, uncovered_start, uncovered_end, status
        ) values (
          ${assignmentId}, ${assignment.slot_id}, ${start},
          ${assignment.effective_end}, 'UNRESOLVED'
        ) returning *`;
      res.status(201).json({ report, request });
    } catch (error) { next(error); }
  });

  router.post('/coverage/no-show', requireRole('MANAGER'), async (req, res, next) => {
    try {
      const sql = getSql();
      const { assignmentId, notes } = req.body;
      if (!assignmentId) throw badRequest('assignmentId is required.');

      const assignment = await currentAssignment(sql, assignmentId);
      if (!assignment || assignment.team_id !== req.user.teamId) throw notFound('Assignment not found.');
      if (ms(assignment.effective_start) > now()) throw badRequest('A no-show can only be recorded after the shift has started.');

      if (await alreadyReported(sql, assignment)) throw badRequest('Absence/no-show already recorded for this assignment.');

      const [report] = await sql`
        insert into absence_reports (
          origin_assignment_id, slot_id, reported_by, report_type,
          absence_start, reason_category, notes
        ) values (
          ${assignmentId}, ${assignment.slot_id}, ${req.user.userId}, 'NO_SHOW',
          ${assignment.effective_start}, 'NO_SHOW', ${notes || null}
        ) returning *`;
      const [request] = await sql`
        insert into coverage_requests (
          origin_assignment_id, slot_id, uncovered_start, uncovered_end, status
        ) values (
          ${assignmentId}, ${assignment.slot_id}, ${assignment.effective_start},
          ${assignment.effective_end}, 'UNRESOLVED'
        ) returning *`;
      res.status(201).json({ report, request });
    } catch (error) { next(error); }
  });

  router.get('/coverage/requests', requireRole('MANAGER'), async (req, res, next) => {
    try {
      const sql = getSql();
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
      const offers = await sql`
        select o.*, p.full_name
        from replacement_offers o
        left join employee_profiles p on p.employee_id=o.candidate_id
        where o.request_id=${req.params.requestId}
        order by o.offered_at desc`;
      res.json({ offers });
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
      const sql = getSql();
      const { candidateId, effectiveStart, effectiveEnd } = req.body;
      if (!candidateId || !effectiveStart || !effectiveEnd) {
        throw badRequest('candidateId, effectiveStart and effectiveEnd are required.');
      }

      const request = await coverageRequest(sql, req.params.requestId);
      requireTeam(request, req.user.teamId);
      if (request.status !== 'UNRESOLVED') throw badRequest('Coverage request is not unresolved.');

      const start = new Date(effectiveStart);
      const end = new Date(effectiveEnd);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
        throw badRequest('Invalid effective interval.');
      }
      if (start < new Date(request.uncovered_start) || end > new Date(request.uncovered_end)) {
        throw badRequest('Effective interval must stay within the uncovered part of the shift.');
      }

      if (end.getTime() <= now()) throw badRequest('The offered interval has already ended.');

      const loaded = await repo.loadSnapshot(sql, request.team_id, request.week_start, now());
      requireEligible(loaded, request, { start: start.getTime(), end: end.getTime() }, candidateId);

      const active = await sql`
        select offer_id from replacement_offers
        where request_id=${request.request_id} and status in ('PENDING','ACCEPTED') limit 1`;
      if (active[0]) throw badRequest('An active offer already exists for this request.');

      const [offer] = await sql`
        insert into replacement_offers (
          request_id, slot_id, candidate_id, effective_start, effective_end, status
        ) values (
          ${request.request_id}, ${request.slot_id}, ${candidateId}, ${start}, ${end}, 'PENDING'
        ) returning *`;
      res.status(201).json({ offer });
    } catch (error) { next(error); }
  });

  router.get('/coverage/offers/me', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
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
      const response = String(req.body.status || '').toUpperCase();
      if (!['ACCEPTED', 'DECLINED'].includes(response)) {
        throw badRequest('status must be ACCEPTED or DECLINED.');
      }
      const rows = await sql`
        update replacement_offers
        set status=${response}, consented_at=${response === 'ACCEPTED' ? new Date() : null}
        where offer_id=${req.params.offerId}
          and candidate_id=${req.user.userId}
          and status='PENDING'
        returning *`;
      if (!rows[0]) throw notFound('Pending offer not found.');
      res.json({ offer: rows[0] });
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
