/** UC-03: an Employee's own weekly availability (FR-20, BR-02). */
const { badRequest, conflict } = require('../../errors');
const { allUnavailable, availabilityLock, fillMatrix, readMatrix } = require('./inputs');
const { addDays, thursdayCutoff, weekOf } = require('./week');

const WEEKS_AHEAD = 8;
const LOCK_TEXT = {
  CUTOFF_PASSED: 'The submission window for this week closed on Thursday 23:59.',
  SCHEDULING_STARTED: 'Scheduling for this week has already started, so availability can no longer change.',
};

function createAvailabilityService({ getSql, now }) {
  const upcomingWeeks = () => {
    const current = weekOf(now());
    return Array.from({ length: WEEKS_AHEAD }, (_, i) => addDays(current, 7 * (i + 1)));
  };

  async function get(user, requested) {
    const sql = getSql();
    const weeks = upcomingWeeks();
    const cycles = await sql`
      select week_start_date::text as week_start, thursday_cutoff_at, cycle_status, draft_generation_started_at
      from weekly_scheduling_cycles where team_id = ${user.teamId} and week_start_date in ${sql(weeks)}`;
    const lockOf = (week) => availabilityLock(week, cycles.find((c) => c.week_start === week), now());
    const weekStart = requested || weeks.find((w) => !lockOf(w)) || weeks[0];
    if (!weeks.includes(weekStart)) throw badRequest('Select one of the upcoming weeks.');
    const declarations = await sql`
      select distinct on (week_start_date) week_start_date::text as week_start, slot_matrix, submitted_at
      from availability_declarations
      where employee_id = ${user.userId} and (week_start_date = ${weekStart} or week_start_date is null)
      order by week_start_date, submitted_at desc`;
    const own = declarations.find((d) => d.week_start === weekStart);
    const baseline = declarations.find((d) => d.week_start === null);
    const lock = lockOf(weekStart);
    return {
      weeks: weeks.map((w) => ({ weekStart: w, open: !lockOf(w) })),
      weekStart,
      submitted: Boolean(own),
      submittedAt: own ? own.submitted_at : null,
      matrix: fillMatrix((own || baseline)?.slot_matrix),
      editable: !lock,
      lockReason: lock ? LOCK_TEXT[lock] : null,
    };
  }

  /**
   * Runs a change while the week is open. The cycle row is locked, so a draft generation that starts at the
   * same time waits and then reads the saved declaration, or makes this submission fail (AC-27).
   */
  async function whileOpen(user, weekStart, change) {
    if (!upcomingWeeks().includes(weekStart)) throw badRequest('Select one of the upcoming weeks.');
    await getSql().begin('isolation level read committed', async (tx) => {
      await tx`
        insert into weekly_scheduling_cycles (team_id, week_start_date, thursday_cutoff_at, cycle_status)
        values (${user.teamId}, ${weekStart}, ${thursdayCutoff(weekStart)}, 'OPEN_FOR_AVAILABILITY')
        on conflict (team_id, week_start_date) do nothing`;
      const [cycle] = await tx`
        select thursday_cutoff_at, cycle_status, draft_generation_started_at from weekly_scheduling_cycles
        where team_id = ${user.teamId} and week_start_date = ${weekStart} for update`;
      const lock = availabilityLock(weekStart, cycle, now());
      if (lock) throw conflict(lock, `${LOCK_TEXT[lock]} Your previous availability stays in effect.`);
      // A new submission replaces the previous one (UC-03 A2).
      await tx`delete from availability_declarations where employee_id = ${user.userId} and week_start_date = ${weekStart}`;
      await change(tx);
    });
    return get(user, weekStart);
  }

  async function save(user, weekStart, { matrix: input, confirmAllUnavailable }) {
    const matrix = readMatrix(input);
    if (!matrix) throw badRequest('Every shift needs one of Available, Unavailable or Prefer Not.');
    if (allUnavailable(matrix) && confirmAllUnavailable !== true) {
      throw conflict('ALL_UNAVAILABLE', 'You marked every shift as Unavailable. This can cause a staffing shortage.'); // AC-28
    }
    return whileOpen(
      user,
      weekStart,
      (tx) => tx`
        insert into availability_declarations (employee_id, week_start_date, slot_matrix, submitted_at)
        values (${user.userId}, ${weekStart}, ${tx.json(matrix)}, ${new Date(now())})`,
    );
  }

  /** UC-03 A1: back to the baseline. */
  const reset = (user, weekStart) => whileOpen(user, weekStart, async () => {});

  return { get, save, reset };
}

module.exports = { createAvailabilityService };
