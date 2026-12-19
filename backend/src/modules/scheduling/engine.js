/**
 * Scheduling engine (PA3 ADR-003): deterministic greedy draft generation, hard-constraint
 * checks (BR-03, BR-07) and fairness metrics (FR-05, BR-04). Pure functions, no database.
 *
 * Snapshot shape (built by the repository):
 *   slots:       [{ slotId, start, end (ms), shiftDate 'YYYY-MM-DD', dayOfWeek 1-7, shiftType, position, isOvertime }]
 *   employees:   [{ employeeId, fullName, qualifications[], targetHoursPerWeek, availability { day: { SHIFT: status } },
 *                   approvedOvertimeSlotIds[], overtimeHours { month, year }, hourRecordsComplete }]
 *   commitments: [{ employeeId, start, end, isOvertime }]  official assignments outside the target week
 *   frozen:      [{ slotId, employeeId }]                  assignments of shifts that already started (revision)
 *   history:     { weeksUsed, byEmployee { id: { hours, nights } } }
 */

const HOUR = 3600 * 1000;

const LIMITS = Object.freeze({
  minRestHours: 12, // BR-03
  maxDailyHours: 12, // BR-07, PA4 Section 2.3
  maxWeeklyOrdinaryHours: 48,
  maxDailyOvertimeHours: 4,
  maxMonthlyOvertimeHours: 40,
  maxYearlyOvertimeHours: 200,
});

const REASONS = Object.freeze({
  QUALIFICATION: 'Does not hold the qualification for this position.',
  UNAVAILABLE: 'Declared Unavailable for this shift.',
  OVERLAP: 'Already assigned to an overlapping shift.',
  REST: 'Less than 12 hours of rest to another assigned shift.',
  DAILY_HOURS: 'More than 12 working hours in the day.',
  WEEKLY_HOURS: 'More than 48 ordinary hours in the week.',
  OVERTIME_CONSENT: 'No approved overtime sign-up for this shift.',
  OVERTIME_RECORDS: 'Hour records are incomplete, so overtime cannot be verified.',
  OVERTIME_DAILY: 'More than 4 overtime hours in the day.',
  OVERTIME_MONTHLY: 'More than 40 overtime hours in the month.',
  OVERTIME_YEARLY: 'More than 200 overtime hours in the year.',
  UNKNOWN_EMPLOYEE: 'The employee is not an active member of this team.',
});

const hours = (interval) => (interval.end - interval.start) / HOUR;
const isNight = (slot) => slot.shiftType === 'NIGHT';

/** Indexes a snapshot once so that the checks below are cheap. */
function indexSnapshot(snapshot) {
  const slotById = new Map(snapshot.slots.map((s) => [s.slotId, s]));
  const employeeById = new Map(snapshot.employees.map((e) => [e.employeeId, e]));
  const commitmentsByEmployee = new Map();
  for (const c of snapshot.commitments || []) {
    if (!commitmentsByEmployee.has(c.employeeId)) commitmentsByEmployee.set(c.employeeId, []);
    commitmentsByEmployee.get(c.employeeId).push(c);
  }
  return { slotById, employeeById, commitmentsByEmployee };
}

/**
 * Overtime directly before or after a shift of the same day extends that working period, so there is no
 * rest between the two; the 12-hour daily limit still applies (PA4 TC-69).
 */
function extendsShift(a, b) {
  return (a.isOvertime || b.isOvertime) && a.shiftDate === b.shiftDate && (a.end === b.start || b.end === a.start);
}

/** Intervals of one employee: commitments outside the week plus the draft's own assignments. */
function intervalsOf(index, assignments, employeeId, excludeSlotId) {
  const list = [...(index.commitmentsByEmployee.get(employeeId) || [])];
  for (const a of assignments) {
    if (a.employeeId !== employeeId || a.slotId === excludeSlotId) continue;
    const slot = index.slotById.get(a.slotId);
    if (slot) list.push({ ...slot, isOvertime: slot.isOvertime });
  }
  return list;
}

/**
 * Returns the hard constraints that assigning `employeeId` to `slotId` would break,
 * given the other assignments of the draft. An empty list means the assignment is valid.
 */
