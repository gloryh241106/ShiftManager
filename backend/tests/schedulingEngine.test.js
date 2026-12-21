const { generateDraft, validateDraft, computeMetrics } = require('../src/modules/scheduling/engine');

// Target week: Monday 2026-12-21, local time +07:00 (PA4 Section 2.3 shift times).
const SHIFTS = { MORNING: [6, 14], AFTERNOON: [14, 22], NIGHT: [22, 30] };
const OP = 'MACHINE_OPERATOR';
const QC = 'QC_INSPECTOR';

function at(day, hour) {
  // day 1 = Monday 2026-12-21; hour may exceed 24 for the night shift.
  return Date.parse('2026-12-21T00:00:00+07:00') + ((day - 1) * 24 + hour) * 3600 * 1000;
}

function slot(id, day, shiftType, position = OP, extra = {}) {
  const [from, to] = SHIFTS[shiftType];
  return {
    slotId: id,
    start: at(day, from),
    end: at(day, to),
    shiftDate: `2026-12-${20 + day}`,
    dayOfWeek: day,
    shiftType,
    position,
    isOvertime: false,
    ...extra,
  };
}

function employee(id, extra = {}) {
  return {
    employeeId: id,
    fullName: id,
    qualifications: [OP],
    targetHoursPerWeek: 40,
    availability: {},
    approvedOvertimeSlotIds: [],
    overtimeHours: { month: 0, year: 0 },
    hourRecordsComplete: true,
    ...extra,
  };
}

function snapshot(slots, employees, extra = {}) {
  return { slots, employees, commitments: [], frozen: [], history: { weeksUsed: 0, byEmployee: {} }, ...extra };
}

const byEmployee = (result) => {
  const map = {};
  for (const a of result.assignments) (map[a.employeeId] = map[a.employeeId] || []).push(a.slotId);
  return map;
};

describe('scheduling engine: hard constraints (BR-03, AC-05, AC-07)', () => {
  test('assigns only qualified employees', () => {
    const snap = snapshot([slot('s1', 1, 'MORNING', QC)], [employee('e1'), employee('e2', { qualifications: [OP, QC] })]);
    expect(generateDraft(snap).assignments).toEqual([{ slotId: 's1', employeeId: 'e2' }]);
  });

  test('never assigns an Unavailable shift', () => {
    const snap = snapshot(
      [slot('s1', 1, 'MORNING')],
      [employee('e1', { availability: { 1: { MORNING: 'UNAVAILABLE' } } }), employee('e2')],
    );
    expect(generateDraft(snap).assignments).toEqual([{ slotId: 's1', employeeId: 'e2' }]);
  });

  test('keeps 12 hours of rest between shifts and never overlaps', () => {
    // Morning ends 14:00 Monday, Night starts 22:00 Monday: 8 hours of rest, not allowed for one person.
    const snap = snapshot([slot('m', 1, 'MORNING'), slot('n', 1, 'NIGHT')], [employee('e1')]);
    const result = generateDraft(snap);
    expect(result.assignments).toHaveLength(1);
    expect(result.metrics.uncoveredSlotIds).toHaveLength(1);
  });

  test('checks rest across the week boundary using earlier official assignments', () => {
    // e1 worked Sunday 14:00-22:00 of the previous week; Monday 06:00 gives only 8 hours of rest.
    const commitments = [{ employeeId: 'e1', start: at(0, 14), end: at(0, 22), shiftDate: '2026-12-20', isOvertime: false }];
    const snap = snapshot([slot('m', 1, 'MORNING')], [employee('e1'), employee('e2')], { commitments });
    expect(generateDraft(snap).assignments).toEqual([{ slotId: 'm', employeeId: 'e2' }]);
  });

  test('does not exceed 48 ordinary hours in the week', () => {
    const slots = [1, 2, 3, 4, 5, 6, 7].map((d) => slot(`d${d}`, d, 'MORNING'));
    const result = generateDraft(snapshot(slots, [employee('e1')]));
    expect(result.assignments).toHaveLength(6); // 6 x 8 h = 48 h
    expect(result.metrics.uncoveredSlotIds).toHaveLength(1);
  });

  test('reports uncovered positions instead of relaxing a constraint (AC-06, FR-07)', () => {
    const slots = [slot('n1', 1, 'NIGHT'), slot('n2', 1, 'NIGHT'), slot('n3', 1, 'NIGHT')];
    const result = generateDraft(snapshot(slots, [employee('a01'), employee('a02')]));
    expect(result.metrics.assignedPositions).toBe(2);
    expect(result.metrics.uncoveredSlotIds).toEqual(['n3']);
    expect(result.metrics.uncoveredWorkerHours).toBe(8);
  });
});

