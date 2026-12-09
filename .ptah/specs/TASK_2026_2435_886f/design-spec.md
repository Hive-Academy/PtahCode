# Design Specification — Inspector Task Card Redesign (`TASK_2026_2435_886f`)

## 1. Overview & Design System Applied

- **Design system applied**: Ptah Anubis Design System (`apps/ptah-extension-webview/tailwind.config.js`, `apps/ptah-extension-webview/src/styles.css`, `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`, `libs/frontend/ui/src/lib/badge/ptah-badge.css`, `libs/frontend/ui/src/lib/button/ptah-button.css`).
- **Visual reference**: Kanban task card (`libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts`, `task-card-badges.component.ts`, `task-presentation.ts`).
- **Target surface**: `InspectorTaskSectionComponent` (`libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts`) inside the right-hand session inspector sidebar (`280–360 px` width; prototype verified at `320 px`).
- **Scope (User Decisions U1 & U2)**:
  - **U1**: Kanban-inspired inspector card redesign + Bug A (session-scoped `Re-check` refresh), Bug B (carrierless folder `"Task folder found · task.md missing"` with Documents drawer), Bug C (honest searched-worktree count, neutral incomplete search, single `Open board` action) + nested-worktree stale-cache guard in `tasks-rpc.handlers.ts` (Decision D8).
  - **U2**: Remove deprecated `TaskSectionData.stage` field, its template span, and its test fixtures.
  - **Explicitly deferred**: Child rollup (`rollupDone`/`rollupTotal` ring) — board-derived only (`task-card.component.ts:1019-1024`), no field on `TaskDigest` / `TaskSpecSummary` (`libs/shared/src/lib/types/task-spec.types.ts:253-293`).
  - **Prototype-only (not shipped)**: `"No task linked"` empty card (§4.7, Decision D5).
- **Host priority**: Electron desktop app (`apps/ptah-extension-webview` renderer); shared-host compatible (VS Code degrades cleanly when `organizationAvailable` is `false` or `FILE_LINK_OPENER` is absent; older hosts without new optional link fields degrade cleanly).
- **Dependencies**: Zero new npm packages.
- **Skills verified**: Loaded workspace `.claude/skills/ui-ux-designer/SKILL.md` and `.claude/skills/angular-frontend-patterns/SKILL.md`.
- **Visual verification**: `prototype/index.html` rendered and screenshotted via `ptah_browser_navigate` + `ptah_browser_screenshot` to `prototype/screenshot.png`.

### Design Goal

Today's inspector Task section renders as a flat block of text and muted numbers that visually disconnects from the Kanban board and collapses into a dead-end warning whenever a folder is absent or missing `task.md`. The redesign wraps the task in a compact **Kanban-inspired card (`bg-surface-2`, `border-surface-border`, `rounded-box`, `shadow-[var(--elev-shadow)]`)** inside the flush `<ptah-surface-section>`, bringing the board's scannable visual hierarchy—untinted outline status pill, 2-line title, monospace folder ID, type/estimate/executor/merged badges, worktree branch + optional `"also in N worktrees"` pill, relations, and batch progress meter—while preserving 100% of the inspector's digest stats, document disclosures, inline preview, error fallback, and keyboard accessibility (see `parity-inventory.md`).

---

## 2. Component Reuse & Dependency Constraints

### ESLint / Nx Boundary Check (`eslint.config.mjs` & `project.json`)

- `@ptah-extension/chat` (`libs/frontend/chat/project.json:7`): tags `["scope:webview", "type:feature"]`.
- `@ptah-extension/tasks-ui` (`libs/frontend/tasks-ui/project.json:7`): tags `["scope:webview", "type:feature", "platform:angular"]`.
- `eslint.config.mjs:237-277, 298-300, 380-388` (`depConstraints`): permits `scope:webview → scope:webview` and `type:feature → type:feature`.
- **Lazy-bundle guard (`checkDynamicDependenciesExceptions`)**:
  - Static imports from the bare barrel `@ptah-extension/tasks-ui` remain **forbidden** (`@nx/enforce-module-boundaries`) so the lazy board bundle stays out of chat.
  - `@ptah-extension/tasks-ui/presentation` (`libs/frontend/tasks-ui/src/presentation.ts`, mapped in `tsconfig.base.json:143-145`) is **already exempt** and **already imported** by `inspector-task-section.component.ts:24` and `session-task-reader.ts:33`.

### Exact Barrel Change in `libs/frontend/tasks-ui/src/presentation.ts`

Add **only** the two leaf exports actually used by `InspectorTaskSectionComponent`:
1. `TaskCardBadgesComponent` from `./lib/components/board/task-card-badges.component` (pure leaf presentational component importing only `@angular/core`, `lucide-angular`, `@ptah-extension/shared`, `@ptah-extension/ui`, and `./lib/task-presentation.ts` — zero `TasksStore` or stateful board imports; `TASK_TYPE_TONES` and `TASK_ESTIMATE_LABELS` stay internal to it).
2. `labelChipClass` from `./lib/task-presentation` (defined at `libs/frontend/tasks-ui/src/lib/task-presentation.ts:222`).

Update the barrel header JSDoc comment in `libs/frontend/tasks-ui/src/presentation.ts:1-15` (which currently reads `"Nothing here reaches TasksStore or a board component"`) to clarify that it exports **store-free leaf presentational primitives** (including the leaf `TaskCardBadgesComponent` and `labelChipClass`), while stateful board components and `TasksStore` stay behind the lazy main entry `@ptah-extension/tasks-ui`.

### Reuse Table (No Duplication)

| Piece | Source | Import Path | Action |
| --- | --- | --- | --- |
| `TaskCardBadgesComponent` | `libs/frontend/tasks-ui/src/lib/components/board/task-card-badges.component.ts:163-171` | `@ptah-extension/tasks-ui/presentation` | **Re-export and import** (inputs: `type`, `estimate`, `executor`, `duplicates`, `mergedEvidence` — all supplied by `TaskDigest['task']`, including git-merged projection from `task-digest.service.ts:315-328`). |
| `labelChipClass` | `libs/frontend/tasks-ui/src/lib/task-presentation.ts:222` | `@ptah-extension/tasks-ui/presentation` | **Re-export and import** alongside already-exported `TASK_STATUS_LABELS`. |
| `PtahBadgeDirective`, `PtahButtonDirective`, `PtahIconButtonDirective`, `PtahDisclosureComponent`, `PtahMeterComponent`, `PtahRelativeTimeComponent`, `PtahSkeletonComponent`, `PtahStatComponent`, `SurfaceSectionComponent` | `libs/frontend/ui` | `@ptah-extension/ui` | **Reuse directly** (already imported in `libs/frontend/chat`). |
| `AppStateManager.setCurrentView('tasks')` | `libs/frontend/core/src/lib/services/app-state.service.ts:1038-1049` | `@ptah-extension/core` | **Reuse directly** for the single header `Open board` action. |
| Status pill markup | Local in `InspectorTaskSectionComponent` | — | **Untinted outline pill** (`bg-transparent`, `60%` ink border, `12px` Lucide `STATUS_ICON` + status word) so every status passes WCAG 2.2 AA (`≥ 4.60:1`) in both dark and light themes and preserves WCAG 1.4.1 shape differentiation. |

---

## 3. Layout & Element Specification (`280–360 px` Sidebar)

Outer container remains `<ptah-surface-section tone="flush" padding="md" role="region" [attr.aria-labelledby]="headingId" [attr.aria-busy]="busy ? 'true' : null" data-inspector-section="task">` with `border-t border-surface-border`, section padding `12px` (`0.75rem`), vertical gap `8px`.

- `busy` is `true` while `state.status === 'loading'` OR `reader.rechecking() === true`.
- Polite live status node (`<p class="sr-only" role="status" aria-live="polite" data-testid="task-recheck-status">{{ recheckAnnouncement() }}</p>`) announces `Re-check` lifecycle events (see §6.3).

### 3.1 Section Header Row (Outside the Card — Single Board Action)

- Flex row: `items-center justify-between gap-2`.
- Left: `<h3 [id]="headingId" tabindex="-1" class="text-xs font-semibold uppercase tracking-wide text-base-content-muted focus:outline-none">Task</h3>` (`tabindex="-1"` allows programmatic focus return if an absence card transitions to loaded after `Re-check`).
- Right: **the ONE board navigation action per card state**:
  - `<button type="button" ptahButton variant="ghost" size="xs" (click)="openBoard()">` with `LayoutGrid` (`12px`, `aria-hidden="true"`) + visible text **`Open board`**.
  - Accessible name contains the exact visible label `"Open board"` (WCAG 2.5.3 Label in Name): either omit `aria-label` (so accessible name is `"Open board"`) or use `aria-label="Open board (Tasks view)"`. **Recommended**: `aria-label="Open board — Tasks view"`.
  - Invokes `appState.setCurrentView('tasks')`.
  - **No second board button** is rendered inside any absence, carrierless, loaded, loading, or error card body.

### 3.2 Task Card Container (Loaded, Worktree & Error-with-held-task States)

`<article class="rounded-box border border-surface-border bg-surface-2 p-2.5 text-base-content shadow-[var(--elev-shadow)]">`
- Internal vertical stack: `flex flex-col gap-2 min-w-0`.
- Padding: `10px` (`p-2.5`), matching `ptah-task-card` (`task-card.component.ts:173`), leaving `276 px` inner width at `320 px` sidebar (`236 px` at `280 px`).

