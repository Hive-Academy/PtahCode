import { defineConfig } from '@playwright/test';

/**
 * Opt-in mobile layout overflow guard against the paired remote client.
 * Never part of the default e2e target; run only via
 * `apps/ptah-electron-e2e/scripts/run-mobile-guard.sh`.
 */
export default defineConfig({
  testDir: './src/mobile-guard',
  testMatch: ['**/*.guard.ts'],
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 30_000 },
  globalSetup: './src/support/build-precheck.ts',
  reporter: [['list']],
  outputDir: '../../dist/apps/ptah-electron-e2e/mobile-guard-results',
  use: { actionTimeout: 15_000, trace: 'off', video: 'off', screenshot: 'off' },
});
