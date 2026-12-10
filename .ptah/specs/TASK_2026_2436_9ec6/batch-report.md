# Retirement edge cases

## r2-5 — same-batch successor validation

The row loop read successor evidence from the mutable prepared worktree. A predecessor could pass before its successor retired and fail after it. The batch service now checks evidence before the first write and defers a predecessor with reason `successor-selected` whenever its successor is selected for retirement. The service spec exercises A → B → C in both selection orders and checks that only B retires.

Files: `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts`, `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts`.

## r2-7 — intervening carrier edits

The path-scoped Git commit reread task.md after the compare-and-replace. Repair, adoption, retirement and restore now pass intended text through the hygiene Git port. Electron hashes those bytes and commits from a private index initialized from the prepared base. It updates the same carrier entries in the checkout index, leaving later edits visible and unrelated staged entries intact. It checks the recorded tree against the intended tree before returning the commit, including after hooks. The real-Git regression changes the requested carrier after writing and checks both the committed blob and the remaining unstaged edit. The existing integration test covers mixed tracked and newly adopted carriers alongside unrelated staged content.

Files: `libs/backend/task-specs/src/lib/task-writer.service.ts`, `libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts`, `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts`, `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts`, `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts`, `apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts`, `apps/ptah-electron/src/di/task-hygiene-git.adapter.integration.spec.ts`.

## r4 — explicit successor on merged rows

Merged evidence claimed the folder before successor discovery. Planning now retains merged evidence and displays and holds the explicit successor when present. Apply rechecks the relationship and writes cancelled status, the archive label and superseded_by. The parameterized service regression exercises strong-merged rows with and without an explicit successor and checks the preview and written carrier.

Files: `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts`, `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts`.

## Focused verification

Commands ran from the requested worktree in PowerShell with `$env:npm_config_yes='false'` to prevent installation prompts.

**Passed twice. Final run: 42/42.**

```powershell
npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts
```

**Passed on final run: 36/36. The first two runs failed one test each (34/35 and 35/36). The second run identified the existing real-Git restore lookup hitting Jest’s 5-second limit. Only that test’s timeout was raised to 30 seconds.**

```powershell
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts apps/ptah-electron/src/di/task-hygiene-git.adapter.integration.spec.ts
```

**Passed**

```powershell
npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json
```

**Passed**

```powershell
$env:NODE_OPTIONS='--max-old-space-size=6144'
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

**Passed with two existing file-length warnings. ESLint skipped @nx/enforce-module-boundaries because no cached project graph was available.**

```powershell
npx eslint libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts libs/backend/task-specs/src/lib/task-writer.service.ts apps/ptah-electron/src/di/task-hygiene-git.adapter.ts apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts apps/ptah-electron/src/di/task-hygiene-git.adapter.integration.spec.ts
```

**Passed: 30/30.**

```powershell
npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-writer.service.spec.ts
```

