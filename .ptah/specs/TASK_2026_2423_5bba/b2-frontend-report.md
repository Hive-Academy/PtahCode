# Frontend implementation — `TASK_2026_2423_5bba`, batch 2 (renderer UI)

**Tasks completed**: I removed the Lane guards settings UI and the "Lane guards" overview segment from the Context Management tab. I kept the legacy `repeat-call` stop text.

## Files

- DELETED `libs/frontend/chat/src/lib/settings/ptah-ai/lane-guards-settings.component.ts`
- DELETED `libs/frontend/chat/src/lib/settings/ptah-ai/lane-guards-settings.component.spec.ts`
- DELETED `libs/frontend/chat/src/lib/settings/ptah-ai/lane-guards-settings.logic.ts`
- DELETED `libs/frontend/chat/src/lib/settings/ptah-ai/lane-guards-settings.logic.spec.ts`
- MODIFIED `libs/frontend/chat/src/lib/settings/ptah-ai/orchestration-settings.component.ts`
  - Removed the import, the `imports` entry, the `<ptah-lane-guards-settings />` element and its comment.
  - Reworded the class doc and the comment on the advanced-group defer block. Neither mentions Lane guards any more.
  - No orphan heading or section is left. The template order is now: band, TTL defer, budget defer, advanced defer.
- MODIFIED `libs/frontend/chat/src/lib/settings/ptah-ai/orchestration-settings.component.spec.ts`
  - Removed `LaneGuardsStub`, its import, and its entries in the override `remove`/`add` lists.
  - Removed the `agent:getConfig` branches from the RPC mocks.
  - Overview test: six segments became five, and the `lane-guards` segment is gone. The check that the band comes before the sections now uses the TTL placeholder.
  - Cost test: dropped the `Handoff at 20` assertion.
  - Failure test: now expects 4 Unavailable segments instead of 5.
  - The test "keeps Lane guards independent…" is renamed to "defers the session budget card behind a placeholder, after the TTL card". The guard assertions are removed and the TTL-to-budget order check stays.
  - Advanced-group test: the order check uses only the session budget.
  - Electron and non-Electron test: now checks that `session-budget-settings` is mounted instead of lane guards.
- MODIFIED `libs/frontend/chat/src/lib/settings/ptah-ai/context-overview.store.ts`
  - Removed the `laneGuardFromConfig` import, the initial `lane-guards` segment and `readGuards()`.
  - `reload()` now uses `[budget, routing, rotation]`, and `values.set([budget[0], routing, rotation, budget[1]])`.
- MODIFIED `tools/ui-class-audit/baseline-spacing.json`: removed the `lane-guards-settings.component.ts` entry. The file still parses as JSON (checked with `json.loads`).
- UNCHANGED `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-header.component.ts`: `laneGuardStopText` and its `'repeat-call'` text stay. The doc comment already says older builds carry `repeat-call`, so it needed no edit.

## Decisions

- **No store spec to update.** `context-overview.store.ts` has no spec file next to it. Its behaviour is tested through `orchestration-settings.component.spec.ts`, so I made the segment updates there.
  - Evidence: a directory listing of `settings/ptah-ai/`.
  - Reversible.
- **New anchor for the band-order check.** The check that the band comes before the sections now uses `subagent-cache-ttl-placeholder`, the first section after the band.
  - Option considered: dropping the check. I kept it to preserve the test's intent.
  - Reversible.

## Remaining references

I searched `libs/frontend`, `apps/ptah-extension-webview` and `tools/ui-class-audit` for `lane-guards|laneGuard|LaneGuard|laneRepeatCallStopAt|Lane guards`. The only matches left are the intentionally kept `laneGuardStopText` in `agent-card-header.component.ts` and its use in `agent-continue-input.component.ts`.

## Verification (worktree only)

The Nx project name is `@ptah-extension/chat`, from `libs/frontend/chat/project.json`.

- `npm run verify -- -t lint,typecheck -p @ptah-extension/chat`: 2 tasks succeeded, exit 0. Log: `.ptah/tmp/b2-lint-typecheck.log`.
- `npm run verify -- --related -p @ptah-extension/chat`: 1 task succeeded, exit 0. Log: `.ptah/tmp/b2-related.log`.
- Nx does not list which suites ran, so I also ran the edited spec directly. It ran under the verify lock:
  `node scripts/verify.mjs --exec --task b2-orch-spec -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath .../orchestration-settings.component.spec.ts`
  Result: 1 suite, 13 tests passed. Log: `.ptah/tmp/b2-orch-spec.log`.
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview`: 1 task succeeded, exit 0. Log: `.ptah/tmp/b2-templates.log`.
- No typecheck errors came from shared types.

## Changes I did not make

`git diff --stat` also shows `libs/backend/.../cli-agents/lane-budget-guard.ts` and `lane-budget-guard.spec.ts` as deleted. That is the backend agent's work, and I left it alone.

No git commands were run apart from a read-only `git diff --stat`.
