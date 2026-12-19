const express = require('express');
const { requireRole } = require('../../middleware/authenticate');
const { badRequest, conflict, notFound } = require('../../errors');
const { isMonday, weekOf } = require('../scheduling/week');
const { changesBetween } = require('./changes');

/** Current official version of every published week of the team, oldest week first. */
async function publishedWeeks(sql, teamId) {
  return sql`
    select week_start_date::text as week_start, version_id, version_number, published_at
    from published_schedule_versions
    where team_id = ${teamId} and is_current
    order by week_start_date`;
}

/** The requested week, otherwise the current or next published week, otherwise the latest one. */
function chooseWeek(weeks, requested, nowMs) {
  if (requested !== undefined) {
    if (!isMonday(requested)) throw badRequest('weekStart must be a Monday (YYYY-MM-DD).');
    return weeks.find((w) => w.week_start === requested) || null;
  }
  return weeks.find((w) => w.week_start >= weekOf(nowMs)) || weeks[weeks.length - 1] || null;
}

const weekList = (weeks) => weeks.map((w) => w.week_start);

async function employeeAssignments(sql, versionId, employeeId) {
  return sql`
    select slot_id, shift_date::text as shift_date, shift_type, position, is_overtime, effective_start, effective_end
    from shift_assignments
    where version_id = ${versionId} and employee_id = ${employeeId}
    order by effective_start`;
}

