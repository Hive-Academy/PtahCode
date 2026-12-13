# TASK_2026_2451_91e5 — Parity inventory: PLAN LIMITS and TASK in the session-inspector rail

Read-only inventory before a container-only restyle (transparent card, solid offset shadow, no blur,
dark and light). No source file was changed. Paths are short:

- `ILL` = `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.ts`
- `PLT` = `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-lane-limit-tile.component.ts`
- `CARD` = `libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts`
- `POOL` / `ROW` / `BADGE` = `libs/frontend/ui/src/lib/plan-limits/plan-limit-{pool,row,badge}.component.ts`
- `TSK` = `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts`
- `SI.html` = `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.html`
- `SSEC` = `libs/frontend/ui/src/lib/surfaces/surface-section.component.ts`
- `DISC` = `libs/frontend/ui/src/lib/patterns/disclosure/disclosure.component.ts`
- `STY` = `apps/ptah-extension-webview/src/styles.css`, `TOK` = `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`
- `ILL.spec`, `PLT.spec`, `CARD.spec`, `TSK.spec` = the `*.spec.ts` next to each file.

Key facts the designer needs first:

1. The rail hosts both sections as siblings: `<ptah-inspector-limits-lanes class="st-r block">` (SI.html:222-229),
   then `<ptah-inspector-task-section class="st-r block">` (SI.html:231-235). Each section draws only a
   top rule (`border-t border-surface-border`), with no fill, radius or shadow (ILL:13, TSK:479).
2. A PLAN LIMITS provider item has two render paths (PLT:26-109). When the view model gives a `card`, it is
   `<ptah-plan-limit-card density="dense">` (PLT:28). The dense card has **no container today**:
   `surface-1`, `rounded-ptah-surface`, `p-ptah-surface` bind only when not dense (CARD:89-91), and
   `.plan-limit-card--dense { border-left: 0 }` (CARD:54-56). Without a card, the item is the
   `.provider-card` fallback with its own fill and shadow (PLT:129-134).
3. `planCardClass` (stats-tile.styles.ts:78-80) is **not drawn in the rail today**. Its only caller is
   `PlanLimitTileComponent` with `variant="inspector"` (plan-limit-tile.component.ts:58, 355), and no
   template sets that variant (grep: only plan-limit-tile.component.spec.ts:476). The default is `'strip'`
   (plan-limit-tile.component.ts:338).
4. `plan-limit-tile`, `plan-window-detail`, `lane-usage-tile`, `lane-subtotal-tile` and `limits-alert` are
   **not in the rail**. They render in `SessionStatsSummaryComponent` (session-stats-summary.component.html:16,
   447-488). `ILL.spec:31` asserts that `ptah-lane-usage-tile` is absent from the rail.

## Surface map

| section | component | file:line range | what it renders |
|---|---|---|---|
| PLAN LIMITS | `InspectorLimitsLanesComponent` (section shell) | ILL:12-27 | `<section data-inspector-section="limits">` with top rule, shown only when providers or a refresh notice exist |
| PLAN LIMITS | heading row | ILL:14-17 | `h3#inspector-plan-limits-heading` "PLAN LIMITS" (`tabindex=-1`) and the `providers-count` text |
| PLAN LIMITS | refresh notice | ILL:18-20 | `<p role="status" data-testid="limits-refresh-failed">` with a left info rule |
| PLAN LIMITS | provider grid | ILL:21-25 | `grid gap-2` of `ptah-provider-lane-limit-tile` |
| PLAN LIMITS | `ProviderLaneLimitTileComponent`, card path | PLT:26-31 | wrapper `grid min-w-0 gap-1`: dense card, then extra tiles |
| PLAN LIMITS | `PlanLimitCardComponent` (dense) | CARD:86-275 (dense parts 100-145, 157-158, 218-229) | `<article data-testid="plan-limit-card">`: accent dot, provider mark, title, account chip, badges, info icon, notice, usage-only line, pools, updated text |
| PLAN LIMITS | `PlanLimitPoolComponent` | POOL:27-64 | pool `<section>`: heading, pool badges, rows; active pool has a left rule |
| PLAN LIMITS | `PlanLimitRowComponent` | ROW:71-195 | window row: label, `ptah-meter` or empty track, value, reset button, badges, reset details |
| PLAN LIMITS | `PlanLimitBadgeComponent` | BADGE:40-56 | focusable status or source badge with a tooltip |
| PLAN LIMITS | `ProviderLaneLimitTileComponent`, fallback path | PLT:33-108 | `.provider-card` group: header, failure or message line, window groups and rows |
| PLAN LIMITS | account chip (fallback) | PLT:36-37, 135-142 | `#<accountId>` pill or `—` |
| PLAN LIMITS | indicator badge (fallback) | PLT:38-45 | "Limit reached" / "Near limit" badge |
| PLAN LIMITS | source chip(s) (fallback) | PLT:46-57 | one source badge (`provider-source`) or several source chips |
| PLAN LIMITS | window row (fallback) | PLT:71-105 | `plan-window-row` grid: label, `ptah-meter`, value, reset |
| PLAN LIMITS | extra tiles | PLT:110-126 | credits, allowance, local usage lines (`plan-extra-tile`), no container |
| TASK | `InspectorTaskSectionComponent` with `SurfaceSectionComponent tone="flush"` | TSK:477-602; SSEC:35-37 | section region with top rule, no plane |
| TASK | header row | TSK:488-516 | `h3` "Task" and the "Open board" ghost button |
| TASK | absence card | TSK:519-629 | `<article>` `task-absent` / `task-carrier-missing` |
| TASK | absence pill | TSK:530-540 | outline pill with alert icon |
| TASK | absence context box | TSK:569-595 | inset box: title, bullets, note, mono path |
| TASK | Re-check row | TSK:598-622 | Re-check button and error text |
| TASK | task card | TSK:631-1219 | `<article data-testid="task-card">` with slots 1-10 |
| TASK | status pill | TSK:641-661 | outline status pill, icon plus label |
| TASK | task ID badge / ID text | TSK:541-551, 669-693, 764-771 | mono ID badge or `ID/` text |
| TASK | meta badges (`TaskCardBadgesComponent`) | TSK:775-781 | type, estimate, executor, duplicates, merged badges |
| TASK | labels strip | TSK:784-831 | up to 3 label chips plus `+N` badge |
| TASK | worktree source strip | TSK:1234-1331 (used at 565, 845) | branch pill button, other-worktrees pill, detail lines |
| TASK | relations strip / related list | TSK:849-937 | deps and related counts, `+N related` toggle, list |
| TASK | progress row | TSK:940-1023 | `ptah-meter` and `done/total tasks` |
| TASK | digest metrics well | TSK:1026-1083 | 4 `ptah-stat` cells (Decisions, Pending you, Questions, Entries) |
| TASK | digest error strip | TSK:1086-1108 | `role=status` line with Retry |
| TASK | disclosures row | TSK:1111-1218 | Documents and Folders disclosure tiles in a 2-column grid |
| TASK | `PtahDisclosureComponent` | DISC:26-76 | disclosure button and hidden body |
| TASK | `.task-panel` drawer | TSK:1136-1185, 1378-1598; styles 1756-1764 | raised drawer under an open disclosure |
| TASK | document chips | TSK:1384-1449 | toggle chips with verdict and findings |
| TASK | more-documents menu | TSK:1451-1500; styles 1799-1813 | `+N more` button and floating `role=menu` |
| TASK | document preview | TSK:1509-1597 | preview region: Open, Close, loading, error, text |
| TASK | Re-check live region | TSK:1223-1231 | `sr-only` polite status |

