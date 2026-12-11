# Visual Review — TASK_2026_2435_886f (Inspector Task Card Redesign)

Verdict: REVISE

**Score:** 6 / 10 — The redesigned inspector Task card matches the Kanban-inspired card hierarchy cleanly at narrow sidebar width (`325–335 px`) in both `anubis` dark and `anubis-light` light themes: zero horizontal overflow, crisp untinted outline status pills (`4.71–6.18:1`), strong muted/body text contrast (`5.39–15.92:1`), single `Open board` header action across every state, ≥ `24×24 px` touch/click targets on all controls, clear `2 px` `:focus-visible` focus rings, non-hover wrapped worktree path/sibling reveals, working Documents/Folders disclosures and inline preview, and accurate confirmed-missing & carrierless (Bug B) absence cards. Held out of the 7–8 band by 3 Serious and 3 Moderate real-browser defects: collapsed `+N related` lists stay permanently visible because Tailwind `flex` overrides `[hidden]`, `Re-check` on HEAD `27e6b687d4` unmounts the absence card mid-flight and drops keyboard focus to `document.body`, the shared `BUGFIX` soft badge measures `4.17:1` in `anubis` dark (< `4.5:1` AA), a specificity mismatch leaves a stray vertical border touching `Questions` in the 2×2 stat well, disclosure/detail state leaks across session switches, and three secondary counter pills omit `tabular-nums`. Above the 3–4 band because the core card structure, accessibility semantics, contrast on all new inspector surfaces, and layout integrity are sound.

## Summary

| Metric            | Value |
| ----------------- | ----- |
| Overall score     | 6/10 |
| Assessment        | REVISE (`NEEDS_REVISION`) |
| Visual breaking   | 0 |
| Serious           | 3 |
| Moderate          | 3 |
| Minor             | 1 |
| Viewports tested  | 2 (`1280×900` & `1024×900`, inspector panel `325–335 px`, DPR 1) |
| Screenshots taken | 35 (all under `screenshots/`) |
| Components tested | `InspectorTaskSectionComponent`, `TaskCardBadgesComponent` (reused) |

## Build & Environment Checked

