const express = require('express');
const { requireRole } = require('../../middleware/authenticate');
const { HttpError, notFound } = require('../../errors');
const { withTeamLock } = require('../../db');

function badRequest(message) {
  return new HttpError(400, 'BAD_REQUEST', message);
}

async function currentVersion(sql, teamId) {
  const rows = await sql`
    select * from published_schedule_versions
    where team_id=${teamId} and is_current=true
    order by published_at desc limit 1`;
  return rows[0] || null;
}

async function coverageRequest(sql, requestId) {
  const rows = await sql`
    select cr.*, s.team_id, s.position, s.shift_start, s.shift_end
    from coverage_requests cr
    join staffing_slots s on s.slot_id=cr.slot_id
    where cr.request_id=${requestId}`;
  return rows[0] || null;
}

function requireTeam(request, teamId) {
  if (!request) throw notFound('Coverage request not found.');
  if (request.team_id !== teamId) {
    throw new HttpError(403, 'FORBIDDEN', 'This request belongs to another team.');
  }
}

async function hasConflict(sql, employeeId, start, end) {
  const rows = await sql`
    select 1 from shift_assignments
    where employee_id=${employeeId}
      and effective_start < ${end}
      and effective_end > ${start}
    limit 1`;
  return Boolean(rows[0]);
}

function isQualified(employee, position) {
  return Array.isArray(employee.qualifications) && employee.qualifications.includes(position);
}