#### Slot 1 — Card Header Row (`flex flex-nowrap items-center justify-between gap-1.5`)
- **Left (`min-w-0`)**: **Untinted Outline Status Pill** (`data-testid="task-status"`, rendered when `data?.task` is present):
  - `inline-flex h-5 min-w-0 items-center gap-1 rounded-full border bg-transparent px-1.5 text-[11px] font-medium leading-none`
  - `[border-color:color-mix(in_oklch,currentColor_60%,transparent)]`
  - **No 10% tinted fill** — `bg-transparent` ensures every status passes WCAG 2.2 AA (`≥ 4.60:1` dark, `≥ 5.10:1` light; see §5.1).
  - Static per-status ink classes (pinned to audited `--state-ink-*` tokens):
    - `in_progress` → `text-state-run` + `CircleDot` (`12px`)
    - `in_review` → `text-state-need` + `Eye` (`12px`)
    - `blocked` → `text-state-err` + `Ban` (`12px`)
    - `done` → `text-state-done` + `CircleCheck` (`12px`)
    - `backlog` / `cancelled` → `text-base-content-muted` + `Circle` / `CircleX` (`12px`)
  - Truncatable label `<span class="truncate">{{ statusLabels[task.status] }}</span>`.
- **Right (`shrink-0 flex items-center gap-1.5`)**:
  - **Last-modified relative age**: `<ptah-relative-time>` (`text-[11px] tabular-nums text-base-content-muted`), plus `· partial` indicator (`[title]="'Task digest limits reached: ' + digest.truncatedReasons.join(', ')"`) when `readyDigest()?.truncated`. When `lastModified` is `null` (and ready), renders `—` with `sr-only` `"not available"`. During `loading`, renders a compact `ptah-skeleton`.
  - **Frontmatter warning icon** (only when `task && !task.frontmatterValid`): `TriangleAlert` (`12px`, `text-state-need`, `[title]` + `[attr.aria-label]="task.validationIssues.length + ' validation warning(s)'"`).

#### Slot 2 — Identity Block (`flex flex-col gap-0.5 min-w-0`)
- **Parent crumb** (optional, rendered only when `task?.parent` is set): `CornerLeftUp` (`10px`, `text-base-content-muted`) + `font-mono text-[11px] text-base-content-muted truncate` showing `task.parent`.
- **Title** (when `data?.task` is present): `<p class="line-clamp-2 text-[13px] font-semibold leading-[1.35] tracking-[-0.005em] text-base-content" [title]="task.title">{{ task.title }}</p>`.
- **Folder ID** (always present): `<span data-testid="task-id" class="truncate font-mono text-[11px] text-base-content-muted" [title]="lead.taskId">{{ lead.taskId }}/</span>`.

#### Slot 3 — Meta Badges Row (`<ptah-task-card-badges>`)
Rendered when `data?.task` is present. Reuses `TaskCardBadgesComponent` directly from `@ptah-extension/tasks-ui/presentation`:
- Inputs: `[type]="task.type"`, `[estimate]="task.estimate"`, `[executor]="task.executor"`, `[duplicates]="task.duplicates"`, `[mergedEvidence]="task.mergedEvidence"`.
- Renders type badge (glyph + word), estimate badge (5 tick bars + mono letter), executor avatar badge, duplicate marker, and outline `merged (git)` badge (`tone="ok" appearance="outline"`, keeping AA contrast in `anubis-light`).

#### Slot 4 — Labels Strip (optional, rendered only when `task?.labels.length > 0`)
- `flex flex-wrap items-center gap-1 min-w-0`.
- Up to 3 chips using `labelChipClass(label)` (`bg-*-100 text-*-800 border-*-700`, `text-[11px] font-medium max-w-[8.5rem]`, text inside `.ptah-badge-text`) + `+N` neutral tabular overflow chip (`[title]` lists hidden labels).

#### Slot 5 — Worktree Source Strip (rendered only when `sourceLine()` is non-null)
- **Worktree read (`resolvedFrom === 'worktree'`)**:
  - Container: `flex flex-col gap-1 min-w-0`.
  - Pill row: `flex flex-wrap items-center gap-1.5 min-w-0`.
  - **Branch pill** (`<button type="button" data-testid="task-source" class="task-source peer inline-flex min-h-6 min-w-6 max-w-full items-center ..." [attr.aria-expanded]="sourceDetailOpen()" [attr.aria-controls]="sourceDetailId" [attr.aria-describedby]="sourceDetailId" [title]="source.title" (click)="sourceDetailOpen.set(!sourceDetailOpen())">`):
    - Inner visual badge: `ptahBadge size="xs" appearance="outline" tone="info"` + `GitBranch` (`12px`, `aria-hidden="true"`) + `<span class="ptah-badge-text font-mono">{{ source.branch }}</span>`.
    - Visible focus ring (`var(--ptah-focus-ring-width) solid var(--ptah-focus-ring-color)`).
    - **Wrapped keyboard/click-revealed path detail** (`<p data-testid="task-source-detail" [id]="sourceDetailId" class="font-mono text-[11px] leading-[1.35] text-base-content-muted whitespace-normal break-all" [class.sr-only]="!sourceDetailOpen()" [class.peer-focus-visible:not-sr-only]="true" [class.peer-focus-visible:block]="true" [title]="source.title">{{ source.detail }}</p>`):
      - **Never truncates with ellipsis or `whitespace-nowrap`** when revealed: wraps cleanly across lines inside the 280–360 px card so keyboard and touch users read the complete filesystem path without hover!
  - **`"also in N worktrees"` pill** (optional, rendered ONLY when `otherWorktreeCount > 0` — guaranteed distinct, readable, eligible non-hygiene worktrees excluding the displayed holder, and **omitted** whenever `0`, unknown, or scan was partial/unreadable):
    - Interactive button (`<button type="button" data-testid="task-other-worktrees" class="task-chip peer/other min-h-6 min-w-6" [attr.aria-expanded]="otherWorktreesOpen()" [attr.aria-controls]="otherWorktreesDetailId" [attr.aria-label]="otherWorktreesLabel()" [title]="otherWorktreesTitle()" (click)="otherWorktreesOpen.set(!otherWorktreesOpen())">`):
      - Wearing `ptahBadge size="xs" appearance="outline" tone="neutral"` with `tabular-nums`: `also in {{ count }} {{ count === 1 ? 'worktree' : 'worktrees' }}`.
    - **Non-hover keyboard & click detail reveal** (`<p data-testid="task-other-worktrees-detail" [id]="otherWorktreesDetailId" class="font-mono text-[11px] leading-[1.35] text-base-content-muted whitespace-normal break-words" [class.sr-only]="!otherWorktreesOpen()">Also in: {{ otherWorktrees.join(', ') }}</p>`):
      - Each label in `otherWorktrees` is `entry.branch ?? basenameOf(entry.path)` (detached HEAD shows worktree folder basename). Clicking or pressing Enter/Space toggles visibility in place; when `otherWorktrees` is absent on an older payload that somehow sent only a count, the detail reads `"Also present in N other eligible worktrees"`.
- **Fallback main-checkout notices (`main-worktree-removed`, `main-worktrees-unchecked`)**:
  - Non-focusable muted `11px` line (`<p data-testid="task-source" class="text-[11px] text-base-content-muted" [title]="source.title" [attr.aria-describedby]="sourceDetailId">{{ source.text }}</p>`) preserving exact non-overclaiming copy from `taskSourceLine()` (`inspector-task-section.component.ts:196-212`) + `sr-only` `data-testid="task-source-detail"` (no `tabindex`).
  - If `otherWorktreeCount > 0` on a `main-worktree-removed` or `main` read (when `described.listed && !anyUnreadable`), the `"also in N worktrees"` button renders beside/below the source line with the same non-hover detail reveal.
- **Plain `main` read** (with no other worktree copies): Slot 5 is omitted (zero visual noise).

#### Slot 6 — Relations Strip (optional, rendered when `dependsOn`, `relatesTo`, or `relatedCount() > 0`)
- **Child rollup is explicitly DEFERRED** (not rendered in this release; `TaskDigest` has no child rollup field).
- Flex wrap row: `flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-base-content-muted`:
  - **Dependencies** (`task?.dependsOn.length > 0`): `GitBranch` (`12px`) + `<b class="tabular-nums text-base-content">{{ n }}</b> {{ n === 1 ? 'dep' : 'deps' }}`, `[title]="'Depends on: ' + task.dependsOn.join(', ')"`.
  - **Task relations** (`task?.relatesTo.length > 0`): `Link2` (`12px`) + `<b class="tabular-nums text-base-content">{{ n }}</b> related`, `[title]="'Related: ' + task.relatesTo.join(', ')"`.
  - **Other linked session tasks** (`relatedCount() > 0`):
    - Toggle button: `<button type="button" class="task-chip min-h-6 min-w-6" [attr.aria-expanded]="relatedOpen()" [attr.aria-controls]="relatedId" [attr.aria-label]="relatedLabel()" (click)="relatedOpen.set(!relatedOpen())">` wearing `ptahBadge size="xs" appearance="outline"` `+{{ relatedCount() }} related` (`relatedLabel()` = `"Show/Hide N related task(s)"`).
    - **Controlled list always present in DOM when `relatedCount() > 0`** (hidden via `[hidden]="!relatedOpen()"` when collapsed — never `@if`-removed, preserving `aria-controls` validity and `inspector-task-section.component.spec.ts:943`):
      ```html
      <ul
        [id]="relatedId"
        [hidden]="!relatedOpen()"
        aria-label="Other linked tasks"
        class="mt-1 border-t border-surface-border pt-1.5 flex flex-col gap-0.5"
      >
        @for (related of data.related; track related.taskId) {
          <li
            class="truncate font-mono text-[11px] text-base-content-muted"
            [title]="related.title ?? related.taskId"
          >
            {{ related.taskId }}@if (related.title) { · {{ related.title }} }
          </li>
        }
      </ul>
      ```

