const { replacementReasons, applyReplacement } = require('../src/modules/coverage/replacement');
const { changesBetween } = require('../src/modules/roster/changes');
const { weekOf } = require('../src/modules/scheduling/week');

const OP = 'MACHINE_OPERATOR';
const at = (day, hour) => Date.parse('2026-12-21T00:00:00+07:00') + ((day - 1) * 24 + hour) * 3600 * 1000;

function shift(slotId, day, from, to, extra = {}) {
  return {
    slotId,
    start: at(day, from),
    end: at(day, to),
    shiftDate: `2026-12-${20 + day}`,
    shiftType: from === 6 ? 'MORNING' : from === 14 ? 'AFTERNOON' : 'NIGHT',
    position: OP,
    isOvertime: false,
    ...extra,
  };
}

const person = (employeeId, extra = {}) => ({
  employeeId,
  qualifications: [OP],
  availability: {},
  approvedOvertimeSlotIds: [],
  overtimeHours: { month: 0, year: 0 },
  hourRecordsComplete: true,
  ...extra,
});

const week = (employees, commitments = []) => ({ slots: [], employees, commitments });
const open = shift('open', 3, 14, 22); // the absent Employee's Wednesday Afternoon shift
const full = { start: open.start, end: open.end };

describe('replacementReasons (FR-15, BR-03, BR-07)', () => {
  it('accepts a qualified, available and rested Employee', () => {
    expect(replacementReasons(week([person('e1')]), [], open, full, 'e1')).toEqual([]);
  });

  it('rejects less than 12 hours of rest and accepts exactly 12 hours', () => {
    const endsAt = (hour) => [{ ...shift('x', 3, hour - 1, hour), employeeId: 'e1' }];
    expect(replacementReasons(week([person('e1')]), endsAt(3), open, full, 'e1')).toEqual(['REST']);
    expect(replacementReasons(week([person('e1')]), endsAt(2), open, full, 'e1')).toEqual([]);
  });

  it('checks rest against the adjacent week', () => {
    const monday = shift('open', 1, 6, 14);
    const sundayNight = { employeeId: 'e1', start: at(0, 14), end: at(0, 22), shiftDate: '2026-12-20', isOvertime: false };
    const interval = { start: monday.start, end: monday.end };
    expect(replacementReasons(week([person('e1')], [sundayNight]), [], monday, interval, 'e1')).toEqual(['REST']);
  });

  it('rejects an Unavailable or unqualified Employee', () => {
    const unavailable = person('e1', { availability: { 3: { AFTERNOON: 'UNAVAILABLE' } } });
    const unqualified = person('e2', { qualifications: ['QC_INSPECTOR'] });
    expect(replacementReasons(week([unavailable]), [], open, full, 'e1')).toEqual(['UNAVAILABLE']);
    expect(replacementReasons(week([unqualified]), [], open, full, 'e2')).toEqual(['QUALIFICATION']);
  });

  it('rejects a replacement above 48 ordinary hours in the week', () => {
    const held = [1, 2, 4, 5, 6, 7].map((d) => ({ ...shift(`s${d}`, d, 14, 22), employeeId: 'e1' }));
    expect(replacementReasons(week([person('e1')]), held, open, full, 'e1')).toEqual(['WEEKLY_HOURS']);
  });

  it('counts the real interval of a shortened assignment', () => {
    const held = [{ ...shift('m', 3, 6, 14), end: at(3, 8), employeeId: 'e1' }];
    const late = { start: at(3, 20), end: at(3, 22) }; // exactly 12 hours after 08:00
    expect(replacementReasons(week([person('e1')]), held, open, late, 'e1')).toEqual([]);
  });

  it('treats the accepted offer as overtime consent but still needs complete hour records', () => {
    const overtime = shift('open', 3, 14, 18, { isOvertime: true });
    const interval = { start: overtime.start, end: overtime.end };
    expect(replacementReasons(week([person('e1')]), [], overtime, interval, 'e1')).toEqual([]);
    const incomplete = person('e1', { hourRecordsComplete: false });
    expect(replacementReasons(week([incomplete]), [], overtime, interval, 'e1')).toEqual(['OVERTIME_RECORDS']);
  });
});

describe('applyReplacement (FR-18, UC-09 A6)', () => {
  const morning = { ...shift('s1', 3, 6, 14), employeeId: 'absent', status: 'ASSIGNED' };
  const other = { ...shift('s2', 3, 14, 22), employeeId: 'other', status: 'ASSIGNED' };
  const request = { slotId: 's1', absentEmployeeId: 'absent', uncoveredStart: morning.start };

  it('hands over a whole future shift and leaves the other assignments unchanged', () => {
    const rows = applyReplacement([morning, other], request, 'new', { start: morning.start, end: morning.end });
    expect(rows).toEqual([other, { ...morning, employeeId: 'new' }]);
  });

  it('keeps only the worked part for an Employee who left at 08:00 when the replacement starts at 10:00', () => {
    const rows = applyReplacement([morning], { ...request, uncoveredStart: at(3, 8) }, 'new', {
      start: at(3, 10),
      end: morning.end,
    });
    expect(rows.map((r) => [r.employeeId, r.start, r.end])).toEqual([
      ['absent', at(3, 6), at(3, 8)],
      ['new', at(3, 10), at(3, 14)],
    ]);
  });

  it('returns null when the absent Employee no longer holds the shift', () => {
    expect(applyReplacement([other], request, 'new', { start: morning.start, end: morning.end })).toBeNull();
  });
});

describe('changesBetween (FR-10)', () => {
  const row = (slot_id, day, from, to, position = OP) => ({
    slot_id,
    position,
    effective_start: new Date(at(day, from)),
    effective_end: new Date(at(day, to)),
  });

  it('labels new, changed and cancelled assignments and skips unchanged ones', () => {
    const before = [row('same', 1, 6, 14), row('gone', 2, 6, 14), row('cut', 3, 6, 14)];
    const after = [row('same', 1, 6, 14), row('cut', 3, 6, 8), row('added', 4, 6, 14)];
    expect(changesBetween(before, after).map((c) => [c.slot_id, c.type])).toEqual([
      ['gone', 'CANCELLED'],
      ['cut', 'CHANGED'],
      ['added', 'NEW'],
    ]);
  });
});

describe('weekOf', () => {
  it('uses the Monday of the local (+07:00) week', () => {
    expect(weekOf(Date.parse('2026-12-20T23:59:00+07:00'))).toBe('2026-12-14');
    expect(weekOf(Date.parse('2026-12-21T00:00:00+07:00'))).toBe('2026-12-21');
  });
});
