// Labels and date helpers shared by S-04, S-09, S-10 and S-11. Weeks start on Monday.

export const DAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const DAY_NUMBERS = [1, 2, 3, 4, 5, 6, 7];
export const SHIFTS = [
  ['MORNING', 'Morning', '06:00–14:00'],
  ['AFTERNOON', 'Afternoon', '14:00–22:00'],
  ['NIGHT', 'Night', '22:00–06:00'],
];
export const SHIFT_LABEL = Object.fromEntries(SHIFTS.map(([key, name, time]) => [key, `${name} ${time}`]));
export const POSITIONS = [
  ['MACHINE_OPERATOR', 'Machine Operator'],
  ['QC_INSPECTOR', 'QC Inspector'],
];
export const POSITION_LABEL = Object.fromEntries(POSITIONS);

export function nextMonday() {
  const d = new Date();
  const add = ((8 - d.getDay()) % 7) || 7;
  d.setDate(d.getDate() + add);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDays(iso, days) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 24 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 'YYYY-MM-DD' shown as DD/MM/YYYY. */
export function formatDate(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** Time of an instant on the factory clock (Vietnam time), whatever the time zone of the browser. */
export function factoryTime(iso) {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
}