- **Task:** `TASK_2026_2435_886f` (Inspector Task Section Redesign)
- **Worktree under test:** `C:\projects\PtahCode\.claude-worktrees\inspector-task-card` (`feat/inspector-task-card`)
- **Commit built & verified:** `27e6b687d4` (`2026-12-09T19:40:58+02:00`, `feat(chat,tasks-ui): redesign the inspector Task section as a card`)
  - _Note:_ A parallel logic-review fix (`review-fixes-r1.md`) dirtied the working tree after the Electron dev build of `27e6b687d4` had already run; all screenshots and measurements below come from the clean build of HEAD `27e6b687d4`. Where the uncommitted working-tree diff appears to touch a defect (Defect #2), that is noted explicitly.
- **Open workspace tested:** `C:\projects\PtahCode` (real `.ptah/specs` + 9 eligible sibling worktrees under `.claude-worktrees/`)
- **Host:** Electron desktop app (`Electron/44.4.3`, `Chrome/152.0.7977.130`), launched via `apps/ptah-electron/scripts/launch.js --remote-debugging-port=9333 C:\projects\PtahCode` with `PTAH_NO_DEVTOOLS=1` and isolated scratch DB env overrides (`PTAH_DB_PATH`, `PTAH_SESSIONS_DB_PATH` — see Decisions #1), driven read-only over CDP with `playwright-core`.
- **Build command (under verify lock):** `node scripts/verify.mjs --exec --task inspector-visual -- ...` running `npx nx build-dev ptah-electron` + `npx nx copy-renderer-dev ptah-electron` (`NX_DAEMON=false`, exit code `0`).
- **Build freshness check (all strictly newer than HEAD `2026-12-09T19:40:58+02:00`):**
  - `dist/apps/ptah-electron/main.mjs` — `2026-12-09T19:43:35+02:00` (`newerThanHead=True`)
  - `dist/apps/ptah-electron/preload.js` — `2026-12-09T19:43:44+02:00` (`newerThanHead=True`)
  - `dist/apps/ptah-electron/worker-host.mjs` — `2026-12-09T19:44:57+02:00` (`newerThanHead=True`)
  - `dist/apps/ptah-electron/renderer/index.html` — `2026-12-09T19:47:18+02:00` (`newerThanHead=True`)
- **Viewports & themes tested (audit selection matching `design-spec.md` §3 `280–360 px` sidebar):**
  - `1280×900` (DPR 1) → docked inspector pane `335 px`, task section `325–335 px` in `anubis` (dark) and `anubis-light` (light), `data-glass="off"`.
  - `1024×900` (DPR 1) → docked inspector pane `335 px`, task section `325 px`.
- **Skills availability:** `ui-ux-designer` and `angular-frontend-patterns` are not listed in this host's skill catalogue (unavailable). Proceeded using `.ptah/specs/TASK_2026_2435_886f/design-spec.md` §3–§6, approved `prototype/screenshot.png`, component sources, and measured WCAG 2.2 AA contrast & target sizes.

## Checks

| Check | Requirement | Result | Evidence | Screenshot(s) |
|---|---|---|---|---|
| **a** | Loaded task card from the open checkout (dark & light, ~320 px panel) | **FAIL** (Defects #1, #4, #6) | Verified on `TASK_2026_2412_64ac` (`In Progress`, `1d ago · partial`, `FEATURE`/`L`, labels `tasks`/`integrations`, `"Worktree removed · read from the main checkout"`, `"also in 7 worktrees"`, `+2 related`, 2×2 stats, Documents + Folders) and `TASK_2026_2422_0dcd` (`In Review`, `≥0/≥39 tasks`, `1 review · ! 1 revise`, full-width Documents) at `325 px` section width. Zero overflow and single `Open board` button (`boardButtonCount: 1`), **but** `+2 related` `ul[hidden]` renders visible (`display: flex`, `44.2 px` tall; Defect #1) and `Questions` cell shows a stray left border (Defect #4). | `screenshots/state-a-open-checkout-dark.png`, `screenshots/state-a-open-checkout-light.png`, `screenshots/state-a2-open-checkout-alt-dark.png`, `screenshots/state-a2-open-checkout-alt-light.png` |
| **b** | Sibling-worktree task card with branch strip and `"also in N worktrees"` (dark & light, ~320 px panel) | **FAIL** (Defects #1, #3, #4, #5, #7) | Verified on `TASK_2026_2434_eb52` (sibling worktree `feat/task-retirement-queue` + `"also in 1 worktree"` → `Also in: feat/task-sibling-worktrees`) and `TASK_2026_2435_886f` (sibling worktree `feat/inspector-task-card` + `+3 related` + reviews + folders). Clicking/focusing branch & `"also in"` pills reveals full wrapped paths (`white-space: normal; word-break: break-all`, `279 px` width, zero clipping). **However:** `BUGFIX` soft badge measures `4.17:1` in dark (Defect #3), `Questions` has stray left border (Defect #4), `+3 related` renders expanded while `aria-expanded="false"` (Defect #1), and open disclosure state leaked from prior session (Defect #5). | `screenshots/state-b-sibling-worktree-dark.png`, `screenshots/state-b-sibling-worktree-light.png`, `screenshots/state-b-sibling-details-expanded-dark.png`, `screenshots/state-b2-sibling-self-dark.png`, `screenshots/state-b2-sibling-self-light.png` |
| **c** | Not-found / absence state with single `Open board` action and `Re-check` (dark & light, ~320 px panel) | **FAIL** (Card layout: Pass; `Re-check` focus & leak: Fail — Defects #2, #5) | Verified on confirmed-missing `TASK_2026_2337_6d89` (`Missing` untinted pill `6.18:1` / `5.21:1`, `TASK_2026_2337_6d89` mono badge, `"Task folder not found"`, `"SEARCHED: Open checkout (.ptah/specs) / 9 eligible worktrees"`, `Re-check` button, **exactly 1** `Open board` button in header) and bonus carrierless folder `TASK_2026_popover_transparent_bg` (Bug B: `No task.md` pill, `"Task folder found · task.md missing"`, `Re-check`, Documents disclosure). Clicking `Re-check` transitions `"Re-check"` → `"Re-checking…"` (`aria-disabled="true"`, `aria-busy="true"`, live status `"Re-checking task folder…"`) → settles to `"Task folder still not found"` (`~550 ms`), **but** unmounts the absence card mid-flight (`35 ms` loading flash) and drops focus to `BODY` (Defect #2), and leaked `"Task folder still not found"` onto the next session (Defect #5). | `screenshots/state-c-absent-dark.png`, `screenshots/state-c-absent-light.png`, `screenshots/interaction-recheck-settled-dark.png`, `screenshots/state-c2-carrierless-dark.png`, `screenshots/state-c2-carrierless-light.png` |
| **d** | Loading skeleton state (if catchable) | **NOT REACHED (frame capture)** | Local NVMe `tasks:getDigest` settled in ~10–35 ms on session switch, faster than the 35 ms CDP poll loop could frame-capture without stubbing IPC. Live loading DOM (`aria-busy="true"`, `ptah-skeleton`, `"0 documents, reviews loading"`) was observed transiently via synchronous `MutationObserver` (`35 ms` window during `Re-check`, and during cold initial mount), confirming skeletons mount, but no clean dark/light screenshot could be frozen. See Unreachable States below. | _(none captured)_ |
| **e** | Documents disclosure, inline preview & Folders disclosure | **PASS** | Expanded Documents drawer (`role="region" aria-label="Task documents"`), clicked `task.md` chip to render inline preview (`role="region" aria-label="Preview of task.md"` with `Open` `48.9×24 px`, close `×` `24×24 px`, frontmatter-stripped scrollable excerpt), closed preview, and expanded Folders drawer (`prototype/ 1 img 2 files`, `screenshots/ 32 img 32 files`). Zero overflow, all contrast ≥ `5.06:1`, all interactive controls ≥ `24×24 px`. | `screenshots/interaction-docs-open-dark.png`, `screenshots/interaction-doc-preview-dark.png`, `screenshots/interaction-doc-preview-light.png`, `screenshots/interaction-doc-preview-panel-dark.png`, `screenshots/interaction-doc-preview-panel-light.png`, `screenshots/interaction-folders-open-dark.png`, `screenshots/interaction-folders-expanded-dark.png` |
| **f** | Layout/overflow/clipping, contrast of badges & muted text, tabular numbers, single board action | **FAIL** (Overflow/single board action: Pass; Contrast & tabular-nums: Partial Fail — Defects #3, #4, #6) | **Overflow:** `0` overflowing or clipped elements across all 10 captured states/interactions. **Single board action:** `boardButtonCount === 1` (`Open board`) on every state (loaded, worktree, absent, carrierless, disclosures open). **Contrast:** All inspector status pills (`4.71–6.18:1`), absence pills (`6.18:1` / `5.21:1`), muted copy (`5.39–6.05:1`), label chips (`6.38–7.08:1`), `FEATURE` (`6.84:1` / `4.89:1`), and estimate/worktree badges (`10.73–14.21:1`) pass WCAG 2.2 AA (`≥ 4.5:1`). **Fail:** `BUGFIX` soft badge measures `4.17:1` in `anubis` dark (Defect #3). **Tabular nums:** Present on `ptah-stat` values, timestamps, `"also in N worktrees"`, progress ratios, disclosure totals, folder counts, searched bullets, and review findings triples; **missing** (`normal`) on `+N related`, `+N more`, and `.tile-sub` review summary (Defect #6). | Full tables below |
| **g** | Focus rings (`Re-check`, `Open board`, disclosures, worktree pills) & accessible-names dump | **PASS** (with Defects #2 & #7 tracked separately) | Keyboard `Tab` pass confirmed crisp `2px solid` `:focus-visible` outlines (`oklch(0.54615 0.215208 262.881)` `#2563eb` in `anubis`, `oklch(0.48 0.11 181)` `#007161` in `anubis-light`) on `Open board`, `Re-check`, `task-source` branch pill, `task-other-worktrees` pill, `Documents` disclosure, and document chips. Tab-focusing `task-source` and `task-other-worktrees` revealed full wrapped detail text without clicking (minor padding drop: Defect #7). All visible interactive controls meet `≥ 24×24 px` (WCAG 2.2 SC 2.5.8). Complete ARIA dump below. | `screenshots/focus-absent-task-open-board-anubis.png`, `screenshots/focus-absent-task-open-board-anubis-light.png`, `screenshots/focus-absent-task-recheck-anubis.png`, `screenshots/focus-absent-task-recheck-anubis-light.png`, `screenshots/focus-sibling-task-open-board-anubis.png`, `screenshots/focus-sibling-task-source-anubis.png`, `screenshots/focus-sibling-task-other-worktrees-anubis.png`, `screenshots/focus-sibling-documents-anubis.png`, `screenshots/focus-sibling-documents-anubis-light.png`, `screenshots/focus-peer-reveal-branch-dark.png`, `screenshots/focus-peer-reveal-other-dark.png` |

## Prototype Fidelity

- **Approved prototype:** `.ptah/specs/TASK_2026_2435_886f/prototype/index.html` and `prototype/screenshot.png`
- **Fidelity assessment:** DEVIATES (minor structural & state regressions against prototype)
- **Deviations observed:**
  1. `+N related` list (`ul[hidden]`) renders expanded by default instead of collapsed behind the `+N related` chip as shown in `prototype/screenshot.png` State 01/02 (Defect #1).
  2. Bottom-left `Questions` stat cell renders an unintended left hairline divider inside the 2×2 well, unlike the clean interior cross dividers in `prototype/screenshot.png` State 01/02 (Defect #4).
  3. All other prototype elements — untinted outline status/absence pills, 2-line title, monospace folder ID, reused `TaskCardBadgesComponent` + label chips, worktree branch + `"also in N worktrees"` pills, inset `SEARCHED` well, single header `Open board`, `Re-check`, and Documents/Folders disclosures — match `prototype/screenshot.png` closely in both `anubis` and `anubis-light`.

## Findings by Severity

### Visual breaking

None.

### Serious

#### 1. Collapsed `+N related` list (`ul[hidden]`) is always visible because Tailwind `flex` overrides `[hidden]`

- **File:** `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:849-854` (HEAD `27e6b687d4`; lines `886-891` in current working tree)
- **Viewports affected:** `1280×900` (`325 px` section width), `1024×900` (`325 px`); both `anubis` and `anubis-light`
- **Screenshots:** `screenshots/state-a-open-checkout-dark.png`, `screenshots/state-a-open-checkout-light.png`, `screenshots/state-b2-sibling-self-dark.png`, `screenshots/state-b2-sibling-self-light.png`
- **Problem:** `<ul [id]="relatedId" [hidden]="!relatedOpen()" aria-label="Other linked tasks" class="mt-1 flex flex-col gap-0.5 border-t border-surface-border pt-1.5">` carries Tailwind's author-level `.flex { display: flex; }`, which overrides the browser user-agent `[hidden] { display: none; }` rule. In the live DOM, even while `relatedOpen()` is `false` and the toggle button reports `aria-expanded="false"` (`"Show 2 related tasks"`), the `<ul>` computes `display: flex` and occupies `44.2 px` (`TASK_2026_2412_64ac`) or `63.8 px` (`TASK_2026_2435_886f`) of vertical height permanently on screen.
- **Impact:** Breaks the `+N related` disclosure control (clicking it cannot collapse the list because `[hidden]` has no visual effect), contradicts `aria-expanded="false"` for assistive-tech/sighted-keyboard parity, and bloats every multi-task card against the approved prototype.
- **Fix:** Replace static `flex` with conditional classes `[class.flex]="relatedOpen()" [class.hidden]="!relatedOpen()"` (while keeping `[hidden]="!relatedOpen()"` so the element remains in the DOM for `aria-controls` validity and hides reliably in both CSS and accessibility trees).

#### 2. `Re-check` unmounts the absence card mid-flight and drops keyboard focus to `document.body`

- **File:** `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:480`, `inspector-task-section.component.ts:560-577`, and `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts` (`recheck()` / `read()` at HEAD `27e6b687d4`)
- **Viewports affected:** `1280×900` (`335 px`), both themes
- **Screenshots / Evidence:** `screenshots/focus-absent-task-recheck-anubis.png`, `screenshots/interaction-recheck-settled-dark.png`, live `MutationObserver` keyboard trace on `TASK_2026_2337_6d89`
- **Problem:** Pressing `Enter` while focused on `[data-testid="task-recheck"]` initially updates the button in-place (`"Re-checking…"`, `aria-disabled="true"`, `activeEl: "task-recheck"` at `t+4 ms`), but when the forced digest read starts (`t+523 ms`), `reader.state().status` flips from `'unknown'` to `'loading'`. That tears down `@if (state.status === 'unknown' && absence())`, destroys the focused `Re-check` button, flashes `[data-testid="task-card"]` skeletons (`hasAbsent: false, hasCard: true, hasSkeleton: true`), and drops `document.activeElement` to `BODY`. When the miss settles `35 ms` later (`t+558 ms`, live status `"Task folder still not found"`), a fresh `Re-check` button mounts unfocused (`activeEl: "BODY"`).
- **Impact:** Keyboard users triggering `Re-check` lose their focus position to the top of the document on every retry, directly failing `design-spec.md` §4.5 & §6.3 focus-retention requirements.
- **Fix:** Keep the settled absence/carrierless card mounted while `rechecking()` is `true` (avoiding the intermediate `'loading'` unmount), and restore focus to `#recheckButton` if focus is ever lost when settling back to `'unknown'`. _(Note: uncommitted `review-fixes-r1.md` edits in the working tree target this exact issue as F6; re-verify in a rebuilt Electron bundle once committed.)_

#### 3. `BUGFIX` soft type badge fails WCAG 2.2 AA text contrast in `anubis` dark (`4.17:1` < `4.5:1`)

- **File:** `libs/frontend/tasks-ui/src/lib/components/board/task-card-badges.component.ts:63-78` (reused by `inspector-task-section.component.ts:729-735`)
- **Viewports affected:** `1280×900` (`325 px`), `anubis` dark (`anubis-light` passes at `4.67:1`)
- **Screenshots:** `screenshots/state-b-sibling-worktree-dark.png`, `screenshots/state-b-sibling-details-expanded-dark.png`
- **Problem:** On `TASK_2026_2434_eb52`, `<span ptahBadge size="xs" appearance="soft" tone="err">` renders `11 px` `#ef4444` text over its 10%-tinted `#2f1e24` background (composited over `surface-2` `#1a1a20`), measuring **`4.17:1`** — below the WCAG 2.2 AA `4.5:1` minimum for normal text. (Matches `design-spec.md` §5.1's own table showing `--state-ink-err` on 10% tint at `4.18:1` vs `4.60:1` untinted.)
- **Impact:** Low-vision users in dark mode see sub-AA contrast on `BUGFIX` task type badges (and any other `tone="err"` / `tone="info"` soft badge from `TaskCardBadgesComponent`).
- **Fix:** Use `appearance="outline"` (untinted, `4.60:1` on `surface-2` in `anubis` dark) for `TaskCardBadgesComponent` type badges, or adjust `--ptah-badge-err-ink` / `--state-ink-err` in `anubis` dark to reach ≥ `4.5:1` over the soft tint.

### Moderate

#### 4. Stray left border cuts against `Questions` cell in the 2×2 narrow-sidebar stats well

- **File:** `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:1561-1584` (HEAD `27e6b687d4`; lines `1598-1621` in current working tree)
- **Viewports affected:** `1280×900` (`325 px`), `1024×900` (`325 px`) — all widths ≤ `380 px` `@container`; both themes
- **Screenshots:** `screenshots/state-a-open-checkout-dark.png`, `screenshots/state-a-open-checkout-light.png`, `screenshots/state-a2-open-checkout-alt-dark.png`, `screenshots/state-a2-open-checkout-alt-light.png`, `screenshots/state-b-sibling-worktree-dark.png`, `screenshots/state-b-sibling-worktree-light.png`
- **Problem:** Cell #3 (`Questions`) renders `border-inline-start: 1px solid` with `padding-inline-start: 0px`, placing a stray vertical hairline touching the `Q` and numeric value. Angular emulated view encapsulation attaches `[_ngcontent-*]` to each compound selector, giving `.task-stat + .task-stat` specificity `(0, 4, 0)`, which beats `@container (max-width: 380px) { .task-stat:nth-child(odd) { border-inline-start: 0; } }` at specificity `(0, 3, 0)`.
- **Fix:** Change the reset selector to `.task-stat + .task-stat:nth-child(odd) { border-inline-start: 0; }` (or scope `.task-stat + .task-stat` inside `@container (min-width: 381px)` and apply `.task-stat:nth-child(even) { border-inline-start: ... }` inside `max-width: 380px`).

#### 5. Expanded disclosure, worktree-detail, and live-region state leaks across session switches

- **File:** `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:1774-1780` (HEAD `27e6b687d4`; lines `1816-1822` & `2066-2070` in current working tree)
- **Viewports affected:** All viewports and themes when switching sessions while the inspector remains mounted
- **Screenshots:** `screenshots/state-b-sibling-worktree-dark.png`, `screenshots/state-c2-carrierless-dark.png`
- **Problem:** Opening `Documents`, `Folders`, `task-source` path detail, or `task-other-worktrees` detail on one session leaves those signals `true` after switching to a different session (`stateLeakAfterSwitch: { docsExpanded: "true", otherWtExpanded: "true", otherWtDetailVisible: true }`). On HEAD `27e6b687d4`, `recheckAnnouncement` (`"Task folder still not found"`) also leaked into `[data-testid="task-recheck-status"]` on the next session (`carrierlessDark`, where the folder was found).
- **Fix:** Reset `documentsOpen`, `foldersOpen`, `sourceDetailOpen`, `otherWorktreesOpen`, `relatedOpen`, `menuOpen`, and `recheckAnnouncement` to `false` / `''` inside the `tabId()` (or linked task key) `effect()`.

#### 6. Missing `tabular-nums` on `+N related`, `+N more`, and Documents review-summary counters

- **File:** `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:837-843`, `1284-1296`, `1397-1399` (HEAD `27e6b687d4`)
- **Viewports affected:** `1280×900` (`325 px`), both themes
- **Screenshots:** `screenshots/state-a-open-checkout-dark.png`, `screenshots/state-a2-open-checkout-alt-dark.png`, `screenshots/state-c2-carrierless-dark.png`
- **Problem:** Computed `font-variant-numeric` is `normal` on `+2 related` / `+3 related`, `+5 more` / `+7 more` / `+1 more`, and `.tile-sub` review summaries (`3 reviews`, `1 review · ! 1 revise`), contrary to `design-spec.md` §5.2 ("`tabular-nums` applied to every counter, ratio, findings triple, searched/duplicate worktree count, and timestamp").
- **Fix:** Add `tabular-nums` to the `+N related` badge, `+N more` badge, and `.tile-sub` class.

### Minor

#### 7. Keyboard `:focus-visible` reveal on worktree pills drops the `px-1.5 py-1` padding/border treatment compared to click-expand

- **File:** `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:1234`, `1256` (HEAD `27e6b687d4`)
- **Viewports affected:** `1280×900` (`325 px`), both themes
- **Screenshots:** `screenshots/focus-peer-reveal-branch-dark.png`, `screenshots/focus-peer-reveal-other-dark.png` vs `screenshots/state-b-sibling-details-expanded-dark.png`
- **Problem:** Tailwind's `peer-focus-visible:not-sr-only` resets `padding: 0`, so keyboard-focusing `task-source` or `task-other-worktrees` reveals the wrapped text unpadded/borderless whereas clicking renders it inside the padded `bg-surface-1` bordered inset box. Text remains fully readable and unwrapped (`width: 279 px`).
- **Fix:** Pair `peer-focus-visible:not-sr-only` with `peer-focus-visible:px-1.5 peer-focus-visible:py-1` (or toggle via a dedicated CSS rule instead of `not-sr-only`).

## Measured Contrast & Layout Summary (Check f)

Measured directly in rendered Electron (`anubis` dark & `anubis-light` light, `data-glass="off"`, inspector section width `325–335 px`) via canvas RGBA alpha compositing over effective ancestor backgrounds against WCAG 2.2 AA (`≥ 4.5:1` normal text, `≥ 3:1` UI components):

| Surface & Element | `anubis` (Dark) Ratio (fg / bg) | `anubis-light` (Light) Ratio (fg / bg) | Size | WCAG 2.2 AA |
|---|---|---|---|---|
| Section heading (`TASK`) | `6.05:1` (`#989291` / `#131317`) | `6.04:1` (`#745665` / `#faf7f5`) | `12 px` | PASS |
| `Open board` button | `14.86:1` (`#e8e6e1` / `#131317`) | `15.92:1` (`#291334` / `#faf7f5`) | `12 px` | PASS |
| Status pill: `In Progress` (untinted outline) | `4.71:1` (`#3b82f6` / `#1a1a20`) | `5.42:1` (`#2a56c6` / `#efeae6`) | `11 px` | PASS |
| Status pill: `In Review` (untinted outline) | `6.18:1` (`#f97316` / `#1a1a20`) | `5.21:1` (`#8f5200` / `#efeae6`) | `11 px` | PASS |
| Status pill: `Backlog` (untinted outline) | `5.65:1` (`#989291` / `#1a1a20`) | `5.39:1` (`#745665` / `#efeae6`) | `11 px` | PASS |
| Absence pill: `Missing` / `No task.md` | `6.18:1` (`#f97316` / `#1a1a20`) | `5.21:1` (`#8f5200` / `#efeae6`) | `11 px` | PASS |
| Task title (`p.font-semibold`) | `13.89:1` (`#e8e6e1` / `#1a1a20`) | `14.21:1` (`#291334` / `#efeae6`) | `13 px` | PASS |
| Folder ID (`task-id`, mono) | `5.65:1` / `13.89:1` (badge) | `14.21:1` (`#291334` / `#efeae6`) | `11 px` | PASS |
| Relative time (`1d ago`, `2h ago`) | `5.65:1` (`#989291` / `#1a1a20`) | `5.39:1` (`#745665` / `#efeae6`) | `11 px` | PASS |
| Type badge: `FEATURE` (`soft`, `accent`) | `6.84:1` (`#d4af37` / `#2d2923`) | `4.89:1` (`#874e00` / `#e5dacf`) | `11 px` | PASS |
| Type badge: `BUGFIX` (`soft`, `err`) | **`4.17:1`** (`#ef4444` / `#2f1e24`) | `4.67:1` (`#b4232a` / `#e9d6d3`) | `11 px` | **FAIL (dark — Defect #3)** |
| Estimate badge (`L` soft / `M` outline) | `10.73:1` / `13.89:1` | `11.63:1` / `14.21:1` | `11 px` | PASS |
| Label chips (`tasks`, `integrations`, `chat`, `design`) | `6.38–7.08:1` | `6.38–7.08:1` | `11 px` | PASS |
| Worktree branch pill (`feat/task-retirement-queue`) | `13.89:1` (`#e8e6e1` / `#1a1a20`) | `14.21:1` (`#291334` / `#efeae6`) | `11 px` | PASS |
| `"also in N worktrees"` pill | `13.89:1` (`#e8e6e1` / `#1a1a20`) | `14.21:1` (`#291334` / `#efeae6`) | `11 px` | PASS |
| `Re-check` secondary button | `13.89:1` (`#e8e6e1` / `#1a1a20`) | `14.21:1` (`#291334` / `#efeae6`) | `12 px` | PASS |
| `SEARCHED` well copy / heading | `5.71:1` / `14.03:1` (on `#19191f`) | `5.48:1` / `14.44:1` (on `#f0ece8`) | `11 px` | PASS |
| 2×2 Stat values (`Decisions`, `Entries`, etc.) | `14.03:1` (`#e8e6e1` / `#19191f`) | `14.44:1` (`#291334` / `#f0ece8`) | `14 px` | PASS |
| Documents / Folders lead & count | `5.65:1` / `13.89:1` | `5.39:1` / `14.21:1` | `12 / 16 px` | PASS |
| Review summary `! 1 revise` | `6.18:1` (`#f97316` / `#1a1a20`) | `5.21:1` (`#8f5200` / `#efeae6`) | `11 px` | PASS |
| Focus ring (`:focus-visible` `2 px solid`) | `oklch(0.54615 0.215208 262.881)` (`#2563eb`, `3.35:1` UI) | `oklch(0.48 0.11 181)` (`#007161`, `4.99:1` UI) | `2 px` | PASS (≥ 3:1 UI) |

## Accessible Names & ARIA Dump (Check g)

All interactive controls queried live from the rendered Electron DOM across states (a)–(c2) & preview:

### State (a) — Open Checkout (`TASK_2026_2412_64ac`)

- Section landmark: `role="region"`, `aria-busy=null`, board actions: `1`
- Meter: `role="img"`, `aria-label="Task progress not available"`
- Stat groups (`role="group"`): `"Decisions: 47"`, `"Pending you: 0"`, `"Open questions: 2"`, `"Entries: 15"`

| Control (`data-testid` / role) | Accessible Name (`aria-label` or visible text) | `aria-expanded` / `aria-controls` | `title` / `aria-describedby` | Rendered Size |
|---|---|---|---|---|
| `task-open-board` (`button`) | `"Open board — Tasks view"` (text: `"Open board"`) | — | — | `105.5 × 24 px` |
| `task-other-worktrees` (`button`) | `"Also present in 7 other eligible worktrees"` (text: `"also in 7 worktrees"`) | `false` / `ptah-task-other-wt-2` | `title="Also in: docs/api-key-harness-research, feat/inspector-task-card, …"` | `109.8 × 24 px` |
| Related toggle (`button`) | `"Show 2 related tasks"` (text: `"+2 related"`) | `false` / `ptah-task-related-2` **(Defect #1: list visible)** | — | `63.2 × 24 px` |
| Documents disclosure (`button`) | `"14 documents, 3 reviews. Show documents"` (sr-only inside button) | `false` / `ptah-disclosure-body-4` | — | `139.5 × 58 px` |
| Folders disclosure (`button`) | `"1 folder, 9 files. Show folders"` (sr-only inside button) | `false` / `ptah-disclosure-body-6` | — | `130.5 × 58 px` |

### State (b) — Sibling Worktree (`TASK_2026_2434_eb52`)

- Section landmark: `role="region"`, board actions: `1`
- Stat groups: `"Decisions: not available"`, `"Pending you: not available"`, `"Open questions: 0"`, `"Entries: 2"`

| Control (`data-testid` / role) | Accessible Name | `aria-expanded` / `aria-controls` | `title` / `aria-describedby` | Rendered Size |
|---|---|---|---|---|
| `task-open-board` (`button`) | `"Open board — Tasks view"` | — | — | `105.5 × 24 px` |
| `task-source` (`button`) | `"feat/task-retirement-queue"` | `false` / `ptah-task-source-2` | `aria-describedby` → `"Worktree path: C:/projects/PtahCode/.claude-worktrees/task-retirement-queue"` | `197.6 × 24 px` |
| `task-other-worktrees` (`button`) | `"Also present in 1 other eligible worktree"` | `false` / `ptah-task-other-wt-2` | `title="Also in: feat/task-sibling-worktrees"` | `103.8 × 24 px` |
| Documents disclosure (`button`) | `"2 documents, no reviews. Hide documents"` | `true` / `ptah-disclosure-body-4` | — | `279 × 58 px` |
| Doc chips (`button`) | `"Open task.md"`, `"Open context.md"` | — | `title="Open task.md"` / `"Open context.md"` | `80.2 × 24 px`, `100 × 24 px` |

### State (c) — Confirmed Missing (`TASK_2026_2337_6d89`) & Carrierless (`TASK_2026_popover_transparent_bg`)

| State & Control | Accessible Name | `aria-disabled` / `aria-expanded` | `aria-controls` | Rendered Size |
|---|---|---|---|---|
| Absent `task-open-board` | `"Open board — Tasks view"` | — | — | `105.5 × 24 px` |
| Absent `task-recheck` | `"Re-check task folder"` (text: `"Re-check"` / `"Re-checking…"`) | `null` → `"true"` in-flight | — | `93 × 24 px` |
| Absent `task-recheck-status` (`sr-only`) | Live region (`aria-live="polite"`, `role="status"` when non-empty): `""` → `"Re-checking task folder…"` → `"Task folder still not found"` | — | — | sr-only |
| Carrierless `task-recheck` | `"Re-check task folder"` | `null` | — | `93 × 24 px` |
| Carrierless Documents disclosure | `"1 document, reviews not available. Hide documents"` | `aria-expanded="true"` | `ptah-disclosure-body-11` | `279 × 58 px` |
| Carrierless `+1 more` (`button`) | `"1 more task documents"` (`aria-haspopup="menu"`) | `aria-expanded="false"` | `ptah-task-documents-menu-2` | `59.8 × 24 px` |

### Documents Expanded & Inline Preview (`TASK_2026_2412_64ac` & `TASK_2026_2434_eb52`)

| Control | Accessible Name | Rendered Size |
|---|---|---|
| Review doc chip (`button`) | `"Open task-description-review-r1.md, review verdict Approved, 0 serious, 0 moderate, 0 minor findings"` | `253 × 24 px` |
| `+5 more` menu trigger (`button`) | `"5 more task documents"` | `61.8 × 24 px` |
| Preview region (`div[role="region"]`) | `"Preview of task.md"` | — |
| Preview `Open` (`button`) | `"Open"` | `48.9 × 24 px` |
| Preview close (`button`) | `"Close document preview"` (text: `"×"`) | `24 × 24 px` |

## Unreachable States & Residual Uncertainty

- **State (d) — Loading skeleton screenshot:** `tasks:getDigest` resolves from local NVMe in ~10–35 ms, faster than Playwright's 35 ms polling loop could capture a frame on session switch without injecting artificial RPC latency or mocking. Transient loading markup (`aria-busy="true"`, `ptah-skeleton`, `"0 documents, reviews loading"`) was confirmed in the live DOM via synchronous `MutationObserver`, leaving visual layout of the full initial loading skeleton unverified by screenshot.
- **Plain `main` read without removed-worktree notice (`resolvedFrom === 'main'`):** Every spec folder in `C:\projects\PtahCode\.ptah\specs` also exists in the active sibling worktrees, so all real open-checkout sessions in `ptah.sqlite` resolved via `main-worktree-removed` (rendering the muted fallback line + `"also in N worktrees"`). Plain `main` (omitting Slot 5 completely) was not separately rendered.
- **Error / `search-incomplete` / `stale-positive` states:** Not triggered in live Electron without fault injection (read-only constraint).
- **Uncommitted working-tree diff (`review-fixes-r1.md`):** Re-verify Defect #2 (`Re-check` focus retention) after rebuilding Electron from the post-fix commit.

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| 1 | Launch Electron with isolated scratch DBs (`PTAH_DB_PATH`, `PTAH_SESSIONS_DB_PATH`) populated read-only from `ptah.sqlite` + `sessions.sqlite` (plus 1 scratch-only link for `TASK_2026_2434_eb52`) | (a) Run against default `ptah-dev.sqlite` (0 linked sessions for `C:\projects\PtahCode`); (b) Run against production `ptah.sqlite` (unsafe — risks writes); (c) Use `db-path.ts:49-58` `PTAH_DB_PATH` / `PTAH_SESSIONS_DB_PATH` escape hatch with scratch copies | `ptah-dev.sqlite` contained 0 `session_task_links` for `C:\projects\PtahCode` (`ptah.sqlite` had 123); `db-path.ts:49-53` explicitly designates `PTAH_DB_PATH` as the safe isolated harness override; adding 1 scratch link for `TASK_2026_2434_eb52` enabled live end-to-end verification of branch strip + `"also in 1 worktree"` together without touching any user or dev DB. | Yes (scratch files only) |
| 2 | Switch themes in-memory via `document.documentElement` (`anubis` / `anubis-light`, `data-glass="off"`) | (a) In-memory DOM attributes; (b) Persisted Settings UI | Matches review instructions and `design-spec.md` §5.1; prevents mutating shared dev user settings and matches non-glass contrast baseline. | Yes |

## Cleanup & Read-Only Confirmation

- No tasks were started, moved, or edited; no sessions were linked/unlinked in any user or dev DB; no settings were persisted.
- Zero source files were edited by this visual-review lane (all dirty files in `git status` belong to the concurrent `review-fixes-r1.md` logic-review lane).
- Stopped all Electron processes launched by this review (PID `9428` and PID `7236`); verified `PORT_9333_REMAINING=0`.
