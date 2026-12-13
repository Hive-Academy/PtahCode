# B5 — Session rail Card, facts, Rename, and Clear finished

## Changed files

All eight code files are under `libs/frontend/canvas/src/lib/canvas-rail/`.

| File | Change |
|---|---|
| `canvas-rail-card.component.ts` | Tree row wrapper, producer inputs, roving controls, boundary names, Rename integration, and Clear finished menu item and output |
| `canvas-rail-card.component.spec.ts` | Treeitem host, roving and menu assertions, remount and composition coverage, and existing Card regressions |
| `canvas-rail-facts.source.ts` | Cached workspace index, organization fallback, known-child lookup, and orphan labels |
| `canvas-rail-facts.source.spec.ts` | Index invalidation and scope, origin and lineage, organization, child merge, and label precedence |
| `canvas-rail-rename-sessions.ts` | Tab-keyed Rename entries, composition, submit tokens, and retention |
| `canvas-rail-rename-sessions.spec.ts` | Tab isolation, single submission, stale tokens, retries, and retention |
| `canvas-rail-clear-finished.ts` | Finished predicate, candidate set and recheck, reason names, live-region copy, and confirm options |
| `canvas-rail-clear-finished.spec.ts` | Finished eligibility, candidate identity and order, recheck outcomes, and exact copy |

## B5 acceptance

Test names below refer to the focused suites. Parameterized names retain their format placeholders.

| Acceptance item | Test |
|---|---|
| AC-7.2 group and parent boundary names, title, disabled state, and focusability | Card — `names the disabled move boundaries in %s scope` |
| D17 attention actions, permission actions, +N more, and kebab follow the roving row | Card — `follows the roving row for %s actions and +N more`, `puts the collapsed treeitem first and the kebab second in Tab order only on the roving row` |
| AC-4.12 56 px pointer cell, tabindex −1, and both producers receive relation and name | Card — `gives the collapsed button a paint-only hover and keeps its 56px height`, `puts the collapsed treeitem first and the kebab second in Tab order only on the roving row`, `forwards tree relation, name and tint to both compact session producers`, `resolves the treeitem name to the collapsed compact rail producer` |
| AC-10.6 workflow height metadata | Card — `shows the workflow badge on an expanded tagged card only` |
| One indexing pass per tab/session change, background revision invalidation, partition isolation, and repeated map lookups | Facts — `indexes once per tab or session-list change and invalidates on background revision`, `reads origin and activity facts from board tabs and drops malformed handoff links` |
| AC-2.1(d) organization fallback, rows indexed once, and late cache record | Facts — `indexes loaded organization rows once and reacts to a late organization record` |
| Merge known workspace tabs and session-list children by SDK ID | Facts — `merges session-list and workspace children by SDK id, keeping running duplicates` |
| AC-5.2 confirmed successor, cross-workspace parent, bound tab, session-list name, fallback, and label-only cross-partition use | Facts — `labels the newest confirmed successor before any cross-partition lookup`, `falls back through any-workspace parent, bound tab, session-list name and agent session`, `merges session-list and workspace children by SDK id, keeping running duplicates` |
| Rename drafts, IME composition, and in-flight state keyed by tab ID, one RPC per token, stale tokens, and retain | Rename — `keeps draft, composition and pending submission keyed by tab id`, `ignores old tokens and late completions after closing and reopening`, `keeps a failed draft and makes a retry use a fresh token`, `retain drops removed tabs and their composition or pending completion`. Card — `cycles Tab inside Rename and ignores composition Enter` |
| Rename reopens from an entry after remount | Card — `reopens a remounted Rename with the stored draft and caret at the end` |
| Treeitem to kebab Tab order and row focus in both widths | Card — `puts the collapsed treeitem first and the kebab second in Tab order only on the roving row`, `focuses the enclosing treeitem in both rail widths` |
| AC-13.1 menu item at count ≥ 1, absent at zero, directly above Close session, keyboard path, and output tab ID | Card — `shows Clear finished in the %s menu (collapsed %s) and emits the tab id`, `omits Clear finished with zero candidates` |
| AC-13.2 missing facts and accepted loaded done, stopped, and handed-off fixtures | Clear — `excludes missing facts`, `accepts a loaded %s child with messages` |
| AC-13.2 sleeping and awaiting-background with messages and empty tasks, plus all other excluded statuses and rail states | Clear — `excludes %s even with messages, no queue and empty background tasks`, `excludes the %s rail state` |
| AC-13.2 needs-you count 1, queued input, and pending background work | Clear — `excludes needs-you, queued input and background work independently` |
| Candidate tab and SDK identities in display order, excluding the root and off-board children | Clear — `returns child identities in display order and excludes the root and off-board children` |
| Recheck returns eligible, gone, moved including former parent, session changed, and no longer finished | Clear — `returns eligible for the same finished child`, `returns gone first when the tab is missing from the board index`, `returns moved for a reparented child or when the parent is no longer a parent row`, `returns session changed before testing current finish eligibility`, `returns no longer finished after a status or needs-you change` |
| D33 orphan parent X with finished child Y yields Y, orphan leaf yields empty | Clear — `includes finished children of orphan roots and yields none for orphan leaves` |
| Close seam dispatch, shared results and reasons, `extraBlocker`, sole `closeIfSafe` caller, and seam tests | **HELD** under §2.12a and D39 |
| Candidate blocker and blocked recheck result | **HELD** under §2.12a and D39 |
| Skip reason copy including default hyphen replacement | Clear — `maps %s to %s` |
| AC-13.5 frozen denominator, zero, singular, all closed, partial with skipped reasons, and 3 closed + 2 not-open with no suffix | Clear — `uses the empty, singular and all-closed forms`, `uses the frozen denominator with no suffix for not-open results`, `lists only skipped reasons in result order with the frozen denominator` |
| Design §11 confirm title, message, labels, and destructive style | Clear — `supplies the confirm copy and destructive button options for %d candidates` |

