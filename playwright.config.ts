import fs from 'node:fs';
import { defineConfig } from '@playwright/test';

/**
 * Playwright E2E configuration.
 *
 * Uses port 3000 (the unified Vite + Express dev server) and automatically picks
 * up a pre-installed Chromium / chrome-headless-shell binary when present.
 */
const DEFAULT_HEADLESS_SHELL = '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (fs.existsSync(DEFAULT_HEADLESS_SHELL) ? DEFAULT_HEADLESS_SHELL : undefined);

const port = Number(process.env.PMS_PORT || process.env.PORT || 3000);
const baseURL = process.env.PLAYWRIGHT_BASE_URL || process.env.PMS_BASE_URL || `http://localhost:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  expect: {
    timeout: 12_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: executablePath ? { executablePath } : undefined,
  },
  webServer: {
    command: 'npm run dev',
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 90_000,
  },
});