#### Slot 7 — Batch Progress Meter Row (`stage` span REMOVED per U2)
- `flex items-center gap-2 text-[11px] text-base-content-muted`.
- Deprecated `@if (data?.stage; as stage)` span is **removed** (User Decision U2).
- Preserves **exact progress source in accessible labels** (`inspector-task-section.component.ts:400-476`, `spec:428-474`):
  - **Normal (`digest?.progress` & `!progressCapped()`)**:
    - `<ptah-meter class="min-w-0 flex-1" [value]="progress.done" [max]="progress.total" [label]="progress.done + ' of ' + progress.total + ' tasks complete, from ' + progress.source" size="xs" tone="neutral" [hideLabel]="true" [showValue]="false" [animate]="false" barRole="progressbar" />`
    - Right counter (`aria-hidden="true"`): `<b class="tabular-nums">{{ progress.done }}/{{ progress.total }}</b> tasks`.
  - **Capped (`digest?.progress` & `progressCapped()`)**:
    - `<ptah-meter class="min-w-0 flex-1" role="img" [attr.aria-label]="'Task progress incomplete: at least ' + progress.done + ' of at least ' + progress.total + ' tasks complete, ' + progress.source + ' was read in part'" label="" [value]="0" [max]="0" size="xs" [hideLabel]="true" [showValue]="false" [animate]="false" />`
    - Right counter (`aria-hidden="true"`, `[title]="progress.source + ' was read in part'"`): `<b class="tabular-nums">≥{{ progress.done }}/≥{{ progress.total }}</b> tasks`.
  - **Unavailable (`!digest?.progress`)**:
    - `<ptah-meter class="min-w-0 flex-1" role="img" aria-label="Task progress not available" label="" [value]="0" [max]="0" size="xs" [hideLabel]="true" [showValue]="false" [animate]="false" />`
    - Right counter (`aria-hidden="true"`): `<b class="tabular-nums">—</b> tasks`.

#### Slot 8 — Digest Metrics Well (`role="group" aria-label="Task statistics"`)
- Inset well: `rounded-lg border border-surface-border bg-surface-1 px-2 py-1.5`.
- Grid: `grid-cols-2` inside `280–360 px` (`grid-cols-4` at `@container (min-width: 381px)`), hairline internal dividers (`border-surface-border`).
- Four `ptah-stat` cells (`appearance="plain" size="xs"`), preserving `data-testid="task-stat-*"`, `0` vs `—` (`not available`), `tabular-nums`, and tones:
  1. `Decisions` (`decisions.rows`)
  2. `Pending you` (`decisions.pendingUser`, `tone="warn"` + `CircleAlert` `12px` `ptahStatIcon` when `> 0`, else `muted`)
  3. `Questions` (`openQuestions`, `tone="info"` when `> 0`, else `muted`)
  4. `Entries` (`entryCount`)
- During `loading`: 4 `ptah-skeleton` value bars inside the well.

#### Slot 9 — Digest Error Inline Strip (only when `state.status === 'error'`)
- `role="status"`, `rounded-lg border border-surface-border bg-surface-1 px-2 py-1.5 flex items-center gap-2 text-xs text-base-content-muted`:
  - `TriangleAlert` (`14px`, `text-state-need`, `aria-hidden="true"`) + `<span class="flex-1">Task statistics unavailable</span>` + `<button type="button" ptahButton variant="ghost" size="xs" aria-label="Retry loading task statistics" (click)="reader.retry()">Retry</button>`.
- **Held-verdict suppression**: When `state.status === 'error'` (including after a refresh of a previously ready digest fails), `readyDigest()` returns `null`. Consequently, `reviewSummary()` renders `'reviews —'` (sr-only `'reviews not available'`), `reviseCount()` is `0`, `allReviewsApproved()` is `false`, and per-chip review verdicts/findings are **suppressed** (`inspector-task-section.component.spec.ts:723-788`).
- **Fallback-first document access**: When `tasks:getDigest` fails without a prior digest (`held.digest === null`), `SessionTaskReader` populates `data.documents` via `tasks:listFolderEntries` (`directory: ''`) and Slot 10 renders those chips clickable to preview and open **without requiring task metadata** (`data.task === null`).

#### Slot 10 — Footer Disclosures (Documents & Folders)
- `border-t border-surface-border pt-2`, 2-column grid (`grid-template-columns: repeat(2, minmax(0, 1fr))`), collapsing `Documents` to `grid-column: 1 / -1` when no subdirectories exist (and not `busy || failed`), and **also reused in the Carrierless Folder state (§4.4a)** as a single full-width Documents disclosure.
- **Documents disclosure tile** (`ptah-disclosure.documents-disclosure`, trigger `min-height: 3.5rem`, collapsed by default):
  - Accessible name (`sr-only` `documentDisclosureLabel()`):
    `"${count} ${count === 1 ? 'document' : 'documents'}, ${reviewLabel}${verdict}. ${documentsOpen() ? 'Hide' : 'Show'} documents"`
    where `reviewLabel` is `'reviews loading'` when `busy`, `'reviews not available'` when `!readyDigest()` (including error/carrierless states), else `'no reviews' | '1 review' | 'N reviews'`; `verdict` is `', N revise'` or `', approved'` **only when `readyDigest()` is non-null**.
  - Visible summary (`aria-hidden="true"`): count (`text-base font-semibold tabular-nums`) + ready-only review summary (`no reviews` / `N reviews`, `· ! N revise` in `text-state-need`, `· ✓ approved` in `text-state-done`, or `reviews —` when unavailable; replaced by `ptah-skeleton` while `busy`).
  - **Expanded Documents drawer** (`role="region" aria-label="Task documents"`, `bg-surface-3 border-surface-border-strong rounded-box p-2.5 shadow-[var(--elev-shadow-raised)]`):
    - **Primary document chips** (`.task-chip`, `min-h-6 min-w-6 items-center`): `groupTaskDocuments()` ranking (case-insensitive basename grouping preferring `batches.md` in fallback/carrierless mode; digest-ordered in ready mode), `ptahBadge` chips, ready-only verdict icon + `S·M·m` tabular findings, disabled `unreadable` chips, non-openable omitted.
    - **`+N more` overflow menu**: `.task-chip` trigger (`min-h-6 min-w-6`, `aria-haspopup="menu"`, `aria-expanded`, `aria-controls`, `aria-label="N more task documents"`) + `<ul role="menu" aria-label="More task documents" [hidden]="!menuOpen()">` with `ptahButton variant="ghost" size="xs"` `w-full` (`24 px` height, `tabindex="-1"`, `role="menuitem"`) items, full ArrowUp/ArrowDown/Home/End/Escape/outside-click/focusout handling & focus return to trigger.
    - **Inline document preview** (`role="region" [attr.aria-label]="'Preview of ' + preview.file"`, `bg-surface-1 border-surface-border rounded-lg p-2.5`):
      - Header: monospace filename, `Open` button (`ptahButton variant="ghost" size="xs"`, shown ONLY on `preview.status === 'ready' && reader.canOpen`), close `×` button (`ptahIconButton variant="ghost" size="xs"`, exact `24×24 px` via `.btn-xs.btn-square`).
      - Excerpt: front-matter-stripped, capped at **12 lines and 1,500 characters** (`documentExcerpt`), `'No content'` when empty.
      - **Verify-before-Open**: `SessionTaskReader.openDocument()` ALWAYS validates recognized documents through `tasks:readFolderMarkdown` on the resolved root before invoking `FILE_LINK_OPENER.open({ path, workspaceRoot, origin })`.
      - Open failure renders `<p [id]="openErrorId" role="alert" class="text-[11px] text-state-err">` wired via `aria-describedby` on `Open`.
      - `Escape` closes the overflow menu first, then the inline preview.
- **Folders disclosure tile** (`ptah-disclosure.folders-disclosure`, trigger `min-height: 3.5rem`, collapsed by default; rendered only when `readyDigest()?.directories.length > 0`, else disabled placeholder `"Folders loading"` / `"Folders not available"` when `busy || failed`):
  - Accessible name (`sr-only` `folderDisclosureLabel()`):
    `"${foldersOmitted ? 'at least ' : ''}${count} ${count === 1 ? 'folder' : 'folders'}, ${files ? (files.lowerBound ? 'at least ' : '') + files.total + ' file(s)' : 'file count not available'}. ${foldersOpen() ? 'Hide' : 'Show'} folders"`
  - **Skipped vs counted zero folder totals** (`hasFolderCount(folder)` = `folder.counted !== false && folder.files != null`):
    - A skipped listing (`counted === false` or `files == null`) displays `not counted` in the list and yields `—` (`file count not available`) in the tile summary when no lower-bound count is established.
    - A counted empty folder (`counted !== false && files === 0`) or older payload without `counted` preserves the real zero (`0 files` or `≥0 files` when lower-bounded).
  - Expanded Folders drawer (`role="region" aria-label="Task folders, file counts only"`): read-only list of `folder/`, optional `md` / `img` breakdown, and `files` count or `not counted`.