function checkEligibility(snapshot, index, assignments, slotId, employeeId) {
  const slot = index.slotById.get(slotId);
  const employee = index.employeeById.get(employeeId);
  if (!slot || !employee) return ['UNKNOWN_EMPLOYEE'];

  const reasons = [];
  if (!employee.qualifications.includes(slot.position)) reasons.push('QUALIFICATION');
  const declared = employee.availability?.[slot.dayOfWeek]?.[slot.shiftType];
  if (declared === 'UNAVAILABLE') reasons.push('UNAVAILABLE');

  const others = intervalsOf(index, assignments, employeeId, slotId);
  const restMs = LIMITS.minRestHours * HOUR;
  for (const o of others) {
    if (o.start < slot.end && slot.start < o.end) {
      reasons.push('OVERLAP');
      break;
    }
  }
  if (!reasons.includes('OVERLAP')) {
    for (const o of others) {
      if (extendsShift(slot, o)) continue;
      const gap = o.start >= slot.end ? o.start - slot.end : slot.start - o.end;
      if (gap < restMs) {
        reasons.push('REST');
        break;
      }
    }
  }

  const sameDay = others.filter((o) => o.shiftDate === slot.shiftDate);
  const dayHours = sameDay.reduce((sum, o) => sum + hours(o), 0) + hours(slot);
  if (dayHours > LIMITS.maxDailyHours) reasons.push('DAILY_HOURS');

  if (slot.isOvertime) {
    if (!(employee.approvedOvertimeSlotIds || []).includes(slot.slotId)) reasons.push('OVERTIME_CONSENT');
    if (!employee.hourRecordsComplete) reasons.push('OVERTIME_RECORDS');
    const dayOvertime = sameDay.filter((o) => o.isOvertime).reduce((sum, o) => sum + hours(o), 0) + hours(slot);
    if (dayOvertime > LIMITS.maxDailyOvertimeHours) reasons.push('OVERTIME_DAILY');
    const weekOvertime = assignments
      .filter((a) => a.employeeId === employeeId && a.slotId !== slotId)
      .map((a) => index.slotById.get(a.slotId))
      .filter((s) => s && s.isOvertime)
      .reduce((sum, s) => sum + hours(s), 0);
    const recorded = employee.overtimeHours || { month: 0, year: 0 };
    if (recorded.month + weekOvertime + hours(slot) > LIMITS.maxMonthlyOvertimeHours) reasons.push('OVERTIME_MONTHLY');
    if (recorded.year + weekOvertime + hours(slot) > LIMITS.maxYearlyOvertimeHours) reasons.push('OVERTIME_YEARLY');
  } else {
    const weekOrdinary = assignments
      .filter((a) => a.employeeId === employeeId && a.slotId !== slotId)
      .map((a) => index.slotById.get(a.slotId))
      .filter((s) => s && !s.isOvertime)
      .reduce((sum, s) => sum + hours(s), 0);
    if (weekOrdinary + hours(slot) > LIMITS.maxWeeklyOrdinaryHours) reasons.push('WEEKLY_HOURS');
  }
  return reasons;
}

/** Fairness inputs of one employee over the five-week window (BR-04). */
function workload(snapshot, index, assignments, employeeId) {
  const past = snapshot.history?.byEmployee?.[employeeId] || { hours: 0, nights: 0 };
  let weekHours = 0;
  let weekNights = 0;
  let preferNot = 0;
  const employee = index.employeeById.get(employeeId);
  for (const a of assignments) {
    if (a.employeeId !== employeeId) continue;
    const slot = index.slotById.get(a.slotId);
    if (!slot) continue;
    weekHours += hours(slot);
    if (isNight(slot)) weekNights += 1;
    if (employee?.availability?.[slot.dayOfWeek]?.[slot.shiftType] === 'PREFER_NOT') preferNot += 1;
  }
  const weeksInWindow = 1 + (snapshot.history?.weeksUsed || 0);
  const target = (employee?.targetHoursPerWeek || 0) * weeksInWindow;
  return {
    weekHours,
    windowHours: past.hours + weekHours,
    windowTarget: target,
    deviation: past.hours + weekHours - target,
    nights: past.nights + weekNights,
    preferNotConflicts: preferNot,
  };
}

function contentKey(assignments) {
  return assignments
    .map((a) => `${a.slotId}:${a.employeeId}`)
    .sort()
    .join('|');
}

/**
 * ADR-003: process slots with the fewest eligible candidates first, then by start time and slot ID.
 * Pick the candidate with the least increase in target-hour deviation, then fewer night shifts for
 * night slots, then fewer Prefer Not conflicts, then employee ID. Hard constraints are never relaxed.
 */
