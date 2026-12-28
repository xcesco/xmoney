import { defineConfig, devices } from '@playwright/test';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:8080';

export default defineConfig({
  testDir: '.',
  fullyParallel: false,
  // ONE worker: the spec files share the stack's stateful volumes, and
  // two files in parallel race — app.spec's backup test restores the
  // owned DB in place (wiping a concurrent import lineage or the ETL
  // rows) and import.spec's confirm promotes the source under the
  // running file. Sequential order: app.spec.ts, then import.spec.ts.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});