async function confirmReplacement(sql, req) {
  const offerRows = await sql`
    select o.*, cr.origin_assignment_id, s.team_id
    from replacement_offers o
    join coverage_requests cr on cr.request_id=o.request_id
    join staffing_slots s on s.slot_id=o.slot_id
    where o.offer_id=${req.params.offerId}`;
  const offer = offerRows[0];
  if (!offer) throw notFound('Offer not found.');
  if (offer.team_id !== req.user.teamId) throw new HttpError(403, 'FORBIDDEN', 'Offer belongs to another team.');
  if (offer.resulting_version_id) return { versionId: offer.resulting_version_id, idempotent: true };
  if (offer.status !== 'ACCEPTED') throw badRequest('Offer must be accepted before confirmation.');

  const idempotencyKey = req.body.idempotencyKey || req.get('Idempotency-Key') || null;
  return withTeamLock(sql, req.user.teamId, async (tx) => {
    const lockedRows = await tx`
      select o.*, cr.origin_assignment_id, s.team_id
      from replacement_offers o
      join coverage_requests cr on cr.request_id=o.request_id
      join staffing_slots s on s.slot_id=o.slot_id
      where o.offer_id=${req.params.offerId} for update`;
    const lockedOffer = lockedRows[0];
    if (!lockedOffer) throw notFound('Offer not found.');
    if (lockedOffer.resulting_version_id) return { versionId: lockedOffer.resulting_version_id, idempotent: true };
    if (lockedOffer.status !== 'ACCEPTED') throw badRequest('Offer must be accepted before confirmation.');
    if (idempotencyKey && lockedOffer.confirm_idempotency_key &&
        lockedOffer.confirm_idempotency_key !== idempotencyKey) {
      throw badRequest('Idempotency key mismatch.');
    }

    const currentRows = await tx`
      select * from published_schedule_versions
      where team_id=${req.user.teamId} and is_current=true
      order by published_at desc limit 1`;
    const current = currentRows[0];
    if (!current) throw badRequest('No current published schedule.');

    const assignments = await tx`select * from shift_assignments where version_id=${current.version_id}`;
    const origin = assignments.find((a) => a.assignment_id === lockedOffer.origin_assignment_id);
    if (!origin) throw badRequest('Origin assignment not found.');

    const nextNumberRows = await tx`
      select coalesce(max(version_number),0)+1 as next_number
      from published_schedule_versions where team_id=${req.user.teamId}`;
    await tx`update published_schedule_versions set is_current=false where version_id=${current.version_id}`;
    const [nextVersion] = await tx`
      insert into published_schedule_versions (
        team_id, week_start_date, version_number, published_by, published_at, is_current
      ) values (
        ${req.user.teamId}, ${current.week_start_date}, ${nextNumberRows[0].next_number},
        ${req.user.userId}, now(), true
      ) returning *`;

    // Copy assignments unchanged in the new immutable version.
    for (const assignment of assignments) {
      if (assignment.assignment_id === origin.assignment_id) continue;
      await tx`
        insert into shift_assignments (
          version_id, slot_id, employee_id, shift_date, shift_type, position,
          effective_start, effective_end, is_overtime, status
        ) values (
          ${nextVersion.version_id}, ${assignment.slot_id}, ${assignment.employee_id}, ${assignment.shift_date},
          ${assignment.shift_type}, ${assignment.position}, ${assignment.effective_start},
          ${assignment.effective_end}, ${assignment.is_overtime}, ${assignment.status}
        )`;
    }

    // Split the original interval for mid-shift replacements.
    const offerStart = new Date(lockedOffer.effective_start);
    const offerEnd = new Date(lockedOffer.effective_end);
    const originStart = new Date(origin.effective_start);
    const originEnd = new Date(origin.effective_end);

    if (offerStart > originStart) {
      await tx`
        insert into shift_assignments (
          version_id, slot_id, employee_id, shift_date, shift_type, position,
          effective_start, effective_end, is_overtime, status
        ) values (
          ${nextVersion.version_id}, ${origin.slot_id}, ${origin.employee_id}, ${origin.shift_date},
          ${origin.shift_type}, ${origin.position}, ${originStart}, ${offerStart},
          ${origin.is_overtime}, ${origin.status}
        )`;
    }
    await tx`
      insert into shift_assignments (
        version_id, slot_id, employee_id, shift_date, shift_type, position,
        effective_start, effective_end, is_overtime, status
      ) values (
        ${nextVersion.version_id}, ${origin.slot_id}, ${lockedOffer.candidate_id}, ${origin.shift_date},
        ${origin.shift_type}, ${origin.position}, ${offerStart}, ${offerEnd},
        ${origin.is_overtime}, ${origin.status}
      )`;
    if (offerEnd < originEnd) {
      await tx`
        insert into shift_assignments (
          version_id, slot_id, employee_id, shift_date, shift_type, position,
          effective_start, effective_end, is_overtime, status
        ) values (
          ${nextVersion.version_id}, ${origin.slot_id}, ${origin.employee_id}, ${origin.shift_date},
          ${origin.shift_type}, ${origin.position}, ${offerEnd}, ${originEnd},
          ${origin.is_overtime}, ${origin.status}
        )`;
    }

    await tx`
      update replacement_offers
      set status='CONFIRMED', resulting_version_id=${nextVersion.version_id},
          confirm_idempotency_key=${idempotencyKey}, confirm_payload_hash=null
      where offer_id=${req.params.offerId}`;
    await tx`update coverage_requests set status='RESOLVED' where request_id=${lockedOffer.request_id}`;
    await tx`
      insert into schedule_acknowledgements (version_id, employee_id, status)
      select ${nextVersion.version_id}, employee_id, 'PENDING'
      from employee_profiles p
      join users u on u.user_id=p.employee_id
      where u.team_id=${req.user.teamId} and u.is_active=true
      on conflict (version_id, employee_id) do nothing`;

    return { versionId: nextVersion.version_id, idempotent: false };
  });
}

