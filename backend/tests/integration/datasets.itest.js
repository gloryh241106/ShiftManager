/**
 * PA4 TC-102 (NFR-01): draft generation finishes within 30 s for datasets DS-01 to DS-10, measured from the
 * request until the draft is saved. The API runs locally against the Supabase test project.
 * Run it alone: npm run test:integration -- datasets
 */
const { openTestTransaction } = require('./setup');
const { OP, QC, need, createTeam, apiFor } = require('./team');

const WEEK = '2027-05-03';
const SHIFTS = ['MORNING', 'AFTERNOON', 'NIGHT'];
const DAYS = [1, 2, 3, 4, 5, 6, 7];
const clock = { ms: Date.parse('2027-04-29T09:00:00+07:00') };

/** Repeats with a fixed pattern, so that every run uses the same data: 30% Unavailable and 20% Prefer Not. */
const PATTERN = ['UNAVAILABLE', 'AVAILABLE', 'PREFER_NOT', 'AVAILABLE', 'UNAVAILABLE', 'AVAILABLE', 'AVAILABLE', 'PREFER_NOT', 'UNAVAILABLE', 'AVAILABLE'];

function dataset(size, restricted) {
  const cell = (person, day, shift) => (restricted ? PATTERN[(person * 7 + day * 3 + shift) % 10] : 'AVAILABLE');
  const employees = Object.fromEntries(
    Array.from({ length: size }, (_, i) => [
      `e${i + 1}`,
      {
        qualifications: i % 4 === 0 ? [OP, QC] : [OP],
        availability: Object.fromEntries(DAYS.map((d) => [d, Object.fromEntries(SHIFTS.map((s, n) => [s, cell(i, d, n)]))])),
      },
    ]),
  );
  // Normal availability: about 4 shifts per Employee. The restricted datasets need more than the team can cover.
  const perShift = Math.ceil((size * (restricted ? 6 : 4)) / 21);
  const needs = DAYS.flatMap((d) =>
    SHIFTS.flatMap((s) => [need(d, s, perShift - 1), need(d, s, 1, { position: QC })]),
  );
  return { employees, needs };
}

let db;
beforeAll(async () => {
  db = await openTestTransaction();
});
afterAll(() => db?.close());

it.each([
  ['DS-01', 20, false], ['DS-02', 40, false], ['DS-03', 60, false], ['DS-04', 80, false], ['DS-05', 100, false],
  ['DS-06', 20, true], ['DS-07', 40, true], ['DS-08', 60, true], ['DS-09', 80, true], ['DS-10', 100, true],
])('TC-102 %s: %i Employees (restricted availability: %s)', async (id, size, restricted) => {
  const { tx } = db;
  await tx`savepoint test_case`;
  const team = await createTeam(tx, dataset(size, restricted));
  const as = apiFor(team, clock, () => tx);
  const started = performance.now();
  const { metrics, draft } = (await as('mgr', 'post', `/scheduling/weeks/${WEEK}/draft`).expect(201)).body;
  const seconds = (performance.now() - started) / 1000;
  await tx`rollback to savepoint test_case`;
  process.stdout.write(`${id}: ${seconds.toFixed(1)} s, ${metrics.assignedPositions} of ${metrics.requiredPositions} positions\n`);
  expect(draft.revision).toBe(1);
  expect(seconds).toBeLessThanOrEqual(30);
  if (restricted) expect(metrics.uncoveredSlotIds.length).toBeGreaterThan(0);
});
