/**
 * Scheduling data access (PA3 Table 5.1). Builds the scheduling snapshot that the engine reads and
 * stores drafts and official versions. Dates are read as text to avoid time-zone shifts.
 */
const crypto = require('crypto');
const { offerTerms, termsHash } = require('./inputs');
const { addDays, localTime, shiftInterval, thursdayCutoff, weekOf } = require('./week');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const ms = (date) => (date instanceof Date ? date.getTime() : Date.parse(date));

/**
 * Requirements that apply to the week: its own ordinary rows if any exist, otherwise the template (FR-21),
 * plus the overtime shifts posted for that week (FR-22).
 */
async function requirementsFor(sql, teamId, weekStart) {
  const rows = await sql`
    select *, week_start_date::text as week_start, shift_start_time::text as start_t, shift_end_time::text as end_t
    from staffing_requirements
    where team_id = ${teamId} and (week_start_date = ${weekStart} or week_start_date is null)`;
  const ofWeek = rows.filter((r) => r.week_start !== null);
  const hasOwn = ofWeek.some((r) => !r.is_overtime);
  return hasOwn ? ofWeek : [...ofWeek, ...rows.filter((r) => r.week_start === null && !r.is_overtime)];
}

/**
 * Creates the staffing slots of the week (one per required head) and returns the applicable ones.
 * A slot is found by its shift and position, not by requirement_id, so it stays the same slot when the week
 * gets its own configuration after the template created it.
 */
async function ensureSlots(sql, teamId, weekStart, requirements) {
  const rows = [];
  for (const r of requirements) {
    const shiftDate = addDays(weekStart, r.day_of_week - 1);
    const { start, end } = shiftInterval(shiftDate, r.start_t, r.end_t);
    for (let i = 0; i < r.required_headcount; i += 1) {
      rows.push({
        team_id: teamId,
        requirement_id: r.requirement_id,
        shift_instance_id: r.shift_instance_id,
        week_start_date: weekStart,
        shift_date: shiftDate,
        shift_type: r.shift_type,
        shift_start: new Date(start),
        shift_end: new Date(end),
        position: r.position,
        slot_index: i,
        is_overtime: r.is_overtime,
      });
    }
  }
  if (rows.length > 0) {
    await sql`
      insert into staffing_slots ${sql(rows)}
      on conflict (team_id, shift_instance_id, shift_date, shift_type, position, slot_index) do nothing`;
  }
  if (requirements.length === 0) return [];
  const slots = await sql`
    select slot_id, shift_instance_id, shift_date::text as shift_date, shift_type, shift_start, shift_end,
           position, slot_index, is_overtime, extract(isodow from shift_date)::int as day_of_week
    from staffing_slots
    where team_id = ${teamId} and week_start_date = ${weekStart}
    order by shift_start, position, slot_index`;
  const headcount = new Map(requirements.map((r) => [`${r.shift_instance_id}:${r.position}`, r.required_headcount]));
  const applicable = slots.filter((s) => s.slot_index < (headcount.get(`${s.shift_instance_id}:${s.position}`) || 0));
  return applicable.map((s) => ({
    slotId: s.slot_id,
    shiftInstanceId: s.shift_instance_id,
    start: ms(s.shift_start),
    end: ms(s.shift_end),
    shiftDate: s.shift_date,
    dayOfWeek: s.day_of_week,
    shiftType: s.shift_type,
    position: s.position,
    slotIndex: s.slot_index,
    isOvertime: s.is_overtime,
  }));
}

/** The current official version of a team and week, or null. */
async function currentVersion(sql, teamId, weekStart) {
  const [version] = await sql`
    select version_id, version_number, published_at, published_by
    from published_schedule_versions
    where team_id = ${teamId} and week_start_date = ${weekStart} and is_current`;
  return version || null;
}

