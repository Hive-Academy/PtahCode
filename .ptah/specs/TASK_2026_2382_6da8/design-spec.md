# Design spec: Choose skills for your stack, compact tables

Task: TASK_2026_2382_6da8. Surface: Electron `/onboarding/analyze/skills` and the shared review that Team Builder hosts.
Prototype: `prototype/index.html` (dark and light; frames 1180 / 600 / 400 and a real-viewport mode; states populated, loading, empty, load error, preview error, preparing, consent, Analyze fallback, Team Builder). Screenshots: `prototype/screenshots/`. Revised in round 1 (see `## Revision 1 responses`).
Design system: the existing Ptah tokens and primitives (`libs/frontend/ui/src/lib/tokens/ptah-tokens.css`, `apps/ptah-extension-webview/tailwind.config.js` themes `anubis` and `anubis-light`, `apps/ptah-extension-webview/src/styles.css` surfaces). No new token is added.

## 1. Overview

Today the page shows one large card per skill, a chip strip per stack item, a "No registry skill chosen" list of tall rows and a "Stack items" list of rejection sentences. A stack of about 20 items fills several screens.

The new page has one main table with **one row per stack item**. A row shows the item, the verdict, the chosen skill with its select checkbox, the source, the installs and the coverage. The expander opens an inline detail row (lanes-table pattern) with the judge reason, a nested compact table of all candidates (chosen and rejected, with reasons), and the per-item actions. Smaller tables cover the project skills to build, the other candidates, the search results and the selected skills. The coverage chip strip and verdict chips become one stat row and one filter group. The selection footer keeps its actions.

Rules (binding, decisions.md rows 10-12):
- Details open as inline expandable rows. There is no side panel.
- The Analyze unjudged fallback uses the same tables. Team Builder keeps its host contract through mode inputs.
- One row per stack item. Candidates live in the nested table of the detail row. The main table scrolls in a bounded viewport with a sticky column header. No paging.

## 2. Layout

### Wide (container width > 640 px)

```
[<- Back]                                                    [Re-run skill search]
Choose skills for your stack (h1)
Skills are optional. Select the skills to install, then continue.
[alert: error / warning / reset / dirty-rerun / model readiness, one line each]
+-- Review summary ----------------------------------------------------------------+
| Stack items  Covered  To build  No skill needed  Skills found                     |
| 18           11       3         3                207                              |
| Picked by AI. Decision model: 8 items. Normal model: 10 items.        [> Details] |
+----------------------------------------------------------------------------------+
[All 19][Install 12][Build 5][No skill needed 2][Not judged 1]      Stack item [All items        v]
Showing 19 of 19 items. 12 unique skills chosen.   (filtered: "N more candidates are hidden by the filter. [Show all]")
+-- viewport max-h min(60vh, 40rem), sticky thead ---------------------------------+
| Stack item        | Verdict | Skill                      | Source  | Inst. | Cov. |v|
| TypeScript 6.0.3  | Install | [x] Typescript Adv. Types  | wshobs..| 103.7k| Cov. |v|
|   Decision model: Typescript Advanced Types covers ...                            |
|   +-[ ]-Skill----------Source--------Installs-Outcome--Reason------------------+  |
|   | [x] TS Adv. Types  wshobson/...  103.7k   Chosen    -                    ->|  |
|   | [ ] Typescript Pro jeffallan/... 12.4k    Rejected  Overlaps with the ... ->| |
|   +------------------------------------------------------------------------------+|
|   [Search for TypeScript] [Write a skill by hand]                                 |
| Angular 22.2      | Install | [x] Angular Developer +1 more | angular/..| 41.2k |>|
| Astro + Starlight | Build   | Project skill: astro-...   | -       | -     | Build|>|
+----------------------------------------------------------------------------------+
Project skills to build (3)       table: Skill | For items | Status | [Preview draft]
> Other candidates (38)           disclosure -> compact skill table
Find more skills                  [search input][Search][Write a skill by hand] -> results table
=== sticky footer =================================================================
[selected skills table, when open]
12 of 207 selected  Stack coverage [=====---] 11 of 15  [> Show selected]   [Skip skills] [Install 12 skills and continue]
Next: project guidance. Some skills can run scripts. You check them before install.
```

### Narrow (container width <= 640 px, includes the 400 px viewport)

```
[<- Back]
Choose skills for your stack
Skills are optional. ...
[Re-run skill search]
+ stats in 3 columns (2 rows) + method line + [> Details]
[All 18][Install 11][Build 3][No skill needed 3]
[Not judged 1]
Stack item [All items.....................v]
Showing 19 of 19 items. 12 unique skills chosen.
| Stack item     | Verdict | Skill                 |v|
| TypeScript 6.0.3| Install| [x] Typescript Adv...  |v|
|  Source     wshobson/agents          (dl, moved from hidden columns)
|  Installs   103,700
|  Coverage   Covered
|  Decision model: ...
|  | [x] | Skill (+ reason as 2nd line) | Outcome |->|
|  [Search for TypeScript] [Write a skill by hand]
=== footer: count, coverage meter, Show selected / [Skip] [Install ... (fills row)]
```

## 3. Components

All components are standalone, OnPush, signal inputs (angular-frontend-patterns). The store (`StackSkillStore`) and the RPC services do not change. Only presentation changes.