describe('scheduling engine: overtime (BR-07, FR-22)', () => {
  // Overtime block 14:00-18:00, as in FX-HOURS (PA4 TC for BR-07): at most 4 overtime hours a day.
  const ot = slot('ot', 1, 'AFTERNOON', OP, { isOvertime: true, end: at(1, 18) });

  test('rejects an overtime block longer than 4 hours in the day', () => {
    const long = slot('long', 1, 'AFTERNOON', OP, { isOvertime: true });
    const snap = snapshot([long], [employee('e1', { approvedOvertimeSlotIds: ['long'] })]);
    expect(validateDraft(snap, [{ slotId: 'long', employeeId: 'e1' }])[0].reasons).toEqual(['OVERTIME_DAILY']);
  });

  test('counts overtime right after a shift of the same day as one working period (PA4 TC-69)', () => {
    const slots = [slot('m', 1, 'MORNING'), ot, slot('n', 2, 'MORNING')]; // 06:00-14:00, 14:00-18:00, then 12 h of rest
    const snap = snapshot(slots, [employee('e1', { approvedOvertimeSlotIds: ['ot'], overtimeHours: { month: 36, year: 196 } })]);
    const draft = slots.map((s) => ({ slotId: s.slotId, employeeId: 'e1' }));
    expect(validateDraft(snap, draft)).toEqual([]);
    const gap = slot('gap', 1, 'AFTERNOON', OP, { isOvertime: true, start: at(1, 15), end: at(1, 18) });
    const apart = snapshot([slots[0], gap], [employee('e1', { approvedOvertimeSlotIds: ['gap'] })]);
    expect(validateDraft(apart, [draft[0], { slotId: 'gap', employeeId: 'e1' }])[0].reasons).toEqual(['REST']);
  });

  test('needs an approved sign-up for the overtime shift', () => {
    const snap = snapshot([ot], [employee('e1'), employee('e2', { approvedOvertimeSlotIds: ['ot'] })]);
    expect(generateDraft(snap).assignments).toEqual([{ slotId: 'ot', employeeId: 'e2' }]);
  });

  test('blocks overtime over the monthly limit or with incomplete hour records', () => {
    const snap = snapshot(
      [ot],
      [
        employee('e1', { approvedOvertimeSlotIds: ['ot'], overtimeHours: { month: 37, year: 100 } }),
        employee('e2', { approvedOvertimeSlotIds: ['ot'], hourRecordsComplete: false }),
      ],
    );
    expect(generateDraft(snap).assignments).toEqual([]);
    expect(validateDraft(snap, [{ slotId: 'ot', employeeId: 'e1' }])[0].reasons).toContain('OVERTIME_MONTHLY');
    expect(validateDraft(snap, [{ slotId: 'ot', employeeId: 'e2' }])[0].reasons).toContain('OVERTIME_RECORDS');
  });
});

describe('scheduling engine: overtime limits (PA4 TC-66, rules d-03 and d-04)', () => {
  // A 4-hour block after the Morning shift: 12 hours in the day, exactly at the limit.
  const block = (minutes) => slot('ot', 1, 'AFTERNOON', OP, { isOvertime: true, end: at(1, 14) + minutes * 60 * 1000 });
  const reasonsFor = (slots, recorded = { month: 0, year: 0 }) => {
    const snap = snapshot(slots, [employee('e1', { approvedOvertimeSlotIds: ['ot'], overtimeHours: recorded })]);
    const draft = slots.map((s) => ({ slotId: s.slotId, employeeId: 'e1' }));
    return validateDraft(snap, draft).find((v) => v.slotId === 'ot')?.reasons || [];
  };
  const longMorning = { ...slot('m', 1, 'MORNING'), start: at(1, 6) - 60 * 1000 }; // 8 h 01 min

  test.each([
    ['4 h of overtime', [block(240)], undefined, []],
    ['4 h 01 min of overtime', [block(241)], undefined, ['OVERTIME_DAILY']],
    ['12 h in the day', [slot('m', 1, 'MORNING'), block(240)], undefined, []],
    ['12 h 01 min in the day', [longMorning, block(240)], undefined, ['DAILY_HOURS']],
    ['40 h in the month', [block(240)], { month: 36, year: 36 }, []],
    ['more than 40 h in the month', [block(240)], { month: 36 + 1 / 60, year: 37 }, ['OVERTIME_MONTHLY']],
    ['200 h in the year', [block(240)], { month: 0, year: 196 }, []],
    ['more than 200 h in the year', [block(240)], { month: 0, year: 196 + 1 / 60 }, ['OVERTIME_YEARLY']],
  ])('%s', (_title, slots, recorded, expected) => {
    expect(reasonsFor(slots, recorded)).toEqual(expected);
  });
});

