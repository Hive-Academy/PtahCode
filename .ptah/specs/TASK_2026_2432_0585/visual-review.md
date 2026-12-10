# Visual Review — PR #1741 (P5b: Sibling-Worktree Task Rows)

Verdict: REVISE

**Score:** 6 / 10 — Kanban board cards render sibling rows, worktree badges, tabular-numeral `"also in N worktrees"` badges, and disabled Start controls cleanly with strong contrast (13.89:1 / 14.21:1) and zero card/column overflow in both dark and light themes. Held out of the 7–8 band by four Moderate defects found in the live Electron app: literal `title="null"` tooltips on all 154 open-root startable cards and open-root detail headers, missing disabled styling on List-view dropdown items (`Start isolated` / `Assign to agent…`), omitted worktree / `"also in N worktrees"` badges in List view, and contradictory `"This card shows the copy in this checkout."` copy on sibling cards that exist in multiple sibling worktrees. Above the 3–4 band because core routing, Start gating, board layout, and dark/light contrast are sound.

## Build & Environment Checked

- **Task:** `TASK_2026_2432_0585` (PR #1741, Phase 0 P5b)
- **Worktree under test:** `C:\projects\PtahCode\.claude-worktrees\task-sibling-worktrees`
- **Branch:** `feat/task-sibling-worktrees`
- **Commit checked:** `399cfd9411` (`2026-12-09T18:09:18+02:00`, 2-line comment follow-up atop `58d8801ebe` `2026-12-09T17:39:53+02:00`)
- **Open workspace tested:** `C:\projects\PtahCode` (main checkout, `main` @ `4fc122d8dc`, 532 total tasks rendered: 463 open-root + 69 sibling-only tasks across 7 sibling worktrees)
- **Host:** Electron desktop app (`Electron/44.4.3`, `Chrome/152.0.7977.130`), launched via `apps/ptah-electron/scripts/launch.js --remote-debugging-port=9333` with `PTAH_NO_DEVTOOLS=1` and driven over CDP with `playwright-core` (read-only).
- **Build logs:** `.ptah/tmp/p5b-visual-build.log` (full `rebuild-native`, `nx build-dev ptah-electron`, `copy-wasm`, `nx copy-renderer-dev ptah-electron` under `scripts/verify.mjs --exec`) and `.ptah/tmp/p5b-visual-build-main.log` (`nx build-dev ptah-electron` after `399cfd9411`).
- **Build freshness check (all strictly newer than HEAD `2026-12-09T18:09:18+02:00`):**
  - `dist/apps/ptah-electron/main.mjs` — `2026-12-09T18:11:34+02:00` (`newerThanHead=True`)
  - `dist/apps/ptah-electron/preload.js` — `2026-12-09T18:11:42+02:00` (`newerThanHead=True`)
  - `dist/apps/ptah-electron/worker-host.mjs` — `2026-12-09T18:13:01+02:00` (`newerThanHead=True`)
  - `dist/apps/ptah-electron/renderer/index.html` — `2026-12-09T18:10:10+02:00` (`newerThanHead=True`)
- **Viewports & themes checked:** `1440×900` (DPR 1) in `anubis` (dark) and `anubis-light` (light); `1024×900` (DPR 1) in `anubis` (dark).
- **Skills availability:** `ui-ux-designer` and `angular-frontend-patterns` are not listed in the host skill catalogue (unavailable). Proceeded using the repository's approved `design-spec.md` §3.4 & §5 (`C:\projects\PtahCode\.ptah\specs\TASK_2026_2412_64ac\design-spec.md`), component sources, and measured WCAG 2.2 AA contrast.

## Checks (a–f)

| Check | Requirement | Result | Evidence | Screenshot(s) |
|---|---|---|---|---|
| **a** | Sibling rows appear for tasks that exist only in a sibling worktree, with the worktree branch badge | **FAIL** (Kanban: Pass; List view: Fail) | **Kanban:** 69 sibling-only cards rendered (e.g. `TASK_2026_2434_eb52`, `TASK_2026_2433_642b`, `TASK_2026_2432_0585`, `TASK_2026_2430_7576`, `TASK_2026_2399_c5bf`) with neutral outline `GitBranch` badge (`[data-testid="task-card-worktree"]`) showing branch name (`feat/task-retirement-queue`, `docs/api-key-harness-research`, `fix/stale-wakeup-live-work`). **List view:** sibling rows appear (e.g. `TASK_2026_2434_eb52`, `TASK_2026_2433_642b`, `TASK_2026_2432_0585`), but NO worktree branch badge is rendered (`hasWorktreeBadge: false` on all sibling rows), so startable rows display `"Open this worktree to start the task."` without naming which worktree (Defect #1). | `screenshots/board-dark.png`, `screenshots/board-light.png`, `screenshots/sibling-card-dark.png`, `screenshots/sibling-card-light.png`, `screenshots/list-view-dark.png`, `screenshots/list-view-light.png` |
| **b** | `"also in N worktrees"` badge where a task has copies in several checkouts; count uses tabular numbers and has an accessible name | **FAIL** (Tabular nums & open-root copy: Pass; sibling-card copy & List view: Fail) | 465 cards display `[data-testid="task-card-sibling-copies"]` (singular `"also in 1 worktree"` on `TASK_2026_2434_eb52` / `TASK_2026_2432_0585`; plural `"also in 2 worktrees"` on `TASK_2026_2431_9b4b`, `"also in 5 worktrees"` on `TASK_2026_2412_64ac` / `TASK_2026_2420_ca52`, `"also in 6 worktrees"` on `TASK_2026_2390_3e94`). `[data-testid="task-card-sibling-copies-count"]` has computed `font-variant-numeric: tabular-nums`. Badge has `role="note"` and full `aria-label`. **However:** (1) on sibling cards with another sibling copy (`TASK_2026_2434_eb52`, `TASK_2026_2432_0585`), `aria-label`/`title` falsely says `"This card shows the copy in this checkout."` (Defect #3); (2) List view omits the badge completely (Defect #1). | `screenshots/open-card-copies-dark.png`, `screenshots/open-card-copies-light.png`, `screenshots/sibling-card-dark.png`, `screenshots/sibling-card-light.png`, `screenshots/list-view-dark.png` |
| **c** | On sibling rows, Start / Start isolated / Assign are disabled with visible reason `"Open this worktree to start the task."` (card AND list view), and `"Start in chat"` is disabled in the detail header of a sibling task | **FAIL** (Functional disabling & reason text: Pass; List dropdown visual state: Fail) | **Card:** Isolate switch, Start button, and Assign button all have `disabled: true`, `aria-describedby` pointing to visible `<p data-testid="task-card-start-disabled-reason">Open this worktree to start the task.</p>`, and no assign dropdown `<ul>`. **List view:** Start (`task-row-start`), Start isolated (`task-row-start-isolated`), and Assign (`task-row-assign`) all have `disabled: true`, `aria-describedby` → `<p data-testid="task-row-start-disabled-reason">Open this worktree to start the task.</p>`, and no `<details>` submenu — **but** inside the `Task actions` dropdown, disabled `Start isolated` and `Assign to agent…` have `opacity: 1` and full primary text color, visually indistinguishable from enabled status items (Defect #2). **Detail header (`TASK_2026_2434_eb52`):** `Start in chat` (`task-detail-start`) has `disabled: true`, `aria-describedby` → `<p data-testid="task-detail-start-disabled-reason">Open this worktree to start the task.</p>` (minor alignment issue: Defect #5). | `screenshots/sibling-card-dark.png`, `screenshots/sibling-card-light.png`, `screenshots/list-view-dark.png`, `screenshots/list-view-light.png`, `screenshots/list-view-menu-dark.png`, `screenshots/list-view-menu-light.png`, `screenshots/detail-header-sibling-dark.png`, `screenshots/detail-header-sibling-light.png` |
| **d** | Open-root rows are unchanged: their Start is enabled | **FAIL** (Enabled state: Pass; unintended `title="null"` regression: Fail) | All 154 open-root startable cards (`openStartEnabledCount: 154, openStartDisabledCount: 0`), open-root list rows (`TASK_2026_2431_9b4b`, `TASK_2026_2420_ca52`), and open-root detail header (`TASK_2026_2431_9b4b`) keep `Start` / `Start in chat` enabled (`disabled: false`, no disabled reason). **Regression:** Angular property binding `[title]="isSibling() ? siblingStartDisabledReason : null"` renders literal `title="null"` on all 154 open-root card start groups, all 154 open-root card Start buttons, and the open-root detail header's `Start in chat` button (Defect #4). | `screenshots/open-card-copies-dark.png`, `screenshots/open-card-copies-light.png`, `screenshots/list-view-dark.png`, `screenshots/list-view-light.png` |
| **e** | No layout breakage: overflow, clipped badges, contrast in both themes | **PASS** (with Defect #2 disabled-menu contrast/cue & Defect #5 header alignment tracked separately) | **Overflow/clipping (1440×900 & 1024×900):** `0` cards overflow their column, `0` cards have horizontal scroll, `0` child elements overflow cards, `0` `"also in N worktrees"` badges clipped, `0` list-row or detail-header overflows. Long branch names (e.g. `feat/task-retirement-queue`) cleanly ellipsize inside `.ptah-badge-text` (`feat/task-retirement-que…`) per design-spec §3.4. **WCAG 2.2 AA Contrast:** Worktree & `"also in"` badges measure **13.89:1** (`anubis`) and **14.21:1** (`anubis-light`); disabled reason text (`10px` muted) measures **5.65:1 / 5.39:1** (card), **5.07:1 / 5.06:1** (list), **5.71:1 / 5.48:1** (detail header) — all ≥ 4.5:1 AA. Enabled Start buttons measure **13.89:1–14.44:1**. | `screenshots/board-dark.png`, `screenshots/board-light.png`, `screenshots/board-narrow-dark.png`, `screenshots/sibling-card-dark.png`, `screenshots/sibling-card-light.png`, `screenshots/list-view-dark.png`, `screenshots/list-view-light.png`, `screenshots/detail-header-sibling-dark.png`, `screenshots/detail-header-sibling-light.png` |
| **f** | Dump the accessible names of the badges and disabled buttons (DOM/aria query) | **PASS** (Captured in full below; surfaced Defects #3 and #4) | Live DOM/ARIA attributes queried from rendered Electron page for sibling cards (`TASK_2026_2434_eb52`, `TASK_2026_2430_7576`, `TASK_2026_2432_0585`), open-root cards (`TASK_2026_2431_9b4b`, `TASK_2026_2420_ca52`), list view rows, and sibling/open detail headers. | Full dump below (source: `.ptah/tmp/p5b-audit.json`) |

## Accessible Names & ARIA Dump (Check f)

### Board Card — Sibling Task with Second Sibling Copy (`TASK_2026_2434_eb52`, Backlog)

| Element (`data-testid` / role) | `disabled` | `aria-label` (or visible name) | `aria-describedby` → resolved text | `title` | Extra |
|---|---|---|---|---|---|
| `task-card-worktree` (`role="note"`) | — | `"Lives in worktree c:\projects\PtahCode\.claude-worktrees\task-retirement-queue on branch feat/task-retirement-queue. Opening, editing and status changes act on that worktree."` | — | _(same as `aria-label`)_ | text: `feat/task-retirement-queue` |
| `task-card-sibling-copies` (`role="note"`) | — | `"A copy also exists in c:\projects\PtahCode\.claude-worktrees\task-sibling-worktrees (branch feat/task-sibling-worktrees). This card shows the copy in this checkout."` **(Defect #3)** | — | _(same as `aria-label`)_ | count `task-card-sibling-copies-count`: `"1"`, `font-variant-numeric: tabular-nums` |
| Isolate `<input type="checkbox" role="switch">` | `true` | `"Run implementation in an isolated git worktree"` | `ptah-task-card-start-reason-532` → `"Open this worktree to start the task."` | `null` (absent; parent `<label>` carries `title`) | `tabindex="0"` |
| Start `<button>` | `true` | `"Start task TASK_2026_2434_eb52"` | `ptah-task-card-start-reason-532` → `"Open this worktree to start the task."` | `"Open this worktree to start the task."` | visible text: `"Start"` |
| Assign `<button>` | `true` | `"Assign task TASK_2026_2434_eb52 to an agent"` | `ptah-task-card-start-reason-532` → `"Open this worktree to start the task."` | `"Open this worktree to start the task."` | dropdown `<ul>` absent |

### Board Card — Open-Root Startable Task with Sibling Copies (`TASK_2026_2431_9b4b`, Backlog)

| Element | `disabled` | `aria-label` | `aria-describedby` | `title` | Extra |
|---|---|---|---|---|---|
| `task-card-sibling-copies` (`role="note"`) | — | `"Copies also exist in: c:\projects\PtahCode\.claude-worktrees\task-retirement-queue (branch feat/task-retirement-queue); c:\projects\PtahCode\.claude-worktrees\task-sibling-worktrees (branch feat/task-sibling-worktrees). This card shows the copy in this checkout."` | — | _(same as `aria-label`)_ | count `"2"`, `font-variant-numeric: tabular-nums` |
| `task-card-start-group` (`<div>`) | — | — | — | **`"null"` (Defect #4)** | — |
| Start `<button>` | `false` | `"Start task TASK_2026_2431_9b4b"` | `null` (absent) | **`"null"` (Defect #4)** | visible text: `"Start"` |
| Assign `<button>` | `false` | `"Assign task TASK_2026_2431_9b4b to an agent"` | `null` (absent) | `"Assign to agent…"` | — |

### List View — Sibling Row (`TASK_2026_2434_eb52`, Backlog)

| Element (`data-testid`) | `disabled` | `aria-label` / text | `aria-describedby` → resolved text | `title` |
|---|---|---|---|---|
| Worktree / copies badges | — | **Absent** (`hasWorktreeBadge: false`, `hasCopiesBadge: false`) **(Defect #1)** | — | — |
| `task-row-start` (`<button>`) | `true` | `aria-label="Start task TASK_2026_2434_eb52"` (text: `"Start"`) | `ptah-task-list-0-start-reason-TASK_2026_2434_eb52` → `"Open this worktree to start the task."` | `"Open this worktree to start the task."` |
| `task-row-start-isolated` (`<button>`) | `true` | text: `"Start isolated"` (`aria-label`: absent) | `ptah-task-list-0-start-reason-TASK_2026_2434_eb52` → `"Open this worktree to start the task."` | `"Open this worktree to start the task."` |
| `task-row-assign` (`<button>`) | `true` | text: `"Assign to agent…"` (`aria-label`: absent) | `ptah-task-list-0-start-reason-TASK_2026_2434_eb52` → `"Open this worktree to start the task."` | `"Open this worktree to start the task."` |

### Detail Header — Sibling (`TASK_2026_2434_eb52`) vs Open-Root (`TASK_2026_2431_9b4b`)

| View & Element | `disabled` | `aria-label` | `aria-describedby` → resolved text | `title` |
|---|---|---|---|---|
| Sibling `task-detail-start` | `true` | `"Start task TASK_2026_2434_eb52 in chat"` | `ptah-task-detail-start-reason-1` → `"Open this worktree to start the task."` | `"Open this worktree to start the task."` |
| Open-root `task-detail-start` | `false` | `"Start task TASK_2026_2431_9b4b in chat"` | `null` (absent) | **`"null"` (Defect #4)** |

## Measured Contrast & Layout Summary (Check e)

| Surface & Element | `anubis` (Dark) Ratio | `anubis-light` (Light) Ratio | Opacity | Size | WCAG 2.2 AA |
|---|---|---|---|---|---|
| Sibling card worktree badge | `13.89:1` | `14.21:1` | `1` | `11px` | PASS |
| `"also in N worktrees"` badge + tabular count | `13.89:1` | `14.21:1` | `1` | `11px` | PASS |
| Card disabled reason (`Open this worktree…`) | `5.65:1` | `5.39:1` | `1` | `10px` | PASS |
| List row disabled reason (`Open this worktree…`) | `5.07:1` | `5.06:1` | `1` | `10px` | PASS |
| Detail header disabled reason (`Open this worktree…`) | `5.71:1` | `5.48:1` | `1` | `10px` | PASS |
| Open card / list enabled `Start` button | `13.89:1` / `14.03:1` | `14.21:1` / `14.44:1` | `1` | `12px` | PASS |
| Disabled `Start` / `Start in chat` buttons | `2.30:1` / `2.23:1` | `2.01:1` / `1.97:1` | `0.48` | `12px` | N/A (WCAG 1.4.3 inactive UI exempt) |

## Defects

1. **[Moderate] List view omits worktree branch badges and `"also in N worktrees"` badges**
   - **Location:** `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts:393-550`
   - **Observed:** In List view, sibling rows render `"Open this worktree to start the task."` under the metadata strip (`task-row-start-disabled-reason`) without displaying the worktree branch badge, leaving `"this worktree"` unnamed. Non-startable sibling rows (e.g. `TASK_2026_2432_0585` in `In Review`) have no visual indicator at all that they live in another worktree, and open-root rows with sibling copies (`TASK_2026_2431_9b4b`, `TASK_2026_2420_ca52`) omit the `"also in N worktrees"` badge (`hasWorktreeBadge: false, hasCopiesBadge: false` on all sampled list rows).
   - **Screenshots:** `screenshots/list-view-dark.png`, `screenshots/list-view-light.png`

2. **[Moderate] List view `Task actions` dropdown disabled items (`Start isolated`, `Assign to agent…`) lack disabled visual styling**
   - **Location:** `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.ts:619-657`
   - **Observed:** When opening the `⋯` `Task actions` menu on a startable sibling row (`TASK_2026_2434_eb52`), both `Start isolated` (`task-row-start-isolated`) and `Assign to agent…` (`task-row-assign`) have `disabled="true"` in the DOM, but render at `opacity: 1` in full primary foreground ink (`oklch(0.925095 0.00705 88.6451)` on dark, dark ink on light) with no `.disabled` class on their parent `<li>` (`liClass: ""`) and no `disabled:opacity-*` utility classes. Visually they look fully clickable — identical to the enabled `In Progress`, `In Review`, `Blocked`, `Done`, and `Cancelled` status items below them.
   - **Screenshots:** `screenshots/list-view-menu-dark.png`, `screenshots/list-view-menu-light.png`

3. **[Moderate] `"also in N worktrees"` accessible name / tooltip falsely says `"This card shows the copy in this checkout."` on sibling cards**
   - **Location:** `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts:1272-1293` (specifically `:1291`)
   - **Observed:** When a task exists in two or more sibling worktrees and not in the open root (live examples: `TASK_2026_2434_eb52` and `TASK_2026_2432_0585`), the card displays BOTH `task-card-worktree` (`aria-label: "Lives in worktree c:\projects\PtahCode\.claude-worktrees\task-retirement-queue on branch feat/task-retirement-queue…"`) AND `task-card-sibling-copies` (`aria-label: "A copy also exists in c:\projects\PtahCode\.claude-worktrees\task-sibling-worktrees (branch feat/task-sibling-worktrees). This card shows the copy in this checkout."`). The second sentence contradicts the worktree badge because the card shows the `task-retirement-queue` sibling copy, not the open checkout (`C:\projects\PtahCode`).
   - **Screenshots:** `screenshots/sibling-card-dark.png`, `screenshots/sibling-card-light.png` (and DOM dump in `.ptah/tmp/p5b-audit.json`)

4. **[Moderate] Open-root `Start` buttons and `Start in chat` button render literal `title="null"` tooltip**
   - **Location:** `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts:751`, `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts:761`, `libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.ts:109`
   - **Observed:** Using Angular property binding `[title]="isSibling() ? siblingStartDisabledReason : null"` sets `element.title = null`, which coerces to the literal DOM string `"null"` on `HTMLElement.title`. Verified in live DOM across all **154** open-root startable cards (`allOpenCardsWithLiteralNullTitle: 154`, `allStartBtnsWithLiteralNullTitle: 154`) and on the open-root detail header (`TASK_2026_2431_9b4b`, `title: "null"`). Hovering over any open-root Start control displays a native tooltip reading `null`. Fix: bind `[attr.title]="isSibling() ? siblingStartDisabledReason : null"` (attribute binding removes `title` when `null`).
   - **Screenshots / Evidence:** `screenshots/open-card-copies-dark.png`, `screenshots/open-card-copies-light.png` + live DOM verification in `.ptah/tmp/p5b-verify-defects.cjs`

5. **[Minor] Sibling detail header aligns the disabled reason under `Change status` and does not name the worktree**
   - **Location:** `libs/frontend/tasks-ui/src/lib/components/detail/task-detail-header.component.ts:187-195`
   - **Observed:** On `TASK_2026_2434_eb52`'s detail header, `Start in chat` sits at `x: 1128..1247`, `Change status` sits at `x: 1255..1388`, and `Open this worktree to start the task.` (`self-end`) sits at `x: 1219..1388` — mostly underneath the enabled `Change status` button rather than under `Start in chat`. In addition, the detail page shows `.ptah / specs / TASK_2026_2434_eb52` without naming which worktree (`feat/task-retirement-queue`) `"this worktree"` refers to (`mentionsWorktreeName: false`).
   - **Screenshots:** `screenshots/detail-header-sibling-dark.png`, `screenshots/detail-header-sibling-light.png`

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| 1 | Switch theme via in-memory `document.documentElement` attributes (`anubis` / `anubis-light`) instead of persisted Settings UI | (a) DOM attributes / (b) Settings UI toggle | Dev data is shared; `ThemeService` (`theme.service.ts:276-300`) drives all tokens from `data-theme` + `data-theme-mode`; `design-spec.md` §5 specifies `anubis` and `anubis-light`; also avoided software-compositor stalls under `ptah-glass`. | yes |
| 2 | Capture sibling detail header screenshots on `TASK_2026_2434_eb52` instead of `TASK_2026_2433_642b` | (a) `TASK_2026_2434_eb52` / (b) `TASK_2026_2430_7576` | `TASK_2026_2433_642b` transitioned to `In Review` mid-run from a concurrent worktree session, making it non-startable; `TASK_2026_2434_eb52` remained `Backlog` (startable) and is explicitly named in the task prompt. | yes |

## Cleanup & Read-Only Confirmation

- No tasks were started, moved, edited, or modified via bulk actions during the review.
- No temporary workspaces were added to the Electron app.
- Stopped only the Electron processes launched by this review (PID `14544` and PID `26436`); verified `0` remaining `--remote-debugging-port=9333` Electron processes.
- Verified `git status` shows no source file modifications in `C:\projects\PtahCode\.claude-worktrees\task-sibling-worktrees`.