// F04 routes are grouped by: read, report, candidates/offers, and confirmation.
function coverageRoutes(getSql) {
  const router = express.Router();

  router.get('/coverage/my-assignments', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      const version = await currentVersion(sql, req.user.teamId);
      if (!version) return res.json({ assignments: [] });
      const rows = await sql`
        select a.assignment_id, a.slot_id, a.shift_date, a.shift_type, a.position,
               a.effective_start, a.effective_end, a.status
        from shift_assignments a
        where a.version_id=${version.version_id} and a.employee_id=${req.user.userId}
        order by a.effective_start`;
      res.json({ assignments: rows });
    } catch (error) { next(error); }
  });

  router.post('/coverage/absence', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      const { assignmentId, reasonCategory, notes, absenceStart } = req.body;
      if (!assignmentId || !reasonCategory) throw badRequest('assignmentId and reasonCategory are required.');

      const version = await currentVersion(sql, req.user.teamId);
      const assignments = version ? await sql`
        select a.*, s.slot_id
        from shift_assignments a
        join staffing_slots s on s.slot_id=a.slot_id
        where a.assignment_id=${assignmentId}
          and a.version_id=${version.version_id}
          and a.employee_id=${req.user.userId}` : [];
      if (!assignments[0]) throw notFound('Assignment not found.');

      const assignment = assignments[0];
      const start = absenceStart ? new Date(absenceStart) : new Date(assignment.effective_start);
      if (Number.isNaN(start.getTime())) throw badRequest('absenceStart is invalid.');
      if (start < new Date(assignment.effective_start) || start >= new Date(assignment.effective_end)) {
        throw badRequest('absenceStart must be inside the assigned interval.');
      }

      const existing = await sql`select report_id from absence_reports where origin_assignment_id=${assignmentId}`;
      if (existing[0]) throw badRequest('Absence already reported for this assignment.');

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

      const version = await currentVersion(sql, req.user.teamId);
      const assignments = version ? await sql`
        select a.*, s.slot_id
        from shift_assignments a
        join staffing_slots s on s.slot_id=a.slot_id
        where a.assignment_id=${assignmentId} and a.version_id=${version.version_id}` : [];
      if (!assignments[0]) throw notFound('Assignment not found.');

      const assignment = assignments[0];
      const slotTeam = await sql`select team_id from staffing_slots where slot_id=${assignment.slot_id}`;
      if (slotTeam[0]?.team_id !== req.user.teamId) throw badRequest('Assignment belongs to another team.');

      const existing = await sql`select report_id from absence_reports where origin_assignment_id=${assignmentId}`;
      if (existing[0]) throw badRequest('Absence/no-show already recorded for this assignment.');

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
               s.shift_date, s.shift_type, s.position, s.shift_start, s.shift_end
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
      const version = await currentVersion(sql, req.user.teamId);
      if (!version) return res.json({ assignments: [] });
      const rows = await sql`
        select a.assignment_id, a.slot_id, a.employee_id, p.full_name, a.shift_date,
               a.shift_type, a.position, a.effective_start, a.effective_end
        from shift_assignments a
        join staffing_slots s on s.slot_id=a.slot_id
        left join employee_profiles p on p.employee_id=a.employee_id
        where a.version_id=${version.version_id} and s.team_id=${req.user.teamId}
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
      const employees = await sql`
        select u.user_id, u.team_id, p.full_name, p.qualifications
        from users u
        join employee_profiles p on p.employee_id=u.user_id
        where u.team_id=${request.team_id} and u.role='EMPLOYEE' and u.is_active=true`;
      const candidates = [];
      for (const employee of employees) {
        if (!isQualified(employee, request.position)) continue;
        if (!await hasConflict(sql, employee.user_id, request.uncovered_start, request.uncovered_end)) {
          candidates.push({
            userId: employee.user_id,
            fullName: employee.full_name,
            qualifications: employee.qualifications,
          });
        }
      }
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
      if (start < new Date(request.shift_start) || end > new Date(request.shift_end)) {
        throw badRequest('Effective interval must stay within the shift.');
      }

      const candidates = await sql`
        select u.user_id, p.qualifications
        from users u
        join employee_profiles p on p.employee_id=u.user_id
        where u.user_id=${candidateId}
          and u.team_id=${request.team_id}
          and u.is_active=true`;
      if (!candidates[0] || !isQualified(candidates[0], request.position)) {
        throw badRequest('Candidate is not eligible for this position.');
      }
      if (await hasConflict(sql, candidateId, start, end)) {
        throw badRequest('Candidate has a conflicting assignment.');
      }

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
        select o.*, s.shift_date, s.shift_type, s.position, s.shift_start, s.shift_end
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
      res.status(200).json(await confirmReplacement(getSql(), req));
    } catch (error) { next(error); }
  });

  return router;
}

module.exports = coverageRoutes;