function generateDraft(snapshot, { deadlineMs = Infinity, now = () => Date.now() } = {}) {
  const index = indexSnapshot(snapshot);
  const assignments = (snapshot.frozen || [])
    .filter((f) => index.slotById.has(f.slotId))
    .map((f) => ({ slotId: f.slotId, employeeId: f.employeeId }));
  const filled = new Set(assignments.map((a) => a.slotId));
  const employeeIds = snapshot.employees.map((e) => e.employeeId).sort();

  const open = snapshot.slots.filter((s) => !filled.has(s.slotId));
  const eligibleCount = new Map(
    open.map((s) => [
      s.slotId,
      employeeIds.filter((id) => checkEligibility(snapshot, index, assignments, s.slotId, id).length === 0).length,
    ]),
  );
  open.sort(
    (a, b) =>
      eligibleCount.get(a.slotId) - eligibleCount.get(b.slotId) ||
      a.start - b.start ||
      (a.slotId < b.slotId ? -1 : a.slotId > b.slotId ? 1 : 0),
  );

  let timedOut = false;
  for (const slot of open) {
    if (now() > deadlineMs) {
      timedOut = true;
      break;
    }
    let best = null;
    for (const id of employeeIds) {
      if (checkEligibility(snapshot, index, assignments, slot.slotId, id).length > 0) continue;
      const before = workload(snapshot, index, assignments, id);
      // Deviation is measured as the squared distance to the window target, so that among employees
      // below target the one furthest below gets the shift (a plain absolute value would tie them).
      const after = before.deviation + hours(slot);
      const declared = index.employeeById.get(id).availability?.[slot.dayOfWeek]?.[slot.shiftType];
      const key = [
        after * after - before.deviation * before.deviation,
        isNight(slot) ? before.nights : 0,
        declared === 'PREFER_NOT' ? 1 : 0,
      ];
      if (!best || compareKeys(key, best.key) < 0) best = { id, key };
    }
    if (best) assignments.push({ slotId: slot.slotId, employeeId: best.id });
  }

  return { assignments, timedOut, metrics: computeMetrics(snapshot, assignments, index) };
}

function compareKeys(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0; // ties keep the earlier employee ID, because IDs are visited in sorted order
}

/** Coverage and fairness indicators shown on S-04 (FR-04, FR-05, FR-07, AC-06, AC-08). */
function computeMetrics(snapshot, assignments, index = indexSnapshot(snapshot)) {
  const assigned = new Set(assignments.map((a) => a.slotId));
  const uncovered = snapshot.slots.filter((s) => !assigned.has(s.slotId));
  const weeksUsed = snapshot.history?.weeksUsed || 0;
  return {
    requiredPositions: snapshot.slots.length,
    assignedPositions: snapshot.slots.length - uncovered.length,
    uncoveredSlotIds: uncovered.map((s) => s.slotId),
    uncoveredWorkerHours: uncovered.reduce((sum, s) => sum + hours(s), 0),
    historyWeeksUsed: weeksUsed,
    missingHistoryWeeks: 4 - weeksUsed,
    employees: snapshot.employees.map((e) => ({
      employeeId: e.employeeId,
      fullName: e.fullName,
      targetHoursPerWeek: e.targetHoursPerWeek,
      ...workload(snapshot, index, assignments, e.employeeId),
    })),
  };
}

/** Checks every assignment of a draft against the hard constraints (FR-06, publication revalidation). */
function validateDraft(snapshot, assignments) {
  const index = indexSnapshot(snapshot);
  const violations = [];
  const seen = new Set();
  for (const a of assignments) {
    if (!index.slotById.has(a.slotId)) {
      violations.push({ ...a, reasons: ['UNKNOWN_SLOT'] });
      continue;
    }
    if (seen.has(a.slotId)) violations.push({ ...a, reasons: ['DUPLICATE_SLOT'] });
    seen.add(a.slotId);
    const reasons = checkEligibility(snapshot, index, assignments, a.slotId, a.employeeId);
    if (reasons.length > 0) violations.push({ ...a, reasons });
  }
  return violations;
}

module.exports = {
  LIMITS,
  REASONS,
  indexSnapshot,
  checkEligibility,
  generateDraft,
  computeMetrics,
  validateDraft,
  contentKey,
};
