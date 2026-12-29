# Batch B · TASK_2026_2488_404a

## Session folder

The saved working directory (falling back to workspace ID) fails policy validation. The backend throws `SESSION_FOLDER_UNAVAILABLE` with “This session's folder is not available. Open its project folder and try again.” See `libs/backend/rpc-handlers/src/lib/chat/session/session-folder.ts:68–81,97–100`. Missing session metadata has a different code. In that directory, `chat-history-read.service.ts:89–90` delegates the lookup and `chat-session.service.ts:2319–2322,2694–2704` resolves the session's own folder and returns the code and message inside the failed continue result. This matches capture lines 42, 46, 48 and 214. The renderer uses the shared enum from `libs/shared/src/lib/types/rpc/rpc-error-codes.types.ts:33,139`.

`MessageSenderService` withdraws the optimistic prompt and records a warning once per tab/session/workspace/worktree episode. Subsequent sends stop before validation or RPC, including queued follow-ups for the affected session and budget advisories. A changed owner, tab close, explicit retry or successful send clears the block. A late failure for an obsolete key cannot claim that it displayed an alert. Removed the unused workspace recheck, duplicate lookup wrappers and duplicate close subscription.

`ChatStore.sendOrQueueMessage` delegates at `services/chat.store.ts:295–300`. `services/chat-store/message-dispatch.service.ts:210` skips the generic error for `errorAlreadyShown`. `ChatInputComponent` renders the store message above the attachment tray at `chat-input.component.ts:174–190`, gates Send and Enter and retains the refused draft. The DOM test uses the real store.

### Electron screenshot recipe

1. Open a disposable worktree's existing chat and keep its tab and transcript loaded. Make its saved working folder temporarily unavailable while retaining the session record, or simulate the first `chat:continue` response with `data.success = false` and the exact code and text above.
2. Type a draft and send. Capture both themes with the draft, disabled Send and inline `[data-testid="chat-folder-unavailable-notice"][role="alert"]` visible. Enter should make no call.
3. Restore access. **Enable retry** clears the block without submitting. Send the retained draft to retry. Changing the tab's worktree also dismisses the notice.

## Usage summary investigation

The capture has 20 opaque objects plus one expanded failure at line 508 (2026-12-14 20:06:21.702 UTC). Only the expanded event identifies `PERSISTENCE_UNAVAILABLE`. The repeated intervals around 325 seconds at lines 329–349 are compatible with an already capped retry floor plus processing and polling. They do not measure individual RPC durations.

- `libs/backend/rpc-handlers/src/lib/handlers/analytics-rpc.handlers.ts:31,81–98,105–125` handles `analytics:spendSummary`. No open folder returns `WORKSPACE_NOT_OPEN`. A 24 s abort signal bounds the scan cooperatively. A non-RpcUserError escaping summarization or schema validation is logged as `RPC: analytics:spendSummary failed` with its exception and mapped to the generic persistence code. That code does not identify a client-side 40 s timeout.
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:192–197,357–364,498–510,531` handles ledger failures and time limits as unavailable or partial source data and validates the resulting aggregate. An escaping error, including an invalid aggregate, can fail the whole request. The renderer capture lacks the host exception. Boot readiness, SQLite contention and timeout cannot be distinguished or attributed to all events. Correlate the main-process error at the timestamp above to determine the underlying exception. No evidence supports a safe backend change.
- The repeated renderer noise came from logging every failed fetch. The previous helper already had a hardcoded five-minute cap. The cache now passes the 30 s floor and 300 s cap explicitly. Each scope/range entry owns the failure count for both logging and scheduling. Reads retry after 30, 60, 120, 240, 300, 300 seconds. Invalidation preserves the floor. One warning starts each episode, valid data emits one recovery info and resets the count. A closed workspace is empty and resets silently.

## Decisions

- Retained the existing composer area and explicit retry for same-path restoration. The backend validates session metadata, so inspecting the active workspace alone cannot prove recovery. This UI choice can be changed independently of the RPC.
- Used the existing per-entry retry counter instead of a second map, avoiding stale counts from evicted requests. Other vitals consumers default to a fixed retry floor. No backend or shared contract changes.
- Updated the existing composer test to assert both advisory debug events emitted by the current lifecycle and correlator. Only the assertion changed for that path. No Batch A or C service changes.
- Loaded repository skills `angular-frontend-patterns` and `ui-ux-designer` from their plugin files. The harness search missed the Angular skill. Ptah inspect's task glob returned no matches, so the folder was listed natively. Dependency graph coverage was incomplete, so caller checks used scoped Ptah searches.

## Files changed

- `libs/frontend/chat/src/lib/services/message-sender.service.ts`
- `libs/frontend/chat/src/lib/services/message-sender.service.spec.ts`
- `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts`
- `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.spec.ts`
- `libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.ts`
- `libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.spec.ts`
- `libs/frontend/chat/src/lib/services/vitals/vitals-load.ts`
- `.ptah/specs/TASK_2026_2488_404a/lane-b-report.md`

## Verification

```sh
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.spec.ts libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.spec.ts libs/frontend/chat/src/lib/services/vitals/vitals-load.spec.ts libs/frontend/chat/src/lib/services/vitals/vitals-load.invalidate.spec.ts libs/frontend/chat/src/lib/services/vitals/usage-vitals.view.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx eslint libs/frontend/chat/src/lib/services/message-sender.service.ts libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.spec.ts libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.ts libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.spec.ts libs/frontend/chat/src/lib/services/vitals/vitals-load.ts
```

- Jest passed all 247 tests in six suites. The initial run exposed the outdated debug count in the composer test. Final coverage includes the nested RPC rejection, transport rejection, zero subsequent calls, draft and DOM behavior, workspace and success resets, capped retries, episode logging and recovery.
- Library TypeScript check passed. Focused `ptah_get_diagnostics` found no diagnostics in the seven requested files after fixing nine spec type errors involving event mocks, index signatures, signal narrowing and the RPC result generic. It still reports 382 sibling errors outside this write set.
- ESLint exited 0 with two max-lines warnings (sender and composer). The module-boundaries rule skipped because no cached Nx graph was available.

## Open risks

The specific backend exception remains unresolved without main-process logs. A same-path restore needs an explicit retry. The Angular DOM fixture verifies rendering and interaction, but the coordinator still needs the Electron visual check for both themes. No build, serve, e2e, Nx, repository-wide checks or git operations ran in this lane.
