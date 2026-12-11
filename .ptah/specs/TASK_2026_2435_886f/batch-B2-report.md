# Batch B2 Implementation Report — Inspector Task Card Redesign (`TASK_2026_2435_886f`)

## Summary
Implemented Batch B2 (frontend presentation, reader, and cache) in `C:\projects\PtahCode\.claude-worktrees\inspector-task-card`: redesigned the session inspector Task section as a Kanban-inspired card reusing `TaskCardBadgesComponent` and `labelChipClass` from `@ptah-extension/tasks-ui/presentation`, removed deprecated `TaskSectionData.stage` (U2), and implemented the frontend reader/cache fixes for Bugs A (session-scoped `Re-check` with attempt-token ownership), B (carrierless folder `"Task folder found · task.md missing"` with previewable/openable Documents drawer), and C (honest searched-worktree count, neutral incomplete search, R2-3 absence precedence, and single `Open board` header action).

## Skills Availability
- `angular-frontend-patterns`: Not listed in the host built-in skill catalogue; loaded directly from workspace `.claude/skills/angular-frontend-patterns/SKILL.md`.
- `angular-developer`: Not listed in the host built-in skill catalogue; loaded directly from workspace `.claude/skills/angular-developer/SKILL.md`.
- `ui-ux-designer`: Not listed in the host built-in skill catalogue; loaded directly from workspace `.claude/skills/ui-ux-designer/SKILL.md`.

## Files Changed (B2 Write Set)
1. `libs/frontend/tasks-ui/src/presentation.ts` — Exported `TaskCardBadgesComponent` and `labelChipClass`; updated barrel JSDoc comment to document store-free leaf presentational primitives.
2. `libs/frontend/chat/src/lib/services/session-inspector/session-inspector.types.ts` — Removed deprecated `TaskSectionData.stage` and its unused `TaskStage` import (U2). (`libs/frontend/chat/src/lib/services/session-inspector/index.ts` required no edit because it only re-exports `TaskSectionData`.)
3. `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts` — Added `OrganizationRefreshResult` and `refreshOrganization(sessionId)` with `(listEpoch, pushEpoch, refreshSeq)` superseding, null-summary applied override, and last-usable-data preservation on failure.
4. `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts` — Added 9 unit tests covering `refreshOrganization` and R2-1 three-way semantics.
5. `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts` — Added `TaskNullDigestOutcome`, `TaskRecheckOutcome`, `TaskSectionLead.searchedWorktrees?`, `recheck()` / `rechecking` / `recheckError`, attempt-token ownership guarding digest/listing/cleanup, `sameDisplayLink` vs `sameDigestTarget` separation, null-digest folder inspection (`inspectNullDigestFolder`), carrierless/folder-present `openDocument()` allowance (`isStateOpenable`), and removed `stage`.
6. `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts` — Updated 3 existing tests for `stage` removal and null-digest inspection; added 15 unit tests including all R2-1 deferred-promise race tests, Bug B carrierless preview/open with real opener, all `TaskNullDigestOutcome` mappings, and display-only metadata separation.
7. `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts` — Redesigned template & styles as the Kanban-inspired card (`bg-surface-2`), untinted outline status pills, reused `<ptah-task-card-badges>`, `labelChipClass()`, wrapped Slot 5 worktree path + non-hover `"also in N worktrees"` detail, Slot 6 relations + present-but-hidden related list, Slot 7 meter (no `stage`), Slot 8 2×2 metrics well, Slot 9 error strip, Slot 10 Documents/Folders disclosures, single `Open board` header button via `AppStateManager.setCurrentView('tasks')`, single R2-3 `taskAbsence()` precedence function, and `Re-check` with `aria-disabled`, polite live announcements, and heading focus return.
8. `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` — Updated layout/copy assertions for the Kanban redesign; added 18 unit tests covering all 6 untinted status pills, reused badges/labels/parent/relations, single `Open board`, duplicate worktrees, carrierless/folder-present cards, all 4 R2-3 precedence combinations, and `Re-check` announcements + focus management.

### Observed Unrelated / Parallel-Lane Changes (Untouched)
`git status` also shows Batch B1 edits under `libs/backend/**` (10 files) and `.ptah/specs/TASK_2026_2435_886f/batch-B1-report.md` from the parallel backend lane. None of those files were modified or reverted.

---

## §8 Batch B2 Criteria Traceability

