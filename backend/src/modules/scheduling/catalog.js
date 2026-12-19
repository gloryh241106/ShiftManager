/** Fixed shifts and positions of the factory (UC-04 step 4). Positions double as work qualifications. */
const SHIFTS = Object.freeze({
  MORNING: ['06:00', '14:00'],
  AFTERNOON: ['14:00', '22:00'],
  NIGHT: ['22:00', '06:00'],
});
const SHIFT_TYPES = Object.freeze(Object.keys(SHIFTS));
const POSITIONS = Object.freeze(['MACHINE_OPERATOR', 'QC_INSPECTOR']);
const DAYS = Object.freeze([1, 2, 3, 4, 5, 6, 7]);
const AVAILABILITY = Object.freeze(['AVAILABLE', 'UNAVAILABLE', 'PREFER_NOT']);
const MAX_HEADCOUNT = 50; // UC-04 E1

module.exports = { SHIFTS, SHIFT_TYPES, POSITIONS, DAYS, AVAILABILITY, MAX_HEADCOUNT };