## Parity inventory

Every decision is `keep` and every new location is `same`, because only container styling changes.
"none found" means that no spec assertion was found for that capability.

| capability | where today (file:line) | backing RPC/API or input | decision | new location | test that proves it |
|---|---|---|---|---|---|
| PLAN LIMITS section shows only with providers or a notice | ILL:12 | input `limits` from `s?.limits` (SI.html:222-228); `PlanLimitsStore` RPC `provider:getPlanLimits` (plan-limits.store.ts:244) and push `planLimits:changed` (plan-limits.store.ts:108, 280); store-to-`stats()` link unconfirmed | keep | same | ILL.spec:28, 57 |
| Section landmark `aria-labelledby` to the heading | ILL:13, 15 | static ids | keep | same | none found |
| Heading focus target for the rail "Limits" button (`data-inspector-section="limits"`, `h3 tabindex=-1`) | ILL:13, 15; session-inspector.component.ts:71; SI.html:58-65 | rail output `expandRequested('limits')` | keep | same | session-inspector.component.spec.ts:495 |
| Rail limit dot `!` | SI.html:16-24, 44-52 | `railLimitDot()` | keep | same | none found |
| Providers count text | ILL:16 | `providers()` (ILL:33-52) | keep | same | ILL.spec:26, 58 |
| Refresh notice, `role=status` | ILL:18-20 | `vm.refreshNotice` | keep | same | ILL.spec:183; plan-limits-visual.e2e.spec.ts:191-200 |
| Session provider first; lane that repeats the session is hidden; Codex label | ILL:33-52 | `vm.planTiles`, `vm.providerLimits` | keep | same | ILL.spec:34-65, 102-150 |
| Dense card `aria-labelledby` to the title | CARD:95, 107 | `vm.title` | keep | same | CARD.spec:206 |
| Card title truncation with `title` attribute | CARD:106-112 | `vm.title` | keep | same | plan-limits-visual.e2e.spec.ts:145 (visible only) |
| `data-provider-id` on the dense card host | PLT:28 | `provider.id` | keep | same | plan-limits-visual.e2e.spec.ts:142, 150 |
| Accent dot (dense) | CARD:100-102, 70-75 | input `accent` | keep | same | none found |
| Account chip (dense) | CARD:113-115 | `vm.accountChip` | keep | same | ILL.spec:175 (text `2b78`) |
| Worst-state status badge | CARD:128-130 | `vm.status` | keep | same | ILL.spec:174; CARD.spec:199 |
| Source badge (dense) | CARD:132-134 | `vm.sourceBadge` | keep | same | none found (dense) |
| Badge focus, `role=group`, `aria-label`, tooltip | BADGE:40-51 | `badge()` | keep | same | CARD.spec:199 (data-badge ids) |
| Dense details info icon: `tabindex=0`, `role=img`, `aria-label`, tooltip | CARD:135-144 | `vm.details` (first 8, CARD:294-299) | keep | same | CARD.spec:312-315 |
| Notice line | CARD:149-154 | `vm.notice` | keep | same | ILL.spec:190, 211, 266-268 |
| Usage-only summary (truncate, `title`) | CARD:156-158 | `vm.usageOnly` | keep | same | ILL.spec:192; plan-limits-visual.e2e.spec.ts:154-155 |
| Pool heading `role=heading aria-level=4`, group `aria-labelledby`, active pool rule | POOL:27-58, 20-23 | `pool()` | keep | same | ILL.spec:225, 244-249 |
| Window meter `role=meter`, `aria-valuenow`, `aria-valuetext`, `aria-label` | ROW:87-102 | `row().percent`, `ariaLabel`, `ariaValueText` | keep | same | ILL.spec:177-180, 277-281 |
| Empty track `role=img` with `aria-label` | ROW:104-109 | `row().percent === null` | keep | same | ILL.spec:288-290 |
| Row value text and pace glyph | ROW:112-117 | `row().valueText` | keep | same | ILL.spec:259, 289; CARD.spec:128 |
| Reset disclosure button: `aria-expanded`, `aria-controls`, tooltip | ROW:123-132 | `detailsOpen` signal | keep | same | CARD.spec:132-164 |
| Reset details line | ROW:188-194 | `detailsText()` | keep | same | CARD.spec:143-164 |
| Row badges | ROW:136-140 | `row().badges` | keep | same | none found |
| Updated text with `title` (dense) | CARD:226-229 | `vm.updatedText` | keep | same | none found (dense); CARD.spec:202 (comfortable) |
| Extra tiles under the card (credits, allowance, local usage) | PLT:30, 110-126, 171-172 | `provider.windows` | keep | same | PLT.spec:88, 119-126 |
| Fallback group `role=group` and `aria-label` "<label> plan limits" | PLT:33 | `provider.label` | keep | same | none found |
| Fallback label truncation with `title` | PLT:35 | `provider.label` | keep | same | none found |
| Fallback account chip `aria-label` | PLT:36-37 | `provider.accountId` | keep | same | none found |
| Fallback indicator badge: focus, `aria-label`, tooltip | PLT:38-45 | `provider.indicator` | keep | same | none found |
| Fallback source chip: short text, `sr-only` full text, `title` | PLT:47-51 | `provider.source` | keep | same | ILL.spec:63-64 (first `[data-ptah-badge]` is the source) |
| Fallback merged source chips | PLT:53-55 | `sourceChips()` (PLT:163) | keep | same | none found |
| Failure line, focusable, tooltip | PLT:59-64 | `failure()` (PLT:155-162) | keep | same | none found |
| "Usage not tracked" / "Limits not tracked" message | PLT:65-70 | `provider.ownerState`, `message` | keep | same | ILL.spec:30, 202; plan-limits-visual.e2e.spec.ts:156 |
| Window group heading | PLT:71-74 | `groups()` (PLT:177-190) | keep | same | none found |
| Fallback window row: `role=group`, `tabindex=0`, `aria-label`, tooltip, `data-tile-id` | PLT:77-80 | `windowRowModel()` (PLT:192-217) | keep | same | PLT.spec:27-31, 54-57 |
| Fallback meter | PLT:84-85 | `row.range`, `row.valueText` | keep | same | PLT.spec:36-43, 58, 71 |
| Fallback percent or value | PLT:88-99 | `row.displayPercent` | keep | same | PLT.spec:57 |
| Fallback reset short text with clock | PLT:100-103 | `tile.window.reset.short` | keep | same | none found |
| Long-label stacking | PLT:78, 143-145, 174-176 | `stackWindowLabels()` | keep | same | none found |
| TASK region, `aria-labelledby`, `aria-busy` while busy | TSK:477-487 | `reader.state()`, `reader.rechecking()` | keep | same | TSK.spec:512-520, 940 |
| `data-inspector-section="task"` | TSK:486 | static | keep | same | none found (not in FOCUS_TARGETS, session-inspector.component.ts:67-72) |
| Heading focus target (`#sectionHeading`, `tabindex=-1`) | TSK:492-499, 2237-2262 | Re-check focus restore | keep | same | TSK.spec:1352, 1765-1766, 1843 |
| "Open board" button to the Tasks view | TSK:500-515, 2125-2127 | `AppStateManager.setCurrentView('tasks')` (no RPC) | keep | same | TSK.spec:1211, 1821, 1830 |
| Absence card with pill, headline, detail | TSK:518-562 | `taskAbsence()` (TSK:1896-1901); RPC `tasks:getDigest` (session-task-reader.ts:1288), `tasks:listFolderEntries` (session-task-reader.ts:1529, 1592) | keep | same | TSK.spec:1206, 1239, 1291, 1309 |
| Absence context box | TSK:568-595 | `gap.context*` | keep | same | TSK.spec:446 |
| Re-check: `aria-label`, `aria-disabled`, label "Re-checking…", focus kept | TSK:599-616, 2129-2235 | `reader.recheck()` (session-task-reader.ts:724) | keep | same | TSK.spec:1329-1375, 1595-1722 |
| Re-check error | TSK:617-621 | `reader.recheckError()` | keep | same | TSK.spec:1372 |
| Re-check polite live region | TSK:1223-1231 | `recheckAnnouncement` | keep | same | TSK.spec:1340, 1349 |
| Status pill: icon shape plus ink, no fill | TSK:641-661 | `task.status` | keep | same | TSK.spec:516-523, 626-637 |
| Loading skeletons | TSK:662-667, 694-699, 832-841, 1071-1078, 1211-1216, 1368-1375 | `state.status === 'loading'` | keep | same | TSK.spec:940-944 |
| Task ID badge and `ID/` text (mono, `title`) | TSK:541-551, 669-693, 764-771 | `data.lead.taskId` | keep | same | TSK.spec:231, 515-525 |
| Last-modified relative time or `sr-only` "not available" | TSK:701-710 | `digest.lastModified` | keep | same | none found |
| "· partial" marker with `title` | TSK:711-720 | `digest.truncated` | keep | same | TSK.spec:803-827 |
| Frontmatter warning icon: `title`, `aria-label` | TSK:722-736 | `task.frontmatterValid` | keep | same | none found |
| Parent crumb | TSK:744-757 | `task.parent` | keep | same | TSK.spec:582 |
| Title 2-line clamp with `title` | TSK:758-763 | `task.title` | keep | same | none found |
| Meta badges | TSK:775-781 | `task.type`, `estimate`, `executor`, `duplicates`, `mergedEvidence` | keep | same | TSK.spec:585-595 |
| Labels: 3 chips plus `+N` with `title` | TSK:784-831, 1888-1894 | `task.labels` | keep | same | TSK.spec:598-602, 608-624 |
| Worktree branch pill: `aria-expanded`, `aria-controls`, `aria-describedby`, `title` | TSK:1236-1262 | `data.lead.resolution` | keep | same | TSK.spec:280-334, 1919-1963, 2019-2032 |
| Source detail: `sr-only` until open or peer focus | TSK:1297-1317 | `sourceDetailOpen` | keep | same | TSK.spec:324-334 |
| Other-worktrees pill and detail | TSK:1275-1295, 1320-1329 | `resolution.otherWorktreeCount` | keep | same | TSK.spec:496-508, 1920-1946 |
| Deps and related counts with `title` | TSK:855-892 | `task.dependsOn`, `task.relatesTo` | keep | same | TSK.spec:603-605 |
| `+N related` toggle and hidden list | TSK:893-935 | `data.related` | keep | same | TSK.spec:1171-1179, 1948 |
| Progress meter (`progressbar`, or `img` when capped or absent) | TSK:940-1023 | `digest.progress`, `progressCapped()` | keep | same | TSK.spec:639 onward |
| Digest stats well, group `aria-label` per cell | TSK:1026-1083, 1920-1960 | `digest.decisions`, `openQuestions`, `entryCount` | keep | same | TSK.spec:694-743 |
| "Pending you" icon and warn tone | TSK:1049-1070, 1933-1939 | `decisions.pendingUser` | keep | same | TSK.spec:708, 712, 733 |
| Digest error strip with Retry | TSK:1086-1108 | `reader.retry()` (session-task-reader.ts:712) | keep | same | TSK.spec:964-967 |
| Documents disclosure: `aria-expanded`, `aria-controls`, `sr-only` label, count, review summary | TSK:1334-1367, 2034-2051; DISC:30-39 | `digest.documents`, `digest.reviews` | keep | same | TSK.spec:754-771, 952-1021 |
| Document chips: `aria-pressed`, `aria-controls`, disabled when unreadable, verdict, findings | TSK:1384-1449, 1985-2032 | `documentGroups()` | keep | same | TSK.spec:1047-1095 |
| More-documents menu: `aria-haspopup`, `role=menu`, arrow keys, Escape, focus-out, outside click | TSK:1451-1500, 2274-2348 | `menuOpen` | keep | same | TSK.spec:1860-1876 |
| "No documents yet" | TSK:1502-1506 | empty groups | keep | same | none found |
| Document preview: Open, Close, loading status, error with Retry, scroll text | TSK:1509-1583 | RPC `tasks:getArtifact`, `tasks:readFolderMarkdown` (session-task-reader.ts:946-947, 1001) | keep | same | TSK.spec:1099, 1141 |
| Open error `role=alert` | TSK:1584-1595 | `reader.openError()` | keep | same | TSK.spec:1110 |
| Folders disclosure: count, file total, `≥` bounds, per-folder md/img counts | TSK:1114-1187, 2053-2095 | `digest.directories` | keep | same | TSK.spec:804-930 |
| Folders unavailable disabled button | TSK:1188-1217 | `loading` or `failed` | keep | same | TSK.spec:944, 964 |
| Disclosure and menu state reset on tab or context change | TSK:2107-2118 | `tabId`, `reader.contextRevision()` | keep | same | TSK.spec:1886 onward |
| 2x2 stats under a 380 px container | TSK:1642-1653 | container query | keep | same | TSK.spec:1878-1884 |
| Menu-open host z-index lift | TSK:467, 1609-1612 | `menuOpen` | keep | same | none found |
| Truncation (parent, IDs, labels `max-w-[8.5rem]`, related, folder and menu names) | TSK:755, 767, 794, 925, 1152, 1494 | text inputs | keep | same | TSK.spec:324-329 (detail must not truncate) |

