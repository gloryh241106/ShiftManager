/** Date helpers for scheduling weeks. The factory runs on Vietnam time (UTC+07:00, no daylight saving). */
const OFFSET = '+07:00';
const DAY = 24 * 3600 * 1000;

/** A calendar date from the year 2000; a date field sends years such as 0002 while the user is still typing. */
function isIsoDate(value) {
  return typeof value === 'string' && /^2\d{3}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/** A scheduling week starts on Monday. */
function isMonday(isoDate) {
  return isIsoDate(isoDate) && new Date(`${isoDate}T00:00:00Z`).getUTCDay() === 1;
}

function addDays(isoDate, days) {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** Local date and time ('HH:MM' or 'HH:MM:SS') to epoch milliseconds. */
function localTime(isoDate, time) {
  return Date.parse(`${isoDate}T${time.length === 5 ? `${time}:00` : time}${OFFSET}`);
}

/** Start and end of a shift; a shift that ends at or before its start time ends on the next day (Night). */
function shiftInterval(shiftDate, startTime, endTime) {
  const start = localTime(shiftDate, startTime);
  let end = localTime(shiftDate, endTime);
  if (end <= start) end += DAY;
  return { start, end };
}

/** Monday of the local week that contains the given time. */
function weekOf(nowMs) {
  const local = new Date(nowMs + 7 * 3600 * 1000);
  return addDays(local.toISOString().slice(0, 10), -((local.getUTCDay() + 6) % 7));
}

/** BR-02: the availability cutoff is Thursday 23:59 before the target week. */
function thursdayCutoff(weekStart) {
  return new Date(localTime(addDays(weekStart, -4), '23:59:00'));
}

module.exports = { isIsoDate, isMonday, addDays, localTime, shiftInterval, weekOf, thursdayCutoff };