| §8 B2 Requirement / Criterion | Implementation (`file:line`) |
| --- | --- |
| Barrel exports only `TaskCardBadgesComponent` + `labelChipClass` with updated comment; no bare `@ptah-extension/tasks-ui` import in chat | `libs/frontend/tasks-ui/src/presentation.ts:1-29`; ESLint `@nx/enforce-module-boundaries` passes with 0 errors |
| `SessionOrganizationCache.refreshOrganization(sessionId)` sends `refreshTaskLinks: true`, supersedes stale `session:list` row with `(listEpoch, pushEpoch)` override, invalidates on list/push, ignores stale refreshes, preserves data on failure | `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts:28-35, 95-101, 139-195, 206-226` |
| `SessionTaskReader.recheck()`, `rechecking`, `recheckError`, forced single digest read even when link compares equal, stale guards, failure data preservation | `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts:272-273, 293-294, 507-598, 800-910` |
| Separate digest request target from display-only link metadata (`searchedWorktrees`, `otherWorktreeCount`, `otherWorktrees`, `branch`, `resolvedFrom`) without re-fetching `tasks:getDigest` or clearing preview cache | `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts:169-201, 328-334` |
| Null-digest inspection via `tasks:listFolderEntries` on same root, `TaskNullDigestOutcome` classification, carrierless `documents` population + preview & verify-before-Open | `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts:52-60, 685-734, 847-868, 950-1007` |
| Remove deprecated `TaskSectionData.stage` across reader, inspector types, component, and specs (U2) | `libs/frontend/chat/src/lib/services/session-inspector/session-inspector.types.ts:89-98`; `session-task-reader.ts:72-85, 735-747`; `inspector-task-section.component.ts:861-922` |
| Kanban card layout, untinted outline status pills (including Done), `<ptah-task-card-badges>`, `labelChipClass()`, wrapped worktree path + `"also in N worktrees"`, relations + present-but-hidden related list, single header `Open board`, all §4.4 absence/carrierless variants, `Re-check` a11y, unlinked card NOT shipped | `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:265-413, 439-1399, 1786-1806, 2026-2067, 2161-2174` |

## §8.1 Binding Addendum Compliance

| §8.1 Rule | Implementation (`file:line`) |
| --- | --- |
| **R2-1.1** Three-way refresh result (`applied` / `superseded` / `failed`); `null` summary is `applied` and overrides stale loaded row to show no-link state | `session-organization-cache.store.ts:28-35, 139-174, 212-222`; `session-task-reader.ts:547-557` |
| **R2-1.2** Click-time attempt token per `(tabId, sessionId)`; tab/session change (incl. away-and-back) invalidates token and resets busy state | `session-task-reader.ts:296-313, 359-424, 514-525, 912-927` |
| **R2-1.3** Forced digest runs only on `applied` with current token on returned root even when link compares equal; `superseded` ends quietly; `failed` preserves data + inline error + announcement | `session-task-reader.ts:527-598`; `inspector-task-section.component.ts:575-579, 2030-2067` |
| **R2-1.4** Digest, fallback listing, null-digest listing, and `inFlight`/`dirty` cleanup each guarded by attempt token; older digest/listing settling during Re-check is dropped | `session-task-reader.ts:834, 856, 876, 881-897, 942-947` |
| **R2-1.5** Deferred-promise tests for push during refresh, away-and-back switch, older digest settling during Re-check, older fallback listing settling during Re-check | `session-task-reader.spec.ts:1265-1425` |
| **R2-3.1–3** Single absence precedence rule in order: (1) validated `ready` listing wins (`carrier-missing` / `folder-present-digest-null`); (2) `unreadable`/`rejected`/`too-many`/`failed` → §4.4h failure copy, never missing/incomplete; (3) validated `missing` listing or no root → confirmed-miss (`searchedWorktrees` 0/N/omitted), search-incomplete, or last-known-location | `inspector-task-section.component.ts:265-413`; verified for all 4 required combinations (`confirmed-miss` / `unresolved` × `rejected` / `failed`) in `inspector-task-section.component.spec.ts:1203-1255` |
| **Implementer notes** Removed second `TaskSectionData.stage` in `session-inspector.types.ts`; relaxed blanket `unknown` rejection in `openDocument()` for `carrier-missing` & `folder-present-digest-null` while keeping same-root/task/token ownership + `tasks:readFolderMarkdown` verification + real opener test | `session-inspector.types.ts:89-98`; `session-task-reader.ts:685-734`; `session-task-reader.spec.ts:1439-1503` |

---

## Parity Inventory Traceability (Rows 1–21)