## Container styling today

### PLAN LIMITS containers

| container | file:line | background | border | radius | padding | shadow |
|---|---|---|---|---|---|---|
| section | ILL:13 `border-t border-surface-border px-3 py-3` | none | top 1px `--surface-border` | none | `px-3 py-3` | none |
| refresh notice | ILL:19 `border-l-2 border-info pl-2` | none | left 2px `info` | none | `pl-2` | none |
| card-path wrapper | PLT:27 `grid min-w-0 gap-1` | none | none | none | none | none |
| dense card `<article>` | CARD:87-93 `plan-limit-card flex h-full min-w-0 flex-col gap-2` + `plan-limit-card--dense`; CARD:54-56 | none | none (`border-left: 0`) | none | none | none |
| comfortable card (dashboard only) | CARD:89-91 `surface-1 rounded-ptah-surface p-ptah-surface`; STY:477-495 | `var(--surface-1)` | 1px `var(--surface-border)`; left 3px `var(--plan-limit-accent, var(--surface-border))` (CARD:52) | `var(--ptah-radius-surface)` = `var(--rounded-box)` (tailwind.config.js:98; TOK:76) | `var(--ptah-surface-pad)` (tailwind.config.js:86) | `inset 0 1px 0 var(--surface-highlight)` |
| pool separator / active pool | CARD:62-65; POOL:20-23 | none | top 1px `--surface-border`; active: left 2px `var(--plan-limit-accent, var(--ptah-gold))` | none | `padding-top: var(--ptah-gap-field)`; active `padding-left: 0.5rem` | none |
| meter track | meter.component.ts:41 | `var(--ptah-meter-track, var(--surface-border-strong))` | none | `rounded-full` | none | `inset 0 0 0 0.0625rem var(--ptah-meter-track-edge, transparent)` |
| fallback `.provider-card` | PLT:129-134 | `color-mix(in srgb, currentColor 3.5%, transparent)` | none (ring is an inset shadow) | `0.5rem` | `0.45rem 0.6rem 0.5rem` | `0 1px 2px rgb(0 0 0 / 0.2), inset 0 0 0 1px color-mix(in srgb, currentColor 6%, transparent)` |
| account chip | PLT:135-142; CARD:76-82 | `color-mix(in srgb, currentColor 7%, transparent)` | none | `9999px` | `0 0.3rem` | none |
| badges | `ptahBadge size="xs"` (BADGE:41-44; PLT:39, 48, 54) | unconfirmed (`PtahBadgeDirective` not read) | unconfirmed | unconfirmed | unconfirmed | unconfirmed |
| `planCardClass` (not in the rail) | stats-tile.styles.ts:78-80 `block w-full relative overflow-hidden rounded-md border border-surface-border bg-surface-1 border-l-2 border-l-<tone>` | `bg-surface-1` | 1px `surface-border`, left 2px tone | `rounded-md` | none | none |

