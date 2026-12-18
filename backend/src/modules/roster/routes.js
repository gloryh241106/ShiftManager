const express = require('express');
const { requireRole } = require('../../middleware/authenticate');
const { notFound } = require('../../errors');

async function currentVersion(sql, teamId) {
  const rows = await sql`
    select * from published_schedule_versions
    where team_id = ${teamId} and is_current = true
    order by published_at desc limit 1`;
  return rows[0] || null;
}

// F03: read published rosters and record Employee acknowledgements.
function rosterRoutes(getSql) {
  const router = express.Router();

  router.get('/roster/my', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      const version = await currentVersion(sql, req.user.teamId);
      if (!version) return res.json({ version: null, assignments: [] });

      const assignments = await sql`
        select s.slot_id, s.shift_date, s.shift_type, s.shift_start, s.shift_end,
               s.position, s.is_overtime
        from shift_assignments a
        join staffing_slots s on s.slot_id = a.slot_id
        where a.version_id = ${version.version_id}
          and a.employee_id = ${req.user.userId}
        order by s.shift_start`;
      res.json({ version, assignments });
    } catch (error) { next(error); }
  });

  router.get('/roster/updates', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      const version = await currentVersion(sql, req.user.teamId);
      if (!version) return res.json({ version: null, changes: [], acknowledgement: null });

      const previousRows = await sql`
        select * from published_schedule_versions
        where team_id = ${req.user.teamId} and published_at < ${version.published_at}
        order by published_at desc limit 1`;
      const previous = previousRows[0];

      const currentAssignments = await sql`
        select s.slot_id, s.shift_date, s.shift_type, s.shift_start, s.shift_end,
               s.position, a.position as assignment_position
        from shift_assignments a
        join staffing_slots s on s.slot_id=a.slot_id
        where a.version_id=${version.version_id} and a.employee_id=${req.user.userId}`;

      const previousAssignments = previous ? await sql`
        select s.slot_id, s.shift_date, s.shift_type, s.shift_start, s.shift_end,
               s.position, a.position as assignment_position
        from shift_assignments a
        join staffing_slots s on s.slot_id=a.slot_id
        where a.version_id=${previous.version_id} and a.employee_id=${req.user.userId}` : [];

      const currentIds = new Set(currentAssignments.map((row) => row.slot_id));
      const previousIds = new Set(previousAssignments.map((row) => row.slot_id));

      const cancelled = previousAssignments
        .filter((row) => !currentIds.has(row.slot_id))
        .map((row) => ({ ...row, type: 'CANCELLED' }));
      const added = currentAssignments
        .filter((row) => !previousIds.has(row.slot_id))
        .map((row) => ({ ...row, type: 'NEW' }));
      const changed = currentAssignments
        .filter((row) => previousIds.has(row.slot_id))
        .filter((row) => {
          const old = previousAssignments.find((item) => item.slot_id === row.slot_id);
          return old && (
            old.shift_type !== row.shift_type ||
            (old.assignment_position || old.position) !== (row.assignment_position || row.position)
          );
        })
        .map((row) => ({ ...row, type: 'CHANGED' }));

      const changes = [...cancelled, ...added, ...changed];
      const acknowledgements = await sql`
        select * from schedule_acknowledgements
        where version_id=${version.version_id} and employee_id=${req.user.userId}`;
      res.json({
        version,
        changes,
        acknowledgement: acknowledgements[0] || null,
      });
    } catch (error) { next(error); }
  });

  router.post('/roster/versions/:versionId/acknowledge', requireRole('EMPLOYEE'), async (req, res, next) => {
    try {
      const sql = getSql();
      const rows = await sql`
        update schedule_acknowledgements
        set status='ACKNOWLEDGED', acknowledged_at=now()
        where version_id=${req.params.versionId}
          and employee_id=${req.user.userId}
        returning *`;
      if (!rows[0]) throw notFound('Acknowledgement not found.');
      res.json(rows[0]);
    } catch (error) { next(error); }
  });

  router.get('/roster/team', requireRole('MANAGER', 'BOSS'), async (req, res, next) => {
    try {
      const sql = getSql();
      const teamId = req.user.role === 'MANAGER'
        ? req.user.teamId
        : req.query.teamId || req.user.teamId;
      const version = await currentVersion(sql, teamId);
      if (!version) return res.json({ version: null, employees: [] });

      const employees = await sql`
        select u.user_id, u.email, p.full_name,
               coalesce(a.status,'PENDING') as acknowledgement_status,
               a.acknowledged_at
        from users u
        left join employee_profiles p on p.employee_id=u.user_id
        left join schedule_acknowledgements a
          on a.employee_id=u.user_id and a.version_id=${version.version_id}
        where u.team_id=${teamId} and u.role='EMPLOYEE' and u.is_active=true
        order by p.full_name`;
      const assignments = await sql`
        select a.employee_id, s.shift_date, s.shift_type, s.shift_start, s.position
        from shift_assignments a
        join staffing_slots s on s.slot_id=a.slot_id
        where a.version_id=${version.version_id}
        order by s.shift_start`;
      res.json({ version, employees, assignments });
    } catch (error) { next(error); }
  });

  router.get('/roster/boss-overview', requireRole('BOSS'), async (req, res, next) => {
    try {
      const sql = getSql();
      const teams = await sql`
        select t.team_id, t.team_name,
          v.version_id, v.version_number, v.published_at,
          (select count(*)::int
           from staffing_slots s
           where s.team_id=t.team_id and s.week_start_date=v.week_start_date) required_slots,
          (select count(*)::int
           from staffing_slots s
           join shift_assignments a on a.slot_id=s.slot_id
           where s.team_id=t.team_id
             and s.week_start_date=v.week_start_date
             and a.version_id=v.version_id) assigned_slots,
          (select count(*)::int
           from schedule_acknowledgements x
           where x.version_id=v.version_id and x.status='PENDING') pending_acknowledgements
        from teams t
        left join lateral (
          select * from published_schedule_versions p
          where p.team_id=t.team_id and p.is_current=true
          order by p.published_at desc limit 1
        ) v on true
        order by t.team_name`;
      res.json({ teams });
    } catch (error) { next(error); }
  });

  return router;
}

module.exports = rosterRoutes;
