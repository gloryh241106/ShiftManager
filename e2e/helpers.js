/* global localStorage */
const path = require('path');
const { expect } = require('@playwright/test');

// Test accounts from FX-BASE (PA4 Section 2.5). The password is never committed (NFR-02):
// it comes from E2E_PASSWORD or SEED_PASSWORD in backend/.env.
require('dotenv').config({ path: path.join(__dirname, '..', 'backend', '.env') });
const PASSWORD = process.env.E2E_PASSWORD || process.env.SEED_PASSWORD;

async function login(page, email, password = PASSWORD) {
  if (!password) throw new Error('Set SEED_PASSWORD in backend/.env (or E2E_PASSWORD) to run the E2E tests.');
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
}

async function loginAs(page, email) {
  await login(page, email);
  await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
}

/** The Supabase session that the app keeps in the browser, or null after logout. */
async function storedSession(page) {
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k));
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  });
}

module.exports = { login, loginAs, storedSession };
