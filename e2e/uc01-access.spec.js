const path = require('path');
const { test, expect } = require('@playwright/test');
const { login, loginAs, storedSession } = require('./helpers');

const frontendEnv = require('dotenv').config({ path: path.join(__dirname, '..', 'frontend', '.env') }).parsed || {};
const menu = (page) => page.getByRole('navigation', { name: 'Main navigation' });
const WELCOME = { name: 'Welcome' };

// UC-01 and role-based access in the browser: PA4 TC-03 to TC-06, TC-09, TC-19 to TC-21, TC-24 and TC-27.
test.describe('UC-01 access', () => {
  test('TC-03: an unknown email gets the same message as a wrong password', async ({ page }) => {
    await login(page, 'nobody@shiftmanager.test', 'not-the-password');
    await expect(page.getByRole('alert')).toHaveText('Invalid email or password.');
    expect(await storedSession(page)).toBeNull();
  });

  test('TC-04 and TC-05: empty fields and a malformed email are blocked before any request', async ({ page }) => {
    let requests = 0;
    page.on('request', (r) => { if (r.url().includes('/auth/v1/')) requests += 1; });
    for (const [email, password, message] of [
      ['', 'some-password', 'Enter your email address.'],
      ['mgr.a@shiftmanager.test', '', 'Enter your password.'],
      ['mgr.a', 'some-password', 'Enter a valid email address.'],
      ['mgr.a@', 'some-password', 'Enter a valid email address.'],
    ]) {
      await page.goto('/login');
      await page.getByLabel('Email').fill(email);
      await page.getByLabel('Password').fill(password);
      await page.getByRole('button', { name: 'Log in' }).click();
      await expect(page.getByText(message)).toBeVisible();
    }
    expect(requests).toBe(0);
  });

  for (const [email, own] of [
    ['emp.a01@shiftmanager.test', ['S-02', 'S-03', 'S-06', 'S-10']],
    ['mgr.a@shiftmanager.test', ['S-04', 'S-05', 'S-07', 'S-09', 'S-11']],
    ['boss@shiftmanager.test', ['S-05', 'S-08']],
  ]) {
    test(`TC-06: ${email} sees only the functions of the role`, async ({ page }) => {
      await loginAs(page, email);
      const links = await menu(page).getByRole('link').allTextContents();
      expect(links.map((l) => l.match(/S-\d\d/)?.[0]).filter(Boolean).sort()).toEqual(own);
    });
  }

  test('TC-09: logout clears the local credentials and protected pages need a new login', async ({ page }) => {
    await loginAs(page, 'emp.a01@shiftmanager.test');
    expect(await storedSession(page)).not.toBeNull();
    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect(await storedSession(page)).toBeNull();
    await page.goto('/schedule/my');
    await expect(page).toHaveURL(/\/login$/);
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'S-02 My Schedule' })).toHaveCount(0);
  });

  test('TC-19: there is no self-registration page or API', async ({ page, request }) => {
    await page.goto('/login');
    await expect(page.getByRole('link', { name: /sign up|register|create account/i })).toHaveCount(0);
    for (const url of ['/register', '/signup']) {
      await page.goto(url);
      await expect(page).toHaveURL(/\/login$/);
      expect((await request.post(`/api${url}`, { data: {} })).status()).toBe(401);
    }
    // The authentication service must refuse sign-ups too (Supabase: Allow new users to sign up = off).
    const settings = await request.get(`${frontendEnv.VITE_SUPABASE_URL}/auth/v1/settings`, {
      headers: { apikey: frontendEnv.VITE_SUPABASE_ANON_KEY },
    });
    expect((await settings.json()).disable_signup).toBe(true);
  });

  test('TC-20: an account without a role cannot log in and gets no session', async ({ page }) => {
    await login(page, 'norole@shiftmanager.test');
    await expect(page.getByRole('alert')).toHaveText('This account is disabled or has no role. Contact your Manager.');
    expect(await storedSession(page)).toBeNull();
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('TC-21: login says that it is unavailable when the authentication service does not respond', async ({ page }) => {
    await page.route('**/auth/v1/token**', (route) => route.abort('timedout'));
    await login(page, 'mgr.a@shiftmanager.test', 'not-used');
    await expect(page.getByRole('alert')).toHaveText('Login is temporarily unavailable. Please try again later.');
  });

  test('TC-24: an Employee who opens Weekly Scheduling sees a no-permission message and stays logged in', async ({ page }) => {
    await loginAs(page, 'emp.a01@shiftmanager.test');
    await page.goto('/scheduling');
    await expect(page.getByText('You do not have permission for this operation.')).toBeVisible();
    await expect(page.getByRole('table')).toHaveCount(0);
    await page.goto('/');
    await expect(page.getByRole('heading', WELCOME)).toBeVisible();
  });

  test('TC-27: the Boss sees a read-only overview without edit controls', async ({ page }) => {
    await loginAs(page, 'boss@shiftmanager.test');
    for (const name of ['S-08 Staffing Overview', 'S-05 Team Schedule']) {
      await menu(page).getByRole('link', { name }).click();
      await expect(page.getByRole('heading', { name })).toBeVisible();
      await expect(page.getByRole('table').first()).toBeVisible();
      const main = page.getByRole('main');
      await expect(main.getByRole('button')).toHaveCount(0);
      await expect(main.getByRole('textbox')).toHaveCount(0);
      for (const label of await main.getByRole('combobox').all()) await expect(label).toHaveAttribute('id', 'roster-week');
    }
  });
});