### TASK containers

| container | file:line | background | border | radius | padding | shadow |
|---|---|---|---|---|---|---|
| section host | TSK:479 `task-section block border-t border-surface-border`; SSEC:22-26, 50-62 (`flush` gives `p-4 gap-3 flex flex-col`) overridden by TSK:1613-1616 | none | top 1px `--surface-border` | none | `0.75rem` (gap `0.5rem`) | none |
| task card and absence card `<article>` | TSK:520, 632 `rounded-box border border-surface-border bg-surface-2 p-2.5 shadow-[var(--elev-shadow)]` | `bg-surface-2` | 1px `surface-border` | `rounded-box` | `p-2.5` | `var(--elev-shadow)` |
| absence context box | TSK:570 `rounded-lg border border-surface-border bg-surface-1 px-2.5 py-2` | `bg-surface-1` | 1px `surface-border` | `rounded-lg` | `px-2.5 py-2` | none |
| status and absence pills | TSK:531, 643 `h-5 rounded-full border bg-transparent px-1.5 [border-color:color-mix(in_oklch,currentColor_60%,transparent)]` | transparent | 1px, 60% of ink | `rounded-full` | `px-1.5` | none |
| label chip | TSK:794-812 `h-[18px] max-w-[8.5rem] rounded-badge border px-1.5` + palette | palette `bg-*-100` | palette `border-*-700` | `rounded-badge` | `px-1.5` | none |
| metrics well | TSK:1027 `rounded-lg border border-surface-border bg-surface-1 px-2 py-1.5`; cell rule TSK:1630-1632 | `bg-surface-1` | 1px `surface-border`; cells `border-inline-start: 1px solid var(--surface-border)` | `rounded-lg` | `px-2 py-1.5` | none |
| digest error strip | TSK:1089 (same tokens as the metrics well) | `bg-surface-1` | 1px `surface-border` | `rounded-lg` | `px-2 py-1.5` | none |
| source and other-worktrees detail | TSK:1302, 1324 `rounded-md border border-surface-border bg-surface-1 px-1.5 py-1`; focus TSK:1784-1788 | `bg-surface-1` | 1px `surface-border` | `rounded-md` | `px-1.5 py-1` | none |
| related list | TSK:921 `border-t border-surface-border pt-1.5` | none | top 1px | none | `pt-1.5` | none |
| disclosures row | TSK:1654-1659, 1676-1681 | none | top 1px `--surface-border`; Folders column left 1px | none | `padding-block-start: 0.5rem`; Folders `padding-inline-start: 0.5rem` | none |
| disclosure button | DISC:32 `rounded-[var(--ptah-card-radius)]` | none | none | `var(--ptah-card-radius)` | none | none |
| `.task-panel` drawer | TSK:1756-1764 | `var(--surface-3)` | 1px `var(--surface-border-strong)` | `var(--ptah-card-radius)` | `0.625rem 0.75rem` | `var(--elev-shadow-raised)` |
| `.task-chip` | TSK:1765-1783 | none | hover/pressed `var(--surface-border-strong)` on child badge | `var(--ptah-radius-chip)` | none | none; focus `var(--ptah-focus-ring-*)` |
| document preview | TSK:1514 `rounded-lg border border-surface-border bg-surface-1 p-2.5` | `bg-surface-1` | 1px `surface-border` | `rounded-lg` | `p-2.5` | none |
| document menu | TSK:1799-1813 | `var(--surface-1)` | 1px `var(--surface-border)` | `var(--ptah-card-radius)` | `0.25rem` | `var(--elev-shadow-raised)` |

