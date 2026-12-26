# B4a implementation report

Corrected by fix round 1. Where this file and `b4a-fix-report.md` differ, the fix report is correct.

Implemented eligible Antigravity chat steering through the existing running outer turn, with FIFO queue reservations, synchronous dispatch acceptance, promoted prompt settlement, additive usage, split-root projection, cross-tab reconciliation and retained/native history handling.

## Changed files

- `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts`
- `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts`
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts`
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`
- `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts`
- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts`
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-follow-up-queue.ts`
- `libs/backend/provider-session-contracts/src/lib/cli-segment-projector.ts`
- `libs/backend/provider-session-contracts/src/lib/flat-stream-projector.spec.ts`
- `libs/backend/provider-session-contracts/src/lib/flat-stream-projector.ts`
- `libs/backend/provider-session-contracts/src/lib/provider-session-events.ts`
- `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-live-history.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts`
- `libs/frontend/chat-streaming/src/lib/history-message-builder.service.ts`
- `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.component.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.component.ts`
- `libs/frontend/chat/src/lib/services/chat-message-handler.service.ts`
- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts`
- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts`
- `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.service.spec.ts`
- `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.service.ts`
- `libs/frontend/chat/src/lib/services/stream-presentation-store.service.spec.ts`
- `libs/frontend/chat/src/lib/services/stream-presentation-store.service.ts`
- `libs/shared/src/lib/types/execution/stream.ts`
- `libs/worker-protocol/src/lib/chat-profile.ts`
- `libs/worker-protocol/src/lib/chat-profile.spec.ts`

The only additional production file outside the plan and amendment 7 is `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts`: an optional synchronous acceptance callback on `ProviderSession.steer` lets the queue settle ownership after raw prompt dispatch and before receipt continuations. Existing two-argument implementations remain compatible. `provider-session-pool.ts` is unchanged. Native reload replaces local rows and identities; there is no side store or text matching. Minor Prettier normalization is included in touched source sections.

## Binding amendments and evidence

1. **FIFO ownership and cancellable waits:** adapter tests “B4a releases a withdrawn serial owner without waiting for file preparation” and “B4a releases serial and input waiters on %s before file work resolves” cover withdrawal, Stop, close, turn end and abandoned input rejection; existing permission-change/refusal and later-follow-up tests pass. Correction (M4): the pending-approval refusal at the runtime had no test in this batch; `B4a refuses a steer while an approval is pending and accepts it afterwards` now covers it.
2. **Synchronous dispatch decision:** lower-runtime test “B4a rolls back a synchronous dispatch throw, commits once, preserves shells and handles legacy abort” and adapter test “B4a preserves synchronous acceptance when Stop precedes the receipt continuation” prove rollback versus irrevocable acceptance; asynchronous rejection tests preserve the boundary and fail only the active sequence.
3. **Corrected race stages:** queue cancellation tests cover serial, input and permission waits; runtime tests cover promotion/reordered replies, explicit Stop, legacy abort, shared cancellation timeout, generation exit and connection close during active waiting and grace, and unresolved older-reply expiry. See the stage table below. Correction (M4): Stop in the grace and an abort that must stop the process were not proven; the first abort tests expected the wrong result. See findings M1 and B1 in the fix report.
4. **B5 admission:** version-gate cases, silent-opener/typed-slash refusal, existing mode/compact tests, and reordered-reply mode-count assertions preserve startup-only mode work and readiness after submitted-opener activity. Eligibility requires known stable agy >=1.6.4 in chat.
5. **Tabs, roots and replay:** projector tests cover deterministic event/client IDs, numeric-child namespace separation, surviving tool identity and completion without later output; frontend tests cover empty/image-only payload, two tabs, exclusions, local attachment preference, both receipt orders, retained groups without an opener and incomplete-group rejection; pool tests cover complete groups, atomic budget eviction and native replacement. Correction (S1): the eviction test had no assistant output, so it did not prove eviction across roots. The fix report names the tests that do.
6. **One usage ledger and one displayed total:** reordered-reply tests assert 12,001 + 25,866 = 37,867; interruption/failure tests assert terminal-only aggregation; absent-final tests do not bill untagged progress. Both renderer specs assert only the last eligible split root receives totals, including memoized effective stats. Correction (S2): the two renderer tests used invented tree IDs, and the guard never matched real data. They now use the real projector, accumulator and tree builder.
7. **Extended integration scope:** focused adapter, pool, replayer, stream-presentation and transcript specs are included. The brief resolves native reload ownership: pool behavior is retained and native rows replace the local journal without retaining local identities.

## Corrected race-table stages

| Stage | Evidence |
| --- | --- |
| Serial predecessor | FIFO withdrawal test; parameterized Stop/close/turn-end release test with the first input unresolved |
| Input / realpath | Same release test rejects abandoned work later; withdrawn owner releases the next steer |
| Each permission change | Existing adapter permission-toggle/refusal tests; cancellation assertions now settle before the blocked permission resolves |
| Final guard / dispatch | Silent and typed-slash pre-send refusals; synchronous raw throw restores prior sequence; subsequent accepted steer succeeds |
| Receipt continuation | Synchronous acceptance survives Stop/rejectAll before receipt; asynchronous raw rejection keeps the accepted boundary |
| Active reply / promotion | Both reply orders, old rejection versus active rejection, promotion wakes a never-replying opener; explicit Stop and legacy abort |
| Cancellation operation | Concurrent interrupts share one cancel; hanging replies are bounded; failed/stalled cancel-write and stale-notice/inactivity-reset tests pass in b4a-cancel-monitor |
| Older-reply grace | Five-second unresolved expiry; exit and connection close end grace immediately; late results cannot emit another terminal |