---

## 4. States & Behavioral Contracts

### 4.1 Loaded (Main Checkout)
Full card (§3.2, Slots 1–4, 6–8, 10; Slot 5 omitted on plain `main` unless `otherWorktreeCount > 0`).

### 4.2 Worktree Task
Same card as Loaded, with **Slot 5** visible:
- Interactive `info` outline branch pill (`GitBranch` + `feat/task-sibling-worktrees` or folder basename when detached) with wrapped path reveal on `:focus-visible` or click/Enter.
- Optional `"also in N worktrees"` neutral outline button beside it ONLY when `described.listed && !anyUnreadable && otherWorktreeCount > 0`, with keyboard/click-accessible non-hover list of sibling labels (`entry.branch ?? basenameOf(entry.path)`).
- Background 30 s worktree refresh (`WORKTREE_REFRESH_MS`), tab reselect, and `visibilitychange` refresh continue silently without flashing skeletons.

### 4.3 Loading & Refresh
- **Initial loading**: Card container (`bg-surface-2`), outer section `aria-busy="true"`, header shows skeleton status pill + monospace `data-testid="task-id"`, body shows 2-line title skeleton, meta badge skeletons, unavailable meter skeleton, 2×2 stat skeletons, `0` documents + skeleton, disabled `Folders loading`.
- **Refresh of an already-loaded task**: Held title, untinted outline status pill, worktree strip, and **document chips stay rendered and interactive/usable** while stat values and disclosure review summary show `ptah-skeleton` (`inspector-task-section.component.spec.ts` refresh parity).

### 4.4 Linked-but-not-found (`state.status === 'unknown'` — Absence Variants)

Replaces the two-line dead end with an actionable absence card (`bg-surface-2`, `border-surface-border`, `rounded-box`, `p-2.5`, `data-testid="task-absent"`). Single `Open board` button stays in the section header (§3.1) — **not duplicated** inside the card body.

When `tasks:getDigest` succeeds with `{ digest: null }`, `SessionTaskReader` runs **one** `tasks:listFolderEntries({ workspaceRoot: link.workspaceRoot ?? undefined, taskId, directory: '' })` against the **exact same resolved root** and classifies the result into a typed local outcome (`TaskNullDigestOutcome`, see §8 Batch B2):

| Variant | Condition | Header Pill (untinted outline) | Headline | Detail | Context Well (`bg-surface-1`) | Actions in Card |
| --- | --- | --- | --- | --- | --- | --- |
| **4.4a Carrierless folder (Bug B)** | Validated `ready` listing (`taskId` & `directory === ''` match) with **no** top-level file `name === 'task.md'` | `No task.md` (`warn`) | `Task folder found · task.md missing` | `Task metadata and statistics are unavailable without task.md.` (+ Slot 5 worktree source strip if read from worktree) | *(none — Documents drawer below is the evidence)* | `Re-check` + **Slot 10 Documents drawer** (with preview & verify-before-Open!) |
| **4.4b Folder present, digest null** | Validated `ready` listing **with** top-level file `name === 'task.md'` | `Unreadable` (`warn`) | `Task folder could not be read` | `The folder exists in <where>, but task metadata could not be read.` | **Last known location**: `<where>` (`font-mono`) | `Re-check` + **Slot 10 Documents drawer** |
| **4.4c Confirmed missing (`N > 0` worktrees)** | `lead.missing === true` & `lead.searchedWorktrees > 0` & listing not `ready` | `Missing` (`warn`) | `Task folder not found` | `The folder may have been deleted or renamed.` | **Searched**: `• Open checkout (.ptah/specs)` / `• N eligible worktree(s)` (`tabular-nums`) | `Re-check` |
| **4.4d Confirmed missing (`0` worktrees)** | `lead.missing === true` & `lead.searchedWorktrees === 0` & listing not `ready` | `Missing` (`warn`) | `Task folder not found in this checkout` | `No other eligible worktrees were registered. The folder may have been deleted or renamed.` | **Searched**: `• Open checkout (.ptah/specs)` / `• 0 eligible worktrees registered` | `Re-check` |
| **4.4e Confirmed missing (count absent / older host)** | `lead.missing === true` & `lead.searchedWorktrees === undefined` & listing not `ready` | `Missing` (`warn`) | `Task folder not found` *(no claim of "any worktree" or "all worktrees")* | `The folder may have been deleted or renamed.` | *(omitted — never overclaims unverified worktrees)* | `Re-check` |
| **4.4f Search incomplete (unresolved link)** | `!lead.missing && !lead.resolution` & listing not `ready` | `Unlocated` (`warn`) | `Task folder could not be located` | `The search did not complete, so the folder may still exist.` | **Search incomplete** *(neutral copy — never guesses index vs git vs unreadable worktree vs missing resolver)* | `Re-check` |
| **4.4g Stale positive — folder missing** | `lead.resolution` present & `outcome === 'listing-missing'` | `Unreadable` (`warn`) | `Task folder could not be read` | `It was found in <where>, and may have been moved or deleted since.` | **Last known location** *(kept separate from `Searched`)*: `<where>` (`font-mono`) | `Re-check` |
| **4.4h Listing unreadable / rejected / too_many / failed** | `outcome` is `'listing-unreadable' \| 'listing-rejected' \| 'listing-too-many' \| 'listing-failed'` | `Unreadable` (`warn`) | `Task folder could not be read` | Specific non-carrierless cause: unreadable (`permission or filesystem error`), rejected (`blocked by workspace containment`), too_many (`too many entries to list safely`), failed (`host could not check the folder`). Never says `task.md missing`. | **Last known location** (if `lead.resolution` present) or **Search incomplete** (if unresolved) | `Re-check` |

- **Carrierless folder (`4.4a`) details**:
  - Uses `data-testid="task-carrier-missing"` (in addition to card wrapper) so tests assert it distinctly from `task-absent`.
  - Extracts top-level files using the existing exact filter (`entry.kind === 'file' && typeof entry.name === 'string' && isReadableTaskFolderMarkdownName(entry.name)`), preserving containment, Markdown eligibility, `groupTaskDocuments()` case-insensitive basename grouping preferring `batches.md`, 12-line / 1,500-char preview cap, and `tasks:readFolderMarkdown` verification before `FILE_LINK_OPENER.open()` on the same resolved root.
  - Metadata (title, status, type, estimate, executor, labels, progress meter, 4 stat tiles, Folders disclosure) is unavailable and omitted.
  - If the folder is valid and empty (0 readable Markdown files, no `task.md`), the Documents drawer still renders with count `0` and `"No documents yet"` when expanded.

### 4.5 Session-Scoped `Re-check` Contract (Bug A — Freshness, Ownership & Failure)

Clicking **`Re-check`** (`ptahButton variant="secondary" size="xs"`, `RefreshCw` `12px` icon, `aria-label="Re-check task folder"`, `[attr.aria-disabled]="reader.rechecking() ? 'true' : null"`) executes `SessionTaskReader.recheck()`:

1. **Additive backend fresh-resolution flag**:
   - `SessionGetOrganizationParams` gains optional `refreshTaskLinks?: boolean` (default `false` — preserves existing behavior for all other callers).
   - When `refreshTaskLinks === true`, `SessionOrganizationRpcHandlers.registerGetOrganization()` passes `{ refresh: true }` to `withMissingTasks()` → `TaskLinkResolver.resolve(workspaceRoot, links, { refresh: true })`.
   - `TaskLinkResolver.resolve(..., { refresh: true })` runs `visibility.describeWorktrees(workspaceRoot, { refresh: true })` on its **first** pass (and skips the redundant second retry), ensuring incomplete scans (`undefined`), missing links, AND stale positives (moved/deleted within 60 s) all receive fresh host resolution.
2. **Session-scoped cache override & superseding (`SessionOrganizationCache`)**:
   - `SessionOrganizationCache` tracks a monotonic `listEpoch` (incremented whenever `ChatStore.sessions()` changes) and a per-entry `pushEpoch` (incremented whenever `onOrganizationChanged([sessionId])` fires).
   - `SessionOrganizationCache.refreshOrganization(sessionId: string)` captures `(startListEpoch, startPushEpoch, reqSeq)` and calls `session:getOrganization({ sessionId, refreshTaskLinks: true })`.
   - On success (`ok: true`), ONLY if `this.entries.get(sessionId) === entry` AND `currentListEpoch === startListEpoch` AND `entry.pushEpoch === startPushEpoch` AND `reqSeq === entry.refreshSeq`: sets `entry.override = { summary, listEpoch: startListEpoch, pushEpoch: startPushEpoch }`.
   - `entry.view` precedence: if `!chatStore.organizationAvailable()` return `null`; else if `entry.override` matches current `(listEpoch, pushEpoch)` return `entry.override.summary` (**superseding** the stale `loadedRows().get(sessionId)` row); else return `loadedRows().get(sessionId) ?? entry.fetched()`.
   - Any subsequent `session:list` update (`listEpoch` advances) or `session:organizationChanged` push (`pushEpoch` advances) automatically invalidates `entry.override` and cancels any older in-flight `refreshOrganization` write, so fresher list/push data always wins!