### Tokens that exist today (background, border, shadow)

Tailwind maps `bg-surface-1`, `bg-surface-2` and `border-surface-border` to `var(--surface-1)`, `var(--surface-2)`
and `var(--surface-border)` (tailwind.config.js:39-42). The base tokens live in STY. TOK reads them.

| token | defined at | default (all themes, light uses it) | dark override (`[data-theme-mode='dark']`) | glass override |
|---|---|---|---|---|
| `--surface-1` | STY:248 | `color-mix(in oklch, oklch(var(--b2)) 88%, oklch(var(--b1)))` | none | docked chrome rail: `.bg-surface-1` becomes `var(--glass-fill-tile)` (STY:3986-3989) |
| `--surface-2` | STY:249 | `oklch(var(--b2))` | none | none found |
| `--surface-3` | STY:250 | `color-mix(in oklch, oklch(var(--b3)) 86%, oklch(var(--b2)))` | none | none found |
| `--surface-border` | STY:251 | `color-mix(in oklch, oklch(var(--bc)) 14%, transparent)` | none | light `oklch(var(--bc) / 0.08)` (STY:3714); dark `rgb(255 255 255 / 0.06)` (STY:3735) |
| `--surface-border-strong` | STY:252 | `color-mix(in oklch, oklch(var(--bc)) 22%, transparent)` | none | light `oklch(var(--bc) / 0.14)` (STY:3715); dark `rgb(255 255 255 / 0.11)` (STY:3736) |
| `--surface-highlight` | STY:253 | `color-mix(in oklch, oklch(var(--bc)) 10%, transparent)` | `... 13% ...` (STY:259) | none found |
| `--elev-shadow` | STY:254 | `0 1px 2px oklch(var(--bc) / 0.1)` | `0 1px 1px oklch(0% 0 0 / 0.28)` (STY:260) | `var(--glass-elev-1)` (STY:3754; light STY:3711, dark STY:3732) |
| `--elev-shadow-raised` | STY:255 | `0 8px 24px oklch(var(--bc) / 0.18)` | `0 12px 30px oklch(0% 0 0 / 0.42)` (STY:261) | `var(--glass-elev-2)` (STY:3755) |
| `--ptah-elevation-0..3` | TOK:263-266 | `none`, `var(--elev-shadow)`, `var(--elev-shadow-raised)`, `var(--glass-shadow-overlay, var(--elev-shadow-raised))` | follows `--elev-*` | follows `--elev-*` |
| `--ptah-card-bg` / `-subtle` / `-inset` / `-raised` | TOK:408-411 | `var(--glass-fill-tile, oklch(var(--b2)))` / `var(--glass-fill-tile, var(--surface-1))` / `var(--glass-fill-tile, oklch(var(--b1)))` / `var(--surface-3)` | none | via `--glass-fill-tile` |
| `--ptah-card-bg-surface-1` / `-surface-2` | TOK:414-415 | `var(--surface-1, ...)` / `var(--surface-2, ...)` | none | none |
| `--ptah-card-border` / `-faint` / `-glass` | TOK:412-413, 417 | `oklch(var(--b3))` / `color-mix(... --bc 10% ...)` / `var(--glass-line, oklch(var(--b3)))` | none | `--glass-line` |
| `--ptah-card-border-width` | TOK:418, 78 | `var(--ptah-border-width)` = `1px` | none | none |
| `--ptah-card-radius` / `-radius-inset` | TOK:419, 423 | `0.75rem` / `0.5rem` | none | none |
| `--ptah-radius-surface` / `--ptah-radius-chip` | TOK:76-77 | `var(--rounded-box)` / `var(--rounded-badge)` | none | none |
| `--ptah-card-shadow` | TOK:433 | `0 0 0 0 transparent` (a valid zero shadow) | none | none |
| `--ptah-card-shadow-sm` / `-highlight` / `-raised` / `-glass` | TOK:421-422, 434, 437-438 | `0 1px 2px 0 rgb(0 0 0 / 0.05)` / `inset 0 1px 0 var(--surface-highlight)` / `var(--ptah-elevation-2)` / `var(--glass-rim, ...), var(--glass-elev-1, ...)` | none | via `--glass-*` |
| `--ptah-card-hover-border` / `-focus-color` | TOK:439-443, 447 | `color-mix(... --bc 20% ...)` / `oklch(var(--bc))` | none | none |

