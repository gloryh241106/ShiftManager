// Playwright E2E tests (PA4 Section 2.4: UC-01 and UC-05, two scenarios each, Chromium).
// They run against the local API and web dev servers and the Supabase project in backend/.env.
// Set E2E_BASE_URL to run them against a deployed build instead (PA4 Section 2.6).
const { defineConfig, devices } = require('@playwright/test');

const deployedUrl = process.env.E2E_BASE_URL;

module.exports = defineConfig({
  testDir: './e2e',
  timeout: 90 * 1000,
  expect: { timeout: 30 * 1000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: deployedUrl || 'http://localhost:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1366, height: 900 },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 900 } } }],
  webServer: deployedUrl ? undefined : [
    { command: 'npm run dev:api', url: 'http://localhost:3000/api/health', reuseExistingServer: true, timeout: 60 * 1000 },
    { command: 'npm run dev:web', url: 'http://localhost:5173', reuseExistingServer: true, timeout: 60 * 1000 },
  ],
});
