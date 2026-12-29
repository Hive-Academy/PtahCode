import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';

/**
 * Opt-in reconnect measurement of the paired remote browser client
 * (TASK_2026_2647). Never part of the default e2e target; run only via
 * `apps/ptah-electron-e2e/scripts/run-remote-continuity.sh`.
 *
 * One worker, cases in file order. A failed case restarts the worker, and the
 * next case sets up a new Electron host.
 */
export default defineConfig({
  testDir: './src/remote-continuity',
  testMatch: ['**/*.measure.ts'],
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 600_000,
  expect: { timeout: 30_000 },
  globalSetup: './src/support/build-precheck.ts',
  reporter: [['list']],
  outputDir: resolve(
    __dirname,
    '../../.ptah/tmp/TASK_2026_2647_a572/playwright-results',
  ),
  use: { actionTimeout: 15_000, trace: 'off', video: 'off', screenshot: 'off' },
});