Findings on tokens:

- TOK defines every card token once, in `:root, [data-theme]` (TOK:406-407). It has **no dark or light split**
  for card background, border or shadow. The theme difference comes from the DaisyUI channels (`--b1`, `--b2`,
  `--b3`, `--bc`). The resolved per-theme colours are unconfirmed, because the theme channel values were not read.
- The only dark split for shadow is `--elev-shadow*` and `--surface-highlight` (STY:258-262).
- TOK light-only blocks cover other tokens only: focus ring (TOK:327-329), meter track (TOK:344-356),
  chart warn (TOK:369-372), series inks (TOK:390-398).
- **No solid offset (zero-blur) block-shadow token exists.** A grep for `shadow-block|block-shadow|hard-shadow|`
  `shadow-hard|offset-shadow|brutal` in `libs/frontend` returned 0 hits. The restyle needs a new token pair.

## Other plan-limit surfaces

| surface | host and file:line | shares with the rail | not shared |
|---|---|---|---|
| Session inspector (this rail) | `InspectorLimitsLanesComponent` in SI.html:223; imported by session-inspector.component.ts:25, 108 | — | — |
| Chat stats tile (`SessionStatsSummaryComponent`) | session-stats-summary.component.ts:79, 94; template html:16, 447-488. Hosts: command-center-page.component.html:320, builder-session-section.component.ts:43; re-export chat/src/lib/components/index.ts:102. Electron chat-view host: unconfirmed | `stats-tile.styles.ts` only (`sourceChipClass` at session-stats-summary.component.ts:28). The rail does not import `stats-tile.styles.ts` | `PlanLimitTileComponent`, `LaneUsageTileComponent`, `LaneSubtotalTileComponent`, `LimitsAlertComponent`, `PlanWindowDetailComponent` are stats-tile only |
| Dashboard plan-limits card (`PlanLimitsPanelComponent`) | plan-limits-panel.component.ts:51, 157-165; hosted by dashboard-grid.component.html:13 (import dashboard-grid.component.ts:3, 23); export dashboard index.ts:18 | `PlanLimitCardComponent` and its children `PlanLimitPoolComponent`, `PlanLimitRowComponent`, `PlanLimitBadgeComponent` (CARD:38-46) | uses default density `comfortable` (CARD:280); the rail is the only `density="dense"` caller (PLT:28) |