This is targeted transition coverage, not a claim to exhaust every possible timing permutation.

## Verification commands and exit codes

All checks ran sequentially under `node scripts/verify.mjs --exec --task <name> --`. Logs are in `.ptah/tmp/<name>.log`. No workspace-wide suite, build, serve, dev, e2e, nx, package or git mutation was run.

Every Jest command uses:
`npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`.

| Task name | Project and explicit specs (relative to project) | Exit / result |
| --- | --- | --- |
| b4a-final-races-complete | libs/backend/acp-runtime: src/lib/acp-provider-session-runtime.spec.ts; src/lib/acp-session-runtime.spec.ts | 0; 175 passed |
| b4a-queue-races | libs/backend/agent-sdk: src/lib/provider-session/provider-session-chat-adapter.spec.ts | 0; 195 passed |
| b4a-final-contracts | libs/backend/provider-session-contracts: src/lib/flat-stream-projector.spec.ts | 0; 29 passed |
| b4a-history-budget | libs/backend/rpc-handlers: src/lib/chat/provider-session-host/provider-session-pool.spec.ts | 0; 97 passed |
| b4a-final-renderer | libs/frontend/chat: src/lib/services/stream-presentation-store.service.spec.ts; src/lib/services/chat-store/follow-up-queue.service.spec.ts; src/lib/services/chat-store/session-history-replayer.service.spec.ts; src/lib/components/organisms/transcript/chat-transcript.component.spec.ts | 0; 237 passed |
| b4a-incomplete-replay-green | libs/frontend/chat: src/lib/services/chat-store/session-history-replayer.service.spec.ts | 0; 72 passed (includes the additional incomplete-group regression) |
| b4a-wire | libs/worker-protocol: src/lib/chat-profile.spec.ts | 0; 29 passed |
| b4a-cancel-monitor | libs/backend/acp-runtime: src/lib/acp-session-runtime.spec.ts | 0; 86 passed (includes three additional cancel/monitor cases) |

Type commands are `npx tsc --noEmit --project libs/<project>/tsconfig.<lib|spec>.json`, individually locked:

| Project | Task prefix | lib exit | spec exit |
| --- | --- | --- | --- |
| backend/acp-runtime | b4a-reviewed-types-backend-acp-runtime | 0 | 0 |
| backend/agent-sdk | b4a-types-backend-agent-sdk | 0 | 0 |
| backend/provider-session-contracts | b4a-final-types-backend-provider-session-contracts | 0 | 0 |
| backend/rpc-handlers | b4a-final-types-backend-rpc-handlers | 0 | 0 |
| frontend/chat | b4a-reviewed-types-frontend-chat | 0 | 2 |
| frontend/chat-streaming | b4a-types-frontend-chat-streaming | 0 | 2 |
| shared | b4a-types-shared | 0 | 0 |
| worker-protocol | b4a-final-types-worker-protocol | 0 | 0 |

`b4a-lint-final`: `npx eslint` followed by every changed TypeScript file listed above, exit 0 (warnings remain). Module-boundary enforcement was skipped by the rule because no cached project graph exists. `b4a-format-source`, `b4a-format-tests` and `b4a-format-final` exited 0; the latter two format selected new test ranges and the last touched runtime/replayer sources.

Failing-first evidence: `b4a-runtime-red`, `b4a-runtime-race-red`, `b4a-queue-red`, `b4a-projector-red`, `b4a-history-red`, `b4a-renderer-red`, `b4a-replay-red-2`, `b4a-no-output-red`, and `b4a-incomplete-replay-red` all exited 1 before their production fixes. Additional coverage added later passed directly; it is not represented as failing-first. Intermediate failed checks and corrections are retained in the logs, including test-fixture typing corrections and an initial undefined test helper.

## Open problems and verification limits

- The frontend/chat and frontend/chat-streaming **spec** type checks remain red with numerous unrelated fixture/API errors. Examples: transcript's non-exported SessionAgent import and incomplete old agent-node fixture; replayer's old direct event casts; obsolete streaming-service mocks. New fixture type errors discovered in this batch were corrected. No pristine baseline was checked, so the entire error list is not certified pre-existing. Library type checks pass.
- Electron rendered verification was unavailable: browser status reported no connected browser and no running application URL was supplied. No prohibited serve/dev command was started. Focused Angular tests prove data/projection behavior, not visual quality.
- Ptah dependency impact queries remained in graph-building state. ESLint also lacked its cached module-boundary graph, so graph-based boundary verification is not claimed.
- Native reload intentionally may merge adjacent steers and omit images, per the brief; local complete history retains text, attachment names and order.
- Final additions passed: `b4a-cancel-monitor` (86 tests), `b4a-last-runtime-types` (`npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json`, exit 0), and `b4a-last-runtime-lint` (`npx eslint libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts`, exit 0). `b4a-format-last-tests` exited 0. No check is pending.

Both requested CLI skills (angular-frontend-patterns and ui-ux-designer) were available and read. No other agents, private databases, commits or publication operations were used.

