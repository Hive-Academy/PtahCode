// Opt-in capture config. Run with --config <this file>; E2E_ROOT selects the worktree under test.
module.exports = {
  testDir: __dirname,
  testMatch: ['**/*.visual.ts'],
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 420000,
  expect: { timeout: 30000 },
  reporter: [['list']],
  outputDir: process.env.PTAH_SHOT_OUT_DIR || '/tmp/ptah-codex-api-visual-results',
  use: { actionTimeout: 15000, trace: 'off', video: 'off', screenshot: 'off' },
};