3. **Reader orchestration, forced single digest read & stale-response guards (`SessionTaskReader.recheck()`)**:
   - No-op if already `destroyed` or `!sessionId` or `!tabId` (or if already `rechecking()`, ignoring double-click while keeping focus on the button).
   - Captures `(targetTabId, targetSessionId, myRecheckSeq = ++this.recheckSequence)`.
   - Sets `_rechecking.set(true)`, clears `_recheckError.set(null)`, announces `"Re-checking task folder…"`.
   - Awaits `organizationCache.refreshOrganization(targetSessionId)`.
   - **Guard 1 (other session / tab switch / older click)**: if `destroyed` OR `myRecheckSeq !== this.recheckSequence` OR current tab's `tabId !== targetTabId` OR `claudeSessionId !== targetSessionId`, abort silently without touching state.
   - **On refresh failure (`ok: false`)**:
     - **Preserve last usable data**: do NOT clear `result()` or overwrite `override`; existing card, absence info, and held documents remain intact.
     - Set `_rechecking.set(false)` and `_recheckError.set('Could not re-check task folder. Try again.')` rendered inline in the card with visible retry feedback (`text-[11px] text-state-err`) and announced via the `role="status"` live region.
   - **On refresh success (`ok: true`)**:
     - `this.link()` recomputes synchronously from the fresh override (if the link became `null` — e.g. task was unlinked — finish cleanly with `_rechecking.set(false)`).
     - **Forced single digest read on returned root even when `sameLink` is `true`**: advance a monotonic `readSequence` (`++this.readSequence`) so any older in-flight digest read (started *before* the re-check click, or for an older link/session) is ignored when it resolves, and execute **one** `this.read(false, { forceSequence: this.readSequence })` against the returned `link.workspaceRoot`! (If `this.link()` changed, suppress the duplicate effect-triggered read for the same `recheckSequence` so exactly **one** `tasks:getDigest` RPC fires.)
     - Clear `_rechecking.set(false)` when that digest read finishes (guarded by `myRecheckSeq`).
     - Announce the settled outcome in `role="status"`: `"Task folder loaded"` / `"Task folder found, task.md missing"` / `"Task folder still not found"` / `"Task statistics unavailable"`.
     - **Focus management**: because `Re-check` uses `aria-disabled="true"` (not native `disabled`) during flight, keyboard focus stays on `Re-check` if the card remains in absence/carrierless state; if the card transitions to Loaded (removing the `Re-check` button), move focus to the section heading (`headingEl.focus()`) so focus never drops to `document.body`.

### 4.6 Digest Error State (`state.status === 'error'`)
- Card shows held identity (or `data-testid="task-id"` when `data.task === null`), Slot 9 inline `role="status"` banner (`"Task statistics unavailable"` + `Retry`), and Slot 10 Documents drawer populated with fallback top-level Markdown chips (opening & previewing without task metadata). Held review verdicts are suppressed.

### 4.7 No Task Linked (**Prototype-Only — Not Shipped in This Release**)
- **Not shipped in production** (see Decision D5 & `parity-inventory.md` Row 1).
- **Why**: `SessionTaskReader.link()` (`session-task-reader.ts:216-240`) returns `null` identically when `organizationAvailable()` is `false`, when `organizationFor(sessionId)()` is still loading/unknown, when a tab is an unpersisted draft, and when `tasks.length === 0`. A single `null` guard cannot distinguish "confirmed unlinked" from "organization unknown or unavailable", and existing specs pin rendering nothing without a linked task.
- Kept in `prototype/index.html` (explicitly badged `"Prototype preview only — not shipped"`) as a future visual reference if product later adds an explicit opt-in and a distinct `"confirmed-unlinked"` reader state.

---

## 5. Tokens, Typography & Contrast (WCAG 2.2 AA)

### 5.1 Real Theme Color Values & Verified Composited Contrast Ratios

All values extracted verbatim from `apps/ptah-extension-webview/tailwind.config.js`, `apps/ptah-extension-webview/src/styles.css`, and `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`. Ratios below are exact WCAG 2.1/2.2 relative-luminance calculations after OKLCH→sRGB conversion and sRGB alpha compositing over `surface-2` (`#1a1a20` dark; `#efeae6` light) and `surface-1` (`#19191f` dark; `#f0ece8` light).

| Token | `anubis` (Dark) | `anubis-light` (Light) | Source |
| --- | --- | --- | --- |
| `--b1` / `bg-base-100` | `#131317` | `oklch(97.788% 0.004 56.375)` (`#faf7f5`) | `tailwind.config.js:193, 271` |
| `--surface-1` (`88% b2 + 12% b1`) | `#19191f` | `#f0ece8` | `styles.css:248` |
| `--surface-2` (`b2`) | `#1a1a20` | `oklch(93.982% 0.007 61.449)` (`#efeae6`) | `tailwind.config.js:194, 272`; `styles.css:249` |
| `--surface-3` (`86% b3 + 14% b2`) | `#23232e` | `#e8e3e0` | `tailwind.config.js:195, 273`; `styles.css:250` |
| `--surface-border` (`14% bc`) | `color-mix(in oklch, #e8e6e1 14%, transparent)` | `color-mix(in oklch, #291334 14%, transparent)` | `styles.css:251` |
| `--surface-border-strong` (`22% bc`) | `color-mix(in oklch, #e8e6e1 22%, transparent)` | `color-mix(in oklch, #291334 22%, transparent)` | `styles.css:252` |
| `text-base-content` (`--bc`) | `#e8e6e1` (**13.89:1** on `s2`, **14.01:1** on `s1`) | `oklch(23.574% 0.066 313.189)` (`#291334`, **14.21:1** on `s2`, **14.41:1** on `s1`) | `tailwind.config.js:196, 274` |
| `text-base-content-muted` (`--bcm`) | `oklch(66.51% 0.0074 31.09)` (`#989291`, **5.66:1** on `s2`, **5.71:1** on `s1`) | `oklch(48.96% 0.0448 348.48)` (`#745665`, **5.39:1** on `s2`, **5.46:1** on `s1`) | `tailwind.config.js:201, 279` |
| `--state-ink-run` (`info`) | `#3b82f6` (**4.71:1** untinted on `s2` ✅; 4.19:1 on 10% tint `#1d2435` ❌) | `#2a56c6` (**5.42:1** untinted on `s2` ✅; 4.71:1 on 10% tint `#dbdbe3` ✅) | `tailwind.config.js:202, 280` |
| `--state-ink-need` (`warn`) | `#f97316` (**6.18:1** untinted on `s2` ✅; 5.40:1 on 10% tint `#30231f` ✅) | `#8f5200` (**5.21:1** untinted on `s2` ✅; 4.55:1 on 10% tint `#e5dbcf` ✅) | `tailwind.config.js:203, 281` |
| `--state-ink-err` (`err`) | `#ef4444` (**4.60:1** untinted on `s2` ✅; 4.18:1 on 10% tint `#2f1e24` ❌) | `#b4232a` (**5.47:1** untinted on `s2` ✅; 4.68:1 on 10% tint `#e9d6d4` ✅) | `tailwind.config.js:204, 282` |
| `--state-ink-done` (`ok`) | `#16a34a` (**5.25:1** untinted on `s2` ✅; 4.66:1 on 10% tint `#1a2824` ✅) | `#13713a` (**5.10:1** untinted on `s2` ✅; **4.45:1** on 10% tint `#d9ded5` ❌) | `tailwind.config.js:205, 283` |
| `--ptah-badge-accent-ink` | `#d4af37` (**8.24:1** on `s2`; **6.89:1** on 10% tint) | `oklch(48% 0.12 70)` (`#874e00`, **5.61:1** on `s2`; **4.88:1** on 10% tint) | `styles.css:68, 142`; `ptah-tokens.css:288-292` |
| `--ptah-focus-ring-color` | Default `var(--glass-focus, oklch(var(--p)))`: glass off → `#2563eb` (**3.35:1** on `s2`, **3.38:1** on `s1`, passes AA 3:1 UI); glass on → `--glass-focus: oklch(var(--bc))` = `#e8e6e1` (**13.89:1** on `s2`) | Light non-glass override (`:root[data-theme='anubis-light']:not([data-glass='on'])`) → `oklch(48% 0.11 181)` (`#007161`, **4.99:1** on `s2`, **5.06:1** on `s1`); glass on → `--glass-focus: oklch(var(--bc))` = `#291334` (**14.21:1** on `s2`) | `ptah-tokens.css:259, 327-328`; `styles.css:3015, 3054` |
| `--rounded-box` | `0.75rem` (`12px`) | `1rem` (`16px`) | `tailwind.config.js:230, 304` |
| `--rounded-badge` | `0.25rem` (`4px`) | `1rem` (`16px`) | `tailwind.config.js:232, 306` |

