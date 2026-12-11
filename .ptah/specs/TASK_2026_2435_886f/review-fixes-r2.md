# Round-2 Review Fixes (`TASK_2026_2435_886f`)

Status: COMPLETE — Items A (Finding 5), C (Notes C1–C3), and Visual Fixes (V1, V4, V5, V6, V7) are implemented and verified; Item B (Finding 4 coalesced same-tab session-ID-only `A→B→A` bounce) is deferred to a follow-up per parent decision (option 3: keep `libs/frontend/chat-state` untouched).

## Scope
Addressing `code-logic-review-r2.md` against commit `b8790ffd29`:
- **Item A (Finding 5 — Serious)**: Forced Re-check read ownership & settled-absence-only classification.
- **Item B (Finding 4 — Moderate, partial)**: Same-tab session-ID-only `A→B→A` bounce invalidation via session-assignment transition revision.
- **Item C (Notes)**:
  - C1: Free-slot F1 test (live work while only the organization RPC is pending starts no digest until the forced request).
  - C2: Component queued focus callback captures the reader's context revision and drops itself after a same-tab session change; test with a loaded handler that schedules focus before the session changes.
  - C3: Assert the drained request's root in the two F2 tests (and in the F4 test).

## Item Traceability

| Item | Status | Change (`file:line`) | Test Name |
| --- | --- | --- | --- |
| A — Finding 5 (forced read ownership & quiet `superseded`) | FIXED | `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts:158-163` (`ReadPublishResult`), `:328,476` (`lastEffectDigestTarget`), `:724-776` (`recheck()` checks `readResult.published`, releases busy state and returns `'superseded'` on lost ownership, and classifies only `readResult.state`), `:1072-1231,1263-1280,1328-1365` (`read()`, `currentReadLink()`, `handleDigestFailure()` check `sameDigestTarget` and report `{ published: true, state }` or `{ published: false }`) | `returns superseded quietly without classifying the new target loading state when the root changes while a forced digest is pending (F5)` (`session-task-reader.spec.ts:2039-2093`) |
| B — Finding 4 (same-tab `A→B→A` session bounce) | DEFERRED (option 3) | Kept existing synchronous per-read context-identity checks (`session-task-reader.ts:348-397,1246-1318`). `libs/frontend/chat-state` untouched per parent decision; see `## Deferred` below. | Existing F4 tab-switch & coalesced tab-bounce test (`session-task-reader.spec.ts:1849-1899`) |
| C1 — Note 1 (free-slot F1 case) | FIXED | `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts:2006-2037` | `queues live work while only the Re-check organization RPC is pending and the digest slot is free (F1 free-slot)` (`session-task-reader.spec.ts:2006-2037`) |
| C2 — Note 2 (queued focus callback context revision guard) | FIXED | `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts:397` (`readonly contextRevision`), `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:2065-2189` (constructor effect tracks `reader.contextRevision()`; `onRecheck()` and `restoreRecheckFocusIfLost()` capture `startedContextRevision` and guard both post-await publication and queued `afterNextRender` focus callbacks) | `drops a queued loaded-handler heading focus callback when the reader context revision advances on the same tab (Note 2)` (`inspector-task-section.component.spec.ts:1658-1704`) |
| C3 — Note 3 (drained request root assertions in F2 tests) | FIXED | `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts:1781,1843` (plus F4 follow-up root assertion at `:1895`) | `restores settled absence and drains queued live work when Re-check fails with a pre-click foreground read still pending (F2)`; `restores settled absence and drains queued live work when Re-check is superseded by a same-target list update with a pre-click foreground read pending (F2)`; `drops a same-key digest and handles coalesced away-and-back synchronously before Angular effects flush (F4)` |

