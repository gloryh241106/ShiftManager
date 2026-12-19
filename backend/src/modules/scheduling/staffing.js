/** UC-04: required headcount per day, shift and position, as a template or for one week (FR-21). */
const { recordAudit } = require('../../audit');
const { withTeamLock } = require('../../db');
const { badRequest, conflict } = require('../../errors');
const { DAYS, MAX_HEADCOUNT, POSITIONS, SHIFTS, SHIFT_TYPES } = require('./catalog');
const { cellKey, readStaffing } = require('./inputs');
const { currentVersion } = require('./repository');
const { addDays, weekOf } = require('./week');

const keyOfRow = (r) => cellKey({ dayOfWeek: r.day_of_week, shiftType: r.shift_type, position: r.position });

function toCells(rows) {
  const headcounts = new Map(rows.map((r) => [keyOfRow(r), r.required_headcount]));
  const cells = [];
  for (const dayOfWeek of DAYS) {
    for (const shiftType of SHIFT_TYPES) {
      for (const position of POSITIONS) {
        const cell = { dayOfWeek, shiftType, position };
        cells.push({ ...cell, headcount: headcounts.get(cellKey(cell)) || 0 });
      }
    }
  }
  return cells;
}

function parse(input) {
  const { cells, invalid } = readStaffing(input);
  if (invalid) {
    throw badRequest(`Required headcount must be a whole number from 0 to ${MAX_HEADCOUNT}.`, { invalidCells: invalid }); // AC-30
  }
  return cells;
}

/** Writes all cells of the template (weekStart null) or of one week; a cell without staff is stored as 0. */
async function write(tx, teamId, weekStart, cells) {
  const existing = await tx`
    select requirement_id, day_of_week, shift_type, position from staffing_requirements
    where team_id = ${teamId} and not is_overtime and week_start_date is not distinct from ${weekStart}::date`;
  const idOf = new Map(existing.map((r) => [keyOfRow(r), r.requirement_id]));
  const known = cells.filter((c) => idOf.has(cellKey(c)));
  if (known.length > 0) {
    const ids = known.map((c) => idOf.get(cellKey(c)));
    const counts = known.map((c) => c.headcount);
    await tx`
      update staffing_requirements r set required_headcount = c.headcount
      from unnest(${ids}::uuid[], ${counts}::int[]) as c (id, headcount)
      where r.requirement_id = c.id`;
  }
  const added = cells
    .filter((c) => !idOf.has(cellKey(c)))
    .map((c) => ({
      team_id: teamId,
      week_start_date: weekStart,
      shift_instance_id: `D${c.dayOfWeek}-${c.shiftType}`,
      day_of_week: c.dayOfWeek,
      shift_type: c.shiftType,
      shift_start_time: SHIFTS[c.shiftType][0],
      shift_end_time: SHIFTS[c.shiftType][1],
      position: c.position,
      required_headcount: c.headcount,
    }));
  if (added.length > 0) await tx`insert into staffing_requirements ${tx(added)}`;
}

function createStaffingService({ getSql, now }) {
  async function get(user, weekStart) {
    const sql = getSql();
    const previousWeek = addDays(weekStart, -7);
    const rows = await sql`
      select week_start_date::text as week_start, day_of_week, shift_type, position, required_headcount
      from staffing_requirements
      where team_id = ${user.teamId} and not is_overtime
        and (week_start_date is null or week_start_date in ${sql([weekStart, previousWeek])})`;
    const version = await currentVersion(sql, user.teamId, weekStart);
    const template = rows.filter((r) => r.week_start === null);
    const own = rows.filter((r) => r.week_start === weekStart);
    const previous = rows.filter((r) => r.week_start === previousWeek);
    let lockReason = null;
    if (version) lockReason = `This week uses published version ${version.version_number}, so its configuration is read-only.`;
    else if (weekStart < weekOf(now())) lockReason = 'This week is over, so its configuration is read-only.';
    return {
      weekStart,
      template: toCells(template),
      week: toCells(own.length ? own : template),
      previousWeek: toCells(previous.length ? previous : template),
      weekHasOwnConfiguration: own.length > 0,
      editable: !lockReason,
      lockReason,
    };
  }

  async function saveWeek(user, weekStart, input) {
    const cells = parse(input);
    if (weekStart < weekOf(now())) {
      throw conflict('CONFIGURATION_LOCKED', 'This week is over, so its configuration is read-only.');
    }
    await withTeamLock(getSql(), user.teamId, async (tx) => {
      if (await currentVersion(tx, user.teamId, weekStart)) {
        throw conflict('CONFIGURATION_LOCKED', 'A schedule is already published for this week, so its configuration is read-only.');
      }
      await write(tx, user.teamId, weekStart, cells);
      await recordAudit(tx, {
        teamId: user.teamId,
        actorId: user.userId,
        action: 'STAFFING_WEEK_SAVED',
        details: { weekStart, cells },
      });
    });
    return get(user, weekStart);
  }

  async function saveTemplate(user, weekStart, input) {
    const cells = parse(input);
    await withTeamLock(getSql(), user.teamId, async (tx) => {
      // Published weeks that still follow the template keep the old numbers as their own rows (AC-29).
      await tx`
        insert into staffing_requirements (team_id, week_start_date, shift_instance_id, day_of_week, shift_type,
          shift_start_time, shift_end_time, position, required_headcount)
        select t.team_id, v.week_start_date, t.shift_instance_id, t.day_of_week, t.shift_type,
          t.shift_start_time, t.shift_end_time, t.position, t.required_headcount
        from published_schedule_versions v
        join staffing_requirements t on t.team_id = v.team_id and t.week_start_date is null and not t.is_overtime
        where v.team_id = ${user.teamId} and v.is_current
          and not exists (
            select 1 from staffing_requirements w
            where w.team_id = v.team_id and w.week_start_date = v.week_start_date and not w.is_overtime)`;
      await write(tx, user.teamId, null, cells);
      await recordAudit(tx, {
        teamId: user.teamId,
        actorId: user.userId,
        action: 'STAFFING_TEMPLATE_SAVED',
        details: { cells },
      });
    });
    return get(user, weekStart);
  }

  return { get, saveWeek, saveTemplate };
}

module.exports = { createStaffingService };