async function versionAssignments(sql, versionId) {
  const rows = await sql`
    select assignment_id, slot_id, employee_id, shift_date::text as shift_date, shift_type, position,
           effective_start, effective_end, is_overtime, status
    from shift_assignments where version_id = ${versionId}
    order by effective_start, slot_id`;
  return rows.map((r) => ({
    assignmentId: r.assignment_id,
    slotId: r.slot_id,
    employeeId: r.employee_id,
    shiftDate: r.shift_date,
    shiftType: r.shift_type,
    position: r.position,
    start: ms(r.effective_start),
    end: ms(r.effective_end),
    isOvertime: r.is_overtime,
    status: r.status,
  }));
}

/** Assignments of the current official versions of the given weeks. */
async function officialAssignments(sql, teamId, weeks) {
  return sql`
    select a.employee_id, a.shift_date::text as shift_date, a.shift_type, a.effective_start, a.effective_end,
           a.is_overtime, v.week_start_date::text as week_start
    from shift_assignments a
    join published_schedule_versions v on v.version_id = a.version_id
    where v.team_id = ${teamId} and v.is_current and v.week_start_date in ${sql(weeks)}`;
}

/**
 * Loads everything the engine needs for one team and week (UC-05 step 4).
 * Frozen assignments are those of the current version whose shift has already started (UC-05 A3).
 */
