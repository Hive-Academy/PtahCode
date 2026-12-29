# Electron preview for TASK_2026_2488_404a

Authored two standalone Playwright captures. No build, Playwright, e2e, Nx or verification wrapper ran in this lane. Runtime behavior, baseline provenance and image quality remain unverified. The optional playwright-cli skill was unavailable.

## Coordinator commands

Use a graphical session and run each command separately under the verify lock. Both commands use the worktree spec. Each selected Electron directory must already contain main.mjs, preload.js and renderer/index.html built together. Confirm the main checkout's artifacts predate this task. The launcher selects a path and cannot verify the source revision.

### After

```bash
cd ~/projects/PtahCode/.claude-worktrees/fix-stale-worktree-console-errors
PTAH_PREVIEW_BEFORE=0 \
PTAH_E2E_DIST_DIR="$PWD/dist/apps/ptah-electron" \
PTAH_PREVIEW_OUT="$PWD/dist/apps/ptah-electron-e2e/missing-worktree-preview-shots/after" \
node scripts/verify.mjs --exec --task missing-worktree-preview-after -- \
  npx playwright test --config=apps/ptah-electron-e2e/missing-worktree-preview.config.ts
```

### Before

```bash
cd ~/projects/PtahCode/.claude-worktrees/fix-stale-worktree-console-errors
PTAH_PREVIEW_BEFORE=1 \
PTAH_E2E_DIST_DIR=~/projects/PtahCode/dist/apps/ptah-electron \
PTAH_PREVIEW_OUT="$PWD/dist/apps/ptah-electron-e2e/missing-worktree-preview-shots/before" \
node scripts/verify.mjs --exec --task missing-worktree-preview-before -- \
  npx playwright test --config=apps/ptah-electron-e2e/missing-worktree-preview.config.ts
```

The launcher now accepts PTAH_E2E_DIST_DIR, the directory containing main.mjs. Unset or empty keeps the existing worktree default. The standalone config omits the standard suite's fixed-path build precheck. PTAH_PREVIEW_OUT defaults to dist/apps/ptah-electron-e2e/missing-worktree-preview-shots. Use separate clean output directories to avoid stale files.

PTAH_PREVIEW_BEFORE=1 logs notice visibility and captures the same parent elements without requiring the new states. A visible notice in this run warrants checking the baseline build. Each theme runs inside attempt(), so a failed capture is logged and the next theme still runs. The test reports any failed frames at the end.

## Expected JPEGs per output directory

| Region | Dark | Light |
| --- | --- | --- |
| Git section | missing-worktree-dark.jpg | missing-worktree-light.jpg |
| Git window context | missing-worktree-full-dark.jpg | missing-worktree-full-light.jpg |
| Composer | folder-unavailable-send-dark.jpg | folder-unavailable-send-light.jpg |
| Composer window context | folder-unavailable-send-full-dark.jpg | folder-unavailable-send-full-light.jpg |

## Decisions

- Git uses real-rpc-fixtures and the focused chat tile's workspace fallback. The fixture registers a disposable repository at launch. The spec waits for Review changes, compacts the inspector, renames the scratch root, reopens the inspector, dispatches focus and sends a status invalidation without Git data to trigger a real read. It restores the directory in finally. No Git failure or pause is stubbed. The after check requires one visible status with the exact missing-worktree text.
- Chat uses the UI fixture and the completed turn pattern from task-382 to bind a session without a live provider. The fixture validates the session and returns the failed SESSION_FOLDER_UNAVAILABLE result for chat:continue. Both builds must actually issue that call. The after check requires the exact message inside the alert, disabled Send and the original draft.
- The fourth filename family adds the requested full-window composer views using the same -full- convention as Git. Both runs use ptah-glass and ptah-glass-light. All preview settings are opt-in.

## Checks

Both commands exited 0 with no output. The spec project includes src/specs/**/*.ts and src/support/**/*.ts. Its explicit config list excludes the standalone preview config, which was included in ESLint and focused Ptah diagnostics. Diagnostics reported zero errors and warnings.

```bash
npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json
npx eslint apps/ptah-electron-e2e/missing-worktree-preview.config.ts apps/ptah-electron-e2e/src/specs/missing-worktree-preview/missing-worktree-preview.shot.ts apps/ptah-electron-e2e/src/support/electron-launcher.ts
```
