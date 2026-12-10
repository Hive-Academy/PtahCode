# Root Cause Analysis — Inspector Task Section Absence (`TASK_2026_2435_886f`)

## Summary Verdict

**Primary cause of the reported screenshot (`"⚠ Task folder not found"` with no detail line): (b) an older Electron build predating PR #1697 (2026-12-06).**

On current `main`, `TaskLinkResolver` already resolves sibling worktrees and `inspector-task-section.component.ts` no longer contains the short `"Task folder not found"` copy. **However**, tracing the full data path on current `main` uncovered **three real user-facing bugs/gaps (Bugs A, B, C — all in scope per User Decision U1)** plus **one separate backend nested-worktree root-admission race** on a stale populated visibility cache.

---

## 1. Git History Evidence — Why the Screenshot Shows `"⚠ Task folder not found"`

`git log -S "Task folder not found" --format="%h %ai %s" -- libs/frontend/chat` returns four commits:

| Commit | Date | Summary | Inspector absence copy |
| --- | --- | --- | --- |
| `e0a8d7fdb3` | 2026-10-15 | `feat(chat): batch B-4 - session inspector component tree` | Introduced literal `"Task folder not found"` (no detail line) |
| `503d0041b8` | 2026-11-23 | `fix(chat,chat-ui,ui,task-specs): correct CI, review and visual defects` | Preserved literal `"Task folder not found"` (no detail line) |
| `3eed589897` | 2026-12-06 | `fix(chat): read the inspector task from its resolved worktree` (PR #1697) | Replaced short text with `taskAbsence()` (`"Task folder not found in this checkout or any worktree"` + detail line) and wired `lead.resolution.root` |
| `6b0c712ac0` | 2026-12-07 | `fix(task-specs,rpc-handlers,chat): address PR 1697 review findings` | Refined unresolved-link copy to `"Task folder could not be located"` + detail line |

In the commit immediately preceding `3eed589897`, `inspector-task-section.component.ts` rendered:

```html
@if (state.status === 'unknown' && data?.lead?.missing) {
  <p class="flex items-center gap-1.5 text-xs text-base-content-muted">
    <lucide-angular [img]="alertIcon" class="size-3.5 shrink-0" aria-hidden="true" />
    Task folder not found
  </p>
}
```

At that point (before `e31d8d4c0c` on 2026-12-06 added `TaskLinkResolver`), `session:list` and `session:getOrganization` checked **only** the open (main) checkout's `taskIndex.list(workspaceRoot)`, and `SessionTaskReader` always called `tasks:getDigest` against the tab's main checkout root. Because `.ptah/**` is gitignored, any task living only in sibling worktrees (such as `TASK_2026_2434_eb52` in `task-sibling-worktrees` and `task-retirement-queue`) was marked `missing: true`, returned `{ digest: null }`, and displayed only `"⚠ Task folder not found"`.

The presence of that exact short text without a second detail line in the user's screenshot confirms the running Electron build predates `3eed589897` (2026-12-06).

---

## 2. End-to-End Data Path Trace (Current `main`, Electron Host)

1. **Component mount & state binding**:
   - `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.html:231-235` always mounts `<ptah-inspector-task-section [tabId]="tabId()" />`.
   - `InspectorTaskSectionComponent` (`libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:278, 1433-1435`) provides a component-scoped `SessionTaskReader` and calls `this.reader.bind(this.tabId)`.
   - When `reader.state()` is `null`, `@if (reader.state(); as state)` (`:282`) renders nothing. When `state.status === 'unknown'`, it renders `taskAbsence(lead)` (`:232-255, 339-352`).

2. **Session link lookup in the webview**:
   - `SessionTaskReader.link` (`libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts:101-112, 216-235`) looks up the active tab's `claudeSessionId`, reads `this.organizationCache.organizationFor(sessionId)()?.tasks`, selects the `primary` link (or newest by `createdAt`) via `resolveLink()`, and sets `workspaceRoot: lead.resolution?.root ?? tabWorkspaceRoot` (`:110`).
   - `SessionOrganizationCache.organizationFor()` (`libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts:67-73, 100-104, 118-142`) prefers the loaded `session:list` row from `ChatStore.sessions()` (`loadedRows().get(sessionId)`) and skips fetching `session:getOrganization` whenever that row is present (`:141`). For sessions outside the loaded list, it performs a one-time `session:getOrganization` RPC (`:169-191`) refreshed only on `session:organizationChanged` pushes (`:118-134`).

3. **Backend link resolution (`session:list` and `session:getOrganization`)**:
   - `SessionRpcHandlers` (`libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts:389-390, 679-685, 738-740, 837-873`) and `SessionOrganizationRpcHandlers` (`libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts:149-150, 298-326, 390-429`) both inject `TASK_SPECS_TOKENS.TASK_LINK_RESOLVER` (optional) — verified registered in Electron via `registerTaskSpecsServices()` (`libs/backend/task-specs/src/lib/di/register.ts:143`, `apps/ptah-electron/src/di/phase-2-libraries.ts:805`, `apps/ptah-electron/src/di/expected-resolvable.ts:100`).
   - Both call `TaskLinkResolver.resolve(workspaceRoot, links)` (`libs/backend/task-specs/src/lib/task-link-resolver.ts:78-112`), which runs `readMainIds(workspaceRoot)` (open root `index.list`) and `visibility.describeWorktrees(workspaceRoot)` (`libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts:346-423`, running `git worktree list --porcelain` + `fs.readDirectory(<worktree>/.ptah/specs)` under a 60 s cache, excluding the open root by canonical identity at `:390-417`).
   - `TaskLinkResolver.decide()` (`task-link-resolver.ts:121-201`) excludes hygiene worktrees (`chore/task-hygiene-*`, `:127-129`), then checks: (1) main first if session's worktree was removed and main has the id (`:149-157`); (2) main first if session ran in the open folder and main has the id (`:161-169`); (3) eligible non-hygiene worktrees ordered with the session's own worktree first (`orderCandidates`, `:171-181`), matching `w.entry.folderNames.includes(link.taskId)`; (4) open root fallback (`:183-191`); (5) `'missing'` only when `mainIds !== null && described.listed && !anyUnreadable` (`:196-198`).
   - A second pass with `{ refresh: true }` (`:98-108`) runs **only** when a link initially settled as `'missing'` or `'main-worktree-removed'`. An incomplete scan (`undefined`, e.g., `!described.listed` or `anyUnreadable`) or a stale positive (a folder moved/deleted from a cached worktree within 60 s) does **not** trigger a refresh on a plain `session:getOrganization` call.
   - `toSessionOrganizationSummary()` (`libs/backend/session-organization/src/lib/session-organization.service.ts:178-204`) maps `'missing'` → `missing: true` (no `resolution`, no search count), a resolution → `missing: false, resolution`, and `undefined` → `missing: false` (no `resolution`).

4. **Digest read (`tasks:getDigest`)**:
   - `SessionTaskReader.read()` (`session-task-reader.ts:537-576`) calls `rpcCall('tasks:getDigest', { workspaceRoot: link.workspaceRoot ?? undefined, taskId })`.
   - `TasksRpcHandlers.registerGetDigest()` (`libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts:788-804`) validates the root with `resolveTaskRoot()` (`:1627-1688`), which admits registered non-hygiene sibling worktrees by `realpath` equality (`findSiblingWorktree`, `:1666-1688`) with `scope: 'sibling'` (skipping `index.ensureStarted(root)`), then calls `TaskDigestService.getDigest(root, taskId)`.
   - `TaskDigestService.compute()` (`libs/backend/task-specs/src/lib/task-digest/task-digest.service.ts:190-335`) opens the contained task folder (`index.openContainedTask`), lists entries, reads `task.md` (`CARRIER_FILE`, `:240-245`), and extracts progress/decisions/reviews/questions.
   - If `digest` is `null`, `SessionTaskReader` sets `state = { status: 'unknown', data: next }` (`:573-576`) without checking whether the folder exists without `task.md`.

---

## 3. Remaining Bugs & Gaps on Current `main`

Even after updating past `3eed589897`, **current `main` has three user-facing failure gaps (Bugs A–C)** plus **one separate backend nested-worktree admission race**:

### Bug A — Stale `session:list` link resolution has no user-triggered recovery (and plain `session:getOrganization` reuses cached host scans)
- **Where**:
  - `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts:67-73, 100-104, 118-142`
  - `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts:101-110, 147-150, 216-234, 307-333`
  - `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:339-352`
  - `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts:298-326, 390-405`
  - `libs/backend/task-specs/src/lib/task-link-resolver.ts:78-108`
- **Failing condition**: If a session already carries a task link when `session:list` runs (before the task folder or sibling worktree is created, or while the worktree was temporarily absent), `ChatStore.sessions()` stores `missing: true` and `resolution: undefined`.
  - While an open-checkout task can still recover on a subsequent digest read (e.g., via `tasks:changed`) and other cases can recover when a later `session:list` reload or `session:organizationChanged` push arrives, **while the loaded `session:list` row remains cached**:
    1. `SessionOrganizationCache.organizationFor()` prefers `loadedRows().get(sessionId)` (`:102`) and skips `session:getOrganization` (`:141`).
    2. `SessionTaskReader` falls back to `tabWorkspaceRoot` (`:110`), `isWorktreeRead(link)` is `false` (`:149`), so the 30 s worktree poll never starts (`:311`), and sibling worktrees are not watched (`D18`).
    3. The `unknown` UI (`:339-352`) offers **no Re-check control**.
    4. Even if the webview called a plain `session:getOrganization`, `TaskLinkResolver.resolve()` (`:85-108`) uses the host's 60 s cached worktree scan and only retries with `{ refresh: true }` on `'missing'` or `'main-worktree-removed'`, so an incomplete scan (`undefined`) or a stale positive (a folder moved/deleted within 60 s) survives until the 60 s cache expires.

### Bug B — Existing folder without `task.md` is misreported as "moved or deleted" and hides all documents
- **Where**:
  - `libs/backend/task-specs/src/lib/task-link-resolver.ts:171-179, 203-214`
  - `libs/backend/task-specs/src/lib/task-digest/task-digest.service.ts:240-245`
  - `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts:563-576, 601-636`
  - `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:232-255, 339-352`
- **Failing condition**: `TaskLinkResolver` recognizes carrierless folders by directory name in `.ptah/specs` (`folderNames.includes(link.taskId)`) or open-root `index.excluded` (`:213`), returning a valid `resolution` with `missing: false`. `TaskDigestService.compute()` then executes `if (carrier.state === 'missing') return null;` (`:242`). `SessionTaskReader` collapses `digest === null` into `status: 'unknown'` (`:575`) without calling `tasks:listFolderEntries` (the existing fallback document listing at `:601-636` runs only on digest *errors*, not on `digest === null`). `taskAbsence()` then renders `"Task folder could not be read — It was found in worktree <branch>, and may have been moved or deleted since."`, hiding every readable document in that folder.

### Bug C — Discarded search context and no recovery affordances in the absence view
- **Where**:
  - `libs/shared/src/lib/types/session-organization.types.ts:132-154`
  - `libs/backend/task-specs/src/lib/task-link-resolver.ts:121-132, 193-198`
  - `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts:390-417`
  - `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts:39-46, 114-140, 490-495`
  - `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:232-255, 339-352`
- **Failing condition**: When `TaskLinkResolver.decide()` confirms a miss (`mainIds !== null && described.listed && !anyUnreadable`), it returns the bare string sentinel `'missing'`, discarding `searchedWorktrees` (the count of eligible non-hygiene worktrees checked; the scanner already excludes the open root by canonical identity and the resolver excludes `chore/task-hygiene-*` branches). `TaskSectionLead` has no missing-search metadata, `sameResolution()` ignores display-only metadata, and the absence UI cannot honestly tell the user whether 0 eligible worktrees or N eligible worktrees were checked, nor does it offer `Re-check` or `Open board` navigation.

### Separate Backend Gap — Nested-worktree root admission on a stale populated visibility cache
- **Where**: `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts:788-804, 1627-1654, 1666-1684`.
- **Failing condition** (kept distinct from user-facing Bug C): On a **cold** cache, `findSiblingWorktree(target, false)` (`:1643`) scans git worktrees on the first pass and admits a nested worktree as `scope: 'sibling'`. However, on a **stale populated** 60 s visibility cache that predates a newly created nested worktree (e.g., `.claude-worktrees/<new>` where `isAuthorizedWorkspace(requested)` is `true`), `inside` is `true` so `:1644` skips `findSiblingWorktree(target, true)`. Execution falls through to `scope: 'open'` (`:1647-1650`), and `registerGetDigest` (`:795`) calls `this.index.ensureStarted(root)` on the nested worktree instead of treating it as a sibling worktree.

---

## 4. Other Cases Where the Section Renders Empty or Partial

| Case | Trigger condition (`file:line`) | Current UI behavior |
| --- | --- | --- |
| **No task linked / org unavailable / org unknown / unpersisted tab** | `SessionTaskReader.link()` returns `null` when `!tabId`, `!chatStore.organizationAvailable()` (VS Code or pre-list), `!tab.claudeSessionId` (new draft tab), `organizationFor(sessionId)()` is `null` (loading or not persisted), or `tasks.length === 0` (`session-task-reader.ts:216-240`). A single `null` guard cannot distinguish "no link" from "organization unknown or unavailable". | `reader.state()` is `null`; `@if (reader.state(); as state)` (`inspector-task-section.component.ts:282`) renders **nothing at all**. |
| **Initial loading** | `SessionTaskReader.state()` returns `{ status: 'loading', data: sectionData(link, null) }` while the first `tasks:getDigest` RPC is in flight (`session-task-reader.ts:255, 552-554`). | Shows `TASK` + `task-id` badge, empty `— tasks` meter, 4 skeleton stat tiles, skeleton `changed` row, `0` documents + skeleton, disabled `Folders loading`. No title, status, type, or estimate yet. |
| **Digest RPC error / invalid `task.md`** | `tasks:getDigest` rejects, fails validation, or throws `INVALID_TASK_CARRIER` (`session-task-reader.ts:563-566, 601-614`). | Shows `"Task statistics unavailable"` + Retry button (`inspector-task-section.component.ts:561-583`), suppresses held review verdicts, and falls back to `tasks:listFolderEntries` top-level `.md` chips; `data.task` is `null` unless a prior ready digest was held. |
| **Unresolved link (`!missing && !resolution`)** | `mainIds === null` (index read failed), `!described.listed` (`git worktree list` failed), `anyUnreadable === true` (a worktree's `.ptah/specs` failed with a non-ENOENT error), or the host bound no `TaskLinkResolver`, and no readable candidate held the task (`task-link-resolver.ts:193-198`, `session-rpc.handlers.ts:864`). | `tasks:getDigest` queries main checkout, gets `null`, renders `"Task folder could not be located"` + detail line. |
| **Valid task with sparse folder** | Task folder has valid `task.md` but no `batches.md`/`tasks.md`, no `decisions.md`, no open questions, and no subdirectories (`inspector-task-section.component.ts:449-476, 480-528, 885-886`). | Empty `— tasks` meter, `—` across Decisions / Pending you / Questions, Folders tile omitted. |

---

## 5. Proposed Fix

First, confirm the running Electron desktop app is rebuilt from current `main` (which already ships `TaskLinkResolver` and worktree-aware digest reads from PR #1697 / `3eed589897` + `6b0c712ac0`). Second, close all three user-facing `main` gaps plus the nested-worktree stale-cache guard in two file-disjoint batches (detailed in `design-spec.md` `## Implementation batches`): (1) **Bug A — Session-scoped Re-check**: add an additive `refreshTaskLinks?: boolean` flag on `session:getOrganization` (threaded through `TaskLinkResolver.resolve(..., { refresh: true })` so even incomplete scans and stale positives rescan) and a session-scoped refresh override in `SessionOrganizationCache` + `SessionTaskReader.recheck()` with stale-response guards (other session, older click, older digest), list/push superseding, a forced single digest read on the returned root even when the link compares equal, and last-usable-data preservation with visible retry feedback and status announcement on failure; (2) **Bug B — Carrierless folder disambiguation**: keep `tasks:getDigest` and `tasks:listFolderEntries` unchanged and, on a null digest, call `tasks:listFolderEntries` on the same resolved root — a validated `ready` listing without `task.md` renders `"Task folder found · task.md missing"` with the existing Documents drawer (preserving containment, Markdown eligibility, 1,500-char preview cap, and verify-before-Open), while keeping `ready` with `task.md`, `missing`, `unreadable`, `rejected`, `too_many`, and failed listings strictly distinct; (3) **Bug C — Honest search & duplicate metadata**: extend `SessionTaskLinkSummary` with optional `searchedWorktrees?: number` (for confirmed misses, distinguishing `0` vs `N` vs omitted on older/partial hosts), extend `SessionTaskLinkResolution` with optional `otherWorktreeCount` / `otherWorktrees` (distinct readable eligible roots excluding the displayed holder, omitted when unknown/partial), keep confirmed search context strictly separate from a stale positive's `"Last known location"`, use neutral `"Search incomplete"` copy when the cause is unknown, and add a single `Open board` header action; and (4) **Nested-worktree stale-cache guard**: perform one `findSiblingWorktree(target, true)` fresh registration check before the `scope: 'open'` fallback for authorized descendants in `tasks-rpc.handlers.ts` while retaining existing admission and hygiene-exclusion rules.