async function loadSnapshot(sql, teamId, weekStart, nowMs) {
  const requirements = await requirementsFor(sql, teamId, weekStart);
  const slots = await ensureSlots(sql, teamId, weekStart, requirements);

  const people = await sql`
    select u.user_id, p.full_name, p.qualifications, p.target_hours_per_week, p.history_verified_through
    from users u join employee_profiles p on p.employee_id = u.user_id
    where u.team_id = ${teamId} and u.role = 'EMPLOYEE' and u.is_active
    order by u.user_id`;
  const ids = people.map((p) => p.user_id);

  // Weekly declaration if one exists, otherwise the baseline (FR-20, BR-02).
  const declarations = ids.length
    ? await sql`
        select distinct on (employee_id) employee_id, slot_matrix
        from availability_declarations
        where employee_id in ${sql(ids)} and (week_start_date = ${weekStart} or week_start_date is null)
        order by employee_id, (week_start_date is null), submitted_at desc`
    : [];
  const availability = new Map(declarations.map((d) => [d.employee_id, d.slot_matrix]));

  // Approved sign-ups whose consent still matches the offered terms (BR-07, AC-46). A sign-up is for the
  // overtime shift, so it counts for every position slot of that shift.
  const offers = new Map(
    requirements.filter((r) => r.is_overtime).map((r) => [r.shift_instance_id, termsHash(offerTerms(r))]),
  );
  const signups = offers.size
    ? await sql`
        select o.employee_id, o.terms_version_hash, s.shift_instance_id
        from overtime_signups o join staffing_slots s on s.slot_id = o.slot_id
        where o.approval_status = 'APPROVED' and s.team_id = ${teamId}
          and s.shift_instance_id in ${sql([...offers.keys()])}`
    : [];
  const approvedSlots = (employeeId) => {
    const shifts = new Set(
      signups
        .filter((o) => o.employee_id === employeeId && o.terms_version_hash === offers.get(o.shift_instance_id))
        .map((o) => o.shift_instance_id),
    );
    return slots.filter((s) => shifts.has(s.shiftInstanceId)).map((s) => s.slotId);
  };

  // Overtime totals (BR-07): recorded hours, then official assignments after the verified period (PA3 Section 4.1).
  const monthStart = new Date(localTime(`${weekStart.slice(0, 7)}-01`, '00:00'));
  const yearStart = new Date(localTime(`${weekStart.slice(0, 4)}-01-01`, '00:00'));
  const nextMonth = new Date(localTime(addDays(`${weekStart.slice(0, 7)}-28`, 4).slice(0, 8) + '01', '00:00'));
  const nextYear = new Date(localTime(`${Number(weekStart.slice(0, 4)) + 1}-01-01`, '00:00'));
  const overtime = ids.length
    ? await sql`
        with worked as (
          select employee_id, interval_start as s, interval_end as e
          from work_hour_records where hour_type = 'OVERTIME' and employee_id in ${sql(ids)}
          union all
          select a.employee_id, a.effective_start, a.effective_end
          from shift_assignments a
          join published_schedule_versions v on v.version_id = a.version_id
          join employee_profiles p on p.employee_id = a.employee_id
          where a.is_overtime and v.is_current and v.team_id = ${teamId} and v.week_start_date <> ${weekStart}
            and a.effective_start > p.history_verified_through and a.employee_id in ${sql(ids)}
        )
        select employee_id,
          coalesce(sum(extract(epoch from e - s)) filter (where s >= ${monthStart} and s < ${nextMonth}), 0) / 3600 as month,
          coalesce(sum(extract(epoch from e - s)), 0) / 3600 as year
        from worked where s >= ${yearStart} and s < ${nextYear}
        group by employee_id`
    : [];
  const overtimeBy = new Map(overtime.map((o) => [o.employee_id, { month: Number(o.month), year: Number(o.year) }]));

  // Hour records must cover every finished week; later hours come from the official assignments above.
  const lastFinished = [weekStart, weekOf(nowMs)].sort()[0];
  const verifiedUntil = localTime(lastFinished, '00:00') - 1000;
  const employees = people.map((p) => ({
    employeeId: p.user_id,
    fullName: p.full_name,
    qualifications: p.qualifications || [],
    targetHoursPerWeek: p.target_hours_per_week,
    availability: availability.get(p.user_id) || {},
    approvedOvertimeSlotIds: approvedSlots(p.user_id),
    overtimeHours: overtimeBy.get(p.user_id) || { month: 0, year: 0 },
    hourRecordsComplete: ms(p.history_verified_through) >= verifiedUntil,
  }));

  // Rest and overlap across week boundaries (BR-03): official assignments of the adjacent weeks.
  const adjacent = await officialAssignments(sql, teamId, [addDays(weekStart, -7), addDays(weekStart, 7)]);
  const commitments = adjacent.map((a) => ({
    employeeId: a.employee_id,
    start: ms(a.effective_start),
    end: ms(a.effective_end),
    shiftDate: a.shift_date,
    isOvertime: a.is_overtime,
  }));

  // Fairness window: up to four preceding official weeks; missing weeks are not counted (BR-04).
  const pastWeeks = [1, 2, 3, 4].map((n) => addDays(weekStart, -7 * n));
  const past = await officialAssignments(sql, teamId, pastWeeks);
  const weeksWithVersion = await sql`
    select count(*)::int as n from published_schedule_versions
    where team_id = ${teamId} and is_current and week_start_date in ${sql(pastWeeks)}`;
  const byEmployee = {};
  for (const a of past) {
    const entry = (byEmployee[a.employee_id] = byEmployee[a.employee_id] || { hours: 0, nights: 0 });
    entry.hours += (ms(a.effective_end) - ms(a.effective_start)) / 3600000;
    if (a.shift_type === 'NIGHT') entry.nights += 1;
  }

  const version = await currentVersion(sql, teamId, weekStart);
  const versionRows = version ? await versionAssignments(sql, version.version_id) : [];
  // A mid-shift replacement (UC-09) leaves two people on one started slot. The engine holds one per slot,
  // so the last one is frozen there and the earlier interval counts as a commitment.
  const startedSlots = new Set(slots.filter((s) => s.start <= nowMs).map((s) => s.slotId));
  const frozenBySlot = new Map();
  const replacedRows = [];
  for (const a of versionRows.filter((row) => startedSlots.has(row.slotId))) {
    if (frozenBySlot.has(a.slotId)) replacedRows.push(frozenBySlot.get(a.slotId));
    frozenBySlot.set(a.slotId, a);
  }
  const frozen = [...frozenBySlot.values()].map((a) => ({ slotId: a.slotId, employeeId: a.employeeId }));

  const snapshot = {
    slots,
    employees,
    commitments,
    frozen,
    history: { weeksUsed: weeksWithVersion[0].n, byEmployee },
  };
  const inputs = { ...snapshot };
  delete inputs.frozen; // depends on the clock, not on the inputs
  const snapshotHash = sha256(JSON.stringify(inputs));
  for (const { employeeId, start, end, shiftDate, isOvertime } of replacedRows) {
    commitments.push({ employeeId, start, end, shiftDate, isOvertime, inWeek: true });
  }
  return { snapshot, snapshotHash, version, versionAssignments: versionRows };
}

