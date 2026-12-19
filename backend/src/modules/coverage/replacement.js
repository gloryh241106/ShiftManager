/**
 * Rules of UC-09 that need no database: who may replace an absent Employee (FR-15, BR-03, BR-07)
 * and how a confirmed replacement changes the assignments of the week (FR-18).
 */
const engine = require('../scheduling/engine');

const dayOfWeek = (isoDate) => new Date(`${isoDate}T00:00:00Z`).getUTCDay() || 7;

/**
 * Returns the constraints that working `interval` of `slot` would break for an Employee, using the same
 * checks as scheduling (PA3: checkCandidateEligibility). Official assignments keep their real intervals,
 * which can be shorter than the shift after a mid-shift replacement.
 */
function replacementReasons(snapshot, versionAssignments, slot, interval, employeeId) {
  const held = versionAssignments.map((a, i) => ({ ...a, slotId: `held-${i}`, dayOfWeek: dayOfWeek(a.shiftDate) }));
  const target = { ...slot, ...interval, dayOfWeek: dayOfWeek(slot.shiftDate) };
  const commitments = snapshot.commitments.filter((c) => !c.inWeek); // those are already in `held`
  const week = { ...snapshot, commitments, slots: [...held, target] };
  return (
    engine
      .checkEligibility(week, engine.indexSnapshot(week), held, slot.slotId, employeeId)
      // Overtime consent for a replacement is the Employee's acceptance of the offer, not a sign-up (BR-07).
      .filter((reason) => reason !== 'OVERTIME_CONSENT')
  );
}

/**
 * Assignments of the new version: the absent Employee keeps only the part worked before the absence and
 * the replacement gets the confirmed interval. A part that nobody covers stays without an assignment.
 * Returns null when the absent Employee no longer holds the shift.
 */
function applyReplacement(versionAssignments, { slotId, absentEmployeeId, uncoveredStart }, candidateId, interval) {
  const origin = versionAssignments.find(
    (a) => a.slotId === slotId && a.employeeId === absentEmployeeId && a.end > uncoveredStart,
  );
  if (!origin) return null;
  const rows = versionAssignments.filter((a) => a !== origin);
  if (origin.start < uncoveredStart) rows.push({ ...origin, end: uncoveredStart });
  rows.push({ ...origin, employeeId: candidateId, start: interval.start, end: interval.end, status: 'ASSIGNED' });
  return rows;
}

module.exports = { replacementReasons, applyReplacement };