| New or changed | Selector | Inputs / outputs | Replaces |
| --- | --- | --- | --- |
| New `StackSkillTableComponent` | `ptah-stack-skill-table` | in: `mode: 'judged' \| 'unjudged'`, `rows: StackSkillRowView[]`, `selectedCandidateIds`, `busy`, `openRowIds`, `pinnedItemId`; out: see section 3.1 (each action output carries `opener`) | Install section of `SkillPickCardComponent` cards, `UnmatchedStackListComponent`, `SkillNotJudgedRowComponent`, the "Stack items" rejection list |
| New `StackSkillRowDetailComponent` | `ptah-stack-skill-row-detail` | in: `row`, `narrow` (from `PtahTableContext.narrow()`), `scopedResults`, `scopedSearching`; mounts only while open (lanes-table rule) | `SkillPickCard` More/Less disclosure; per-item rejection paragraphs |
| New `SkillCandidateTableComponent` | `ptah-skill-candidate-table` | in: `entries: SkillCandidateView[]`, `columns: ('select'\|'skill'\|'source'\|'installs'\|'outcome'\|'reason'\|'covers'\|'link')[]`, `label`, `selectedKeys`, `busy`; out: `toggleSkill(key)` | `SkillPickCardComponent` in every list: nested candidates, Other candidates, Find more skills results, scoped "Search for X" results, unjudged recommendations |
| New `SkillBuildTableComponent` | `ptah-skill-build-table` | in: proposals, created paths, draft state, disabled reason; out: `previewDraft(proposalId)`. Its expander opens a detail row that hosts the existing `SkillDraftPreviewComponent` | `SkillBuildRowComponent` list |
| New `SkillReviewSummaryComponent` | `ptah-skill-review-summary` | in: counts (items, covered, build, no-skill, pool), `judge` method data; contains the method line and its Details disclosure (stage table) | `StackCoverageStripComponent` (judged and unjudged), `SkillMethodBannerComponent` layout (its logic and IDs move in) |
| Changed `SkillVerdictFilterComponent` | same | Same inputs and outputs. Buttons stay `ptahButton variant=outline size=xs` with `[selected]`/`aria-pressed`; the hidden-candidate "Show all" action stays | (restyle only) |
| Changed `SkillSelectionRailComponent` | same | Same inputs and outputs. Selected skills list becomes a compact table (Skill, Source, Installs, Remove). Unjudged mode keeps its responsive rail | (restyle only) |
| Unchanged | `ptah-skill-draft-preview`, `ptah-stack-skill-consent`, Team Builder guidance and owner controls | Mount points move into detail rows; contracts stay | - |
| Changed `StackSkillReviewComponent` | same | All current inputs and outputs stay (Team Builder contract). Template composes the new tables | Card grids |

`StackSkillRowView` (computed in `StackSkillReviewComponent` from `store.visibleItemRows()` and `judgeItemsById()`): `itemId, name, version, kind, verdicts[] (dual Install + Build allowed), primary: SkillCandidateView | null, extraChosen: number, coverage: 'covered'|'available'|'unmatched'|'search-failed'|'build'|'not-needed', rationale {stage: 'decision'|'normal', text} | null, candidates: SkillCandidateView[], proposalIds[], searchFailed?: reason, notJudgedReason?`.
`SkillCandidateView`: `candidateId` (canonical, lowercased, `canonicalCandidateId()`; used for dedupe, DOM ids and `track`), `selectionKey` (consent-boundary `source/skillId` from `store.selectionKeyByCandidateId()` or `skillSelectionKey()`; the only value emitted through `selectionToggled`), `name, repo, fullId, installs (number | null), outcome: 'chosen'|'rejected'|'none'|'not-judged', stage: 'decision'|'normal'|null, reason, covers[] | null, rawEvidence | null, url (valid https or null), installed, description, matchedByName: boolean`.

### 3.1 Data sources and adapters (revised, finding #6)

All adapters are pure functions next to `stack-coverage.ts`, computed in `StackSkillReviewComponent`. Mode is `store()?.judgedMode()` as today (`stack-skill.store.ts:137`).

| Mode | Rows | Per-row facts | Selection | Item search |
| --- | --- | --- | --- | --- |
| Judged Analyze | `toJudgedRowViews(store.itemRows(), store.visibleItemRows(), store.stackCoverage())`: all rows come from `itemRows()` (`stack-skill.store.ts:374-386`); visibility comes from `visibleItemRows()` (verdict filter, `activeItemId`, pinned draft row; `:388-402`). Candidates = `row.candidates` (all outcomes and `candidateAssessments`, with `rejection.stage`) + `row.manualCandidates`, in the existing `buildJudgeItemRows` order (`stack-coverage.ts:542`). | Coverage, `selectedCount`/`totalCount`, `originalSearchFailed`, `registry`, `verdict` from the `stackCoverage()` entry with the same `itemId` | `store.isCandidateSelected()`; toggle emits `selectionToggled(candidate.selectionKey)` | Results from `itemSearchResultsByItemId()` then `retainedItemSearchResultsByItemId()` for that `itemId`; busy = review `searching()` while the submitted item is this `itemId`; error = `searchError()` for that item; request through `searchJudgedItem(store, itemId, query)` (draft guard included, `stack-skill-review.component.ts:519-534`) |
| Analyze unjudged fallback | `toUnjudgedRowViews(buildStackCoverage(detectedItems(), unmatchedItems(), searchFailures(), recommendations(), selectedIds()))` (`stack-coverage.ts:273`). Row id = existing `kind:name` key. Detail candidates = recommendations whose `splitStackEvidence(...).coveredItems` contains the item name; these set `matchedByName=true` and the detail shows "Matched to this item by name. The registry did not report exact evidence." | `state`, `selectedCount`, `totalCount`, `evidence` from the coverage item | `selectedIds()` input; toggle emits `selectionToggled(key(skill))` | "Search for {name}" calls existing `searchItem(name)` (`:587-592`): it fills the global query, submits a general search, and results show under Find more skills; focus moves to the results heading |
| Team Builder | No stack rows (it passes no `detectedItems`). Recommendation table from `recommendations()` sorted with `compareSkillsByInstallsDesc`; Covers cell shows `coveredItems`, or `rawEvidence` as "Evidence: ..." | none (summary-free; no summary, no verdict filter, no judged store required) | `selectedIds()`; emits `selectionToggled(key(skill))` | Global search only |

