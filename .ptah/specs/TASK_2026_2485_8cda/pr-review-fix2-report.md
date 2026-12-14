# PR #1831 review fixes, round 2

Chat paths below are relative to `libs/frontend/chat/src/lib/services/`. Queue and queue spec refer to `chat-store/follow-up-queue.service.ts` and `chat-store/follow-up-queue.service.spec.ts`.

| Item | Change and location | Test or evidence | Checks |
|---|---|---|---|
| 1 | `session-handoff-prompts.ts:36–44` and queue lines 271, 805–808, 962 use the v4-compatible marker plus prompt prefix. Manual requests retain ordinary UUIDs. | Queue spec lines 412 and 443 cover identical user text, marker-only IDs, Stop and UUID format. | Chat Jest, tsc, ESLint |
| 2 | Queue lines 262, 768–786 restore a queued entry. `session-auto-handoff-coordinator.service.ts:112,346,439` restores the pending claim and shares callbacks with new submissions. The existing chat view reconciliation invokes this path. | Queue spec line 425 covers repeated snapshots and Cancel with explicit and implicit owners. `session-auto-handoff-coordinator.service.spec.ts:145` verifies no second send and stopped settlement. | Chat Jest, tsc, ESLint |
| 3 | Queue lines 248, 531–545, 770–776, 1334–1343 remove surviving-tab selection. Owner loss stops polling and attempts withdrawal once for a submitted item. Undefined receipts cannot fail an acknowledged queue item. | Queue spec lines 379, 398, 443 cover explicit push/list transfer, close/reset/rebind with a surviving view and ambiguous receipts. | Chat Jest, tsc, ESLint |
| 4 | Queue lines 534–536 apply the eligibility check even when the budget snapshot is missing. | Queue spec line 545 covers missing budget, auto handoff off and stage drop. | Chat Jest, tsc, ESLint |
| 5 | `session-budget-actions.service.ts:211–213` uses the queued owner for Retry and keeps the current view for navigation checks. | `session-budget-actions.auto-handoff.spec.ts:71` verifies a different original owner and blocked then successful Retry. | Chat Jest, tsc, ESLint |
| 6 | `apps/ptah-docs/src/content/docs/sessions/cost-summary.md:33–34` documents 200,000 tokens, advisory-only null and one next-turn request at Handoff. | Compared against `libs/shared/src/lib/types/session-budget.types.ts:241–254` and the handoff stage predicate. | Manual review |
| 7 | Queue line 323 documents the logged withdrawal fallback inside the catch. | Degradation audit scanned 5,156 files with zero unsuppressed sites, including zero failures in frontend chat. | Audit, ESLint |
| 8 | `libs/frontend/canvas/src/lib/canvas-detail/canvas-detail-transcript.component.spec.ts:119` adds the read-only revision signal. Searched frontend TabManager providers and queue consumers. No other missing mock was identified on a real queue path. | Same spec line 108 exercises the full transcript fixture. | Canvas Jest, ESLint |

## Verification

- Chat Jest passed 160 tests in three changed specs. Canvas Jest passed all 10 transcript tests.
- Chat library TypeScript passed. ESLint exited successfully with 42 warnings and no errors. The docs change was checked manually.
- The backend filters queued lists by owner in `libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.ts:462–467`. On reload this identifies the owner if the snapshot omits it. An existing entry changes owner only on explicit backend evidence. Unmarked legacy prompts remain user-visible after reload to avoid dropping authored text.
- Updated existing test fixtures in the changed chat specs to use the supported loaded status and typed tab/session IDs.
- Ptah diagnostics returned zero errors in the requested files and 397 errors in unrelated sibling files. No templates changed. Verification covered state and interactions in Jest without launching a host.

### Commands

```sh
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.spec.ts libs/frontend/chat/src/lib/services/session-budget-actions.auto-handoff.spec.ts
npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-detail/canvas-detail-transcript.component.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx eslint libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.spec.ts libs/frontend/chat/src/lib/services/session-budget-actions.auto-handoff.spec.ts libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts libs/frontend/chat/src/lib/services/session-budget-actions.service.ts libs/frontend/chat/src/lib/services/session-handoff-prompts.ts libs/frontend/canvas/src/lib/canvas-detail/canvas-detail-transcript.component.spec.ts apps/ptah-docs/src/content/docs/sessions/cost-summary.md
npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts
```
