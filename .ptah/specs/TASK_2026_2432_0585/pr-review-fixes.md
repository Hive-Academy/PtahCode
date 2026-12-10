# PR #1741 Review Fixes (CodeRabbit — P5b Sibling Worktrees)

## A. Canonical containment check for sibling carrier reads

### What changed
- Extracted the canonical carrier containment helper from `TaskWriterService` into the existing `task-specs` util module `libs/backend/task-specs/src/lib/canonical-path.ts:28-126`:
  - `canonicalKey` (`canonical-path.ts:28-31`) — platform-aware comparison key (case-folded on Windows via `path.resolve`).
  - `isStrictlyInside` (`canonical-path.ts:34-42`) — strict containment check using `canonicalKey`.
  - `resolveContainedCarrierPath` (`canonical-path.ts:66-126`) — resolves the checkout root, `.ptah/specs`, the task folder, and `task.md` with `fs.realpath`, verifies each step stays strictly inside its parent and directly under that checkout's canonical `.ptah/specs` root, and returns the verified canonical carrier path (`carrier` + `lockKey`) or `{ ok: false, reason: 'not_found' | 'escaped' | 'error' }`.
- Reused `canonicalKey` and `resolveContainedCarrierPath` in `libs/backend/task-specs/src/lib/task-writer.service.ts:22,1419-1456`, removing the duplicate local helpers while preserving all writer error codes, messages, and log lines.
- Updated `SiblingTaskReader.parseCarrier` in `libs/backend/task-specs/src/lib/sibling-task-reader.ts:159-206` to call `resolveContainedCarrierPath(this.fs, holder.ref.path, folderName)` before reading. Escaped destinations log a warning (without external path/content) and return `null` so external carrier fields never surface; unresolvable/missing destinations log at debug and return `null`; verified carriers are read directly via `this.fs.readFile(resolved.carrier)`. Ordinary carriers and carriers under symlinked/junction checkouts that stay contained remain readable.
- Deferred items untouched: sibling case-folding in `sibling-task-reader.ts` and the D15 caller-attribution path were not modified.

### Tests and verification
- Added 3 specs in `libs/backend/task-specs/src/lib/sibling-task-reader.spec.ts:293-421`:
  - `skips an external symlinked task.md and never surfaces its fields` (`:293-328`, real FS with graceful `EPERM`/`EACCES` skip).
  - `skips a sibling carrier when realpath redirects specs, folder, or carrier outside the checkout` (`:330-359`, mock FS covering `.ptah/specs`, task folder, and `task.md` escape).
  - `reads a contained carrier directly and under a symlinked or junction checkout alias from its canonical path` (`:361-421`, real FS verifying direct contained read and junction/symlink checkout alias read via verified canonical path).
- Jest (`npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/sibling-task-reader.spec.ts libs/backend/task-specs/src/lib/task-writer.service.spec.ts`): **2 passed, 2 total; 43 passed, 43 total** (13 in `sibling-task-reader.spec.ts`, 30 in `task-writer.service.spec.ts`).
- Typecheck (`npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json`): **0 errors**.
- ESLint (`npx eslint` on changed `task-specs` files): **0 errors** (1 pre-existing `max-lines` warning in `task-writer.service.ts`).

## B. Preserve all sibling copies when a sibling row becomes an open-root row

### What changed
- Updated `withSiblingIdentity` in `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:321-353`: when a `tasks:rows` delta returns an open-root row for a task previously tracked as a sibling row (`previous.worktree !== undefined`), `siblingCopies` is now set to `previous.worktree` followed by `previous.siblingCopies`, deduplicated by `normalizeRootKey(copy.path)` (matching Windows separator/drive-letter normalization). When `previous.siblingCopies` is absent or empty, the single-copy result `[previous.worktree]` is unchanged.

### Tests and verification
- Added 2 specs in `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts:4805-4867`:
  - `keeps a single-copy sibling worktree in siblingCopies when a delta promotes the row to the open root` (`:4805-4826`).
  - `preserves previous.worktree and deduplicated previous.siblingCopies when a multi-copy sibling row becomes an open-root row` (`:4828-4867`).
- Jest (`npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts`): **1 passed, 1 total; 205 passed, 205 total**.
- Typecheck (`npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json`): **0 errors**.
- ESLint (`npx eslint` on changed `tasks-ui` files): **0 errors** (1 pre-existing `max-lines` warning in `tasks-store.service.ts`).

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| 1 | Extract shared canonical carrier containment helpers (`canonicalKey`, `isStrictlyInside`, `resolveContainedCarrierPath`) into existing util `libs/backend/task-specs/src/lib/canonical-path.ts` rather than exporting them from `task-writer.service.ts` | (a) Extract into existing `canonical-path.ts` / (b) Export from `task-writer.service.ts` | `canonical-path.ts` already owns canonical path identity helpers in `task-specs` (`pathIdentity`, `canonicalPath`), avoids coupling `SiblingTaskReader` to the 1700-line `TaskWriterService`, and keeps public exports in `src/index.ts` unchanged | yes |
| 2 | Deduplicate `previous.worktree` + `previous.siblingCopies` in `withSiblingIdentity` using `normalizeRootKey(copy.path)` | (a) Key by `normalizeRootKey(copy.path)` / (b) Key by raw `copy.path` string | `normalizeRootKey` already exists in `tasks-store.service.ts:729` as the browser-safe root comparison key unifying `/` vs `\`, trailing separators, and Windows drive-letter case | yes |
