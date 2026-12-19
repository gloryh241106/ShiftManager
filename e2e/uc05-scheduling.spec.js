const { test, expect } = require('@playwright/test');
const { loginAs } = require('./helpers');

// UC-05 Generate and Publish Weekly Schedule (FR-04 to FR-08) on S-04 as mgr.a (Team A).
// A fixed future week is used; each run adds a revision there, which UC-05 A3 allows.
const WEEK = '2027-01-04';

async function openWeek(page) {
  await loginAs(page, 'mgr.a@shiftmanager.test');
  await page.getByRole('link', { name: 'S-04 Weekly Scheduling' }).click();
  await expect(page.getByRole('heading', { name: 'S-04 Weekly Scheduling' })).toBeVisible();
  await page.getByLabel('Week starting (Monday)').fill(WEEK);
  await expect(page.getByText('Week of 04/01/2027')).toBeVisible();
}

async function generateDraft(page) {
  await page.getByRole('button', { name: /Generate draft|Regenerate draft|Create revision/ }).click();
  await expect(page.getByText(/Draft revision \d+ \(not published\)/)).toBeVisible();
  await expect(page.getByRole('table', { name: 'Draft assignments (editable)' })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test.describe('UC-05 Generate and publish a weekly schedule', () => {
  test('changing the week ignores a slower response for the previous week', async ({ page }) => {
    await page.route('**/api/scheduling/weeks/*', async (route) => {
      if (!route.request().url().endsWith(WEEK)) await new Promise((resolve) => setTimeout(resolve, 6000));
      await route.continue();
    });
    await loginAs(page, 'mgr.a@shiftmanager.test');
    const slowResponse = page.waitForResponse(
      (r) => r.url().includes('/api/scheduling/weeks/') && !r.url().endsWith(WEEK),
    );
    await page.getByRole('link', { name: 'S-04 Weekly Scheduling' }).click();
    await page.getByLabel('Week starting (Monday)').fill(WEEK);
    await expect(page.getByText('Week of 04/01/2027')).toBeVisible();

    await (await slowResponse).finished();
    await page.waitForTimeout(300); // let React render the late response, if it is used at all
    await expect(page.getByText('Week of 04/01/2027')).toBeVisible();
  });

  test('main flow: generate a draft and publish it as the new official version', async ({ page }) => {
    await openWeek(page);
    await generateDraft(page);
    await expect(page.getByText(/Coverage: \d+ of \d+ positions/)).toBeVisible();
    await expect(page.getByText(/Fairness history: \d of 4 preceding weeks used/)).toBeVisible();

    await page.getByRole('button', { name: 'Publish schedule' }).click();
    const confirm = page.getByRole('alertdialog');
    if (await confirm.isVisible().catch(() => false)) {
      await confirm.getByRole('button', { name: 'Publish anyway' }).click();
    }
    await expect(page.getByText(/Published version \d+\./)).toBeVisible();
    await expect(page.getByRole('table', { name: 'Official assignments (read only)' })).toBeVisible();
  });

  test('error flow A2/AC-12: declining the shortage warning keeps the draft unpublished', async ({ page }) => {
    await openWeek(page);
    const official = (await page.getByText(/Official version \d+/).textContent()) || '';
    await generateDraft(page);

    // Leave one position unfilled, which creates a shortage.
    const firstSelect = page.getByRole('combobox').first();
    await firstSelect.selectOption('');
    await expect(page.getByText(/[1-9]\d* uncovered \(/)).toBeVisible();

    await page.getByRole('button', { name: 'Publish schedule' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText(/Publish with \d+ uncovered position\(s\)\?/);
    await confirm.getByRole('button', { name: 'Go back' }).click();

    await expect(confirm).toHaveCount(0);
    await expect(page.getByText(/Draft revision \d+ \(not published\)/)).toBeVisible();
    await expect(page.getByText(/Published version/)).toHaveCount(0);
    // The official version did not change (AC-12).
    await page.reload();
    await page.getByLabel('Week starting (Monday)').fill(WEEK);
    await expect(page.getByText(official.match(/Official version \d+/)[0])).toBeVisible();
  });
});
