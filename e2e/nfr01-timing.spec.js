const { test, expect } = require('@playwright/test');
const { loginAs, storedSession } = require('./helpers');

// NFR-01: PA4 TC-100 and TC-101. 5 warm-up requests, then 100 timed ones per target, on the deployed build only:
//   E2E_BASE_URL=https://... npx playwright test nfr01
// The API part repeats identical requests (NFR-05), so it leaves at most one absence report and one cancelled offer.
test.skip(!process.env.E2E_BASE_URL, 'NFR-01 is measured on a deployed build.');
test.describe.configure({ mode: 'serial', timeout: 20 * 60 * 1000 });

const WARM_UP = 5;
const TIMED = 100;
const WEEK = '2027-01-04'; // published by uc05-scheduling.spec.js
const STAFFING_WEEK = '2027-02-01';

async function p95(name, limitMs, run) {
  const times = [];
  for (let i = 0; i < WARM_UP + TIMED; i += 1) {
    const started = performance.now();
    await run();
    if (i >= WARM_UP) times.push(performance.now() - started);
  }
  times.sort((a, b) => a - b);
  const at = (share) => Math.round(times[Math.ceil(share * times.length) - 1]);
  console.log(`${name}: P50 ${at(0.5)} ms, P95 ${at(0.95)} ms, max ${at(1)} ms (limit ${limitMs} ms, ${TIMED} requests)`);
  expect.soft(at(0.95), name).toBeLessThanOrEqual(limitMs);
}

test('TC-100: page P95 is at most 3 s', async ({ browser, page }) => {
  const anonymous = await browser.newPage();
  await p95('Login page', 3000, async () => {
    await anonymous.goto('/login', { waitUntil: 'commit' });
    await expect(anonymous.getByLabel('Password')).toBeEnabled();
  });
  await anonymous.close();

  const open = (url, content) => async () => {
    await page.goto(url, { waitUntil: 'commit' });
    await content().waitFor();
  };
  await loginAs(page, 'emp.a01@shiftmanager.test');
  await p95('My Schedule', 3000, open('/schedule/my', () => page.getByRole('table')));
  await p95('Availability', 3000, open('/availability', () => page.getByLabel('Target scheduling week')));
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await loginAs(page, 'mgr.a@shiftmanager.test');
  await p95('Team Schedule', 3000, open('/schedule/team', () => page.getByRole('table')));
  await p95('Staffing Requirements', 3000, open('/staffing', () => page.getByRole('table').first()));
});

test('TC-101: API P95 is at most 1 s', async ({ browser, request }) => {
  /** Logs in through the page and returns a function that calls the API as this account. */
  async function client(email) {
    const page = await browser.newPage();
    await loginAs(page, email);
    const { access_token: token } = await storedSession(page);
    await page.close();
    return async (method, url, data) => {
      const res = await request.fetch(`/api${url}`, { method, data, headers: { Authorization: `Bearer ${token}` } });
      expect(res.ok(), `${method} ${url}: ${res.status()} ${res.ok() ? '' : await res.text()}`).toBe(true);
      return res.json();
    };
  }

  const manager = await client('mgr.a@shiftmanager.test');
  const roster = await manager('GET', `/roster/team?weekStart=${WEEK}`);
  const emailOf = (id) => roster.employees.find((e) => e.user_id === id).email;

  const first = await client('emp.a01@shiftmanager.test');
  const { weekStart, matrix } = await first('GET', '/availability');
  await p95('PUT availability', 1000, () => first('PUT', `/availability/${weekStart}`, { matrix }));
  await first('DELETE', `/availability/${weekStart}`);

  const other = await client('mgr.b@shiftmanager.test');
  const { week: cells } = await other('GET', `/staffing/${STAFFING_WEEK}`);
  await p95('PUT staffing', 1000, () => other('PUT', `/staffing/${STAFFING_WEEK}`, { cells }));

  // The first absence with an eligible candidate; the same report is then repeated.
  let coverage;
  let candidates = [];
  for (const { employee_id: employeeId } of roster.assignments) {
    const employee = await client(emailOf(employeeId));
    const { assignments } = await employee('GET', '/coverage/my-assignments');
    const { assignment_id: assignmentId } = assignments.find((a) => a.shift_date >= WEEK);
    const report = () => employee('POST', '/coverage/absence', { assignmentId, reasonCategory: 'OTHER', notes: 'NFR-01 timing' });
    coverage = (await report()).request;
    ({ candidates } = await manager('GET', `/coverage/requests/${coverage.request_id}/candidates`));
    if (candidates.length === 0) continue;
    await p95('POST absence', 1000, report);
    // A version published again without changes needs no acknowledgement, so take a week that asked for one.
    let version;
    for (const week of (await employee('GET', '/roster/updates')).weeks) {
      const shown = await employee('GET', `/roster/updates?weekStart=${week}`);
      if (['PENDING', 'ACKNOWLEDGED'].includes(shown.acknowledgement?.status)) version = shown.version;
    }
    expect(version, 'a week with an acknowledgement').toBeTruthy();
    await p95('POST acknowledgement', 1000, () => employee('POST', `/roster/versions/${version.version_id}/acknowledge`));
    break;
  }
  expect(candidates.length).toBeGreaterThan(0);

  const offersUrl = `/coverage/requests/${coverage.request_id}/offers`;
  const { offers } = await manager('GET', offersUrl);
  const active = offers.find((o) => ['PENDING', 'ACCEPTED'].includes(o.status));
  const offer = active || (
    await manager('POST', offersUrl, {
      candidateId: candidates[0].userId, effectiveStart: coverage.uncovered_start, effectiveEnd: coverage.uncovered_end,
    })
  ).offer;
  const candidate = await client(emailOf(offer.candidate_id));
  await p95('POST offer response', 1000, () => candidate('POST', `/coverage/offers/${offer.offer_id}/respond`, { status: 'ACCEPTED' }));
  await manager('POST', `/coverage/offers/${offer.offer_id}/cancel`);
});