/** Creates the weekly cycle if needed and marks it DRAFTING, which closes availability (BR-02). */
async function markDrafting(sql, teamId, weekStart, nowMs) {
  await sql`
    insert into weekly_scheduling_cycles (team_id, week_start_date, thursday_cutoff_at, cycle_status, draft_generation_started_at)
    values (${teamId}, ${weekStart}, ${thursdayCutoff(weekStart)}, 'DRAFTING', ${new Date(nowMs)})
    on conflict (team_id, week_start_date) do update
      set draft_generation_started_at = coalesce(weekly_scheduling_cycles.draft_generation_started_at, excluded.draft_generation_started_at),
          cycle_status = case when weekly_scheduling_cycles.cycle_status = 'PUBLISHED' then 'PUBLISHED' else 'DRAFTING' end`;
}

async function cycleStatus(sql, teamId, weekStart) {
  const [row] = await sql`
    select cycle_status from weekly_scheduling_cycles where team_id = ${teamId} and week_start_date = ${weekStart}`;
  return row ? row.cycle_status : 'OPEN_FOR_AVAILABILITY';
}

async function findDraft(sql, teamId, weekStart) {
  const [draft] = await sql`
    select draft_id, base_version_id, draft_revision, draft_content_hash, snapshot_hash, shortage_count, generated_at
    from draft_schedules where team_id = ${teamId} and week_start_date = ${weekStart}
    order by generated_at desc limit 1`;
  if (!draft) return null;
  const rows = await sql`select slot_id, employee_id from draft_assignments where draft_id = ${draft.draft_id}`;
  return { ...draft, assignments: rows.map((r) => ({ slotId: r.slot_id, employeeId: r.employee_id })) };
}

function assignmentRows(slotById, assignments, extra) {
  return assignments.map((a) => {
    const slot = slotById.get(a.slotId);
    return {
      ...extra,
      slot_id: a.slotId,
      employee_id: a.employeeId,
      shift_date: slot.shiftDate,
      shift_type: slot.shiftType,
      position: slot.position,
      effective_start: new Date(slot.start),
      effective_end: new Date(slot.end),
      is_overtime: slot.isOvertime,
    };
  });
}

/** Replaces the saved draft of the week with a new one (FR-06: saved without publishing). */
async function saveDraft(tx, { teamId, weekStart, baseVersionId, revision, contentHash, snapshotHash, shortageCount, slots, assignments }) {
  await tx`delete from draft_schedules where team_id = ${teamId} and week_start_date = ${weekStart}`;
  const [draft] = await tx`
    insert into draft_schedules (team_id, week_start_date, base_version_id, draft_revision, draft_content_hash, snapshot_hash, shortage_count)
    values (${teamId}, ${weekStart}, ${baseVersionId}, ${revision}, ${contentHash}, ${snapshotHash}, ${shortageCount})
    returning draft_id`;
  const slotById = new Map(slots.map((s) => [s.slotId, s]));
  const rows = assignmentRows(slotById, assignments, { draft_id: draft.draft_id });
  if (rows.length > 0) await tx`insert into draft_assignments ${tx(rows)}`;
  return draft.draft_id;
}

/** Discards the saved draft after its publication. */
async function deleteDraft(tx, teamId, weekStart) {
  await tx`delete from draft_schedules where team_id = ${teamId} and week_start_date = ${weekStart}`;
}

/**
 * Official rows for a reviewed draft. Shifts that already started keep their rows from the previous version,
 * including the shorter intervals of a mid-shift replacement (UC-05 A3, UC-09 A6).
 */
