const {
  allUnavailable, availabilityLock, fillMatrix, offerTerms, readMatrix, readOffer, readStaffing, termsHash,
} = require('../src/modules/scheduling/inputs');

const NOW = Date.parse('2026-12-16T09:00:00+07:00');
const at = (iso) => Date.parse(`${iso}+07:00`);

describe('availability (UC-03, BR-02)', () => {
  it('needs a known status for all 21 shifts', () => {
    const full = fillMatrix({});
    expect(readMatrix(full)).toEqual(full);
    expect(readMatrix({ ...full, 3: { MORNING: 'AVAILABLE', NIGHT: 'AVAILABLE' } })).toBeNull();
    expect(readMatrix({ ...full, 3: { ...full[3], NIGHT: 'MAYBE' } })).toBeNull();
    expect(readMatrix(null)).toBeNull();
  });

  it('detects a week with every shift Unavailable', () => {
    const day = { MORNING: 'UNAVAILABLE', AFTERNOON: 'UNAVAILABLE', NIGHT: 'UNAVAILABLE' };
    const all = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [d, day]));
    expect(allUnavailable(all)).toBe(true);
    expect(allUnavailable({ ...all, 7: { ...day, NIGHT: 'PREFER_NOT' } })).toBe(false);
  });

  it('closes after Thursday 23:59:59 or when scheduling starts (TC-60)', () => {
    expect(availabilityLock('2026-12-21', null, at('2026-12-17T23:59:59'))).toBeNull();
    expect(availabilityLock('2026-12-21', null, at('2026-12-18T00:00:00'))).toBe('CUTOFF_PASSED');
    const cycle = { thursday_cutoff_at: '2026-12-17T23:59:00+07:00', cycle_status: 'DRAFTING', draft_generation_started_at: '2026-12-16T08:00:00+07:00' };
    expect(availabilityLock('2026-12-21', cycle, NOW)).toBe('SCHEDULING_STARTED');
  });
});

describe('staffing headcount (UC-04 E1, AC-30)', () => {
  const cells = readStaffing([]).invalid.map((c) => ({ ...c, headcount: 2 }));

  it('covers 7 days, 3 shifts and 2 positions', () => {
    expect(cells).toHaveLength(42);
    expect(readStaffing(cells).cells).toHaveLength(42);
  });

  it.each([0, 1, 50])('accepts %p', (headcount) => {
    expect(readStaffing([{ ...cells[0], headcount }, ...cells.slice(1)]).cells[0].headcount).toBe(headcount);
  });

  it.each([-1, 51, 1.5, 'abc', '', null])('rejects %p and names the cell', (headcount) => {
    const { dayOfWeek, shiftType, position } = cells[0];
    expect(readStaffing([{ ...cells[0], headcount }, ...cells.slice(1)]).invalid).toEqual([{ dayOfWeek, shiftType, position }]);
  });
});

describe('overtime offer (FR-22, BR-07)', () => {
  const body = {
    date: '2026-12-27', startTime: '22:00', endTime: '02:00', position: 'MACHINE_OPERATOR', headcount: 1,
    location: ' Line 2 ', duties: 'Packing', note: '300% (example)',
  };

  it('places a Sunday night shift in the week that contains its date', () => {
    expect(readOffer(body, NOW).offer).toMatchObject({ weekStart: '2026-12-21', dayOfWeek: 7, shiftType: 'NIGHT', location: 'Line 2' });
  });

  it('rejects more than 4 hours, a past shift and missing terms', () => {
    expect(Object.keys(readOffer({ ...body, endTime: '02:01' }, NOW).errors)).toEqual(['endTime']);
    expect(Object.keys(readOffer({ ...body, date: '2026-12-15' }, NOW).errors)).toEqual(['date']);
    expect(Object.keys(readOffer({ ...body, location: '', duties: ' ' }, NOW).errors)).toEqual(['location', 'duties']);
    expect(Object.keys(readOffer(undefined, NOW).errors)).toContain('date');
  });

  it('changes the terms hash when any term changes', () => {
    const row = {
      week_start: '2026-12-21', day_of_week: 7, start_t: '22:00:00', end_t: '02:00:00', position: 'MACHINE_OPERATOR',
      location: 'Line 2', duties: 'Packing', offered_terms: '300% (example)',
    };
    const hash = termsHash(offerTerms(row));
    expect(termsHash(offerTerms({ ...row }))).toBe(hash);
    for (const change of [{ location: 'Line 3' }, { duties: 'QC' }, { offered_terms: '' }, { end_t: '01:00:00' }, { day_of_week: 6 }]) {
      expect(termsHash(offerTerms({ ...row, ...change }))).not.toBe(hash);
    }
  });
});
