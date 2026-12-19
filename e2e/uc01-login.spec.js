const { test, expect } = require('@playwright/test');
const { login, loginAs } = require('./helpers');

// UC-01 Log In (FR-01, FR-02, FR-03). PA4 TC-01 and TC-02.
test.describe('UC-01 Log in', () => {
  test('main flow: a Manager logs in, sees only the Manager menu and logs out', async ({ page }) => {
    await loginAs(page, 'mgr.a@shiftmanager.test');
    await expect(page.getByText('mgr.a@shiftmanager.test · manager')).toBeVisible();
    const menu = page.getByRole('navigation', { name: 'Main navigation' });
    await expect(menu.getByRole('link', { name: 'S-04 Weekly Scheduling' })).toBeVisible();
    await expect(menu.getByText('S-02 My Schedule')).toHaveCount(0); // Employee-only screen

    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/); // A3: the session is gone
  });

  test('error flow E2: a wrong password is rejected without saying which field is wrong', async ({ page }) => {
    await login(page, 'mgr.a@shiftmanager.test', 'not-the-password');
    await expect(page.getByRole('alert')).toHaveText('Invalid email or password.');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Welcome' })).toHaveCount(0);
  });
});