## Parity

| Row | Test or batch evidence |
|---|---|
| 20 | Card — `emits the tab id from Open beside, Move up and Move down (payload forwarding, card side)`, `leaves move shortcuts and Enter to the treeitem controller`. Rail shortcut integration is B6. |
| 21 | Card — `names the disabled move boundaries in %s scope`. Rail sibling bounds integration is B6. |
| 28 | Card — `shows the workflow badge on an expanded tagged card only`, `keeps an untagged expanded card badge free`. |
| 29 | Card — `shows Rename but no Delete or Organize on hosts without organization`, `lists the session actions in order, with Stop only while this session runs`, plus the new Clear finished placement case. |
| 30 | B4 keyboard spec — `wraps menu focus with Up and Down and jumps with Home and End` from the accepted batch. B5 also exercises End and ArrowUp in the Clear finished Card menu test. |
| 31 | Card — `opens Rename after the menu closes, saves on Enter, and restores trigger focus`, `cancels Rename on Escape without saving`, and the pending and failed Rename tests. |
| 32 | Card — `shows the disabled reason "%s" and does not emit Open beside` for both split reasons. Rail propagation is B6. |
| 33 | Card — `offers every permission option inline and grows while the menu and denial form are open`. Rail request ownership is B6. |
| 63 | Card — `does not focus on selection or an inner button click, but focuses on a plain host click`, `does not select the session from a trigger, menu or backdrop click`. Child-row hold and Board press integration are B6/B7a. |
| 64 | Card — `resolves the wrapper self-provider from the child and routes a lane to detail.open (A2)`, `routes a CLI turn-chip key through the Rail action to detail.open`, `forwards +N to lanes while leaving lane choice alone and sizes by density`. Child row split integration is B7a. |
| 65 | Card — `forwards repeated stale actions and rerenders the live notice`. Folded-child coverage belongs with Rail tree integration. |
| 66 | Card — `offers every permission option inline and grows while the menu and denial form are open`, `gives request %s generation %d fresh controls and no old denial reason`, `reports the larger attention height once and clears it when collapsed`, `promotes the enabled decision, then Show in canvas when the decision is disabled`. |
| 67 | B6 Rail cases for in-flight attention, fold and teardown, duplicate SDK ownership, and focus recovery. |
| 68 | Card — `keeps draft Rename and Organize focusable with the save reason`, `cycles Tab inside Rename and ignores composition Enter`, `sends one rename for two Enters before it resolves`, `keeps a reopened Rename focused when the previous request fails`, `reopens a remounted Rename with the stored draft and caret at the end`, and the related Organize and failed Stop regressions. Rename service tests cover one submit per token, stale results, and retention. Rail reparent and regroup integration is B6. |
| 69 | Card — `Close session by pointer returns focus to where it was before the menu opened (the composer)`, `puts the collapsed treeitem first and the kebab second in Tab order only on the roving row`, `keeps the state producer mounted while collapsed and updates the dot`. Folded-child dot integration is B6. |