describe('scheduling engine: soft goals and fairness (BR-04, FR-05)', () => {
  test('prefers an employee without a Prefer Not conflict, but still covers the slot', () => {
    const preferNot = { 1: { MORNING: 'PREFER_NOT' } };
    const two = snapshot([slot('s1', 1, 'MORNING')], [employee('e1', { availability: preferNot }), employee('e2')]);
    expect(generateDraft(two).assignments).toEqual([{ slotId: 's1', employeeId: 'e2' }]);

    const one = snapshot([slot('s1', 1, 'MORNING')], [employee('e1', { availability: preferNot })]);
    const result = generateDraft(one);
    expect(result.assignments).toEqual([{ slotId: 's1', employeeId: 'e1' }]);
    expect(result.metrics.employees[0].preferNotConflicts).toBe(1);
  });

  test('gives the shift to the employee furthest below target over the history window', () => {
    const history = { weeksUsed: 2, byEmployee: { e1: { hours: 80, nights: 0 }, e2: { hours: 48, nights: 0 } } };
    const result = generateDraft(snapshot([slot('s1', 1, 'MORNING')], [employee('e1'), employee('e2')], { history }));
    expect(result.assignments).toEqual([{ slotId: 's1', employeeId: 'e2' }]);
    expect(result.metrics.historyWeeksUsed).toBe(2);
    expect(result.metrics.missingHistoryWeeks).toBe(2);
  });

  test('spreads night shifts to the employee with fewer nights', () => {
    const history = { weeksUsed: 1, byEmployee: { e1: { hours: 40, nights: 3 }, e2: { hours: 40, nights: 0 } } };
    const result = generateDraft(snapshot([slot('n', 1, 'NIGHT')], [employee('e1'), employee('e2')], { history }));
    expect(result.assignments).toEqual([{ slotId: 'n', employeeId: 'e2' }]);
  });

  test('is deterministic: the same snapshot gives the same draft (ADR-003)', () => {
    const slots = [1, 2, 3].flatMap((d) => [slot(`m${d}`, d, 'MORNING'), slot(`a${d}`, d, 'AFTERNOON')]);
    const employees = ['e3', 'e1', 'e2'].map((id) => employee(id));
    expect(generateDraft(snapshot(slots, employees)).assignments).toEqual(
      generateDraft(snapshot(slots, employees)).assignments,
    );
  });
});

describe('scheduling engine: revisions, validation and time limit', () => {
  test('keeps frozen assignments of shifts that already started (UC-05 A3)', () => {
    const snap = snapshot([slot('s1', 1, 'MORNING'), slot('s2', 2, 'MORNING')], [employee('e1'), employee('e2')], {
      frozen: [{ slotId: 's1', employeeId: 'e2' }],
    });
    const result = generateDraft(snap);
    expect(result.assignments).toContainEqual({ slotId: 's1', employeeId: 'e2' });
    expect(byEmployee(result).e1).toEqual(['s2']);
  });

  test('validateDraft names the broken constraint of a manual change (AC-10)', () => {
    const snap = snapshot(
      [slot('s1', 1, 'MORNING')],
      [employee('e1', { availability: { 1: { MORNING: 'UNAVAILABLE' } } })],
    );
    expect(validateDraft(snap, [{ slotId: 's1', employeeId: 'e1' }])).toEqual([
      { slotId: 's1', employeeId: 'e1', reasons: ['UNAVAILABLE'] },
    ]);
    expect(validateDraft(snap, [{ slotId: 's1', employeeId: 'ghost' }])[0].reasons).toEqual(['UNKNOWN_EMPLOYEE']);
  });

  test('stops at the deadline and reports the rest as uncovered (ADR-003, NFR-01)', () => {
    const snap = snapshot([slot('s1', 1, 'MORNING')], [employee('e1')]);
    const result = generateDraft(snap, { deadlineMs: 0, now: () => 1 });
    expect(result.timedOut).toBe(true);
    expect(computeMetrics(snap, result.assignments).uncoveredSlotIds).toEqual(['s1']);
  });
});