Importers of the shared symbols (grep; `ptah_get_dependents` was still building the graph):

- `ProviderLaneLimitTileComponent`: ILL:2, 8; chat-ui index.ts:135; PLT.spec.
- `InspectorLimitsLanesComponent`: session-inspector.component.ts:25, 108; chat-ui index.ts:310; ILL.spec;
  session-inspector.component.spec.ts:19, 174.
- `PlanLimitCardComponent`: PLT:3, 22; plan-limits-panel.component.ts:19, 54; CARD.spec.
- `stats-tile.styles.ts`: plan-limit-tile.component.ts:21, plan-window-detail.component.ts:10,
  lane-usage-tile.component.ts:22, lane-subtotal-tile.component.ts:11, session-stats-summary.component.ts:28,
  lane-usage-tile.component.spec.ts:5. `planCardClass` has one caller: plan-limit-tile.component.ts:18, 355.
- `SurfaceSectionComponent` and `PtahDisclosureComponent` are shared `@ptah-extension/ui` parts (TSK:36, 42).

Blast radius:

- Edits in ILL, in the PLT wrapper (PLT:27) or in `.provider-card` (PLT:129-134) stay inside the rail.
- Edits in dense-only branches of `PlanLimitCardComponent` (`dense()` bindings, `.plan-limit-card--dense`) reach
  only the rail. Edits to unconditional card, pool, row or badge classes also reach the dashboard.
- Edits in `planCardClass` change no visible surface today, but they break plan-limit-tile.component.spec.ts:564-580.
- Edits in TSK styles stay in the TASK section. Edits in `SurfaceSectionComponent` or `PtahDisclosureComponent`
  reach every consumer of `@ptah-extension/ui` (not counted here).

## Tests that pin the current markup