// F03: read published rosters and record Employee acknowledgements.
function rosterRoutes(getSql, now) {
  const router = express.Router();

  router.get('/roster/my', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      const weeks = await publishedWeeks(sql, req.user.teamId);
      const version = chooseWeek(weeks, req.query.weekStart, now());
      const assignments = version ? await employeeAssignments(sql, version.version_id, req.user.userId) : [];
      res.json({ weeks: weekList(weeks), version, assignments });
    } catch (error) { next(error); }
  });

  // UC-07: the latest version of the week that affects this Employee, compared with the last one they
  // acknowledged (BR-09). Versions that do not affect them (NOT_REQUIRED) are skipped.
  router.get('/roster/updates', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      const weeks = await publishedWeeks(sql, req.user.teamId);
      const history = await sql`
        select v.week_start_date::text as week_start, v.version_id, v.version_number, v.published_at,
               a.status, a.acknowledged_at
        from schedule_acknowledgements a
        join published_schedule_versions v on v.version_id = a.version_id
        where a.employee_id = ${req.user.userId} and v.team_id = ${req.user.teamId}
        order by v.week_start_date, v.version_number desc`;
      const pendingWeeks = [...new Set(history.filter((h) => h.status === 'PENDING').map((h) => h.week_start))];
      const selected = chooseWeek(weeks, req.query.weekStart ?? pendingWeeks[0], now());
      const ofWeek = history.filter((h) => h.week_start === selected?.week_start);
      const applicable = ofWeek.find((h) => h.status === 'PENDING' || h.status === 'ACKNOWLEDGED');
      const response = { weeks: weekList(weeks), pendingWeeks, weekStart: selected?.week_start || null };
      if (!applicable) return res.json({ ...response, version: null, changes: [], acknowledgement: null });

      const base = ofWeek.find((h) => h.status === 'ACKNOWLEDGED' && h.version_number < applicable.version_number);
      const after = await employeeAssignments(sql, applicable.version_id, req.user.userId);
      const before = base ? await employeeAssignments(sql, base.version_id, req.user.userId) : [];
      const { status, acknowledged_at, ...version } = applicable;
      res.json({
        ...response,
        version,
        comparedWithVersion: base ? base.version_number : null,
        changes: changesBetween(before, after),
        acknowledgement: { status, acknowledged_at },
      });
    } catch (error) { next(error); }
  });

  router.post('/roster/versions/:versionId/acknowledge', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      const mine = sql`version_id = ${req.params.versionId} and employee_id = ${req.user.userId}`;
      const [updated] = await sql`
        update schedule_acknowledgements set status = 'ACKNOWLEDGED', acknowledged_at = ${new Date(now())}
        where ${mine} and status = 'PENDING'
        returning *`;
      if (updated) return res.json(updated);

      const [existing] = await sql`select * from schedule_acknowledgements where ${mine}`;
      if (!existing) throw notFound('Acknowledgement not found.');
      if (existing.status !== 'ACKNOWLEDGED') {
        throw conflict('NOT_PENDING', 'This version does not need your acknowledgement. Reload to see the latest update.');
      }
      res.json(existing); // UC-07 E1: repeating the action keeps the first acknowledgement
    } catch (error) { next(error); }
  });

  router.get('/roster/team', requireRole('MANAGER', 'BOSS'), async (req, res, next) => {
    try {
      const sql = getSql();
      const teamId = req.user.role === 'MANAGER'
        ? req.user.teamId
        : req.query.teamId || req.user.teamId;
      const weeks = await publishedWeeks(sql, teamId);
      const version = chooseWeek(weeks, req.query.weekStart, now());
      if (!version) return res.json({ weeks: weekList(weeks), version: null, employees: [], assignments: [] });

      // FR-12: the status of the latest version that affects each Employee.
      const employees = await sql`
        select u.user_id, u.email, p.full_name,
               coalesce(a.status, 'NOT_REQUIRED') as acknowledgement_status, a.acknowledged_at
        from users u
        left join employee_profiles p on p.employee_id = u.user_id
        left join lateral (
          select x.status, x.acknowledged_at
          from schedule_acknowledgements x
          join published_schedule_versions v on v.version_id = x.version_id
          where x.employee_id = u.user_id and v.team_id = ${teamId} and v.week_start_date = ${version.week_start}
            and x.status in ('PENDING', 'ACKNOWLEDGED')
          order by v.version_number desc limit 1
        ) a on true
        where u.team_id = ${teamId} and u.role = 'EMPLOYEE' and u.is_active
        order by p.full_name`;
      const assignments = await sql`
        select employee_id, shift_date::text as shift_date, shift_type, position, effective_start, effective_end
        from shift_assignments
        where version_id = ${version.version_id}
        order by effective_start`;
      res.json({ weeks: weekList(weeks), version, employees, assignments });
    } catch (error) { next(error); }
  });

  router.get('/roster/boss-overview', requireRole('BOSS'), async (req, res, next) => {
    try {
      const sql = getSql();
      const weeks = await sql`
        select distinct week_start_date::text as week_start
        from published_schedule_versions where is_current order by 1`;
      const requested = chooseWeek(weeks, req.query.weekStart, now());
      const weekStart = requested ? requested.week_start : req.query.weekStart || null;
      const teams = await sql`
        select t.team_id, t.team_name, v.version_id, v.version_number, v.published_at,
          (select count(*)::int from staffing_slots s
           where s.team_id = t.team_id and s.week_start_date = v.week_start_date
             and exists (
               select 1 from staffing_requirements r
               where r.team_id = s.team_id and r.shift_instance_id = s.shift_instance_id and r.position = s.position
                 and s.slot_index < r.required_headcount
                 and (r.week_start_date = s.week_start_date
                   or (r.week_start_date is null and not exists (
                     select 1 from staffing_requirements w
                     where w.team_id = s.team_id and w.week_start_date = s.week_start_date and not w.is_overtime))))
          ) as required_slots,
          (select count(distinct a.slot_id)::int from shift_assignments a
           where a.version_id = v.version_id) as assigned_slots,
          (select count(distinct x.employee_id)::int
           from schedule_acknowledgements x
           join published_schedule_versions w on w.version_id = x.version_id
           where w.team_id = t.team_id and w.week_start_date = v.week_start_date
             and x.status = 'PENDING') as pending_acknowledgements
        from teams t
        left join published_schedule_versions v
          on v.team_id = t.team_id and v.is_current and v.week_start_date = ${weekStart}::date
        order by t.team_name`;
      res.json({ weeks: weekList(weeks), weekStart, teams });
    } catch (error) { next(error); }
  });

  return router;
}

module.exports = rosterRoutes;
