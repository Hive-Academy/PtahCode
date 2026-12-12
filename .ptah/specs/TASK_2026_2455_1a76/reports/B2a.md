# B2a renderer wiring

## Files changed

- `libs/frontend/chat-state/src/lib/command-center-origin-stamp.ts` and `libs/frontend/chat-state/src/index.ts` define and export the injection contract and its no-op default.
- `libs/frontend/chat-state/src/lib/tab-manager.service.ts` stamps marked session attachments and accepted terminal transitions while leaving terminal pulses available to the attention service.
- `libs/frontend/chat-state/src/lib/command-center-records.ts` reads root SDK IDs across validated workspace manifests, including legacy root-keyed records.
- `libs/frontend/chat/src/lib/services/chat-store/command-center-origin-stamp.provider.ts` and `libs/frontend/chat/src/lib/services/index.ts` supply the RPC adapter and provider.
- `apps/ptah-extension-webview/src/app/app.config.ts` binds the chat-state token to the shared adapter instance.
- `libs/frontend/command-center/src/lib/model/session-coordinator.ts` backfills before listing, handles filtered and legacy pagination, and queues non-focusing Rail tiles.

## Tests added

- `libs/frontend/chat-state/src/lib/command-center-origin-stamp.spec.ts` covers the unbound token.
- `libs/frontend/chat-state/src/lib/tab-manager.command-center.spec.ts` covers marked and ordinary attaches, accepted and replayed terminal transitions, and pulse preservation.
- `libs/frontend/chat-state/src/lib/command-center-records.spec.ts` covers current and legacy keys, malformed manifests and workspace isolation.
- `libs/frontend/chat/src/lib/services/chat-store/command-center-origin-stamp.provider.spec.ts` covers shared adapter identity, successful and refused writes, retryable failures and one coalesced follow-up.
- `libs/frontend/command-center/src/lib/model/session-coordinator.spec.ts` covers backfill sources and bounds, workspace and request invalidation, filtered ordering, legacy restart, duplicate rows, later-page failures and tile requests on creation, restoration and reuse.

## Checks run

| Exact command | Result | Log |
|---|---|---|
| `npx jest --config libs/frontend/chat-state/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-state/src/lib/command-center-origin-stamp.spec.ts libs/frontend/chat-state/src/lib/command-center-records.spec.ts libs/frontend/chat-state/src/lib/tab-manager.command-center.spec.ts` | PASS · 3 suites, 21 tests | `.ptah/tmp/b2a-jest-chat-state.log` |
| `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.lib.json` | PASS · 0 diagnostics | `.ptah/tmp/b2a-tsc-chat-state.log` |
| `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/chat-store/command-center-origin-stamp.provider.spec.ts` | PASS · 1 suite, 4 tests | `.ptah/tmp/b2a-jest-chat.log` |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | PASS · 0 diagnostics | `.ptah/tmp/b2a-tsc-chat.log` |
| `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/model/session-coordinator.spec.ts` | PASS · 1 suite, 40 tests | `.ptah/tmp/b2a-jest-command-center.log` |
| `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` | PASS · 0 diagnostics | `.ptah/tmp/b2a-tsc-command-center.log` |
| `npx eslint apps/ptah-extension-webview/src/app/app.config.ts libs/frontend/chat-state/src/index.ts libs/frontend/chat-state/src/lib/command-center-origin-stamp.ts libs/frontend/chat-state/src/lib/command-center-origin-stamp.spec.ts libs/frontend/chat-state/src/lib/command-center-records.ts libs/frontend/chat-state/src/lib/command-center-records.spec.ts libs/frontend/chat-state/src/lib/tab-manager.service.ts libs/frontend/chat-state/src/lib/tab-manager.command-center.spec.ts libs/frontend/chat/src/lib/services/index.ts libs/frontend/chat/src/lib/services/chat-store/command-center-origin-stamp.provider.ts libs/frontend/chat/src/lib/services/chat-store/command-center-origin-stamp.provider.spec.ts libs/frontend/command-center/src/lib/model/session-coordinator.ts libs/frontend/command-center/src/lib/model/session-coordinator.spec.ts` | PASS · 0 errors, 1 existing max-lines warning | `.ptah/tmp/b2a-eslint.log` |

`ptah_get_diagnostics` with the 13 changed TypeScript files returned a 45-second timeout twice and left all 13 unchecked. The focused library compiler results are shown above. Log `.ptah/tmp/b2a-ptah-diagnostics.log`.

## Decisions

- Made the chat-state port fire-and-forget and exposed the awaitable method on the chat adapter. The application token aliases the same root instance the coordinator injects, so both paths use the same in-flight and settled state. This binding is reversible in app configuration.
- Used the B1 `INVALID_PARAMS` code together with the exact root-refusal message. Matching the code alone would also memoize unrelated validation failures. The predicate can be replaced if the RPC gains a dedicated reason.
- Bounded backfill at four concurrent RPCs with a five-second timeout per attempt through `ClaudeRpcService`. This covers every distinct validated reference while putting a limit on concurrent work. Both limits can be tuned locally.
- Counted raw backend rows for pagination and kept the first occurrence of each ID. A later filtered page that loses organization support uses the existing error state, since only the first page may select legacy mode.
- On page entry, retry tile adoption for marked drafts and tabs with loaded messages or a live session. A marked session that still needs to load history requests the tile after its restore succeeds. The canvas handles already adopted tabs idempotently.

## Deviations from plan

- The Angular skill calls for a build after edits. The lane uses the requested focused Jest, TypeScript and ESLint commands under the repository's CLI verification rules.
- Concurrent worktree changes include B1 backend, shared contract and fixture work, and B2b Rail card and session organization chips changes. The second untracked task folder was present at entry. B2a owns only the files and specs listed above and this report.

## Open issues

- The renderer library checks passed. The coordinating session owns the webview composition check and the rendered Electron Rail check. This lane had no browser attached to a renderer running the worktree changes.