| spec | what it asserts | kind | breaks on a container-only restyle? |
|---|---|---|---|
| ILL.spec | exactly one `<section>` in the shell (ILL.spec:28, 57); no `select, button` in an untracked-lane render (ILL.spec:29); `providers-count`, `plan-limit-status`, `plan-limit-notice`, `plan-limit-usage-only`, `plan-limit-pool-heading`, `plan-limit-row`, `plan-limit-row-label`, `plan-limit-row-value`, `plan-limit-empty-track`; first `[data-ptah-badge]` per provider is the source chip (ILL.spec:63-64); `role=meter` attributes; `role=status` | DOM structure, testid, aria, text | yes, if a new wrapper is a `<section>`, adds a `button`, or puts a badge before the source chip |
| PLT.spec | `plan-window-row`, `plan-extra-tile`, row `aria-label`, `role=meter` attributes; no `select, button` (PLT.spec:33); no `ptah-meter` (PLT.spec:71); `ptah-plan-limit-card` present (PLT.spec:119) | testid, aria, structure | only if the restyle adds a button or changes the card/fallback switch |
| CARD.spec (ui) | classList `truncate`, `tabular-nums`, `plan-limit-text`, `text-base-content-muted` on inner text (CARD.spec:84, 86, 116-117, 294); article `aria-labelledby` (CARD.spec:206); Details `aria-expanded` (CARD.spec:203-216); dense: no Details, info icon `tabindex=0` (CARD.spec:312-315) | class string (inner text), testid, aria | no, unless inner text classes change; no container class is asserted |
| plan-limit-tile.component.spec.ts | `planCardClass` tokens `w-full relative overflow-hidden rounded-md border border-surface-border bg-surface-1 border-l-2 border-l-warning`, not `border-warning` (spec:564-580) | class string (container) | yes, if `planCardClass` changes |
| session-inspector.component.spec.ts | focus lands on `[data-inspector-section="limits"] h3` (spec:495) | attribute, focus | only if the attribute or the `h3` moves |
| TSK.spec | classList on pills, ID, label palette, stat tone, `sr-only`/`peer-focus-visible:not-sr-only`/`whitespace-normal`/`break-all`, `hidden`/`flex`, `tabular-nums`, `task-source*` names (TSK.spec:324-334, 503-508, 522-525, 556-557, 608-637, 694-743, 1171-1179, 1869-1875, 1944-1948, 1988-1991, 2024-2027); selectors `.documents-disclosure`/`.folders-disclosure button[aria-expanded]` (TSK.spec:208-209), `ptah-surface-section` `aria-labelledby`/`aria-busy` (TSK.spec:514-519, 940), `h3` focus; source-text regex on the `styles:` block found by the marker `\n  styles: \`` (TSK.spec:1850-1858): `.task-stat + .task-stat:nth-child(odd)` in `@container (max-width: 380px)` (TSK.spec:1878-1884), `.tile-sub { font-variant-numeric: tabular-nums }` (TSK.spec:1992-1994), `.task-source:focus-visible ~ .task-source-detail ... padding: 0.25rem 0.375rem` and `.task-other-worktrees:focus-visible ~ .task-other-worktrees-detail { border: 1px solid var(--surface-border) }` (TSK.spec:2029-2035) | class string, source text, testid, aria, text | no assertion pins the card `<article>` classes (`bg-surface-2`, `rounded-box`, `shadow-[var(--elev-shadow)]`), the metrics well, `.task-panel` or `.document-menu`. Yes, if styles move out of the inline `styles:` block or the marker changes, or if the two detail-focus rules lose `padding`/`border` |
| surface-section.component.spec.ts | flush: no `rounded-xl`, has `p-4` (spec:53-60); subtle/default tone classes (spec:34-36, 48) | class string | only if `SurfaceSectionComponent` itself changes |
| plan-limits-panel.component.spec.ts | `provider-limit-card` testid (spec:85, 140); classList `plan-limit-card--wide` on the host (spec:217) | testid, class string | only if shared card parts change; other assertions not read (unconfirmed) |
| disclosure.component.spec.ts | `ptah-disclosure` behaviour (spec:68 onward; assertions not read) | unconfirmed | only if `PtahDisclosureComponent` changes |
| plan-limits-visual.e2e.spec.ts (webview harness) | locators `ptah-inspector-limits-lanes`, `ptah-plan-limit-card[data-provider-id="session-provider"]`, `[data-row-id$="|<key>"]`, `ptah-provider-lane-limit-tile [data-provider-id="provider:<cli>"]` count 5, `limits-refresh-failed` `role=status` (spec:135-200). Screenshots are saved with `target.screenshot({ path })` (spec:87-89), with no baseline compare | locator, aria, text | not a pixel gate; breaks only if hosts or `data-provider-id` move |
| Electron e2e (`apps/ptah-electron-e2e`) | grep for these selectors returned 0 hits | — | no |

## Summary

- Capabilities listed in the parity table: 80 (40 PLAN LIMITS, 40 TASK). All are `keep` / `same`.
- Container-only risk: no capability needs DOM or ARIA change. Four cautions:
  1. The dense plan-limit card has no container today (CARD:89-91). A new card frame must be added in the rail
     wrapper (PLT:27), or in a dense-only branch, so that the dashboard card does not change.
  2. ILL.spec:28 and :57 count `<section>` elements, and ILL.spec:29 asserts no `button`. A new wrapper must
     be a `div`.
  3. TSK.spec reads the inline `styles:` block as text. Keep the styles inline, keep the marker, and keep the
     two detail-focus rules (TSK:1784-1788).
  4. No block-shadow token exists in TOK or STY. Add one per theme mode; do not reuse `--elev-shadow`, which
     the docked glass rail replaces with `--glass-elev-1` (STY:3754).
