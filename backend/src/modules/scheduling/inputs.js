/** Pure checks of what Employees and Managers enter on S-10 and S-11 (UC-03, UC-04, FR-20 to FR-22). */
const crypto = require('crypto');
const { SHIFT_TYPES, POSITIONS, DAYS, AVAILABILITY, MAX_HEADCOUNT } = require('./catalog');
const { LIMITS } = require('./engine');
const { addDays, isIsoDate, shiftInterval, thursdayCutoff } = require('./week');

const HOUR = 3600 * 1000;
const isText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;

/** Returns the 7 x 3 matrix with known values only, or null when a slot is missing or invalid. */
function readMatrix(input) {
  const matrix = {};
  for (const day of DAYS) {
    matrix[day] = {};
    for (const shift of SHIFT_TYPES) {
      const value = input?.[day]?.[shift];
      if (!AVAILABILITY.includes(value)) return null;
      matrix[day][shift] = value;
    }
  }
  return matrix;
}

/** A shift without a declaration counts as Available, as in the scheduling engine. */
function fillMatrix(stored) {
  const matrix = {};
  for (const day of DAYS) {
    matrix[day] = {};
    for (const shift of SHIFT_TYPES) matrix[day][shift] = stored?.[day]?.[shift] || 'AVAILABLE';
  }
  return matrix;
}

const allUnavailable = (matrix) => DAYS.every((d) => SHIFT_TYPES.every((s) => matrix[d][s] === 'UNAVAILABLE'));

/**
 * BR-02: why availability for a week can no longer change, or null while it is open.
 * The cutoff is the end of Thursday 23:59, so 23:59:59 is still accepted (PA4 TC-60).
 */
function availabilityLock(weekStart, cycle, nowMs) {
  const cutoff = cycle ? new Date(cycle.thursday_cutoff_at) : thursdayCutoff(weekStart);
  if (nowMs >= cutoff.getTime() + 60 * 1000) return 'CUTOFF_PASSED';
  if (cycle && (cycle.draft_generation_started_at || cycle.cycle_status !== 'OPEN_FOR_AVAILABILITY')) return 'SCHEDULING_STARTED';
  return null;
}

const cellKey = (c) => `${c.dayOfWeek}-${c.shiftType}-${c.position}`;

/** UC-04 E1: every cell of the grid must be a whole number from 0 to 50. Returns { cells } or { invalid }. */
function readStaffing(input) {
  const given = new Map((Array.isArray(input) ? input : []).map((c) => [cellKey(c || {}), c]));
  const cells = [];
  const invalid = [];
  for (const dayOfWeek of DAYS) {
    for (const shiftType of SHIFT_TYPES) {
      for (const position of POSITIONS) {
        const cell = { dayOfWeek, shiftType, position };
        const headcount = given.get(cellKey(cell))?.headcount;
        if (Number.isInteger(headcount) && headcount >= 0 && headcount <= MAX_HEADCOUNT) cells.push({ ...cell, headcount });
        else invalid.push(cell);
      }
    }
  }
  return invalid.length > 0 ? { invalid } : { cells };
}

/** The shift block in which an overtime interval starts; availability is declared per block. */
function shiftTypeAt(time) {
  if (time >= '06:00' && time < '14:00') return 'MORNING';
  return time >= '14:00' && time < '22:00' ? 'AFTERNOON' : 'NIGHT';
}

/** Checks an overtime offer (UC-04, FR-22). Returns { offer } or { errors } by field. */
function readOffer(body, nowMs) {
  const errors = {};
  const { date, startTime, endTime, position, headcount } = body || {};
  const isTime = (value) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (!isIsoDate(date)) errors.date = 'Enter the shift date.';
  if (!isTime(startTime)) errors.startTime = 'Enter the start time.';
  if (!isTime(endTime)) errors.endTime = 'Enter the end time.';
  if (!errors.date && !errors.startTime && !errors.endTime) {
    const { start, end } = shiftInterval(date, startTime, endTime);
    if (start <= nowMs) errors.date = 'The overtime shift must start in the future.';
    if (end - start > LIMITS.maxDailyOvertimeHours * HOUR) {
      errors.endTime = `An overtime shift can last at most ${LIMITS.maxDailyOvertimeHours} hours.`;
    }
  }
  if (!POSITIONS.includes(position)) errors.position = 'Select a position.';
  if (!Number.isInteger(headcount) || headcount < 1 || headcount > MAX_HEADCOUNT) {
    errors.headcount = `Enter a whole number from 1 to ${MAX_HEADCOUNT}.`;
  }
  const terms = readTerms(body);
  Object.assign(errors, terms.errors);
  if (Object.keys(errors).length > 0) return { errors };
  const dayOfWeek = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
  return {
    offer: {
      date, startTime, endTime, position, headcount, dayOfWeek,
      weekStart: addDays(date, 1 - dayOfWeek),
      shiftType: shiftTypeAt(startTime),
      ...terms.terms,
    },
  };
}

/** The parts of an offer that a Manager may still change after posting it. */
function readTerms(body) {
  const { location, duties, note = '' } = body || {};
  const errors = {};
  if (!isText(location, 100)) errors.location = 'Enter the work location (at most 100 characters).';
  if (!isText(duties, 1000)) errors.duties = 'Enter the duties (at most 1000 characters).';
  if (typeof note !== 'string' || note.length > 500) errors.note = 'The note can have at most 500 characters.';
  if (Object.keys(errors).length > 0) return { errors };
  return { terms: { location: location.trim(), duties: duties.trim(), note: note.trim() } };
}

/** The terms an Employee consents to, from a staffing_requirements row of an overtime shift (BR-07). */
function offerTerms(row) {
  return {
    date: addDays(row.week_start, row.day_of_week - 1),
    startTime: row.start_t.slice(0, 5),
    endTime: row.end_t.slice(0, 5),
    position: row.position,
    location: row.location,
    duties: row.duties,
    note: row.offered_terms || '',
  };
}

/** Any change to the terms changes the hash, so an older consent no longer counts (BR-07, AC-46). */
const termsHash = (terms) => crypto.createHash('sha256').update(JSON.stringify(Object.values(terms))).digest('hex');

module.exports = {
  readMatrix, fillMatrix, allUnavailable, availabilityLock, readStaffing, readOffer, readTerms, offerTerms, termsHash, cellKey,
};