### 5.2 Contrast & Visual Rules
- **Untinted outline status pills (Finding 7 fix)**: Because a 10% OKLCH self-tint over `surface-2` drops `done` (`#13713a`) to **4.45:1** in `anubis-light` and drops `run` (`#3b82f6` → **4.19:1**) and `err` (`#ef4444` → **4.18:1**) in `anubis` dark, **all inspector status pills use `bg-transparent` with `60%` ink border**, guaranteeing **≥ 4.60:1** in dark and **≥ 5.10:1** in light for every status.
- **Never use `text-base-content/NN` alpha utilities** (`no-alpha-base-content.spec.ts` forbids them); always use `text-base-content-muted` (`--bcm`).
- **`merged (git)` badge stays `appearance="outline"`** (`TaskCardBadgesComponent`, `task-card-badges.component.ts:138-146`). Reused `TaskCardBadgesComponent` type badges keep their existing shared implementation from `tasks-ui`.
- **Label chips** reuse `labelChipClass()` (`bg-*-100 text-*-800 border-*-700`), passing ≥ 6.38:1 text contrast and ≥ 4.70:1 border contrast in both themes (`task-presentation.ts:150-210`).
- **Tabular numerals**: `tabular-nums` applied to every counter, ratio, findings triple, searched/duplicate worktree count, and timestamp.
- **Typography**: `font-sans` (`Inter, system-ui, -apple-system, sans-serif`) for UI copy; `font-mono` (`JetBrains Mono, Fira Code, Menlo, monospace`) for task IDs, branch names, file/folder names, paths, and estimate letters.

---

## 6. Accessibility, Target Sizes & Keyboard Interaction

### 6.1 Landmarks, Non-Color Cues & Reduced Motion
- **Landmarks**: Outer `<ptah-surface-section>` keeps `role="region"`, `[attr.aria-labelledby]="headingId"`, `[attr.aria-busy]="busy ? 'true' : null"`. Digest failure strip uses `role="status"`; `Re-check` status uses a polite `role="status"` live region; open-document errors use `role="alert"` wired via `aria-describedby`.
- **Non-color cues (WCAG 1.4.1)**: Status pill pairs shape icon + word; type badge pairs glyph + word; estimate badge pairs tick bars + letter; review verdicts pair icon + word; pending decisions pair `CircleAlert` + number.
- **Reduced motion**: Respects `prefers-reduced-motion: reduce` (no spinning/pulsing animations; `ptah-meter` keeps `[animate]="false"`).

### 6.2 Target Size Verification Table (WCAG 2.2 SC 2.5.8 — Width × Height ≥ 24×24 px)

Every interactive control in the redesigned section meets the `24×24 px` floor in **both** width and height (to be verified rendered in Electron at `280 px` and `320 px` during visual review):

| Interactive Control | CSS / Directive | Min Height | Min Width |
| --- | --- | --- | --- |
| `Open board` (section header, sole board button) | `ptahButton variant="ghost" size="xs"` | `24 px` (`--ptah-control-h-xs`) | `≥ 84 px` (icon + label) |
| `Re-check` (absence / carrierless card) | `ptahButton variant="secondary" size="xs"` | `24 px` | `≥ 76 px` (icon + label) |
| `Retry` (digest error / preview error) | `ptahButton variant="ghost" size="xs"` | `24 px` | `≥ 44 px` |
| Worktree branch badge (`data-testid="task-source"`) | `<button class="task-source min-h-6 min-w-6">` | `24 px` | `≥ 64 px` |
| `"also in N worktrees"` pill | `<button class="task-chip min-h-6 min-w-6">` | `24 px` | `≥ 92 px` |
| `+N related` toggle | `<button class="task-chip min-h-6 min-w-6">` | `24 px` | `≥ 68 px` |
| **Documents disclosure trigger** | `ptah-disclosure.documents-disclosure > div:first-child > button` | `56 px` (`min-h-[3.5rem]`) | `≥ 116 px` (half/full card width) |
| **Folders disclosure trigger** | `ptah-disclosure.folders-disclosure > div:first-child > button` | `56 px` (`min-h-[3.5rem]`) | `≥ 116 px` (half card width) |
| **Primary document chips** | `<button class="task-chip min-h-6 min-w-6 items-center">` | `24 px` | `≥ 56 px` |
| **`+N more` menu trigger** | `<button class="task-chip min-h-6 min-w-6 items-center">` | `24 px` | `≥ 56 px` |
| **`+N more` menu items** (`role="menuitem"`) | `ptahButton variant="ghost" size="xs" class="w-full"` | `24 px` | `100%` of menu (`≥ 140 px`) |
| Preview `Open` button | `ptahButton variant="ghost" size="xs"` | `24 px` | `≥ 44 px` |
| Preview close `×` (icon-only) | `ptahIconButton variant="ghost" size="xs"` (`.btn-xs.btn-square`) | `24 px` (`--ptah-control-h-xs`) | `24 px` (`--ptah-control-h-xs`) |

### 6.3 Keyboard Navigation & Focus Return
- **Worktree path reveal without hover or clipping**: Focusing or clicking `data-testid="task-source"` reveals `data-testid="task-source-detail"` with `whitespace-normal break-all` (full wrapped path, zero ellipsis truncation).
- **Duplicate worktrees without hover**: Focusing or clicking `data-testid="task-other-worktrees"` reveals `data-testid="task-other-worktrees-detail"` with `whitespace-normal break-words` listing all sibling branch/folder labels.
- **`+N more` menu**: Keeps roving ArrowUp/ArrowDown/Home/End navigation, `tabindex="-1"` menu items, and Escape / outside-click / focusout dismissal with focus restoration to `#documentsToggle`.
- **`Escape` hierarchy**: Closes the open `+N more` menu first, then the inline document preview.
- **`Re-check` focus & announcement**: Uses `aria-disabled="true"` (rather than native `disabled`) during flight so focus never jumps away; if the state transitions to Loaded (unmounting `Re-check`), moves focus to `<h3 [id]="headingId" tabindex="-1">`; announces start, result, or failure in `role="status"`.

---

## 7. Decisions

| # | Decision | Options Considered | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| D1 | **Re-export only `TaskCardBadgesComponent` and `labelChipClass` from `@ptah-extension/tasks-ui/presentation`** and clarify the barrel header comment. | (A) Import bare `@ptah-extension/tasks-ui`; (B) Duplicate badge code in `libs/frontend/chat`; (C) Re-export only the two used leaf symbols from already-exempt `@ptah-extension/tasks-ui/presentation`. | `eslint.config.mjs:237-277, 298-300, 380-388` allows `chat → tasks-ui/presentation` while forbidding bare `@ptah-extension/tasks-ui`. `TaskCardBadgesComponent` is a pure leaf (`task-card-badges.component.ts:1-29`). | Yes (2 barrel lines). |
| D2 | **Keep Lucide shape icons inside an untinted outline status pill** (`bg-transparent`, `60%` ink border). | (A) 10% OKLCH self-tint fill like Kanban; (B) Untinted outline pill for all statuses with Lucide shape icons. | Exact composited contrast math (§5.1) proves 10% self-tint fails WCAG 2.2 AA for `done` in `anubis-light` (`4.45:1`) and for `run` (`4.19:1`) / `err` (`4.18:1`) in `anubis` dark. Untinted outline passes `≥ 4.60:1` dark and `≥ 5.10:1` light across all 6 statuses and preserves WCAG 1.4.1 shape cues. | Yes (CSS class change). |
| D3 | **Move `+N related` out of the collapsed Documents drawer onto the Card Relations strip**, keeping `<ul [id]="relatedId" [hidden]="!relatedOpen()">` always present in DOM when `relatedCount() > 0`. | (A) Keep inside Documents drawer; (B) Surface on card relations strip with present-but-hidden controlled list. | Makes multi-task links visible without expanding Documents while preserving `aria-controls` target integrity (`inspector-task-section.component.spec.ts:943`). | Yes (template move). |
| D4 | **Define `"also in N worktrees"` strictly as distinct, readable, eligible (non-hygiene) worktrees excluding the displayed holder, and omit when 0, unknown, or partial (`!listed \|\| anyUnreadable`).** | (A) Emit count even on partial scan; (B) Omit on partial/unknown scans and populate `otherWorktreeCount` + `otherWorktrees` (branch or detached folder basename) only when complete and `> 0`. | Prevents implying completeness during a partial scan (`task-link-resolver.ts:127-198`) and costs zero extra I/O since `candidates` are already scanned. Display-only updates bypass digest re-reads. | Yes (additive optional fields). |
| D5 | **Keep `"No task linked"` empty card prototype-only (not shipped in this release).** | (A) Ship empty card for `link() === null`; (B) Keep hidden when `link() === null` in production and mark empty card prototype-only. | `SessionTaskReader.link()` (`session-task-reader.ts:216-240`) returns `null` for unlinked, org-unknown, draft tab, and org-unavailable alike; existing specs pin rendering nothing. Shipping requires an explicit opt-in and a separate reader state. | Yes (future opt-in). |
| D6 | **Keep ONE `Open board` button in the section header per card state** (remove duplicate board button from absence card body; omit Start/Isolate actions). | (A) Put `Open Tasks board` in both header and absence body; (B) Single `Open board` button in header with accessible name containing `"Open board"`. | Eliminates duplicate identical controls (Finding 8) and keeps WCAG 2.5.3 Label in Name intact. Start/Isolate would spawn duplicate sessions. | Yes (template-only). |
| D7 | **Defer child rollup explicitly out of this release.** | (A) Extend `TaskDigest` with child rollup aggregation; (B) Mark child rollup deferred until digest carries it. | Child rollup is board-derived (`task-card.component.ts:1019-1024`) with no `TaskDigest` field (`task-spec.types.ts:253-293`); keeping `TaskDigest` unchanged keeps B1 focused and safe. | Yes (future additive digest field). |
| D8 | **Include the nested-worktree stale-cache fresh-registration check in Batch B1 (`tasks-rpc.handlers.ts:1642-1645`).** | (A) Leave nested-worktree stale-cache fallthrough unfixed; (B) Add one `findSiblingWorktree(target, true)` check before the `scope: 'open'` fallback for authorized descendants. | Prevents a newly created nested worktree (`.claude-worktrees/*`) from starting an unintended open-scope index/watcher on a stale populated 60 s cache while preserving `isAuthorizedWorkspace` and hygiene-exclusion admission rules. | Yes (3-line guard + focused test). |

