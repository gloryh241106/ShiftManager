/* global document, window, getComputedStyle */
const { test, expect } = require('@playwright/test');
const { loginAs } = require('./helpers');

const PASSWORD = process.env.E2E_PASSWORD || process.env.SEED_PASSWORD;
const SCREENS = {
  'emp.a01@shiftmanager.test': ['/', '/schedule/my', '/schedule/updates', '/coverage/report', '/availability'],
  'mgr.a@shiftmanager.test': ['/scheduling', '/schedule/team', '/coverage/manage', '/accounts', '/staffing'],
  'boss@shiftmanager.test': ['/schedule/overview'],
};

/** Runs in the page: controls without a label and visible text below 4.5:1 (3:1 for large text). */
function inspect() {
  const rgb = (value) => (value.match(/[\d.]+/g) || []).map(Number);
  const luminance = ([r, g, b]) => {
    const [x, y, z] = [r, g, b].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * x + 0.7152 * y + 0.0722 * z;
  };
  const background = (element) => {
    for (let e = element; e; e = e.parentElement) {
      const color = rgb(getComputedStyle(e).backgroundColor);
      if (color.length === 3 || color[3] === 1) return color;
    }
    return [255, 255, 255];
  };
  const problems = [];
  for (const control of document.querySelectorAll('input, select, textarea')) {
    if (!control.labels?.length && !control.getAttribute('aria-label')) problems.push(`no label: ${control.outerHTML.slice(0, 80)}`);
  }
  for (const element of document.querySelectorAll('body *')) {
    const hasText = [...element.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!hasText || !element.getClientRects().length || element.disabled || element.closest(':disabled')) continue;
    const style = getComputedStyle(element);
    const [a, b] = [luminance(rgb(style.color)), luminance(background(element))].sort((x, y) => y - x);
    const size = parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    const ratio = (a + 0.05) / (b + 0.05);
    if (ratio < (large ? 3 : 4.5)) problems.push(`contrast ${ratio.toFixed(2)}: ${element.textContent.trim().slice(0, 40)}`);
  }
  if (document.documentElement.scrollWidth > window.innerWidth) {
    problems.push(`page is ${document.documentElement.scrollWidth}px wide at ${window.innerWidth}px`);
  }
  return problems;
}

// NFR-03: PA4 TC-107. Whether status is also shown as text is read from the screens by a person.
test.describe('NFR-03 labels, contrast and the 375 px layout', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('TC-107: login', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Log in' }).click(); // also checks the error messages
    await expect(page.getByText('Enter your password.')).toBeVisible();
    expect(await page.evaluate(inspect)).toEqual([]);
  });

  for (const [email, screens] of Object.entries(SCREENS)) {
    test(`TC-107: screens of ${email}`, async ({ page }) => {
      await loginAs(page, email);
      const found = {};
      for (const url of screens) {
        await page.goto(url);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await page.waitForLoadState('networkidle');
        const problems = await page.evaluate(inspect);
        if (problems.length > 0) found[url] = problems;
      }
      expect(found).toEqual({});
    });
  }
});

// NFR-03: PA4 TC-106. Only the keyboard is used; every focused control must show an outline.
test.describe('NFR-03 keyboard', () => {
  /** Presses Tab until the focused element has the given accessible name. */
  async function tabTo(page, target) {
    for (let i = 0; i < 150; i += 1) {
      await page.keyboard.press('Tab');
      const focused = await page.evaluate(() => {
        const e = document.activeElement;
        const style = getComputedStyle(e);
        return { tag: e.tagName, visible: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 1 };
      });
      if (focused.tag === 'BODY') continue;
      expect(focused.visible, `focus is visible on ${focused.tag}`).toBe(true);
      if (await target.evaluate((e) => e === document.activeElement)) return;
    }
    throw new Error('The control cannot be reached with the Tab key.');
  }

  async function keyboardLogin(page, email) {
    await page.goto('/login');
    await tabTo(page, page.getByLabel('Email'));
    await page.keyboard.type(email);
    await tabTo(page, page.getByLabel('Password'));
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
  }
  const open = async (page, name) => {
    await tabTo(page, page.getByRole('link', { name }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name })).toBeVisible();
  };

  test('TC-106: a Manager logs in, generates and publishes a schedule and logs out', async ({ page }) => {
    await keyboardLogin(page, 'mgr.a@shiftmanager.test');
    await open(page, 'S-04 Weekly Scheduling');
    await tabTo(page, page.getByLabel('Week starting (Monday)'));
    // Day, month and year of 04/01/2027; Tab leaves the month, because a 1 could also start 10, 11 or 12.
    await page.keyboard.type('041', { delay: 100 });
    await page.keyboard.press('Tab');
    await page.keyboard.type('2027', { delay: 100 });
    await expect(page.getByText('Week of 04/01/2027')).toBeVisible();
    await tabTo(page, page.getByRole('button', { name: /Generate draft|Regenerate draft|Create revision/ }));
    await page.keyboard.press('Enter');
    await expect(page.getByText('Draft generated and saved.')).toBeVisible();
    await tabTo(page, page.getByRole('button', { name: 'Publish schedule' }));
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('button', { name: 'Publish anyway' });
    const published = page.getByText(/Published version \d+\./);
    await expect(confirm.or(published)).toBeVisible();
    if (await confirm.isVisible()) {
      await tabTo(page, confirm);
      await page.keyboard.press('Enter');
    }
    await expect(published).toBeVisible();
    await tabTo(page, page.getByRole('button', { name: 'Log out' }));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('TC-106: an Employee reaches the controls of S-02, S-03, S-06 and S-10', async ({ page }) => {
    await keyboardLogin(page, 'emp.a01@shiftmanager.test');
    await open(page, 'S-02 My Schedule');
    await tabTo(page, page.getByLabel('Week starting'));
    await open(page, 'S-03 Schedule Updates');
    const acknowledge = page.getByRole('button', { name: 'I have reviewed and acknowledge' });
    await expect(acknowledge.or(page.getByText(/Acknowledged at|no change for you/))).toBeVisible();
    if (await acknowledge.isVisible()) {
      await tabTo(page, acknowledge);
      await page.keyboard.press('Enter');
      await expect(page.getByText(/Acknowledged at/)).toBeVisible();
    }
    await open(page, 'S-06 Report Absence');
    for (const label of ['Assigned shift', 'Reason', 'Absence start (optional)', 'Notes']) await tabTo(page, page.getByLabel(label));
    await tabTo(page, page.getByRole('button', { name: 'Submit absence' }));
    await open(page, 'S-10 Availability');
    await tabTo(page, page.getByRole('button', { name: /Save availability|Submit availability/ }));
    await page.keyboard.press('Enter');
    await expect(page.getByText(/Availability saved at/)).toBeVisible();
  });
});