Outputs of the new children carry the element that opened an action so the review keeps its focus contract: `manualDraftRequested({ itemId, item, opener: HTMLButtonElement })`, `proposalDraftRequested({ proposalId, opener })`, `blankDraftRequested({ opener })`, `itemSearchRequested({ itemId, query })`, `toggleSkill(selectionKey)`, `rowToggled({ itemId, expanded })`, `escapeRequested({ itemId })`. The review routes them to the existing `openManualDraft`, `openProposalDraft`, `openBlankDraft`, `searchJudgedItem` and `transitionDraft` handlers (`stack-skill-review.component.ts:367-534,554-573`); `rememberDraftOpener` and its fallback to `#skill-review-title` stay. The opener element is read from `event.currentTarget` in the child template.

Primitives reused: `PtahTableComponent` in columns mode (`size="xs"`, `density="compact"`, `label`, `[columns]`, `[collapseBelow]="640"`, `wideDetail`), `ptahColumn`, `ptahNumeric`, `ptah-table-row-expander`, `ptahDetailRow`, `ptahDetailCell`, `ptahMessageCell`, `ptahButton`, `ptahIconButton`, `ptahBadge` (`appearance="outline" size="xs"`), `ptahCheckbox`. `ptahCollapsible` is not used in the new tables (finding #4).

Sticky header and bounded body (revised, finding #5). No new input on `PtahTableComponent`. The primitive gets one inert, stable class, `ptah-table-scrollport`, on its existing inner wrapper div (`table.component.ts:46-50`); the primitive itself attaches no rule to it, so lanes, usage, dashboard and memory tables keep today's overflow and measurements. The new `StackSkillTableComponent` uses `ViewEncapsulation.None` (precedent: `lanes-table.component.ts`) and scopes every rule under its own host class `.ptah-stack-skill-table`:
- `.ptah-stack-skill-table > ptah-table > .ptah-table-scrollport { max-block-size: min(60vh, 40rem); overflow: auto; scrollbar-gutter: stable; scroll-padding-block-start: 2.25rem; }`. The scrollport stays the inner wrapper in both legacy and columns mode, so sticky positioning is not captured by another overflow box. `scrollbar-gutter: stable` keeps `clientWidth` constant, so the overflow guard (`table.component.ts:333`) does not flip when the vertical scrollbar appears.
- `... > .ptah-table-scrollport > table.ptah-table-grid > thead > tr > th { position: sticky; top: 0; z-index: 2; background: var(--surface-1); }`. Direct-child selectors only, so nested candidate tables in detail rows keep static headers. `--surface-1` is opaque (the glass `--ptah-card-bg-subtle` may be translucent). The main table does not use `ptahStickyHeader`, so there is no inline-start sticky intersection. `border-collapse: separate; border-spacing: 0` on this instance keeps the header bottom border painted while sticky.

## 4. Table columns

Main stack table (revised, finding #4): `<ptah-table #table size="xs" density="compact" [columns]="stackColumns" [collapseBelow]="640" wideDetail label="Stack items and chosen skills">`, with `stackColumns = [{id:'item'}, {id:'verdict'}, {id:'skill'}, {id:'source', priority:1, minWidth:120}, {id:'installs', priority:2, minWidth:72}, {id:'coverage', priority:3, minWidth:96}, {id:'expand'}]` and a matching `ptahColumn="<id>"` on every `th` and `td` of the column. The primitive hides all optional columns when the host width is strictly less than 640 px (`width < collapseBelow`, `table.component.ts:241`), and the overflow guard may hide them one at a time above 640 (coverage first, then installs, then source). Every full-width cell (detail cell, `ptahMessageCell`, skeleton message row) binds `[colspan]="table.visibleColumnCount()"` (= 7 wide, 4 collapsed). Unjudged mode uses `[{id:'item'}, {id:'coverage'}, {id:'skills'}, {id:'expand'}]` (no optional column; colspan 4). The build table uses `[{id:'skill'}, {id:'items'}, {id:'status', priority:1}, {id:'actions'}]` with `wideDetail`. Nested candidate tables use the same rule with their own `[columns]` (source, installs, reason, covers optional) and their own `#table` reference. The detail `dl` shows each field whose column is hidden, using `table.isColumnHidden(id)`, so a guard-hidden column above 640 px is also reachable.

| # | Header | Cell | Width (wide / collapsed) | Collapse |
| --- | --- | --- | --- | --- |
| 1 | Stack item | `th scope=row`: name (500 weight) + version (muted), second line kind (`--ptah-text-caption-size`, muted). `truncate` + `title` | 22% / 34% | never |
| 2 | Verdict | `ptahBadge` outline xs: Install = ok, Build = info, No skill needed = neutral (muted ink), Not judged = warn. Dual verdict shows two badges | 7.5rem / 4.75rem | never |
| 3 | Skill | Install: `ptahCheckbox` (`aria-label="Select {skill}"`, `aria-describedby` = item meta id) + name `truncate` with `title="{repo}/{skill}"`; `+N more` caption with names in `title` when several are chosen. Build: "Project skill: {name}" muted. No skill: "None" muted. Not judged: first candidate with checkbox. Installed: add `Installed` badge (ok) | auto | never |
| 4 | Source | repo, muted, `truncate` + `title` | 17% | optional, priority 1 |
| 5 | Installs | `ptahNumeric`; abbreviated (103.7k) visible, exact count in `sr-only` and `title` ("103,700 installs") | 5rem | optional, priority 2 |
| 6 | Coverage | badge: Covered ok, Available warn, Search failed err, Build info, Unmatched / Not needed neutral | 6.5rem | optional, priority 3 |
| 7 | (sr-only "Details") | `ptah-table-row-expander` label "Details for {item}", controls `stack-detail-{itemId}` | 2.5rem / 2rem | never |

Row height (revised, finding #1): the primitive's compact density, 2.75rem (`table.component.ts:111-114`); no local override. The 640 px collapse width is an onboarding design choice (not a precedent value). Body font `--ptah-text-hint-size` (0.75rem); header `--ptah-text-caption-size` (0.6875rem), muted, weight 500, background `--surface-1` (opaque, sticky). Main row Skill cell below 640 px shows the checkbox and name only; `+N more` and the Installed badge move to the detail.

Detail row (`tr[ptahDetailRow]`, `td[ptahDetailCell] [colspan]="table.visibleColumnCount()"`), background `--surface-2`, padding `--ptah-space-3` / `--ptah-space-4`, sections in this order with `--ptah-gap-heading`:
1. Facts `dl` (always): Coverage "{state}: {selected} of {total} candidates selected" (registry coverage, from `stackCoverage()`), AI verdict "{verdicts joined with 'and'} ({model stage})", Search "Failed: {reason}" when `originalSearchFailed`. When a column is hidden (`isColumnHidden`), its fact joins the list: Source, Installs (exact), Coverage. The table legend above the main table, "Verdict is what the AI decided. Coverage is what you selected from the registry.", is linked by `aria-describedby` and keeps the two concepts apart.
2. Reason: "**Decision model:** text" or "**Normal model:** text"; build reason per proposal; search failure reason; not-judged reason. Max 72ch.
3. Candidates (revised, finding #2): `ptah-skill-candidate-table` `columns=[select, skill, source, installs, outcome, reason, link]`, order: chosen first, then the existing `buildJudgeItemRows` order (installs descending, `compareSkillsByInstallsDesc`). Skill cell = name (500), Installed badge plus visible caption "Installed. Selecting it reinstalls it.", full description (muted caption, wraps, never truncated) and a meta line `{repo or 'Unknown source'} · {exact installs or 'Installs unknown'} · {outcome}`. Reason cell = "**Decision model:** text" / "**Normal model:** text" for each candidate (per-skill rationale for chosen, rejection reason for rejected, "No verdict." otherwise) plus "Covers: A, B" (full list; the active filtered item in bold). Below 640 px the source, installs and reason columns hide and the meta line shows them in the Skill cell (source, exact installs, outcome, reason, covers). The checkbox `aria-describedby` points at that meta line at every width (visually hidden above 640 px), so it always resolves to source, installs, outcome and reason. Link: `ptahIconButton` anchor "View {skill} on skills.sh", `target=_blank rel="noopener noreferrer"`, only for valid https URLs; otherwise an sr-only "No registry page". The same candidate table and narrow rule apply to Other candidates, scoped and global search results, unjudged recommendations and the selected list.
4. Build: "Open project skill {name}" button (outline xs) scrolls and focuses the build table row.
5. Actions: "Search for {item}" (outline xs) and "Write a skill by hand" (ghost xs), disabled while preparing install. Judged: scoped results render here under "Results for \"{item}\"" (heading receives focus) with their busy, error and "No skills found for \"{item}\"." lines; retained results after clear stay. Unjudged: the action runs the general search (section 3.1). The manual draft panel (`SkillDraftPreviewComponent`) mounts here when it was opened from this row; the completed-opener guard and repeatable blank flow stay as today.

Expansion rules (revised, findings #2 and #7): one open stack detail at a time, except the row that hosts the open draft, which stays open and pinned (`store.pinnedDraftItemId()`). Opening another row closes the other non-draft rows. Collapsing, pressing Escape on, or filtering away the draft row routes through the existing `transitionDraft` guard: a dirty draft opens the discard dialog (Keep editing returns focus to the draft; Discard closes it and then the row); a busy draft (preview generating or creating) refuses the close and the row stays open. Escape inside the draft editor is handled by the draft first and does not reach the row. The `tr[ptahDetailRow]` stays in the DOM while collapsed (hidden), with id `{instanceId}-stack-detail-{itemId}`; only its content mounts on open.

Build table (revised, finding #2): columns mode as above. Skill cell = proposal name + description (caption, wraps). For items = item labels (name, version, path). Status = Not created / Created badge; the created path shows as visible `code` text in the detail ("Created at ...") and is announced through the existing status line after Create. Actions = Preview draft (outline xs; when blocked, `disabled` plus `aria-describedby` to the visible blocked-reason hint from `store.draftBlockedReason()`) + expander. Detail row: intro ("Complements the Install skill." / "No registry skill fits." / for search-failed items "Search failed for this item, so no registry skill was checked."), per-item model-prefixed reasons, created path, then the draft preview with its existing Retry and Edit by hand fallback.

Blank draft (finding #2): "Write a skill by hand" in Find more skills mounts the draft panel directly below the search form (also after an empty search); its created path shows there after Create, and the button opens a new blank draft again afterwards.

Other candidates: disclosure button (`aria-expanded`, `aria-controls`) "Other candidates (N)" opens `ptah-skill-candidate-table` `columns=[select, skill, source, installs, outcome, reason, link]` inside a 16rem bounded viewport. Visible when `store.showOtherCandidatesSection()` (judge present, method not `none`, verdict filter All, residual list not empty; `stack-skill.store.ts:452-460`). Intro: "Skills the search found that the AI did not pick for any item. You can still select them."

Find more skills: unchanged form (labeled input, Search, Write a skill by hand). Results: heading "Results for "{query}"" + candidate table `columns=[select, skill, source, installs, link]`.

Unjudged mode (Analyze fallback): stack table columns Stack item, Coverage (Covered / Available / Unmatched / Search failed), Skills ("{selected} of {total} selected", "No recommendation matched", "Search failed"), expander. Unmatched and search-failed rows stay as rows with their reason and "Search for {name}" (general search). Below it "Recommended for this workspace (N)" with `columns=[select, skill, source, installs, covers, link]`. Team Builder: no stack table, no summary, no filter; recommendations, search, guidance and owner controls as today (section 3.1).

Summary: `dl` grid of 5 stats (3 columns below 520 px). Label caption muted; value `--ptah-text-section-title-size`, weight 600, `tabular-nums`. Method line below a faint rule: "Picked by AI. Decision model: N items. Normal model: N items. Not judged: N items." + Details disclosure with a stage table (Stage, Status badge, Provider and model (collapsible), Items numeric, Detail). Fallback copy: "Sorted by registry installs. The AI did not judge these skills."

Filter toolbar (revised, finding #2): verdict filter group (judged only) + a "Stack item" native select bound to `store.activeItemId()` (judged) or the existing `activeItemState` (unjudged): option "All items" plus one option per item by ID, label "{name} {version} ({path}) · {kind}", so equal names stay distinct. Choosing "All items" clears it. Below: live text "Showing N of M items. K unique skills chosen." (K = unique `candidateId` of chosen candidates in visible rows) and, when a filter hides pool candidates, "{store.hiddenPoolCandidateCount()} more candidates are hidden by the filter. [Show all]"; Show all calls `store.resetFilters()` (verdict All and item cleared). Both filters feed the store only, so `visibleItemRows()`, `visibleProposals()`, the Other candidates predicate and the hidden count stay consistent; the pinned draft row and its proposal stay visible through any filter. The proposed free-text item filter is dropped (it had no store equivalent). Filter buttons are rendered once with `track option.value` so the focused button survives a change.

## 5. States

| State | Where | Presentation |
| --- | --- | --- |
| Initial finding | stack table body | `aria-busy` on the scrollport, `ptahMessageCell` `role=status` "Finding skills for your stack…", 6 skeleton rows `aria-hidden`; summary, Build and Other candidates hidden; verdict buttons and item select disabled, no counts; Find more skills visible with its input and buttons disabled (`blocked()` includes `loading()`); Re-run disabled; rail "Finding skills…", no meter, primary "Continue without skills" disabled, Skip enabled. Stack-loading copy for the unjudged table stays separate from the judged initial finding |
| Re-run busy | header + table | Old rows stay; Re-run button busy and disabled; checkboxes disabled |
| Model readiness blocked | page alert | Existing recovery content (provider/model, sign in, retry) in an alert above the summary; Back and Skip stay |
| Whole-request error | stack table body | `role=alert` message cell: "Could not load the skill review. Check your connection, then try again." + Try again (outline) + Back (ghost, shown when `backOnLoadError`). Summary, toolbar, Build, Other and Find more skills hidden; selection empty; rail primary "Continue without skills" and Skip enabled |
| Action error / preview error | alert above summary | "Could not preview skills. Your selection is kept. Try again." + Try again; selection unchanged |
| Search failures / degraded | warning alert | "Search failed for N items: A, B." with a disclosure listing item and reason |
| Selection reset after re-run | info alert | "Selection reset to the new picks." + Dismiss |
| Dirty re-run / async ready | warning alert | Keep editing / Discard edits and re-run; blocked reason when preview or Create is busy |
| Judged empty | table message cell | "No skills found for this stack." + Search the registry (outline, focuses the search input). Summary, toolbar, Build and Other hidden; Find more skills enabled; rail "0 of N selected" with primary "Continue without skills" (the message cell does not repeat it). Unjudged empty keeps its recommendation-empty and no-match copy |
| Filter no match | table message cell | "No items match this filter." + Show all items (`store.resetFilters()`) |
| Hidden candidates | toolbar status line | "N more candidates are hidden by the filter. Show all" from `hiddenPoolCandidateCount()` |
| Preparing install | footer | Primary "Preparing install…", `aria-busy`, disabled; Skip disabled; table stays visible |
| Consent | modal | Existing `StackSkillConsentComponent`, unchanged in this pass (prototype shows it only for context) |
| Installing / partial / cancelled | modal busy + alert | As today; installed skills show an `Installed` badge in Skill cells |
| Installed, navigation failed | page | Existing "Skills installed" recovery view |
| Draft open | detail row of opener | Draft panel inside the opener's detail row; the row stays pinned through filter changes |

### 5.1 State and action branches kept (finding #3)

| Inventory # | Branch kept | Where |
| --- | --- | --- |
| 3, 5 | Stack loading (unjudged) and judged initial finding keep separate copy; missing-summary and no-analysis copy keep their own message cell text | Stack table message cell |
| 5 | Degraded-only warning shows even when the failed-item count is 0; search-failure alert lists items with a reason disclosure | Alerts above the summary |
| 6, 38, 40 | Unjudged recommendation-empty and no-match copy, and the Team Builder host recovery, render when no stack table mounts | Recommendations section; Team Builder host |
| 4, 7, 8 | Initial versus re-run recovery (re-run keeps old rows and selection; reset alert with Dismiss); blocked async apply has its own Dismiss independent of the dirty-rerun prompt | Alerts |
| 9, 10 | Method variants: judged ("Picked by AI" + per-stage counts), partial (with Not judged count) and none ("Sorted by registry installs..."); stage table keeps stage category, configured / attempted / used model and render-scoped IDs. When provider and model columns collapse, the Detail cell repeats "Model: {provider}, {model}" | Summary |
| 23, 24 | Search announcements name the submitted query ("No skills found for \"{query}\"." / "{n} skills found for \"{query}\"."); clear and stale-response handling unchanged | Find more skills status line |
| 31, 38 | Selected list empty copy "No skills selected yet."; loading rail copy; pool math (`n of pool`) and selection lifetime unchanged | Rail |
| 32 | Helper keeps the generic (count unknown), exact positive count ("1 selected skill contains scripts..." / "{n} selected skills...") and zero-script (no sentence) branches at every width; "Next: project guidance." stays | Rail helper line |
| 36, 37 | Partial install keeps installed names, the failed skill and its reason; navigation-failure recovery view unchanged | Alerts; recovery view |

## 6. Accessibility

- Native `table`, `thead`, `th scope=col`, row header `th scope=row` per row; table `aria-label`.
- Expanders: `ptah-table-row-expander` (button, `aria-expanded`, `aria-controls` -> detail row id). Detail content mounts only while open.
- Escape inside a detail row closes it and returns focus to its expander (draft rows: see the expansion rules in section 4). A filter change that hides the open row closes it; focus stays on the filter control that caused it (the control is not re-rendered). The draft row stays pinned.
- Focus preservation (finding #7): every `@for` tracks a stable identity (`itemId`, `candidateId`, `proposalId`, filter value), so toggling a checkbox, a filter or a row does not recreate the focused node. Checkbox ids are `{instanceId}-{tableId}-{candidateId}`; the meta line id adds `-meta`, so the same candidate in the main row and in a nested table never share an id. When the focused element is removed: Remove in the selected list moves focus to the next row's Remove, else the previous, else Show selected; a removed stack row moves focus to the item select; a closed draft returns focus to its opener, else to `#skill-review-title`.
- Focus visibility near sticky parts: the scrollport sets `scroll-padding-block-start` to the header height and the page scroller sets `scroll-padding-block-end` to the measured rail height (`--skill-rail-h`, ResizeObserver), so programmatic focus (build row, draft heading, returning expander) is never under the sticky header or footer.
- Draft: focus moves to the draft heading on open and returns to the opener on close (as today). Discard dialog unchanged.
- Checkbox: `aria-label="Select {skill}"`, `aria-describedby` = the item meta (main table) or reason cell (nested). One canonical key: toggling in any table updates every checkbox of that key.
- Installs: abbreviated text `aria-hidden`, exact count in `sr-only`.
- Live regions: table `announce()` for "18 of 18 items", selection count `aria-live=polite`, search results announcement as today.
- Focus ring (revised, finding #7): `--ptah-focus-ring-width` 2 px, `--ptah-focus-ring-offset` 2 px. The review host sets `--ptah-focus-ring-color: var(--ptah-link)` for its subtree only (`:host` of `StackSkillReviewComponent`). `--ptah-link` is an existing token measured per theme for text (`styles.css:146-155,371-377`: gold, gold-strong in light, `--ptah-accent-ink` in the 32 stock themes), so it clears 3:1 on every row surface (table below). Glass mode keeps its own `--glass-focus` rule.
- 400 px: `[collapseBelow]="640"` hides Source, Installs, Coverage; the detail `dl` shows them. Nested tables hide Source, Installs and Reason and show them in the Skill cell meta line. The selected list shows source and exact installs under each name. The rail keeps count, coverage meter label, Show selected, actions and the full helper (script information is never hidden); the expanded selected list is bounded to `min(14rem, 30vh)`, and `min(10rem, 22vh)` below 520 px, and scrolls. Measured in a real 400 x 900 viewport: no horizontal scroll (document 400 px), rail 138 px collapsed, 302 px expanded.
- Reduced motion: expander rotation and skeleton pulse off under `prefers-reduced-motion`.

### Contrast (WCAG 2.2 AA; 4.5:1 text, 3:1 non-text). Measured with OKLCH -> sRGB from the theme values (script in the handoff note).

| Pair | anubis (dark) | anubis-light |
| --- | --- | --- |
| base-content on surface-0 | 14.86 | 15.91 |
| base-content on surface-1 (thead, hover) | 14.01 | 14.41 |
| muted (`--bcm`) on surface-0 | 6.06 | 6.03 |
| muted on surface-1 | 5.71 | 5.46 |
| muted on base-300 (selected row) | 5.01 | 5.01 |
| outline badge ok / warn / err / info on surface-1 | 5.30 / 6.23 / 4.64 / 4.75 | 5.17 / 5.28 / 5.55 / 5.49 |
| filled badge (10% mix) err / info on surface-1 | 4.22 / 4.23 (fail) | 4.74 / 4.77 |
| link (`--ptah-link`) on surface-0 | 8.81 | 6.28 |
| primary-content on primary (CTA) | 4.82 | 6.84 |
| checkbox edge (`--ptah-control-edge`) on surface-0, 3:1 | 5.17 | 3.81 |
| focus ring `oklch(var(--p))` on surface-0, 3:1 | 3.59 | 1.40 (fail) |
| focus ring `--glass-focus` (base-content) on surface-0 | 14.86 | 15.91 |
| focus ring `--ptah-link` on surface-0 / surface-1 (thead, hover, rail) / surface-2 (detail) / surface-3 / base-300 (selected), 3:1 | 8.81 / 8.31 / 8.24 / 7.43 / 7.29 | 6.28 / 5.68 / 5.61 / 5.26 / 5.21 |
| focus ring `oklch(var(--p))` on base-300 (for comparison) | 2.97 (fail) | 1.16 (fail) |

Result: badges in rows use `appearance="outline"` (filled ones fail on hover rows in dark). The default focus ring fails in light and on dark selected rows, so this surface uses `--ptah-link` (all pairs pass). A project-wide token fix stays a separate task.

## 7. Capability mapping (41 inventory rows)

| # | Capability (parity-inventory.md) | New location |
| --- | --- | --- |
| 1 | Page title, optional guidance, Back with analysis slug | Header: Back (ghost xs), h1/h2 by `headingLevel`, hint line |
| 2 | Load, resume, restore selection, stale guard | Unchanged data flow; feeds `StackSkillRowView` |
| 3 | Initial finding, stack loading, re-run busy | Stack table message cell + skeleton rows; Re-run busy; old rows stay |
| 4 | Setup model readiness and recovery | Page alert above summary |
| 5 | No analysis, whole-request error, action error, warnings, search failure list | Table error message cell; alerts above summary |
| 6 | Judged / unjudged empty, stack-filter no match, focus search | Table empty message cell; "Search the registry" focuses search input |
| 7 | Re-run skill search and reset feedback | Header action; info alert with Dismiss |
| 8 | Dirty re-run and async ready prompts | Warning alert actions above the table |
| 9 | Judge method summary | Summary method line |
| 10 | Method Details disclosure with stages | Summary Details -> stage table |
| 11 | Coverage counts, legend, per-item state and verdict | Stat row + Verdict and Coverage columns; dual verdict = two badges |
| 12 | Stack-item filter toggle, distinct equal names, Show N more | "Stack item" select by ID in both modes ("All items" clears); labels add version, path and kind. Bounded scroll viewport replaces "Show N more" (decision 12) |
| 13 | Verdict filter with counts, Show all resets both | `SkillVerdictFilterComponent` in toolbar |
| 14 | Install recommendation list, sort, dedupe, identity, installs, Installed badge, reinstall hint | Skill/Source/Installs cells; Installed badge; reinstall hint in the nested row `title` and `aria-describedby` |
| 15 | Covers chips, +N, full covers | "Also covers" line in reason cell; Covers column in unjudged recommendation table |
| 16 | Judged rationale with model prefix, rejection or No verdict, More/Less | Detail row reason line + Outcome/Reason columns |
| 17 | View on skills.sh | Link column (icon anchor) in every candidate table |
| 18 | Native select checkbox, one canonical selection, defaults | Checkbox in Skill cell and Select column; shared key |
| 19 | No registry skill chosen (Build / No skill needed / search failed) | Stack table rows with those verdicts; filter Build or No skill needed |
| 20 | Stack items rejected candidates per item, not-judged rows | Detail row nested candidate table; Not judged verdict rows |
| 21 | Other candidates disclosure | "Other candidates (N)" disclosure + candidate table |
| 22 | Per-item Search for X with scoped results | Detail row action + scoped results table in the detail row |
| 23 | Find more skills form, clear, focus | Search section (unchanged form) |
| 24 | Search busy, error, empty, dedupe, retained selection | Results table states; selection kept in footer |
| 25 | Build for this project proposals | Project skills to build table |
| 26 | Preview draft generation, error, retry, stale guard | Build table Preview draft -> detail row with draft preview |
| 27 | Write a skill by hand (per item, blank) | Detail row action; search section action |
| 28 | Draft Edit/Preview, fields, path, duplicate slug, Create | `SkillDraftPreviewComponent` inside the opener's detail row |
| 29 | One open draft, pinned row, discard dialog, focus | Opener row stays pinned and expanded; dialog unchanged |
| 30 | Consent vs draft exclusivity, blockers, skip builds | Footer disabled reasons; draft row actions |
| 31 | Selection rail counts, coverage, selected list, Remove | Sticky footer; "Show selected" -> selected skills table with Remove |
| 32 | Primary / secondary actions, helper, script warning | Footer actions and helper line |
| 33 | Preparing install, preview validity, retry | Footer busy primary; preview error alert |
| 34 | Consent modal content | `StackSkillConsentComponent` (unchanged) |
| 35 | Per-skill approval, Back/Escape, busy | Consent modal (unchanged) |
| 36 | Installing / partial / cancelled / installed | Modal busy + alerts; Installed badges in Skill cells |
| 37 | Continue to Project guidance, recovery view | Footer CTA; existing recovery view |
| 38 | Unjudged recommendation cards | "Recommended for this workspace (N)" candidate table, search results above it |
| 39 | Team Builder project guidance and owner decision | Unchanged sections below the tables in Team Builder |
| 40 | Team Builder consent, inert review, recovery | Unchanged Team Builder host |
| 41 | Standalone project-evidence draft (wrapper) | Unchanged `ProjectSkillDraftComponent` contract |

## 8. Team Builder impact

- `StackSkillReviewComponent` keeps every input and output that `team-builder-start.page.html:305` binds. No new required input. `mode` is derived inside (judged store present = judged).
- Team Builder renders the unjudged path: recommendation candidate table, search results table, selection footer in its responsive rail form, guidance and owner controls, consent. Cards are gone there too.
- Specs to update: `team-builder-skill-review.component.spec.ts` selectors `skill-pick-card` -> `skill-candidate-row` (keep `data-testid` per row). Keep `stack-coverage-strip` test id on the summary, or migrate the assertions.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Expander in a trailing column | leading, trailing | `lanes-table.component.html` uses a trailing `lane-expander` column | Yes |
| Collapse below 640 px | 520, 640, 950 | `usage-breakdown-table` folds at 640 px; lanes use 950 for 8 columns; this table has 7 narrow columns | Yes |
| Outline badges in table rows | filled, outline | Filled err/info measure 4.22/4.23 on dark hover rows; outline 4.64/4.75 | Yes |
| Build proposals get their own table, plus a link from each item row | only in stack rows, own table | A proposal links several items; draft state is per proposal (`skill-build-row.component.ts`) | Yes |
| Covers chips become text | chips, text | Chips caused the card height; text keeps the fact | Yes |
| Sticky header through an inert `ptah-table-scrollport` class on the primitive's inner wrapper plus scoped onboarding CSS (round 1) | new primitive inputs; selector on incidental DOM; inert class hook | Review finding #5: no global behavior change, stable contract, inner wrapper stays the scrollport in both modes | Yes |
| Columns mode with `[columns]` + `ptahColumn` and `visibleColumnCount()` colspan (round 1) | `ptahCollapsible` + manual count; columns mode | Review finding #4; `table.component.ts:247-249`, `table-detail.ts:96-100` | Yes |
| Focus ring `var(--ptah-link)` scoped to the review host (round 1) | keep default token; `--glass-focus`; `--ptah-link` | Measured 5.21-8.81:1 on all row surfaces; default fails 1.16-1.40:1 in light | Yes |
| Exact item select replaces the proposed text filter (round 1) | text filter; select by ID | Review finding #2: store filters drive hidden count, proposals and Other candidates | Yes |
| Compact row height 2.75rem from the primitive (round 1) | local 2.25rem override; primitive value | Review finding #1; no new value | Yes |
| Judged "Show N more" chip overflow replaced by the scroll viewport | keep, replace | All rows stay in the DOM; nothing is hidden | Yes |
| Consent modal not redesigned | redesign, keep | Out of the user's complaint; capabilities 34-35 marked keep | Yes |

## Proposed Removals

None.

## Open questions

1. Resolved in round 1: light focus ring uses `--ptah-link` on this surface (section 6). A project-wide fix of `--ptah-focus-ring-color` remains a separate task.
2. Resolved in round 1: the rail keeps the helper and meter at 400 px (138 px collapsed); the selected list is bounded instead.
3. Resolved in round 1: Build and Other candidates stay hidden during initial finding; Find more skills shows with disabled controls.


## Revision 1 responses

| Finding | Change made (spec section / prototype selector), or reason for no change |
| --- | --- |
| 1 Minor | Row height now the primitive's compact 2.75rem, no override; 640 px recorded as an onboarding choice (section 4 "Row height", Decisions). Prototype `--row-h`. |
| 2 Serious | Section 4: facts `dl` with per-item selected/total and the Verdict/Coverage legend; exact item select by ID with Show all = `store.resetFilters()`, hidden count from `hiddenPoolCandidateCount()`, pinned draft row; unique chosen count; chosen-first then installs-descending candidate order; one selection key across all appearances; full description, model-prefixed per-skill reason, Covers with active item, Installed caption, source/install fallbacks; meta line for every candidate table at narrow width; unjudged unmatched/search-failed rows with general Search for X; residual predicate; build description, failed-search intro, created path, blocked reason, Retry/Edit fallback; blank draft mount under the search form; expansion rules with dirty/busy draft guard. Prototype: `#item-select`, `#showing`, `#hidden-cands`, `candTable()` meta lines, `#build-table`, `#blank-draft-mount`, `#discard-dialog`. |
| 3 Moderate | New section 5.1 maps every listed branch (inventory 3-10, 23-24, 31-32, 36-38, 40). Prototype rail helper implements the generic / count / zero branches (`renderRail`). |
| 4 Serious | Section 4 main table: `[columns]` + `ptahColumn`, numeric `[collapseBelow]`, strict less-than, `visibleColumnCount()` colspan for detail, message and skeleton rows; same rule for build, unjudged and nested tables; build table `wideDetail`. Prototype `syncSpans()` counts visible header cells (7 wide, 4 at 400 px, verified). |
| 5 Moderate | Section 3: no new inputs; inert `ptah-table-scrollport` class on the existing inner wrapper plus rules scoped under `.ptah-stack-skill-table` (ViewEncapsulation.None, lanes precedent), direct-child sticky `th`, opaque `--surface-1`, `scrollbar-gutter: stable` for the overflow guard. Chosen over default-off inputs because it changes no behavior or measurement in other tables. Prototype `.scrollport.sticky-head`. |
| 6 Serious | New section 3.1: adapters and sources for judged (`itemRows`, `visibleItemRows`, `stackCoverage`, item search maps), unjudged (`buildStackCoverage`, name-based match labeled as such) and Team Builder (summary-free, no judged store); `candidateId` versus `selectionKey`; child outputs carry the opener element and route to the existing handlers. Prototype states "Analyze fallback" and "Team Builder". |
| 7 Serious | Section 6: `--ptah-focus-ring-color: var(--ptah-link)` on the review host, measured on five surfaces in both themes; stable `track` identity, unique ids, removal destinations, detail row kept in DOM, draft handles Escape first, scroll padding for sticky parts. Prototype `--focus: var(--link)`, `keepFocus()`; verified that a verdict click and a nested checkbox keep focus. |
| 8 Moderate | Prototype bar wraps (`.proto-bar fieldset` min-width 0, wrap) and a "Viewport" width mode; captured at a real 400 x 900 viewport (document width 400 px, page top and first rows visible). Selected list bounded and scrollable (section 6, `.selected-panel`). Screenshots `viewport-400x900-*`. |
| 9 Serious | Section 5 states rewritten; prototype loading hides summary, Build and Other, disables filters and search, empties selection; empty and load-error hide Build and Other and show "Continue without skills"; screenshots `loading-sidebar-dark`, `empty-sidebar-light`, `load-error-sidebar-dark`, `preview-error-light`. |
| Lane-introduced constraints | Updated in `prototype/README.md`: the `stickyColumnHeader`/`maxBlockSize` proposal is replaced by the scrollport class hook; added the scoped focus color and the item select. |