---

## 8. Implementation Batches

Two strictly **file-disjoint** batches. Batch **B2** depends on the TypeScript contract exported by Batch **B1** (reproduced verbatim below so B1 and B2 can be implemented against the exact same types without drift).

### Shared TypeScript Contract (Produced by B1, Consumed by B2)

```ts
// File: libs/shared/src/lib/types/session-organization.types.ts

/** Confirmed absence with the count of eligible worktrees searched. */
export interface SessionTaskLinkMissing {
  readonly missing: true;
  /** Number of eligible (non-hygiene) registered worktrees searched in addition to the open checkout. */
  readonly searchedWorktrees: number;
}

export interface SessionTaskLinkSummary {
  taskId: string;
  role: SessionTaskLinkRole;
  source: SessionTaskLinkSource;
  /** Epoch ms the link was created. */
  createdAt: number;
  /**
   * True when the linked task folder exists in none of: the session's
   * worktree, any other eligible registered worktree of the repository, or the
   * open (main) checkout.
   */
  missing: boolean;
  /**
   * Present on confirmed misses from hosts with `TaskLinkResolver`: count of
   * eligible (non-hygiene) registered worktrees checked besides the open
   * checkout (`0` when none were registered). Omitted when `!missing`, on
   * older hosts, or when no resolver ran.
   */
  searchedWorktrees?: number;
  /**
   * Where the folder was found. Absent when the host did not resolve links,
   * when the search was incomplete, or when `missing` is true.
   */
  resolution?: SessionTaskLinkResolution;
}

export interface SessionTaskLinkResolution {
  resolvedFrom: SessionTaskLinkResolvedFrom;
  /** The root that holds the task folder; read the task's documents from here. */
  root: string;
  /** Branch checked out at `root`; null when unknown or detached. */
  branch: string | null;
  /** Number of eligible (non-hygiene) registered worktrees, other than the main root, that were searched. */
  searchedWorktrees: number;
  /**
   * Number of distinct, readable, eligible (non-hygiene) registered worktrees
   * — excluding the displayed holder `root` — that also contain this task
   * folder ID. Omitted when 0, unknown, or when the scan was partial/unreadable.
   */
  otherWorktreeCount?: number;
  /**
   * Display labels for those extra worktree roots (`branch` when checked out,
   * else worktree directory basename for detached HEAD). Same order as
   * candidate scan; omitted whenever `otherWorktreeCount` is omitted.
   */
  otherWorktrees?: readonly string[];
}

export type TaskLinkLookupResult =
  | SessionTaskLinkResolution
  | SessionTaskLinkMissing
  | 'missing'
  | undefined;

export type TaskLinkLookup = (
  taskId: string,
  sessionWorktreePath: string | null,
) => TaskLinkLookupResult;
```

```ts
// File: libs/shared/src/lib/types/rpc/rpc-session.types.ts

export interface SessionGetOrganizationParams {
  /** SDK session UUID. */
  sessionId: string;
  /**
   * When true, bypasses the host's cached worktree scan and forces fresh task
   * link resolution for this session (including incomplete scans and stale
   * positives). Defaults to false (existing behavior).
   */
  refreshTaskLinks?: boolean;
}
```

*(No changes to `TasksGetDigestResult`, `TaskDigest`, `TasksListFolderEntriesResult`, `TasksGetArtifactResult`, or `TasksReadFolderMarkdownResult`.)*

---

### Batch B1 — Backend & Shared Contracts

**Write set (disjoint from B2):**
- `libs/shared/src/lib/types/session-organization.types.ts`
- `libs/shared/src/lib/types/rpc/rpc-session.types.ts`
- `libs/backend/task-specs/src/lib/task-link-resolver.ts`
- `libs/backend/task-specs/src/lib/task-link-resolver.spec.ts`
- `libs/backend/session-organization/src/lib/session-organization.service.ts`
- `libs/backend/session-organization/src/lib/session-organization.service.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.schema.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`

**Implementation requirements:**
1. Update shared types per the contract block above, keeping backward compatibility with `'missing'` lookup callers and older wire payloads where `searchedWorktrees`, `otherWorktreeCount`, `otherWorktrees`, and `refreshTaskLinks` are omitted.
2. In `TaskLinkResolver.resolve(workspaceRoot, links, options?: { readonly refresh?: boolean })`:
   - When `options?.refresh === true`, call `this.visibility.describeWorktrees(workspaceRoot, { refresh: true })` on the first pass and do not run a second redundant refresh.
   - When `mainIds !== null && described.listed && !anyUnreadable` and the task is not found anywhere, emit `{ missing: true, searchedWorktrees }` instead of bare `'missing'`.
   - When a resolution is found (in ANY branch: `worktree`, `main-worktree-removed`, `main`), compute extra copies across `candidates` ONLY when `described.listed && !anyUnreadable`: filter `w => w.entry.unreadable !== true && w.key !== holderKey && w.entry.folderNames.includes(link.taskId)`, deduplicate by `w.key`, and if count > 0 attach `otherWorktreeCount` and `otherWorktrees` (each `entry.branch ?? basenameOf(entry.path)`). When `anyUnreadable` or `!described.listed` or count === 0, omit both fields.
3. Update `toSessionOrganizationSummary()` (`session-organization.service.ts:178-204`) and `SessionOrganizationRpcHandlers.withMissingTasks()` (`session-organization-rpc.handlers.ts:390-429`) to strip any stale `resolution` AND `searchedWorktrees` before mapping:
   - `SessionTaskLinkMissing` → `{ missing: true, searchedWorktrees: link.searchedWorktrees }` (no `resolution`).
   - `'missing'` → `{ missing: true }` (no `searchedWorktrees`, no `resolution` — used by no-resolver open-root fallback).
   - `SessionTaskLinkResolution` → `{ missing: false, resolution: link }` (no top-level `searchedWorktrees`).
   - `undefined` → `{ missing: false }` (neither field).
   - Ensure the enriched mapping applies identically to `session:list`, `session:getOrganization`, and all organization mutation responses calling `withMissingTasks()`.
4. Add `refreshTaskLinks: z.boolean().optional()` to `SessionGetOrganizationParamsSchema` and thread `parsed.refreshTaskLinks === true` into `withMissingTasks(root, summary, { refresh })` in `registerGetOrganization()`.
5. In `TasksRpcHandlers.resolveTaskRoot()` (`tasks-rpc.handlers.ts:1639-1650`), when `target !== null` and `inside === true` (and `!this.isOpenFolder(requested)`), perform one `findSiblingWorktree(target, true)` fresh registration check before falling through to `scope: 'open'`, retaining all `isAuthorizedWorkspace` and `HYGIENE_BRANCH_PREFIX` rules.

**B1 Acceptance Criteria:**
- `TaskLinkResolver` unit tests cover: confirmed miss with `searchedWorktrees: 0` and `searchedWorktrees: N`; incomplete scan (`!listed`, `anyUnreadable`, `mainIds === null`) returning `undefined`; `{ refresh: true }` forcing a fresh scan even for incomplete or previously positive links; `otherWorktreeCount` + `otherWorktrees` (including detached basename) excluding the displayed holder, deduplicated by canonical path, and omitted when `anyUnreadable` or `0` or `!listed`.
- `toSessionOrganizationSummary`, `session:list`, `session:getOrganization` (with and without `refreshTaskLinks`), and mutation handler specs verify consistent mapping, stale-field stripping, no-resolver fallback compatibility, and Zod schema validation.
- `tasks-rpc.handlers.spec.ts` verifies that a nested worktree created while the 60 s visibility cache is already populated is admitted as `scope: 'sibling'` (not `scope: 'open'`) after the fresh registration check, while non-worktree descendants inside the open root still resolve as `scope: 'open'` and hygiene worktrees remain excluded.

---

### Batch B2 — Frontend Presentation, Reader & Cache

**Write set (disjoint from B1):**
- `libs/frontend/tasks-ui/src/presentation.ts`
- `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts`
- `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts`