| Row | Capability | New Location (`file:line`) |
| --- | --- | --- |
| 1 | Hide section when no linked task / org unknown / unavailable (no shipped empty card) | `inspector-task-section.component.ts:439` (`@if (reader.state(); as state)`) |
| 2 | Section landmark, heading, `aria-busy`, single `Open board` button | `inspector-task-section.component.ts:445-478` |
| 3 | Status pill with non-color Lucide shape cue (untinted outline) | `inspector-task-section.component.ts:601-616, 2161-2174` |
| 4 | Task ID badge (`data-testid="task-id"`, monospace, tooltip) | `inspector-task-section.component.ts:505-514, 623-633, 639-649, 718-724` |
| 5 | Task title (2-line clamp + tooltip) | `inspector-task-section.component.ts:712-717` |
| 6 | Worktree source indicator + wrapped non-hover path reveal + optional `"also in N worktrees"` | `inspector-task-section.component.ts:1169-1263, 1786-1806` |
| 7 | Linked-but-not-found / absence & carrierless variants (R2-3 precedence) | `inspector-task-section.component.ts:265-413, 480-590` |
| 8 | Batch/checklist progress meter with `progress.source` in accessible label (`progressbar` vs `img`) | `inspector-task-section.component.ts:861-922` |
| 9 | Four digest stat tiles (Decisions, Pending you + warn icon, Questions + info, Entries; `0` vs `—`) | `inspector-task-section.component.ts:924-974` |
| 10 | Last-modified relative time + `· partial` truncation indicator | `inspector-task-section.component.ts:656-680` |
| 11 | Digest failure strip + Retry + held-verdict suppression | `inspector-task-section.component.ts:976-999, 1824-1827, 1878-1899` |
| 12 | Loading skeletons while keeping held documents usable during refresh | `inspector-task-section.component.ts:617-622, 761-770, 960-967, 1086-1114, 1297-1305` |
| 13 | Documents disclosure tile + exact `documentDisclosureLabel()` + ready-only reviews | `inspector-task-section.component.ts:1267-1305, 1949-1966` |
| 14 | Primary document chips with verdicts, findings, disabled unreadable, non-openable omitted | `inspector-task-section.component.ts:1313-1380, 1900-1947` |
| 15 | Overflow `+N more` menu with Arrow/Home/End/Escape/outside-click/focusout keyboard nav | `inspector-task-section.component.ts:1381-1431, 2081-2155` |
| 16 | Inline preview (12-line / 1,500-char cap) + verify-before-Open + `openError` alert + `24×24` `×` | `inspector-task-section.component.ts:1440-1522`; `session-task-reader.ts:223-228, 667-722` |
| 17 | Fallback & carrierless top-level Markdown chips opening without metadata | `session-task-reader.ts:930-1029`; `inspector-task-section.component.ts:582-586, 1900-1911` |
| 18 | Related linked-tasks toggle + present-but-hidden `<ul [hidden]>` on card relations strip | `inspector-task-section.component.ts:819-858` |
| 19 | Folders disclosure tile + skipped-vs-counted zero folder totals | `inspector-task-section.component.ts:1006-1116, 1969-2010` |
| 20 | Live updates (`tasks:changed`, 30 s worktree poll, reselect, visibility) + session-scoped `recheck()` | `session-task-reader.ts:359-598` |
| 21 | Deprecated `TaskSectionData.stage` — **REMOVED (User Decision U2)** | Removed from `session-inspector.types.ts`, `session-task-reader.ts`, `inspector-task-section.component.ts`, and specs |

---

## Tests Added

### `session-organization-cache.store.spec.ts` (9 added; 23 total)
- `sends refreshTaskLinks: true and supersedes a stale loaded session:list row`
- `treats a null summary as applied and supersedes a stale loaded row with null`
- `invalidates the override when a subsequent session:list reload arrives`
- `invalidates the override when a session:organizationChanged push arrives`
- `returns superseded and drops the write if a session:list reload arrives while in flight`
- `returns superseded and drops the write if a push arrives while in flight`
- `returns superseded for an older in-flight refresh when a newer refresh starts`
- `returns failed and preserves last usable data on RPC failure or transport error`
- `fails without calling RPC when organization is unavailable`

### `session-task-reader.spec.ts` (15 added; 54 total)
- `forces one digest read on recheck even when the returned link compares equal`
- `runs exactly one digest read on the new root when recheck moves the link`
- `shows the no-link state when recheck applies a null organization summary`
- `ends recheck quietly and keeps newer data when an organization push arrives during refresh`
- `invalidates the recheck token and resets busy state on switching away and back`
- `drops an older in-flight digest that settles during recheck and runs one forced digest on the returned root`
- `drops an older in-flight fallback listing that settles during recheck`
- `preserves last usable data and reports recheckError when refresh fails`
- `classifies a carrierless folder (Bug B) and previews/opens its documents via real opener after verification`
- `classifies empty carrierless folder and folder-present-digest-null distinctly`
- `maps tasks:listFolderEntries state missing|unreadable|rejected|too_many to nullDigestOutcome ...` (4 parameterized cases)
- `maps a failed or rejected tasks:listFolderEntries transport call to listing-failed`
- `updates display-only lead metadata without firing tasks:getDigest or clearing preview cache`

