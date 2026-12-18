# TASK_2026_2531_ca19 · Implementation batches

Complete and land 1 → 2 → 3 sequentially. Start each batch only after the previous one lands with passing focused checks. Batch 3 uses batch 2’s migration, repository and queue API. No batch 3 checks may overlap batch 2 ownership.

Paths are relative to the worktree root. Each list is the full write set, including new files. Run the listed commands from the root, one at a time. Each batch is done when its criteria hold and all its focused checks pass. Report failures with the affected files. Leave rendered Electron verification to the coordinator.

## 1. Contracts, GitHub and review UI

### Nx project `@ptah-extension/review-contracts`

- `libs/backend/review-contracts/src/lib/review-run.schema.ts`
- `libs/backend/review-contracts/src/lib/review-config.schema.ts`
- `libs/backend/review-contracts/src/lib/github-review.port.ts`
- `libs/backend/review-contracts/src/lib/review-contracts.spec.ts`

### Nx project `@ptah-extension/review-github`

- `libs/backend/review-github/src/lib/github-review.adapter.ts`
- `libs/backend/review-github/src/lib/github-review.adapter.spec.ts`

### Nx project `@ptah-extension/review-runs-ui`

- `libs/frontend/review-runs-ui/src/lib/components/review-trigger-label.ts`
- `libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.ts`
- `libs/frontend/review-runs-ui/src/lib/components/detail/review-run-header.component.ts`
- `libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.ts`
- `libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.html`
- `libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.spec.ts`
- `libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.spec.ts`
- `libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.spec.ts`

### Focused checks

```bash
npx jest --config libs/backend/review-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/review-contracts/src/lib/review-contracts.spec.ts

npx jest --config libs/backend/review-github/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/review-github/src/lib/github-review.adapter.spec.ts

npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.spec.ts \
  libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.spec.ts \
  libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.spec.ts
```

### Done criteria

- Legacy settings parse. The missing flag renders unchecked. Help explains the command and names Metadata read, classic `repo` and organization `read:org`.
- The optional capability resolves the token login, pages issue comments and distinguishes definitive permission denials from unresolved errors. Tests separate a real login’s permission 404, bot 403 and rate limits. Own-comment filtering still works. The reaction accepts 200 and 201.
- The public contract accepts mention. The list, accessible row and header show Poll, Manual and Mention correctly.

## 2. Settings, migration and queue

### Nx project `@ptah-extension/persistence-sqlite`

- `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/0102_review_mentions.ts`
- `libs/backend/persistence-sqlite/src/lib/migrations/0102_review_mentions.spec.ts`

### Nx project `@ptah-extension/review-core`

- `libs/backend/review-core/src/lib/review-queue.service.ts`
- `libs/backend/review-core/src/lib/persistence/review-settings.store.ts`
- `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.ts`
- `libs/backend/review-core/src/lib/persistence/review-query.repository.ts`
- `libs/backend/review-core/src/lib/review-queue.service.spec.ts`
- `libs/backend/review-core/src/lib/persistence/review-settings.store.spec.ts`
- `libs/backend/review-core/src/lib/persistence/sqlite-review.repository.spec.ts`
- `libs/backend/review-core/src/lib/persistence/review-query.repository.spec.ts`
- `libs/backend/review-core/src/lib/stages/lens-stage.runner.spec.ts`
- `libs/backend/review-core/src/lib/testing/dry-run-fixture.spec.ts`

### Focused checks

```bash
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/persistence-sqlite/src/lib/migrations/0102_review_mentions.spec.ts

npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/review-core/src/lib/review-queue.service.spec.ts \
  libs/backend/review-core/src/lib/persistence/review-settings.store.spec.ts \
  libs/backend/review-core/src/lib/persistence/sqlite-review.repository.spec.ts \
  libs/backend/review-core/src/lib/persistence/review-query.repository.spec.ts \
  libs/backend/review-core/src/lib/stages/lens-stage.runner.spec.ts \
  libs/backend/review-core/src/lib/testing/dry-run-fixture.spec.ts
```

### Done criteria

- Migration 101 upgrades existing databases without changing old triggers. Update every listed fixture. Verify new activation floors and cursor resets for global enable, add and re-enable. Preserve receipts and unrelated settings.
- Publish typed state reads and the queue decision method for batch 3. Use an immediate write lock. Test rollback, stale snapshots, busy attempts, simultaneous decisions, completed same-head retries, dry-run and single status notification.
- Receipt-only denials can commit without moving an unresolved cursor. Completed windows commit receipts, any new attempt and progress together. Queue claims, list and detail distinguish linked mentions from historical manual attempts.

## 3. Scan commands and wire Electron

### Nx project `@ptah-extension/review-core`

- `libs/backend/review-core/src/di/registration.ts`
- `libs/backend/review-core/src/lib/review-mention-scanner.service.ts`
- `libs/backend/review-core/src/lib/review-orchestrator.service.ts`
- `libs/backend/review-core/src/lib/stages/discovery-stage.runner.ts`
- `libs/backend/review-core/src/lib/review-mention-scanner.service.spec.ts`
- `libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts`
- `libs/backend/review-core/src/lib/stages/discovery-stage.runner.spec.ts`

### Nx project `ptah-electron`

- `apps/ptah-electron/src/services/review/review-sync-schedule.service.ts`
- `apps/ptah-electron/src/services/review/review-sync-schedule.service.spec.ts`
- `apps/ptah-electron/src/activation/review-worker.activation.spec.ts`

### Focused checks

```bash
npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/backend/review-core/src/lib/review-mention-scanner.service.spec.ts \
  libs/backend/review-core/src/lib/review-orchestrator.service.spec.ts \
  libs/backend/review-core/src/lib/stages/discovery-stage.runner.spec.ts

npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  apps/ptah-electron/src/services/review/review-sync-schedule.service.spec.ts \
  apps/ptah-electron/src/activation/review-worker.activation.spec.ts
```

### Done criteria

- Only due opted-in Electron ticks scan after successful discovery. Verify one-argument calls, ascending PR order, cancellation, eligibility recheck and isolation from thread sync and other repositories.
- Run the scanner matrix in [implementation-plan.md](implementation-plan.md). Verify that none, read, unknown permissions and a real login’s permission 404 are consumed. A later authorized request can run. A bot 403 stops scans for that repository this tick with one sanitized status. Transient failures retain progress for retry.
- Check edited comments, pagination, overlap, busy coalescing and one gated post-commit reaction. Keep command text out of prompts, storage and logs. Confirm the worker resolves through existing Electron registrations.