## Held scope

1. `closeFinishedChild(...)` and its seam tests, including shared service outcomes, `extraBlocker`, and the dispatch-path assertions.
2. The trailing `blockerOf` argument of `railFinishedChildren` and `railClearCheck`, the `{ blocked: reason }` recheck result, and their tests.

## Scope and decisions

- Electron is the priority host and its renderer is `apps/ptah-extension-webview`. Visual review was outside this lane. The deferred Rail, Board and Orchestra keyboard suites and renderer template verification belong to the batches and orchestrator named in the plan.
- B5 stayed in the specified worktree and code write set. The prescribed checks ran sequentially. No commits, pushes, tree-changing git commands, Nx targets, verify wrappers, build, serve, dev, e2e, package or workspace-wide commands ran. Dependencies, backend, RPC, `libs/shared` and chat-state received no edits.
- All three skills were available. The ui-ux-designer skill was used for token reference. Direct source and template checks were limited to the lane’s prescribed commands.
- An unsuccessful Rename creates a fresh token while leaving its draft open. This preserves the existing retry interaction while keeping one submission per token. Fresh Rename selects the current title. Remounted Rename places the caret at the end of the stored draft.
- Known-child indexing resolves a same-workspace parent tab ID to its SDK identity when the launch origin carries only the tab ID. Successor hints use the longest matching lineage and preserve index order for a tie.
- The local message input type is temporary until PR #1775. The B4 view types are reused as specified.

## Verification

The commands ran sequentially from this worktree. The log paths are relative to the worktree root.

| Exact command | Exit | Log | Result |
| --- | ---: | --- | --- |
| `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-facts.source.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-rename-sessions.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-clear-finished.spec.ts` | 0 | `.ptah/tmp/B5-jest.log` | 4 suites and 112 tests passed |
| `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json` | 0 | `.ptah/tmp/B5-tsc-lib.log` | No diagnostics |
| `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json` | 2 | `.ptah/tmp/B5-tsc-spec.log` | All 15 diagnostics match B4 |
| `npx eslint libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-facts.source.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-facts.source.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-rename-sessions.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-rename-sessions.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-clear-finished.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-clear-finished.spec.ts` | 0 | `.ptah/tmp/B5-eslint.log` | 0 errors, 19 warnings |

Full comparison with B4:

- `diff -u .ptah/tmp/B4-tsc-lib.log .ptah/tmp/B5-tsc-lib.log` exited 0 with empty output. Both logs are empty.
- `diff -u .ptah/tmp/B4-tsc-spec.log .ptah/tmp/B5-tsc-spec.log` exited 0 with empty output. The full logs contain 15 diagnostics each, with zero added, removed, or changed.
- Earlier focused runs recorded Jest exit 1 before the CompactSession test double declared the new inputs, and spec TypeScript exit 2 with one additional diagnostic before the Clear finished test double declared its Boolean return type. Both fixes are in the write set. The logs above contain the final runs.