**Local Frontend Types Introduced in `session-task-reader.ts`:**
```ts
export interface TaskSectionLead {
  readonly taskId: string;
  readonly missing: boolean;
  /** Present on confirmed misses when the host reported eligible worktrees checked (`0` vs `N` vs omitted). */
  readonly searchedWorktrees?: number;
  readonly resolution: SessionTaskLinkResolution | null;
}

export type TaskNullDigestOutcome =
  | 'carrier-missing'
  | 'folder-present-digest-null'
  | 'listing-missing'
  | 'listing-unreadable'
  | 'listing-rejected'
  | 'listing-too-many'
  | 'listing-failed';

export interface TaskSectionData {
  readonly lead: TaskSectionLead;
  readonly digest: TaskDigest | null;
  readonly task: TaskDigest['task'] | null;
  readonly documents: readonly string[];
  /** Non-null only when `tasks:getDigest` succeeded with `{ digest: null }`. */
  readonly nullDigestOutcome: TaskNullDigestOutcome | null;
  readonly related: readonly {
    readonly taskId: string;
    readonly title: string | null;
    readonly status: TaskStatus | null;
  }[];
  // NOTE: deprecated `stage` field REMOVED per User Decision U2.
}
```

**Implementation requirements:**
1. **`libs/frontend/tasks-ui/src/presentation.ts`**: Export `TaskCardBadgesComponent` and `labelChipClass`; update barrel comment to document store-free leaf presentational primitives. Do not import bare `@ptah-extension/tasks-ui` in `libs/frontend/chat`.
2. **`session-organization-cache.store.ts`**: Add `refreshOrganization(sessionId: string): Promise<FetchResult>` calling `session:getOrganization` with `{ sessionId, refreshTaskLinks: true }`, storing a per-session `override` stamped with `(listEpoch, pushEpoch)` that supersedes `loadedRows()` until invalidated by a newer `ChatStore.sessions()` snapshot or `onOrganizationChanged([sessionId])` push, and preserving last usable data on failure.
3. **`session-task-reader.ts`**:
   - Implement `recheck()` + `rechecking` + `recheckError` signals per §4.5 (stale-response guards for other session/tab, older click, and older in-flight digest; forces one digest read on returned root even when `sameLink` is `true`; preserves last usable data on failure).
   - Separate digest request key (`linkKey`) from display-only link metadata (`searchedWorktrees`, `otherWorktreeCount`, `otherWorktrees`, `branch`, `resolvedFrom`) so metadata-only updates reflect immediately in `state().data.lead` without re-fetching `tasks:getDigest` or invalidating preview cache.
   - On `tasks:getDigest` returning `{ digest: null }`, call `tasks:listFolderEntries({ workspaceRoot: link.workspaceRoot ?? undefined, taskId, directory: '' })` on the same root, classify into `TaskNullDigestOutcome`, and on `carrier-missing` (or `folder-present-digest-null`) populate `documents` using the existing `isReadableTaskFolderMarkdownName` filter while keeping preview/Open verification (`tasks:readFolderMarkdown` + `FILE_LINK_OPENER`) intact.
   - Remove `stage` from `TaskSectionData`, `sectionData()`, and all fixtures/specs (U2).
4. **`inspector-task-section.component.ts`**:
   - Implement the Kanban-inspired card layout (§3), untinted outline status pills (§3.2 Slot 1, §5.2), `<ptah-task-card-badges>`, `labelChipClass()` strip, Slot 5 wrapped path reveal + non-hover `"also in N worktrees"` detail, Slot 6 relations + present-but-hidden related `<ul [hidden]>`, Slot 7 progress meter with `progress.source` accessible labels (no `stage` span), Slot 8 2×2 metrics well, Slot 9 error strip with held-verdict suppression, Slot 10 Documents & Folders disclosures with exact accessible names and skipped-vs-counted zero totals, single header `Open board` button, all §4.4 absence/carrierless variants, `Re-check` button with `aria-disabled`, focus return, and polite `role="status"` announcements.
   - Keep `"No task linked"` unshipped (outer `@if (reader.state(); as state)` stays unchanged).

**B2 Acceptance Criteria:**
- ESLint `@nx/enforce-module-boundaries` passes with zero errors (chat imports only `@ptah-extension/tasks-ui/presentation`, never bare `@ptah-extension/tasks-ui`).
- `session-organization-cache.store.spec.ts` covers: `refreshOrganization` superseding a stale loaded `session:list` row, sending `refreshTaskLinks: true`, invalidation by a subsequent `session:list` update or `session:organizationChanged` push, ignoring stale in-flight refreshes, and preserving last usable data on RPC failure.
- `session-task-reader.spec.ts` covers: `recheck()` forcing a digest read even when `sameLink` compares equal; stale-response guards (tab/session switch, older click, older in-flight digest); `recheckError` + preserved data on failure; carrierless folder (`carrier-missing`) populating previewable/openable documents (including empty folder and `folder-present-digest-null`); distinct `listing-missing` / `listing-unreadable` / `listing-rejected` / `listing-too-many` / `listing-failed` outcomes; display-only metadata updates (`otherWorktreeCount`, `searchedWorktrees`) updating `state().data.lead` without firing `tasks:getDigest`; and removal of `stage`.
- `inspector-task-section.component.spec.ts` covers: all 20 kept parity rows (progress source labels, ready-only review summary, held-verdict suppression on failure, fallback-first chips opening without metadata, refresh-time document usability, 1,500-char preview cap, verify-before-Open, related IDs/titles with present-but-hidden `<ul>`, disclosure accessible labels, skipped-vs-counted zero folders), removal of `stage`, untinted outline status pills (including Done), wrapped revealed worktree path + non-hover duplicate worktree detail, single `Open board` button with accessible name containing `"Open board"`, all §4.4 absence/carrierless/search-incomplete states, and `Re-check` announcements + focus management.
- Visual verification in Electron at `280 px` and `320 px` in both `anubis` dark and `anubis-light` light confirms contrast (≥ 4.5:1 text, ≥ 3:1 focus/UI), rendered target sizes (≥ 24×24 px including icon-only `×`, chips, disclosures, and menu items), and keyboard navigation.

---

## 9. Clarifications Needed

None — user decisions U1 and U2 (`context.md`) and all eight cross-side review findings (`design-review.md`) are settled and incorporated above.

## 8.1 Binding addendum after design review r2 (coordinator, 2026-12-09)

Written by the coordinator from `design-review-r2.md`; it overrides any conflicting line above.
Codex verifies the implementation against it in the code review.

**Shared contract already landed (coordinator):** `libs/shared/src/lib/types/session-organization.types.ts`
(`SessionTaskLinkSummary.searchedWorktrees?`, `SessionTaskLinkMissing`,
`SessionTaskLinkResolution.otherWorktreeCount?` / `otherWorktrees?`, `TaskLinkLookupResult`) and
`libs/shared/src/lib/types/rpc/rpc-session.types.ts` (`SessionGetOrganizationParams.refreshTaskLinks?`).
B1 does not edit these two files; B2 consumes them.

**R2-1 Re-check ownership (B2).**
1. The cache's forced refresh returns a three-way result: `{ kind: 'applied', summary }`,
   `{ kind: 'superseded' }` (a list reload, an organization push, or a newer refresh changed the
   session's entry while the RPC was in flight), or `{ kind: 'failed', error }`. A null summary is
   `applied` with "no organization": the reader shows the no-link state, never a stale lead.
2. Ownership advances at click time: each Re-check takes a new attempt token for
   `(tabId, sessionId)`. A tab or session change, including away-and-back, invalidates the token and
   resets the busy state.
3. The forced digest read runs only for an `applied` result whose token is still current, on the
   returned root, even when the link compares equal. `superseded` ends the attempt quietly and keeps
   the newer data. `failed` keeps the last usable data, shows retry feedback and announces it.
4. The digest, the fallback listing and the cleanup (`inFlight` / `dirty` drain in
   `session-task-reader.ts`) are each guarded by the attempt token; an older digest or listing that
   settles during a Re-check is dropped.
5. Tests with deferred promises: a push during refresh; switching away and back; an older digest or
   listing settling during Re-check. Assert the root used, the request count and busy-state cleanup.

**R2-3 Absence precedence (B2), one rule, evaluated in order:**
1. A validated `ready` listing of the resolved root wins: without `task.md` → "Task folder found ·
   task.md missing" with Documents; with `task.md` → folder present, digest unavailable.
2. A listing that is `unreadable`, `rejected`, `too-many` or a transport failure → the specific
   §4.4h failure copy ("could not check the folder"), never a missing/incomplete claim.
3. Only a validated `missing` listing (or no listing call because there is no root) may show the
   confirmed-miss (with `searchedWorktrees` when present), search-incomplete, or last-known-location
   variants.
Tests: a confirmed-miss lead and an unresolved lead, each paired with a rejected listing and with a
transport failure.

**Implementer notes from r2:**
- B1: keep the legacy `'missing'` sentinel; update the resolver's map and retry predicate
  (`task-link-resolver.ts` ~98–122); map fields in both adapters, stripping stale fields on the
  open-index-only fallback. The nested-worktree test asserts that hygiene roots are excluded from
  **sibling** admission; an authorized descendant may still use open scope.
- B2: also remove the second `TaskSectionData.stage` in
  `libs/frontend/chat/src/lib/services/session-inspector/session-inspector.types.ts` (~90–100;
  re-exported by that folder's `index.ts`) — add both files to B2's write set. Change the blanket
  `unknown` rejection in `session-task-reader.ts` (~418–466) for the two folder-present outcomes,
  keep same-root/task ownership, verify the file again before Open, and exercise the real opener
  in the carrierless test.