function versionRowsFor(slots, assignments, previousAssignments, nowMs) {
  const slotById = new Map(slots.map((s) => [s.slotId, s]));
  const started = (slotId) => slotById.has(slotId) && slotById.get(slotId).start <= nowMs;
  return [
    ...previousAssignments.filter((a) => started(a.slotId)),
    ...assignments.filter((a) => !started(a.slotId)).map((a) => ({ ...slotById.get(a.slotId), ...a })),
  ];
}

/**
 * Writes a new official version, its assignments and the acknowledgement updates (ADR-002, BR-09).
 * Used by publication (UC-05) and by replacement confirmation (UC-09). Must run inside the
 * team-locked transaction. `rows` and `previousAssignments` carry slotId, employeeId, start and end.
 */
async function publishVersion(tx, { teamId, weekStart, managerId, rows, previous, previousAssignments }) {
  if (previous) {
    await tx`update published_schedule_versions set is_current = false where version_id = ${previous.version_id}`;
  }
  const [version] = await tx`
    insert into published_schedule_versions (team_id, week_start_date, version_number, published_by, is_current)
    values (${teamId}, ${weekStart}, ${previous ? previous.version_number + 1 : 1}, ${managerId}, true)
    returning version_id, version_number, published_at`;
  if (rows.length > 0) {
    await tx`insert into shift_assignments ${tx(
      rows.map((a) => ({
        version_id: version.version_id,
        slot_id: a.slotId,
        employee_id: a.employeeId,
        shift_date: a.shiftDate,
        shift_type: a.shiftType,
        position: a.position,
        effective_start: new Date(a.start),
        effective_end: new Date(a.end),
        is_overtime: a.isOvertime,
        status: a.status || 'ASSIGNED',
      })),
    )}`;
  }

  // BR-09: Employees whose assignments were added, changed or cancelled must acknowledge.
  const keyOf = (list, id) =>
    list
      .filter((a) => a.employeeId === id)
      .map((a) => `${a.slotId}:${a.start}:${a.end}`)
      .sort()
      .join(',');
  const team = await tx`
    select user_id from users where team_id = ${teamId} and role = 'EMPLOYEE' and is_active`;
  const everyone = new Set([...team.map((u) => u.user_id), ...previousAssignments.map((a) => a.employeeId)]);
  const acks = [];
  const affected = [];
  for (const id of everyone) {
    const changed = keyOf(rows, id) !== keyOf(previousAssignments, id);
    if (changed) affected.push(id);
    acks.push({ version_id: version.version_id, employee_id: id, status: changed ? 'PENDING' : 'NOT_REQUIRED' });
  }
  if (affected.length > 0) {
    await tx`
      update schedule_acknowledgements set status = 'SUPERSEDED'
      where status = 'PENDING' and employee_id in ${tx(affected)}
        and version_id in (select version_id from published_schedule_versions
                           where team_id = ${teamId} and week_start_date = ${weekStart})`;
  }
  const profiles = await tx`select employee_id from employee_profiles where employee_id in ${tx([...everyone])}`;
  const withProfile = new Set(profiles.map((p) => p.employee_id));
  const ackRows = acks.filter((a) => withProfile.has(a.employee_id));
  if (ackRows.length > 0) await tx`insert into schedule_acknowledgements ${tx(ackRows)}`;

  await tx`
    insert into weekly_scheduling_cycles (team_id, week_start_date, thursday_cutoff_at, cycle_status)
    values (${teamId}, ${weekStart}, ${thursdayCutoff(weekStart)}, 'PUBLISHED')
    on conflict (team_id, week_start_date) do update set cycle_status = 'PUBLISHED'`;

  return { ...version, pendingAcknowledgements: affected.length };
}

module.exports = {
  sha256,
  requirementsFor,
  ensureSlots,
  currentVersion,
  versionAssignments,
  loadSnapshot,
  markDrafting,
  cycleStatus,
  findDraft,
  saveDraft,
  deleteDraft,
  versionRowsFor,
  publishVersion,
};
