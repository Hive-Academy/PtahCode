# Batch B1 — Handoff lineage

B1 implements the renderer's persisted handoff lineage and the D28/D32 lifecycle rules. All six focused Jest suites, both library type checks, and ESLint passed. The chat-state spec type check exited 2 on 29 diagnostics at unchanged lines, so the all-green verification requirement remains open.

## Changed files

| File | Change |
| --- | --- |
| `libs/frontend/chat-types/src/lib/chat-types.ts` | Define `TabHandoffLink`, the eight-link cap, and optional `TabState.handoffFrom`. |
| `libs/frontend/chat-state/src/lib/tab-handoff-lineage.ts` | Build newest-first lineage, determine whether a session write retains it, and validate it on restore. |
| `libs/frontend/chat-state/src/lib/tab-handoff-lineage.spec.ts` | Cover construction, the cap, session writes, and restore validation. |
| `libs/frontend/chat-state/src/lib/tab-manager.service.ts` | Record lineage at adoption. Clear it on failed start and fresh reset, and use the single-line D32 check in attach and detach. |
| `libs/frontend/chat-state/src/lib/tab-persistence.ts` | Validate lineage in `sanitizeRestoredTab` for both storage readers. The existing save projection carries the field. |
| `libs/frontend/chat-state/src/lib/tab-manager.handoff-adoption.spec.ts` | Cover adoption, failure and retry, restart, reset, and the stale-successor regression. |
| `libs/frontend/chat-state/src/lib/tab-restore-sanitize.spec.ts` | Exercise valid, malformed, empty, and over-cap records through both restore entry points. |
| `libs/frontend/chat-state/src/lib/tab-manager.persistence.spec.ts` | Round-trip a bound successor through storage. |

## Acceptance evidence

| Acceptance item | Test name |
| --- | --- |
| AC-2.7 — Pending adoption with null source SDK id and A → B → C yielding [B, A] | `records the pending source and carries both predecessors through A → B → C` |
| AC-2.7 — Resolved local source, distinct payload alias, and null for an empty or redundant alias | `finds a resumed source by its session id`, `records the source with a null SDK id and no redundant alias`, and `prepends the resolved source with a distinct alias and its SDK id` |
| AC-2.7 — Cap of eight on write | `caps a successor at eight links by dropping the oldest predecessor` |
| D28 — Failed successor loses lineage, late bind cannot restore it, and a bound retry from the original source has its own lineage | `clears failed lineage through a late unrelated bind and records a bound retry from the source` |
| D28 — Reset clears lineage | `clears a bound successor’s lineage when resetting the tab to fresh` |
| D32 — First and same-ID writes preserve the lineage, lost-file detach clears it, and unrelated bind leaves it absent | `keeps first-bind and same-id lineage, then clears it on lost-session detach and unrelated rebind` |
| D32 — Pending detach keeps lineage and overwriting a different bound ID clears it | `preserves a pending successor’s lineage when detaching with no bound session` and `clears lineage when attaching a different id over a bound successor` |
| D32 — Session-write helper cases, including the empty current ID, missing tab, and no lineage creation | `keeps the original lineage on $name`, `clears the lineage when a bound id is replaced with %s`, and `leaves lineage absent for a missing tab or a tab without lineage` |
| AC-2.3 / AC-2.7 — Confirmed and pending records survive restore, malformed and empty records drop, over-cap records truncate, and repeated IDs reach the resolver | `keeps valid handoff lineage on confirmed and pending successors`, `drops $name handoff lineage`, `keeps the newest eight links of a longer stored lineage`, `drops invalid or empty stored lineage ($raw)`, and `preserves repeated predecessor ids for the resolver to handle` |
| AC-2.2 — Bound round trip and pending restart | `round-trips a bound successor’s handoff lineage through storage` and `persists the new tab and the focus change` |

The D32 stale-successor case asserts the state consumed by resolver step (e). Once the old lineage is cleared, the unrelated session fails that step's confirmed-successor predicate.

## Verification

Each command ran serially under the repository lock using `node scripts/verify.mjs --exec --task B1-<check> -- <command>`. The log files capture full command output.

| Command | Log | Exit | Result |
| --- | --- | ---: | --- |
| `npx jest --config libs/frontend/chat-state/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-state/src/lib/tab-handoff-lineage.spec.ts libs/frontend/chat-state/src/lib/tab-manager.handoff-adoption.spec.ts libs/frontend/chat-state/src/lib/tab-restore-sanitize.spec.ts libs/frontend/chat-state/src/lib/tab-manager.persistence.spec.ts libs/frontend/chat-state/src/lib/tab-manager.agent-adoption.spec.ts libs/frontend/chat-state/src/lib/tab-manager.intent-mutators.spec.ts` | `.ptah/tmp/B1-jest.log` | 0 | 6 suites, 241 tests passed. |
| `npx tsc --noEmit --project libs/frontend/chat-types/tsconfig.lib.json` | `.ptah/tmp/B1-tsc-chat-types.log` | 0 | Passed. |
| `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.lib.json` | `.ptah/tmp/B1-tsc-chat-state-lib.log` | 0 | Passed. |
| `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.spec.json` | `.ptah/tmp/B1-tsc-chat-state-spec.log` | 2 | 29 diagnostics on unchanged lines. |
| `npx eslint libs/frontend/chat-types/src/lib/chat-types.ts libs/frontend/chat-state/src/lib/tab-handoff-lineage.ts libs/frontend/chat-state/src/lib/tab-handoff-lineage.spec.ts libs/frontend/chat-state/src/lib/tab-manager.service.ts libs/frontend/chat-state/src/lib/tab-persistence.ts libs/frontend/chat-state/src/lib/tab-manager.handoff-adoption.spec.ts libs/frontend/chat-state/src/lib/tab-restore-sanitize.spec.ts libs/frontend/chat-state/src/lib/tab-manager.persistence.spec.ts` | `.ptah/tmp/B1-eslint.log` | 0 | Zero errors and one existing max-lines warning in `tab-manager.service.ts`. |

## Deviations and remaining verification

- The spec type check did not reach zero errors. The diagnostics cover existing test fixtures, branded `SessionId` mismatches, index-signature accesses, and BigInt under the spec configuration's target. The flagged lines in the two edited specs were compared with the B1 diff and are unchanged. The other flagged files are outside B1's edits. The baseline compiler command was not rerun with B1 removed.
- Loaded the local `angular-developer` skill. The lane's focused check list takes precedence over the skill's Angular build step.
