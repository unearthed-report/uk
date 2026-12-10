import { defineConfig, devices } from '@playwright/test';

/**
 * Smoke tests against a built site. Build first, with the same BASE_PATH:
 *   DATA_DIR=tests/fixtures/valid BUILD_DATE=2026-12-01 BASE_PATH=/unearthed SUBMIT_API=https://submit.test \
 *     REPO_URL=https://github.com/example/unearthed npm run build
 *   BASE_PATH=/unearthed npm run test:e2e
 */
const base = (process.env.BASE_PATH || '/').replace(/\/?$/, '/');
const port = Number(process.env.PORT || 4321);

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${port}${base}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: `npx tsx scripts/serve.ts --port ${port}`,
    url: `http://localhost:${port}${base}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
