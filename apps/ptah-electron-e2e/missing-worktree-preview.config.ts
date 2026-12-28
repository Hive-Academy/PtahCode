import { defineConfig } from '@playwright/test';

// Opt in explicitly. The ordinary Electron suite ignores *.shot.ts.
export default defineConfig({
  testDir: './src/specs/missing-worktree-preview',
  testMatch: ['**/*.shot.ts'],
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 420_000,
  expect: { timeout: 30_000 },
  reporter: [['list']],
  outputDir: '../../dist/apps/ptah-electron-e2e/missing-worktree-preview-results',
  use: { actionTimeout: 15_000, trace: 'off', video: 'off', screenshot: 'off' },
});