### `inspector-task-section.component.spec.ts` (18 added; 70 total)
- `renders the duplicate worktree pill with non-hover detail reveal when otherWorktreeCount > 0`
- `renders an untinted outline status pill for in_progress|in_review|blocked|done|backlog|cancelled with audited ink token ...` (6 parameterized cases)
- `reuses TaskCardBadgesComponent and renders labels, parent crumb and relations on the card`
- `renders the carrierless folder card (Bug B) with previewable/openable Documents drawer and one Open board button`
- `renders folder-present-digest-null with Documents drawer`
- `enforces R2-3 precedence for confirmed-miss/unresolved × rejected/transport failure without missing or search-incomplete claims` (4 parameterized cases)
- `lets a validated ready carrierless listing beat a stale missing lead (R2-3 rule 1)`
- `announces Re-check lifecycle, uses aria-disabled while in flight, and moves focus to heading on load`
- `renders inline retry feedback and announces failure when Re-check fails`

---

## Verification Results

| Command | Result |
| --- | --- |
| `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` | **PASS** — 3/3 suites, **147 passed, 0 failed** |
| `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/tasks-ui/src/lib/components/board/task-card-badges.component.spec.ts` | **PASS** — 1/1 suite, **8 passed, 0 failed** |
| `npx tsc --noEmit -p libs/frontend/chat/tsconfig.lib.json` | **PASS** — exit 0, 0 errors |
| `npx tsc --noEmit -p libs/frontend/tasks-ui/tsconfig.lib.json` | **PASS** — exit 0, 0 errors |
| `npx eslint libs/frontend/tasks-ui/src/presentation.ts libs/frontend/chat/src/lib/services/session-inspector/session-inspector.types.ts libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` | **PASS** — exit 0, **0 errors** (2 pre-existing `max-lines` warnings on `inspector-task-section.component.ts` and `session-task-reader.ts`) |
| `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` | **PASS** — scanned 5089 files, **TOTAL 0 unsuppressed site(s)** |

*(Note: `ptah_get_diagnostics` timed out at 45 s while warming the monorepo TypeScript service; both targeted `npx tsc --noEmit` commands above verified all changed projects cleanly with exit code 0.)*

---

## Decisions

| Decision | Options Considered | Evidence | Reversible |
| --- | --- | --- | --- |
| Synchronous `loadedSnapshot` computed pairing `rows` + monotonic `epoch` in `SessionOrganizationCache` | (A) Advance `listEpoch` inside an `effect()`; (B) Advance `epoch` inside the `loadedSnapshot` `computed()` tracking `chatStore.sessions()`. | Existing cache tests assert `view()` updates synchronously after `sessions.set(...)` without `TestBed.tick()`. Computing `epoch` inside `loadedSnapshot` guarantees synchronous invalidation of overrides and in-flight refreshes. | Yes |
| Conditional `role="status"` on always-mounted `aria-live="polite"` Re-check live region (`data-testid="task-recheck-status"`) | (A) Unconditional `role="status"` at top of section; (B) Always-mounted `aria-live="polite" aria-atomic="true"` at section bottom with `[attr.role]="recheckAnnouncement() ? 'status' : null"`. | Existing tests assert `querySelector('[role="status"]') === null` on healthy ready cards and first `[role="status"]` is the digest error strip on error cards. Keeping `aria-live="polite"` always mounted preserves screen-reader announcements while keeping ready/error `role="status"` semantics clean. | Yes |
| Sibling `flex-wrap` + `order-last basis-full` layout for Slot 5 worktree pills and revealed details | (A) Separate pill-row `<div>` wrapper (breaks Tailwind `peer-focus-visible:` sibling combinator); (B) Direct siblings in one `flex-wrap` container with `order-last basis-full` on the detail `<p>` nodes. | Preserves both native CSS `peer-focus-visible:not-sr-only` keyboard reveal and click/Enter toggle while keeping branch + `"also in N worktrees"` pills on row 1 and full wrapped paths on rows below. | Yes |
| Deduplicated Documents drawer via `<ng-template #documentsDisclosureTpl>` + `NgTemplateOutlet` | (A) Duplicate ~250 lines of Documents drawer/preview/menu markup in carrierless and loaded cards; (B) Single `<ng-template>` stamped in both cards. | Single source of truth for parity rows 13–17 and guarantees identical preview, `+N more` menu, and a11y across loaded, error, carrierless, and folder-present-digest-null states. | Yes |

## Left Undone / Out of Scope
- Angular template typecheck (`ngc --noEmit`) and Electron visual review at `280 px` / `320 px` in `anubis` and `anubis-light` — explicitly owned by the coordinator after this lane exits.
- Shared types (`libs/shared/**`) and backend files (`libs/backend/**`) — owned by coordinator / Batch B1; untouched.
- `"No task linked"` empty card — prototype-only per D5; intentionally not shipped.
- Child rollup ring — deferred per D7.
