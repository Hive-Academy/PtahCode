# PR #1831 review fixes

All four review items addressed. Paths below are relative to `libs/frontend/chat/src/lib/services/`. All four items passed the focused Jest, library TypeScript and ESLint checks described below.

## 1. Cancel during confirmation

`chat-store/follow-up-queue.service.ts:277,499,530,675,767` keeps one pending Cancel promise during submission and confirmation. A queued receipt, push or reconciliation triggers withdrawal. Delivery resolves false. Withdrawal, failure and Stop resolve true.

`chat-store/follow-up-queue.service.spec.ts:326,345` covers delayed queue evidence by push and receipt, repeated Cancel, and delivery winning during confirmation.

## 2. Receipt failures and Retry

`chat-store/follow-up-queue.service.ts:514-548` counts only a successful empty lookup without a committed receipt as a miss. Pending responses reset the miss count. Transport errors, unsuccessful RPCs and missing data leave confirmation active with the existing 30-second maximum poll delay. Successful checks separately drive the pending-admission probe.

`session-budget-actions.service.ts:204` and `chat-store/follow-up-queue.service.ts:291` check the failed claim's original client message ID before Retry clears it and requests a manual wrap-up. A queued item must be withdrawn first. An uncertain check or failed withdrawal preserves the claim. The view and claim are rechecked after the await.

`chat-store/follow-up-queue.service.spec.ts:345,363` covers prolonged uncertainty, definite misses and withdrawal using the original ID. `session-budget-actions.auto-handoff.spec.ts:71` checks that an inconclusive Retry cannot enqueue a replacement.

## 3. Ownership and teardown

`chat-store/follow-up-queue.service.ts:238,316,524,669,764,1290-1313` tracks tab and background workspace changes, matches pushes by session and client message ID, follows the owner from matching pushes and snapshots, and ignores stale receipt replies. A withdrawal that lost ownership can retry on the adopter. With no adopter, close, reset and rebind use stopped semantics to suppress re-firing. Submitted items get one best-effort withdrawal unless one is already running. A revoked binding can prevent backend removal, but polling ends.

`session-auto-handoff-coordinator.service.ts:352-366` uses the adopted owner for blockers and delivery reconciliation. Extra file `session-auto-handoff.service.ts:72` updates the signal-backed queued reference so stale-budget checks see the new tab without incrementing attempts.

`chat-store/follow-up-queue.service.spec.ts:378,399` covers adoption by push, reconciliation, rebind and close, plus failed withdrawal without an adopter across two minutes. `session-auto-handoff-coordinator.service.spec.ts:553` checks the claim, attempt count, blocker and delivery owner.

## 4. Reload and Stop

`chat-store/follow-up-queue.service.ts:770,924` excludes untracked monitor snapshots from composer reconciliation and Stop restoration. Extra file `session-handoff-prompts.ts:33-36` shares the fixed prefix between generation and classification. This preserves the existing wire format. A user message starting with that exact prefix is also excluded. The chat view already delegates reconciliation to the queue.

`chat-store/follow-up-queue.service.spec.ts:412` checks that only the ordinary message appears in the queue and returns to the composer after Stop.

## Verification

- Jest passed all 156 tests in the three changed specs with `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath <changed specs>`.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` exited 0.
- `npx eslint <eight changed TypeScript files>` exited 0 with 41 warnings and no errors. The warnings cover 40 existing non-null assertions and the queue service length.
- Separate Ptah diagnostics reported 401 errors including sibling files. The six diagnostics in the requested files point to unchanged test fixtures using idle status or unbranded IDs in the queue spec at lines 430, 451, 1229 and 1398 and the coordinator spec at line 575. None point to new code.
- No backend, template or visual changes. Both repository skills were available. Angular frontend patterns applied. No CI or visual checks ran. The pre-existing decisions.md edit was left untouched.
