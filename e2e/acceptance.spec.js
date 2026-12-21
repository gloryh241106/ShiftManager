const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { login, loginAs, storedSession } = require('./helpers');

// Acceptance walkthrough of PA4 Section 2.3: the Employee, the Manager and the Boss go through the acceptance
// criteria of PA2 on the screens. Run it with: E2E_ACCEPTANCE=1 npx playwright test acceptance --headed
// Each run uses the first week that has not been scheduled yet, publishes four versions of it, reports one
// absence and creates one account in Team B, which is deactivated again.
// AC-19, 32, 37, 41, 45, 48 and 49 need a controlled clock, a failure or complete hour records: see BY_API_TEST.
test.skip(!process.env.E2E_ACCEPTANCE, 'The acceptance walkthrough changes data, so it runs only on request.');
test.describe.configure({ timeout: 20 * 60 * 1000 });

const BY_API_TEST = [19, 32, 37, 41, 45, 48, 49];
const OUT = path.join(__dirname, '..', 'test-results-acceptance');
const DAY = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

test('acceptance criteria AC-01 to AC-49', async ({ browser }) => {
  fs.mkdirSync(OUT, { recursive: true });
  const results = [];
  const pages = {};

  /** One browser window per account, so that every role stays logged in. */
  async function as(name) {
    if (!pages[name]) {
      pages[name] = await browser.newPage();
      await loginAs(pages[name], `${name}@shiftmanager.test`);
    }
    return pages[name];
  }
  async function open(name, url) {
    const page = await as(name);
    await page.goto(url);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    return page;
  }
  /** Calls the API as the account that is logged in on this page. */
  async function call(name, method, url, data) {
    const page = await as(name);
    const { access_token: token } = await storedSession(page);
    const res = await page.request.fetch(`/api${url}`, { method, data, headers: { Authorization: `Bearer ${token}` } });
    return { status: res.status(), body: await res.json().catch(() => null) };
  }
  /** Checks one or more criteria, keeps a screenshot and records the result; a failure does not stop the run. */
  async function ac(numbers, name, check) {
    const ids = [].concat(numbers).map((n) => `AC-${String(n).padStart(2, '0')}`);
    let note = '';
    let status = 'Pass';
    try {
      note = await test.step(ids.join(', '), check);
    } catch (error) {
      status = 'Fail';
      note = error.message.replace(/\u001b\[\d+m/g, '').split('\n').filter(Boolean).slice(0, 4).join(' | '); // eslint-disable-line no-control-regex
    }
    await pages[name]?.screenshot({ path: path.join(OUT, `${ids[0]}.png`), fullPage: true }).catch(() => {});
    for (const id of ids) results.push({ id, status, note });
    console.log(`${status === 'Pass' ? 'Pass' : 'FAIL'}  ${ids.join(', ')}: ${note}`);
  }

  // ---- F01: access and accounts ----
  await ac(1, 'mgr.a', async () => {
    for (const [name, link] of [['emp.a01', 'S-02 My Schedule'], ['mgr.a', 'S-04 Weekly Scheduling'], ['boss', 'S-08 Staffing Overview']]) {
      await expect((await as(name)).getByRole('link', { name: link })).toBeVisible();
    }
    return 'The Employee, the Manager and the Boss each logged in to their own menu.';
  });
  await ac(2, 'visitor', async () => {
    pages.visitor = await browser.newPage();
    for (const email of ['emp.a01@shiftmanager.test', 'nobody@shiftmanager.test']) {
      await login(pages.visitor, email, 'wrong-password');
      await expect(pages.visitor.getByText('Invalid email or password.')).toBeVisible();
      expect(await storedSession(pages.visitor)).toBeNull();
    }
    return 'The same message for a wrong password and an unknown account; no session.';
  });

  const week = (await call('emp.a01', 'GET', '/availability')).body.weekStart;
  const [y, m, d] = week.split('-');
  console.log(`Target week: ${d}/${m}/${y}`);

  await ac(3, 'emp.a01', async () => {
    await (await as('emp.a01')).goto('/scheduling');
    await expect(pages['emp.a01'].getByText(/permission/i)).toBeVisible();
    expect((await call('emp.a01', 'POST', `/scheduling/weeks/${week}/draft`)).status).toBe(403);
    expect((await call('emp.a01', 'POST', `/scheduling/weeks/${week}/publish`, {})).status).toBe(403);
    return 'No-permission message on S-04; the server returned 403 for generate and publish.';
  });
  await ac(4, 'leaver', async () => {
    pages.leaver = await browser.newPage();
    await loginAs(pages.leaver, 'emp.a02@shiftmanager.test');
    await pages.leaver.getByRole('button', { name: 'Log out' }).click();
    await expect(pages.leaver).toHaveURL(/\/login$/);
    expect(await storedSession(pages.leaver)).toBeNull();
    await pages.leaver.goto('/schedule/my');
    await expect(pages.leaver).toHaveURL(/\/login$/);
    const res = await pages.leaver.request.get('/api/me', { headers: { Authorization: 'Bearer invalid' } });
    expect(res.status()).toBe(401);
    return 'Logout cleared the session; S-02 asked for a new login; an invalid token got 401. The expired token is TC-10.';
  });
  await ac(14, 'boss', async () => {
    await expect((await open('emp.a01', '/schedule/my')).getByRole('columnheader', { name: 'Employee' })).toHaveCount(0);
    await expect((await open('mgr.a', '/schedule/team')).getByRole('columnheader', { name: 'Employee' })).toBeVisible();
    const boss = await open('boss', '/schedule/overview');
    await expect(boss.getByRole('cell', { name: 'Team B', exact: true }).first()).toBeVisible();
    await expect(boss.locator('main button')).toHaveCount(0);
    expect((await call('emp.a01', 'GET', '/roster/team')).status).toBe(403);
    return 'S-02 showed own shifts, S-05 the team and S-08 a read-only overview of the teams.';
  });
  const email = `acceptance.${Date.now()}@shiftmanager.test`;
  await ac(24, 'mgr.b', async () => {
    const page = await open('mgr.b', '/accounts');
    await page.getByLabel('Name', { exact: true }).fill('Acceptance Test');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Machine Operator').check();
    await page.getByRole('button', { name: 'Save account' }).click();
    await expect(page.getByText('Employee account saved.')).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: email })).toContainText('Active');
    await page.getByRole('button', { name: 'Close' }).click(); // the one-time link must not be in the screenshot
    return 'S-09 created an active Employee in Team B. The audit record is TC-11.';
  });
  await ac(25, 'mgr.b', async () => {
    const body = { fullName: 'X', email: `x.${email}`, qualifications: ['MACHINE_OPERATOR'], targetHoursPerWeek: 40 };
    for (const role of ['MANAGER', 'BOSS']) expect((await call('mgr.b', 'POST', '/accounts', { ...body, role })).status).toBe(403);
    const other = (await call('mgr.a', 'GET', '/accounts')).body.accounts[0];
    expect((await call('mgr.b', 'PUT', `/accounts/${other.userId}`, { ...other, fullName: 'Changed' })).status).toBe(403);
    expect((await call('mgr.a', 'GET', '/accounts')).body.accounts[0].fullName).toBe(other.fullName);
    const page = await as('mgr.b');
    await page.getByRole('row').filter({ hasText: email }).getByRole('button', { name: /^Deactivate/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Deactivate' }).click();
    await expect(page.getByText('Acceptance Test is now Inactive.')).toBeVisible();
    return 'The server returned 403 for a Manager or Boss account and for an account of Team A.';
  });

  // ---- F02: inputs ----
  const cell = 'Monday Morning Machine Operator';
  let saved;
  await ac(29, 'mgr.a', async () => {
    const official = async () => JSON.stringify((await call('mgr.a', 'GET', '/scheduling/weeks/2026-12-28')).body.metrics);
    const before = await official();
    const page = await open('mgr.a', '/staffing');
    await page.getByLabel('Week starting (Monday)').fill(week);
    await expect(page.getByText('This week follows the default template until you save it.')).toBeVisible();
    saved = String(Number(await page.getByLabel(cell).inputValue()) + 1);
    await page.getByLabel(cell).fill(saved);
    await page.getByRole('button', { name: 'Save staffing configuration' }).click();
    await expect(page.getByText(/Staffing configuration saved/)).toBeVisible();
    expect(await official()).toBe(before);
    return `S-11 saved ${saved} for ${cell} in this week; the published week of 28/12/2026 did not change.`;
  });
  await ac(30, 'mgr.a', async () => {
    const page = await as('mgr.a');
    for (const value of ['-1', '1.5', '51']) {
      await page.getByLabel(cell).fill(value);
      await page.getByRole('button', { name: 'Save staffing configuration' }).click();
      await expect(page.getByLabel(cell)).toHaveAttribute('aria-invalid', 'true');
    }
    const stored = (await call('mgr.a', 'GET', `/staffing/${week}`)).body.week;
    expect(String(stored.find((c) => c.dayOfWeek === 1 && c.shiftType === 'MORNING' && c.position === 'MACHINE_OPERATOR').headcount)).toBe(saved);
    return '-1, 1.5 and 51 were marked on S-11 and not saved.';
  });
  await ac(26, 'emp.a01', async () => {
    const page = await open('emp.a01', '/availability');
    await expect(page.getByLabel('Target scheduling week')).toHaveValue(week);
    await page.getByLabel('Monday Morning').selectOption('UNAVAILABLE');
    await page.getByLabel('Tuesday Morning').selectOption('PREFER_NOT');
    await page.getByRole('button', { name: 'Save availability' }).click();
    await expect(page.getByText(/Availability saved at/)).toBeVisible();
    return 'S-10 saved the declaration; the draft below used it.';
  });
  const allUnavailable = 'emp.a05';
  await ac(28, allUnavailable, async () => {
    const page = await open(allUnavailable, '/availability');
    await expect(page.getByLabel('Target scheduling week')).toHaveValue(week);
    for (const select of await page.locator('table.matrix select').all()) await select.selectOption('UNAVAILABLE');
    await page.getByRole('button', { name: 'Save availability' }).click();
    await page.getByRole('button', { name: 'Save anyway' }).click();
    await expect(page.getByText(/Availability saved at/)).toBeVisible();
    return 'Saved after the warning was confirmed; the draft below assigned no shift to this Employee.';
  });
  const late = await open('emp.a03', '/availability'); // opened now, submitted after scheduling has started (AC-27)
  await expect(late.getByLabel('Target scheduling week')).toHaveValue(week);
  await late.getByLabel('Friday Morning').selectOption('UNAVAILABLE');

  await ac(44, 'mgr.a', async () => {
    const page = await open('mgr.a', '/staffing');
    await page.getByLabel('Shift date').fill(addDays(week, 6));
    await page.getByLabel('Location').fill('Line 2');
    await page.getByLabel('Duties').fill('Acceptance walkthrough');
    await page.getByLabel('Informational compensation note (optional)').fill('Paid by the overtime policy');
    await page.getByRole('button', { name: 'Post offer' }).click();
    await expect(page.getByText(/Overtime offer posted/)).toBeVisible();
    const employee = await open('emp.a01', '/availability');
    await employee.getByLabel(/I agree to the specific interval/).check();
    await employee.getByRole('button', { name: 'Sign up' }).click();
    await expect(employee.getByText('Sign-up recorded. Manager approval is pending.')).toBeVisible();
    const { offers } = (await call('mgr.a', 'GET', `/overtime/${week}`)).body;
    expect(offers[0].signups).toHaveLength(1);
    await page.reload();
    await page.getByLabel('Week starting (Monday)').fill(week);
    await expect(page.getByRole('table').last()).toContainText('Pending');
    return 'S-11 posted the offer; only the Employee who agreed on S-10 has a sign-up, with the offered terms.';
  });

  // ---- F02: draft and publication ----
  const s04 = await open('mgr.a', '/scheduling');
  const showWeek = async () => {
    await s04.getByLabel('Week starting (Monday)').fill(week);
    await expect(s04.getByText(`Week of ${d}/${m}/${y}`)).toBeVisible();
  };
  const settled = () => expect(s04.getByText('Working…')).toHaveCount(0);
  async function generate() {
    await s04.goto('/scheduling');
    await showWeek();
    await s04.getByRole('button', { name: /Generate draft|Regenerate draft|Create revision/ }).click();
    await expect(s04.getByText('Draft generated and saved. It is not published yet.')).toBeVisible();
    return (await call('mgr.a', 'GET', `/scheduling/weeks/${week}`)).body;
  }
  const position = { MACHINE_OPERATOR: 'Machine Operator', QC_INSPECTOR: 'QC Inspector' };
  const label = (s) => {
    const shift = s.isOvertime ? 'Overtime' : `${s.shiftType[0]}${s.shiftType.slice(1).toLowerCase()}`;
    return new RegExp(`^Employee for ${DAY[s.dayOfWeek]} ${shift} .*${position[s.position]} ${s.slotIndex + 1}$`);
  };
  /** Chooses an Employee for a slot on S-04 and returns the error shown next to the position, or ''. */
  async function choose(slot, employeeId) {
    const select = s04.getByLabel(label(slot));
    const response = s04.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/draft/slots/'));
    await select.selectOption(employeeId);
    const ok = (await response).ok();
    await settled();
    return ok ? '' : s04.getByRole('row').filter({ has: select }).locator('.field-error').textContent();
  }
  async function publish(first) {
    await s04.getByRole('button', { name: 'Publish schedule' }).click();
    const dialog = s04.getByRole('alertdialog');
    await expect(dialog.or(s04.getByText(/Published version \d+/)).first()).toBeVisible();
    if (await dialog.isVisible()) {
      if (first) await first(dialog);
      await dialog.getByRole('button', { name: 'Publish anyway' }).click();
    }
    await expect(s04.getByText(/Published version \d+/)).toBeVisible();
  }

  await ac(43, 'mgr.a', async () => {
    // Two weeks later, at least the target week is still missing from the history.
    await s04.getByLabel('Week starting (Monday)').fill(addDays(week, 14));
    const text = (await s04.getByText(/missing week\(s\) are not counted as zero hours/).textContent()).trim();
    expect(text).toMatch(/Fairness history: [0-3] of 4 preceding weeks used/);
    return `Two weeks later: ${text}. The calculation is TC-51 to TC-54.`;
  });
  let draft = await generate();
  const idOf = Object.fromEntries((await call('mgr.a', 'GET', '/accounts')).body.accounts.map((a) => [a.email.split('@')[0], a.userId]));
  const me = idOf['emp.a01'];
  const slotOf = (id) => draft.slots.find((s) => s.slotId === id);
  const shiftsOf = (id) => draft.assignments.filter((a) => a.employeeId === id).map((a) => slotOf(a.slotId)).sort((a, b) => a.start.localeCompare(b.start));
  const overtime = draft.slots.find((s) => s.isOvertime);

  await ac(5, 'mgr.a', async () => {
    expect(shiftsOf(me).some((s) => s.dayOfWeek === 1 && s.shiftType === 'MORNING')).toBe(false);
    expect(shiftsOf(idOf[allUnavailable])).toHaveLength(0);
    await expect(s04.getByRole('columnheader', { name: 'Prefer Not conflicts' })).toBeVisible();
    return 'No Employee was assigned in an Unavailable period; Prefer Not is counted as a conflict, not blocked.';
  });
  await ac(6, 'mgr.a', async () => {
    const text = await s04.getByText(/Coverage: \d+ of \d+ positions/).textContent();
    expect(draft.slots.filter((s) => !s.isOvertime && s.dayOfWeek === 1 && s.shiftType === 'MORNING' && s.position === 'MACHINE_OPERATOR')).toHaveLength(Number(saved));
    await expect(s04.getByRole('table', { name: 'Draft assignments (editable)' })).toBeVisible();
    return `${text.trim()} The saved headcount of this week was used.`;
  });
  await ac(7, 'mgr.a', async () => {
    for (const { employeeId, qualifications } of draft.employees) {
      const own = shiftsOf(employeeId);
      own.forEach((s, i) => {
        expect(qualifications).toContain(s.position);
        if (i > 0) expect(Date.parse(s.start) - Date.parse(own[i - 1].end)).toBeGreaterThanOrEqual(12 * 3600000);
      });
      expect(own.length * 8).toBeLessThanOrEqual(48);
    }
    return 'No overlap, at least 12 hours of rest, at most 48 hours and only qualified Employees.';
  });
  await ac(8, 'mgr.a', async () => {
    const text = await s04.getByText(/Fairness history:/).textContent();
    expect(text).toMatch(/Fairness history: \d of 4 preceding weeks used/);
    for (const name of ['Hours this week', 'Deviation from target (window)', 'Night shifts (window)', 'Prefer Not conflicts']) {
      await expect(s04.getByRole('columnheader', { name })).toBeVisible();
    }
    return `${text.trim()}; workload, night shifts and Prefer Not conflicts were shown for each Employee.`;
  });
  await ac(27, 'emp.a03', async () => {
    await late.getByRole('button', { name: 'Save availability' }).click();
    await expect(late.getByText(/Your previous availability stays in effect/)).toBeVisible();
    expect((await call('emp.a03', 'GET', `/availability/${week}`)).body.submitted).toBe(false);
    return 'A form opened before scheduling started was rejected afterwards and nothing was saved. The Thursday cutoff is TC-60.';
  });
  await ac(46, 'mgr.a', async () => {
    const error = await choose(overtime, me);
    expect(error).not.toBe('');
    await expect(s04.getByLabel(label(overtime))).toHaveValue('');
    return `Pending sign-up: "${error}" Rejected, withdrawn and changed terms are TC-65 and TC-68.`;
  });
  await ac(47, 'mgr.a', async () => {
    await s04.getByRole('button', { name: /^Approve / }).click();
    await expect(s04.getByText(/^Sign-up of .* approved\.$/)).toBeVisible();
    const error = await choose(overtime, me);
    expect(error).not.toBe('');
    await expect(s04.getByLabel(label(overtime))).toHaveValue('');
    return `Approved sign-up without complete hour records: "${error}" The position stayed uncovered.`;
  });
  await ac(10, 'mgr.a', async () => {
    const slot = draft.slots.find((s) => !s.isOvertime && s.dayOfWeek === 1 && s.shiftType === 'MORNING' && s.position === 'MACHINE_OPERATOR');
    const before = await s04.getByLabel(label(slot)).inputValue();
    const error = await choose(slot, me);
    expect(error).toMatch(/unavailable/i);
    await expect(s04.getByLabel(label(slot))).toHaveValue(before);
    return `"${error}" The previous assignment stayed.`;
  });
  await ac(31, 'mgr.a', async () => {
    const held = draft.assignments.map((a) => ({ ...a, slot: slotOf(a.slotId) })).find((a) => a.slot.shiftType === 'MORNING' && a.slot.position === 'MACHINE_OPERATOR');
    const next = draft.slots.find((s) => !s.isOvertime && s.dayOfWeek === held.slot.dayOfWeek && s.shiftType === 'NIGHT' && s.position === 'MACHINE_OPERATOR');
    const error = await choose(next, held.employeeId);
    expect(error).toMatch(/rest|hours/i);
    return `"${error}" The change was not saved. Generation and replacement use the same rules (TC-49, TC-88, TC-96).`;
  });
  await ac(9, 'mgr.a', async () => {
    const coverage = () => s04.getByText(/Coverage: \d+ of \d+ positions/).textContent();
    const workload = () => s04.getByRole('table', { name: /Workload and fairness/ }).innerText();
    const before = await coverage();
    for (const a of draft.assignments.filter((x) => x.employeeId !== me)) {
      const slot = slotOf(a.slotId);
      expect(await choose(slot, '')).toBe('');
      expect(await coverage()).not.toBe(before);
      const empty = await workload();
      for (const other of draft.employees.filter((e) => e.employeeId !== a.employeeId && e.employeeId !== me && e.qualifications.includes(slot.position))) {
        if ((await choose(slot, other.employeeId)) !== '') continue;
        expect(await coverage()).toBe(before);
        expect(await workload()).not.toBe(empty);
        return `${other.fullName} replaced another Employee; coverage and workload were calculated again.`;
      }
      expect(await choose(slot, a.employeeId)).toBe('');
    }
    throw new Error('No eligible substitute was found.');
  });
  await ac([11, 12], 'mgr.a', async () => {
    await s04.getByRole('button', { name: 'Publish schedule' }).click();
    const dialog = s04.getByRole('alertdialog');
    await expect(dialog).toContainText(/Publish with \d+ uncovered position\(s\)\?/);
    await s04.screenshot({ path: path.join(OUT, 'AC-11-warning.png') });
    await dialog.getByRole('button', { name: 'Go back' }).click();
    const state = (await call('mgr.a', 'GET', `/scheduling/weeks/${week}`)).body;
    expect(state.showing).toBe('DRAFT');
    expect(state.currentVersion).toBeNull();
    return 'The shortage was listed and needed a confirmation; after “Go back” the draft was still unpublished.';
  });
  await publish();

  // ---- F03: roster and acknowledgement ----
  const ddmm = async (name, url) => {
    const page = await open(name, url);
    await page.getByLabel('Week starting').selectOption(week);
    await expect(page.getByText('Loading…')).toHaveCount(0);
    return page;
  };
  const statusOf = async (id) =>
    (await call('mgr.a', 'GET', `/roster/team?weekStart=${week}`)).body.employees.find((e) => e.user_id === id).acknowledgement_status;
  await ac(40, 'mgr.a', async () => {
    const page = await ddmm('mgr.a', '/schedule/team');
    await expect(page.getByRole('cell', { name: 'PENDING', exact: true }).first()).toBeVisible();
    expect(await statusOf(me)).toBe('PENDING');
    expect(await statusOf(idOf[allUnavailable])).toBe('NOT_REQUIRED');
    return 'After the first publication Employees with shifts were Pending and the Employee without shifts Not Required.';
  });
  async function acknowledge(name) {
    const page = await ddmm(name, '/schedule/updates');
    await page.getByRole('button', { name: 'I have reviewed and acknowledge' }).click();
    await expect(page.getByText(/Acknowledged at/)).toBeVisible();
  }
  await ac(16, 'emp.a01', async () => {
    const page = await ddmm('emp.a01', '/schedule/updates');
    await expect(page.getByRole('cell', { name: 'NEW' }).first()).toBeVisible();
    expect(await statusOf(me)).toBe('PENDING'); // viewing is not an acknowledgement
    await acknowledge('emp.a01');
    expect(await statusOf(me)).toBe('ACKNOWLEDGED');
    return 'Still Pending after viewing S-03; Acknowledged after the button was used.';
  });

  // An Employee that the revisions below do not touch, for AC-38.
  const v1 = (await call('mgr.a', 'GET', `/scheduling/weeks/${week}`)).body;
  const listOf = (state, id) => state.assignments.filter((a) => a.employeeId === id).map((a) => a.slotId).sort().join();
  const mine = shiftsOf(me).filter((s) => !s.isOvertime);
  draft = await generate();
  const untouched = Object.keys(idOf).find((n) => /^emp\.a/.test(n) && idOf[n] !== me && listOf(v1, idOf[n]) && listOf(v1, idOf[n]) === listOf(draft, idOf[n]));
  await acknowledge(untouched);
  await ac(13, 'mgr.a', async () => {
    expect(await choose(mine[0], '')).toBe('');
    await publish();
    await expect(s04.getByText(/Official version 2/)).toBeVisible();
    const page = await ddmm('emp.a01', '/schedule/my');
    await expect(page.getByLabel('Version').locator('option')).toHaveText(['2 (current official version)', '1 (replaced)']);
    return 'Version 2 became the only current version; version 1 can still be opened on S-02.';
  });
  await ac(38, untouched, async () => {
    const page = await ddmm(untouched, '/schedule/updates');
    await expect(page.getByText(/no change for you, so no acknowledgement is needed/)).toBeVisible();
    expect(await statusOf(idOf[untouched])).toBe('ACKNOWLEDGED');
    expect(await statusOf(me)).toBe('PENDING');
    return 'The unaffected Employee did not have to acknowledge version 2; the affected one did.';
  });
  const v2 = (await call('emp.a01', 'GET', `/roster/updates?weekStart=${week}`)).body.version;
  draft = await generate();
  await choose(mine[0], '');
  await choose(mine[1], '');
  await publish();
  await ac([15, 39], 'emp.a01', async () => {
    const my = await ddmm('emp.a01', '/schedule/my');
    await expect(my.getByLabel('Version').locator('option')).toHaveCount(3);
    await my.getByLabel('Version').selectOption('2');
    await expect(my.getByLabel('Version')).toHaveValue('2');
    const page = await ddmm('emp.a01', '/schedule/updates');
    await expect(page.getByText(/changes since version 1, the last one you acknowledged/)).toBeVisible();
    await expect(page.getByRole('cell', { name: 'CANCELLED' })).toHaveCount(2);
    expect((await call('emp.a01', 'POST', `/roster/versions/${v2.version_id}/acknowledge`)).status).toBe(409);
    return 'S-03 showed both cancelled shifts since version 1; version 2 stayed in the history and could no longer be acknowledged. CHANGED is TC-31.';
  });
  await acknowledge('emp.a01');
  await ac(17, 'boss', async () => {
    const team = (await call('mgr.a', 'GET', `/roster/team?weekStart=${week}`)).body.employees;
    const pending = team.filter((e) => e.acknowledgement_status === 'PENDING').length;
    expect(new Set(team.map((e) => e.acknowledgement_status)).size).toBe(3);
    const page = await ddmm('boss', '/schedule/overview');
    await expect(page.getByRole('row').filter({ hasText: 'Team A' }).first().getByRole('cell').last()).toHaveText(String(pending));
    return `S-05 showed Acknowledged, Pending and Not Required; S-08 counted ${pending} pending, without the Employees who are Not Required.`;
  });

  // ---- F04: absence and replacement ----
  let request;
  let candidates = [];
  let assignment;
  const s06 = await open('emp.a01', '/coverage/report');
  await ac(33, 'emp.a01', async () => {
    const own = (await call('emp.a01', 'GET', '/coverage/my-assignments')).body.assignments.filter((a) => a.shift_date >= week);
    await s06.getByLabel('Assigned shift').selectOption(own[0].assignment_id);
    await s06.getByRole('button', { name: 'Submit absence' }).click();
    await expect(s06.getByLabel('Reason')).toHaveJSProperty('validity.valueMissing', true);
    expect((await call('emp.a01', 'POST', '/coverage/absence', { assignmentId: own[0].assignment_id })).status).toBe(400);
    const { requests } = (await call('mgr.a', 'GET', '/coverage/requests')).body;
    expect(requests.some((r) => r.origin_assignment_id === own[0].assignment_id)).toBe(false);
    return 'The form was not sent without a reason and the server returned 400; notes were not needed.';
  });
  await ac(18, 'emp.a01', async () => {
    const own = (await call('emp.a01', 'GET', '/coverage/my-assignments')).body.assignments.filter((a) => a.shift_date >= week);
    for (assignment of own) {
      await s06.getByLabel('Assigned shift').selectOption(assignment.assignment_id);
      await s06.getByLabel('Reason').selectOption('FAMILY');
      await s06.getByRole('button', { name: 'Submit absence' }).click();
      await expect(s06.getByText('Absence reported.')).toBeVisible();
      const { requests } = (await call('mgr.a', 'GET', '/coverage/requests')).body;
      request = requests.find((r) => r.origin_assignment_id === assignment.assignment_id);
      expect(request.status).toBe('UNRESOLVED');
      ({ candidates } = (await call('mgr.a', 'GET', `/coverage/requests/${request.request_id}/candidates`)).body);
      if (candidates.length > 1) break;
      await s06.reload();
    }
    await expect(s06.getByRole('cell', { name: 'UNRESOLVED' }).first()).toBeVisible();
    return 'S-06 saved the report; one Unresolved request was created and nobody was assigned automatically.';
  });
  await ac(34, 'emp.a01', async () => {
    await s06.getByRole('button', { name: 'Submit absence' }).click();
    await expect(s06.getByText('This absence was already reported.')).toBeVisible();
    const { requests } = (await call('mgr.a', 'GET', '/coverage/requests')).body;
    expect(requests.filter((r) => r.origin_assignment_id === assignment.assignment_id)).toHaveLength(1);
    return 'The second report reused the open request.';
  });
  await ac(42, 'boss', async () => {
    const page = await open('mgr.a', '/coverage/manage');
    await expect(page.getByLabel('Request').locator(`option[value="${request.request_id}"]`)).toContainText('UNRESOLVED');
    const boss = await ddmm('boss', '/schedule/overview');
    await expect(boss.getByRole('row').filter({ hasText: 'Team A' }).first().getByRole('cell').nth(4)).not.toHaveText('0');
    const team = (await call('mgr.a', 'GET', `/roster/team?weekStart=${week}`)).body;
    expect(team.assignments.some((a) => a.employee_id === me && a.shift_date === assignment.shift_date)).toBe(true);
    return 'The request was visible on S-07 and the absence was counted on S-08, while the original assignment was kept.';
  });
  const s07 = await as('mgr.a');
  const showRequest = async () => {
    await s07.goto('/coverage/manage');
    await s07.getByLabel('Request').selectOption(request.request_id);
    await expect(s07.getByLabel('Eligible candidate').locator('option').nth(1)).toBeAttached();
  };
  const offer = async (candidateId, text) => {
    await s07.getByLabel('Eligible candidate').selectOption(candidateId);
    await s07.getByRole('button', { name: 'Send offer' }).click();
    await expect(s07.getByText(text)).toBeVisible();
    return (await call('mgr.a', 'GET', `/coverage/requests/${request.request_id}/offers`)).body.offers[0];
  };
  const nameOf = (id) => Object.keys(idOf).find((n) => idOf[n] === id);
  const versionNow = async () => (await call('mgr.a', 'GET', `/roster/team?weekStart=${week}`)).body.version.version_number;
  const [first, second] = candidates.map((c) => c.userId);
  await ac(20, 'mgr.a', async () => {
    await showRequest();
    await expect(s07.getByLabel('Eligible candidate').locator('option')).toHaveCount(candidates.length + 1);
    expect(candidates.some((c) => [me, idOf[allUnavailable]].includes(c.userId))).toBe(false);
    const refused = await call('mgr.a', 'POST', `/coverage/requests/${request.request_id}/offers`, {
      candidateId: idOf[allUnavailable], effectiveStart: request.uncovered_start, effectiveEnd: request.uncovered_end,
    });
    expect(refused.status).toBe(422);
    return `S-07 listed ${candidates.length} candidate(s). An offer to the Unavailable Employee returned 422.`;
  });
  await ac(36, 'mgr.a', async () => {
    const sent = await offer(first, 'Offer sent.');
    expect((await call(nameOf(second), 'POST', `/coverage/offers/${sent.offer_id}/respond`, { status: 'ACCEPTED' })).status).toBe(403);
    await s07.getByRole('button', { name: 'Cancel offer' }).click();
    await expect(s07.getByText('Offer cancelled.')).toBeVisible();
    expect((await call(nameOf(first), 'POST', `/coverage/offers/${sent.offer_id}/respond`, { status: 'ACCEPTED' })).status).toBe(409);
    expect((await call('mgr.a', 'POST', `/coverage/offers/${sent.offer_id}/confirm`, { idempotencyKey: `ac36-${Date.now()}` })).status).toBe(409);
    return 'Another Employee got 403; a cancelled offer could not be accepted or confirmed (409). The expired offer is TC-90.';
  });
  await ac(21, 'mgr.a', async () => {
    await showRequest();
    await offer(first, 'Offer sent.');
    const active = await offer(second, 'An active offer already exists for this position. Cancel it first.');
    expect(active.candidate_id).toBe(first);
    expect(active.status).toBe('PENDING');
    return 'The second offer was rejected and the Pending offer stayed.';
  });
  const before = await versionNow();
  await ac(22, nameOf(first), async () => {
    const page = await open(nameOf(first), '/coverage/report');
    await page.getByRole('button', { name: 'Decline' }).first().click();
    await expect(page.getByText('Offer declined.')).toBeVisible();
    await showRequest();
    await offer(second, 'Offer sent.');
    const other = await open(nameOf(second), '/coverage/report');
    await other.getByRole('button', { name: 'Accept' }).first().click();
    await expect(other.getByText('Offer accepted.')).toBeVisible();
    expect(await versionNow()).toBe(before);
    return 'One candidate declined and one accepted on S-06; the official schedule did not change.';
  });
  await ac(35, 'mgr.a', async () => {
    await showRequest();
    const active = await offer(first, 'An active offer already exists for this position. Cancel it first.');
    expect(active.status).toBe('ACCEPTED');
    return 'A new offer was blocked while the Accepted offer waited for confirmation.';
  });
  await ac(23, 'mgr.a', async () => {
    await showRequest();
    await s07.getByRole('button', { name: 'Confirm replacement' }).click();
    await expect(s07.getByText('Replacement confirmed.')).toBeVisible();
    const done = (await call('mgr.a', 'GET', `/coverage/requests/${request.request_id}/offers`)).body.offers[0];
    expect((await call('mgr.a', 'POST', `/coverage/offers/${done.offer_id}/confirm`, { idempotencyKey: `ac23-${Date.now()}` })).status).toBe(409);
    expect(done.status).toBe('CONFIRMED');
    expect(await versionNow()).toBe(before + 1);
    const { assignments } = (await call('mgr.a', 'GET', `/roster/team?weekStart=${week}`)).body;
    const onShift = (id) => assignments.filter((a) => a.employee_id === id && a.shift_date === assignment.shift_date && a.shift_type === assignment.shift_type);
    expect(onShift(second)).toHaveLength(1);
    expect(onShift(me)).toHaveLength(0);
    expect(await statusOf(second)).toBe('PENDING');
    return `Version ${before + 1} had one replacement and a new acknowledgement; a second confirmation returned 409. The rollback is TC-91.`;
  });

  results.sort((a, b) => a.id.localeCompare(b.id));
  const passed = results.filter((r) => r.status === 'Pass').length;
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ week, date: new Date().toISOString(), results }, null, 2));
  console.log(`\n${passed} of ${results.length} criteria passed in the walkthrough. By API test: ${BY_API_TEST.map((n) => `AC-${n}`).join(', ')}.`);
  expect(results.length + BY_API_TEST.length).toBe(49);
  expect(results.filter((r) => r.status !== 'Pass').map((r) => r.id)).toEqual([]);
});