## Files Changed by This Lane
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts`
- `.ptah/specs/TASK_2026_2435_886f/review-fixes-r2.md`

### External / Pre-existing Changes Observed (Not Made by This Lane, Untouched)
- `.ptah/specs/TASK_2026_2435_886f/context.md` (modified externally)
- `.ptah/specs/TASK_2026_2435_886f/decisions.md` (modified externally)
- `.ptah/specs/TASK_2026_2435_886f/code-logic-review-r2.md` (untracked review input)
- `.ptah/specs/TASK_2026_2435_886f/visual-review.md` (untracked)

## Verification

| Check | Command | Result |
| --- | --- | --- |
| Focused chat Jest specs | `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts` | PASS — 3/3 suites, 173/173 tests passed |
| Chat lib TypeScript check | `npx tsc --noEmit -p libs/frontend/chat/tsconfig.lib.json` | PASS — 0 errors |
| ESLint on changed files | `npx eslint libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` | PASS — 0 errors, 2 pre-existing `max-lines` warnings |
| Degradation audit | `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` | PASS — `scanned 5089 file(s)`, `TOTAL 0 unsuppressed site(s)` |
| Ptah diagnostics | `ptah_get_diagnostics` on the 4 changed chat files | 0 errors in `session-task-reader.ts` and `inspector-task-section.component.ts` (3 pre-existing spec-only errors at `inspector-task-section.component.spec.ts:254,568` and `session-task-reader.spec.ts:559`) |

## Decisions & Notes
- **Host skill catalogue**: `angular-frontend-patterns`, `angular-developer`, and `ui-ux-designer` are not listed in this host's available skills catalogue; continued permitted work per repository conventions.
- **Finding 5 bounce-back safety**: Tracking `lastEffectDigestTarget` in the reader's target effect lets `recheck()` distinguish a root change whose target effect is pending (`!sameDigestTarget(lastEffectDigestTarget, currentLink)`, where clearing busy state lets the pending effect issue the single read on the new root) from a bounce back to the effect's last target (where `releaseRecheckSlotWithoutDigest` prevents getting stuck in `loading`).

## Deferred

- **Finding 4 (coalesced same-tab session-ID-only `A→B→A` bounce):** Per parent decision (option 3), `libs/frontend/chat-state` was not modified and the existing per-read synchronous context-identity checks in `session-task-reader.ts` are retained. Detecting an unread coalesced same-tab session-ID-only `A→B→A` bounce requires a session-assignment transition revision from `TabManagerService` (`libs/frontend/chat-state/src/lib/tab-manager.service.ts`), which is outside this task's write set; tracked as a follow-up.

## Visual fixes

Addressed Electron visual-review defects V1, V4, V5, V6, and V7 from `.ptah/specs/TASK_2026_2435_886f/visual-review.md` (`libs/frontend/tasks-ui/**` left untouched per scope):

| Item | Change (`file:line`) | Test Name |
| --- | --- | --- |
| V1 (Serious) — Collapsed `+N related` list and document overflow menu hidden cleanly | `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:887-895` (replaced static `flex` with `[class.flex]="relatedOpen()"` and `[class.hidden]="!relatedOpen()"` while keeping `[hidden]="!relatedOpen()"` and `id` for `aria-controls`), `:1441-1450,1767-1769` (`[class.hidden]="!menuOpen()"` + `.document-menu[hidden] { display: none; }`) | `keeps the related task toggle on the card with a present-but-hidden controlled list` (`inspector-task-section.component.spec.ts:1119-1146`); `hides the collapsed document overflow menu with display none while keeping aria-controls in the DOM (V1)` (`inspector-task-section.component.spec.ts:1727-1743`) |
| V4 (Moderate) — 2×2 narrow stats grid divider specificity | `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:1613-1625` (changed odd-cell reset selector inside `@container (max-width: 380px)` to `.task-stat + .task-stat:nth-child(odd)` so specificity strictly beats `.task-stat + .task-stat` under Angular emulated view encapsulation) | `uses a higher-specificity odd-cell reset in the 2x2 narrow stats container query (V4)` (`inspector-task-section.component.spec.ts:1745-1751`) |
| V5 (Moderate) — Reset disclosures, worktree details, menu, and live announcement on tab/session switch | `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:2079-2090` (constructor `effect()` tracking `tabId()` and `reader.contextRevision()` resets `sourceDetailOpen`, `otherWorktreesOpen`, `relatedOpen`, `documentsOpen`, `foldersOpen`, `menuOpen`, and `recheckAnnouncement`), backed by `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts:397` (`readonly contextRevision`) | `resets disclosures, worktree details, related list, menu, and live announcement across session and tab switches (V5)` (`inspector-task-section.component.spec.ts:1753-1832`) |
| V6 (Moderate) — `tabular-nums` on `+N related`, `+N more`, and review summary counts | `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:879` (`+N related` badge), `:1324-1329,1706-1711` (Documents `.tile-sub` + revise count + `font-variant-numeric: tabular-nums`), `:1437` (`+N more` badge) | `applies tabular-nums to +N related, +N more, and review summary counts (V6)` (`inspector-task-section.component.spec.ts:1834-1862`) |
| V7 (Minor) — Preserve padding and border on `peer-focus-visible` worktree detail reveals | `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:1249,1272,1296,1756-1760` (added `.task-other-worktrees`, `.task-source-detail`, `.task-other-worktrees-detail` hooks and high-specificity `:focus-visible ~` rule preserving `padding: 0.25rem 0.375rem` and `border: 1px solid var(--surface-border)`) | `preserves padding and border on peer-focus-visible worktree detail reveals (V7)` (`inspector-task-section.component.spec.ts:1864-1904`) |

### Visual-fix Verification
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts` → **PASS (3/3 suites, 173/173 tests)**
- `npx tsc --noEmit -p libs/frontend/chat/tsconfig.lib.json` → **PASS (0 errors)**
- `npx eslint` on the 4 changed chat files → **PASS (0 errors, 2 pre-existing `max-lines` warnings)**
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` → **PASS (`TOTAL 0 unsuppressed site(s)`)**
- `ptah_get_diagnostics` on changed component + spec → **0 new errors** (`inspector-task-section.component.ts`: 0 errors)

