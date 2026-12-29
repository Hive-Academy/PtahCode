# Design: visual agent reports (phase 1 draft)

Inputs: `research-inventory.md` (what exists, with file:line evidence) and `research-external.md` (other products, cited).

## 1. Principles

1. Result first. One sentence with the verdict, then the visual, then at most three short lines.
2. Host values, not typed values. A number that the host knows comes from a host source. A model-typed number must come from a tool result of this session.
3. Honest states. `unknown`, `not run`, `failed`, `skipped`, `pending`, `estimate` are visible states with their own icon and word. Never 0, never green.
4. Risks and decisions are never only inside a chart, a cell or a collapsed accordion. They are a `note` or a decision card, above the fold.
5. Status is icon + word + color (WCAG 2.2 SC 1.4.1). Every chart has a text summary and a data table.
6. Extend ptah-ui and the declarative-dashboard renderer. No new rendering stack, no model-written inline HTML.
7. A short question gets a short plain answer.
8. Order by need: rows and sections that need the user come first.
9. Words for the user, not for the system. A review verdict reads "Do not merge yet", never "Error:" ("Error" means that something in Ptah failed). Provenance reads "Live from Ptah, 21:40", never source names such as `$sessions`.
10. A needed decision is the strongest element on the screen, stronger than any warning box. "Block source" sits in a message menu, not below each message.

## 2. Situations and gaps

| Situation | Today (best possible) | Gap |
| --- | --- | --- |
| Status of parallel sessions and PRs | literal `table` with typed state words; agent types PR numbers and CI counts | no state tokens or icons; no `$sessions`, `$prs`, `$ci`; values are typed by the model |
| Review verdict | `card` + `badge` + `note` list | no single verdict layout; severity order not enforced; findings can hide in accordions |
| Comparison with a recommendation | literal `table` + `note ok Recommended: …` | no highlighted row; no column alignment |
| Plan with phases | `progress` lines or a list | no ordered step tracker with state |
| CI state | typed table | no `$ci`; no timeline |
| Task board with 700 tasks | a table hits the 200-line / 8 KiB cap | no `$tasks` scalars; no link to the board |
| Decision the user must make | prose or a list | no choice layout; no reply path from a block |
| Before-and-after image | HTML page with data: images | no image element; pages cannot update in place |

## 3. Proposed set, ranked by value per effort

Effort: S = under 1 day, M = 1-3 days, L = more than 3 days, each with tests and the gallery entry.

Revision 5 (parent decisions + independent review): a "Visual reports" switch, default OFF; one form table (section 5.1); host sources before new chart kinds; the `$tests` empty-state bug first.

| Rank | Item | Kind | Effort | PR |
| --- | --- | --- | --- | --- |
| 0 | Bug: `$tests.passed` shows `0` when no tests ran (`shots/current/8-source-no-data-*`); with no detected test run every `$tests` scalar reads `not detected` (PR #2186) | bugfix | S | 0 |
| 1 | "Visual reports" switch (default OFF) with the v4 text, the gate of section 12, the form table of section 5.1, and the move from the personal style (sections 6, 11) | prompt | S-M | 1 |
| 2 | Page kit + 4 report templates in the skill (section 10, level 1) | skill | S | 2 |
| 3 | `$sessions`, `$prs`, `$ci` sources + `status` board + `ptah_report_data` for pages (section 8) | sources | L | 3-4 |
| 4 | Update a published page in place by stable id (section 9) | artifact | M | 5 |
| 5 | Block feedback: one correction per turn, cost measured (section 7.1) | foundation | M | 6 |
| 5b | Template publish (agent sends JSON, host builds the page; section 10 level 2) | artifact | M-L | after 4 |
| 6 | Readable text form for VS Code, CLI, bots, copy and voice (section 7.2) | foundation | M | 7 |
| 7 | `$tasks` source (counts + capped rows + board link) | source | M | 8 |
| 8 | `steps` phase tracker and `verdict` card | elements | S | 9 |
| 8b | Decision log: store, 3 tools, page template, `decide` card on the same shape (section 13) | store + tools + template | M-L | own PR after 8 |
| 9 | `decide` decision card (fills the composer; uses the section 13 data shape) | element | M | 10 |
| 10 | Streaming skeleton + small grammar extensions (trend `vs`, `table pick N`, `card span 2`, column align) | foundation | S | 11 |
| 11 | `timeline` + richer charts (2-4 series, axis titles, stacked bar, target marker, label thinning) | elements | M | 12 |
| 12 | Image compare (page first, panel later) | element | L | later |

### 3.1 Component sheets

Common states for every element:
- loading: a skeleton with the title while the fence streams or a source reads `pending`;
- live: a `display <id>` surface that the agent replaces in place;
- stale: a frozen block (after the 8-live-block window, or a live-only source after reload) shows "as of HH:MM";
- error: a source that is not available shows `unavailable`; an invalid block shows the text form plus the reason (and the reason goes back to the agent, item 2).

Phone (390 px): grids collapse to one column; tables keep the first column fixed and scroll the rest; horizontal step trackers turn vertical; charts thin category labels.

#### `status` board (rank 3)
- Purpose: many items, one state each: sessions, PRs, phases, CI jobs, lanes.
- Contract:
  ```
  status Parallel work
    - Mobile chat layout | done | PR #2083 merged | 2 h ago
    - Remote desktop | running | CI 7 of 9 | 12 min
    - Bots gateway | blocked | review requested | 1 d
  ```
  `state` = `done running queued review blocked failed skipped unknown`. Source form: `status $sessions`, `status $prs`, `status $ci`. Max 50 rows; summary chip line ("3 done · 1 running · 1 blocked") computed by the renderer.
- Placement: inline or panel.
- A11y: a `<ul>`/table with the state as text; icon `aria-hidden`; summary as the first line. Text form: `- [blocked] Bots gateway: review requested (1 d)`.

#### `steps` phase tracker (rank 8)
- Purpose: a plan with ordered phases, where the work is now.
- Contract: `steps Title` then `- Label | state [| percent]`. Max 12 steps.
- Placement: inline or panel (update by id).
- Phone: vertical list. A11y: ordered list, `aria-current="step"` on the running step. Text form: `1. [done] Design  2. [running 60%] Style …`.

#### `verdict` card (rank 8)
- Purpose: a review or check result with a clear decision and findings in severity order.
- Contract: `verdict <ok|warn|error> <headline>` then `- <error|warn|info|ok> | finding [| location]`. Max 20 findings. The renderer sorts by severity and shows counts per severity.
- A11y: heading with the verdict word; findings list. Text form: `Verdict: approve after 2 fixes (1 error, 1 warning)`.

#### `decide` decision card (rank 9)
- Purpose: a choice the user must make, with the recommendation.
- Contract: `decide <question>` then 2-4 `- Option | why [| recommended]`. One `recommended` at most.
- Behavior: a click puts "Option 2: <label>" into the composer. The user sends it. No automatic send, no new action channel, works while the session is busy.
- Rules (review M3): no option is preselected; if the composer already has text, the choice goes on a new line after it and nothing is removed; a frozen (old) card is inert; at most one `decide` per answer; disabled while a remote client is not connected (section 3.1b).
- A11y: `role="radiogroup"` with arrow-key movement and the full option text as the name; the recommended option says "recommended" in text. Text form: numbered list with "(recommended)".

#### Host sources (ranks 3, 6, 10)
See section 8.

#### Grammar extensions (rank 12)
- Trend baseline: `-12% good vs main`.
- `table pick 2`: highlights row 2 as the recommended row and adds "recommended" for screen readers.
- `card span 2` inside a grid.
- `cols` alignment: `cols name | cost:right`.

#### `timeline` (rank 13)
- `timeline Title` then `- time | tone | event`. Max 30 entries. Text form: one line per entry.

#### Richer charts (rank 14)
- `chart bar Title | Series A | Series B` with points `label | 1 | 2` (2-4 series); `axis Runs | Seconds`; `chart stack`; `progress Coverage | 84 | ok | target 90` (bullet marker). Labels thin below 480 px. Always a data table.

#### Image compare (rank 15)
- Page first (data: images in `ptah_artifact_publish`). A panel element later, only for workspace files under `.ptah/` read by the host, never URLs.

#### Foundations (ranks 2, 4, 11)
- Feedback and text form: see section 7.
- Streaming: a skeleton card while the fence is open, not raw code.

### 3.1b Remote browser and 390 px (requirement for every item)
The user opens pages, Markdown files and `ptah-ui display` surfaces from a paired remote browser too (slice A3 of another session builds the transport; today `ptah-artifact:` exists only in Electron). So:
- Every new block, the text fallback and the page update in place must work in the remote browser and at 390 px. Acceptance for each phase 2 PR: one Electron shot and one remote-client shot at 390 px, both themes.
- Page update in place (section 9) uses the transport that A3 adds, not the `ptah-artifact:` protocol. It goes after A3 merges, on top of its `artifact-viewer.component.ts` change.
- Display panel changes for new blocks go on top of A3's `display-panel.component.ts` change.
- The decision card fills the composer. The composer files belong to the remote client task (TASK_2026_2647) for now, and the card must also be disabled while the remote client is not connected. Coordinate with that task first.
- Host sources (`$sessions`, `$prs`, `$ci`, `$tasks`) resolve on the desktop host and reach the remote browser as resolved values; the remote browser never calls GitHub.

### 3.2 Open details that the mock-up chose (decide in phase 2)
1. Status board rows show CI as a second state chip and sort most urgent first: blocked, review, running, done.
2. "Waits for your answer" uses `blocked`; there is no separate `waiting` state. Option: add `waiting` (it is not a failure).
3. `status $ci` inside a verdict lists only checks that did not pass; passed checks fold into the count. The renderer sorts findings by severity.
4. A literal table sets alignment in the header cell (`Effort:right`), not only in `cols`.
5. The renderer styles "(estimate)", "unknown", "not measured", "not run" and "unavailable" in cells as dashed muted chips.
6. A step's third cell takes "3 of 5" as well as a percent.
7. New source forms used by the 712-task strip: `chart stack … | $tasks` and `status $tasks blocked` (a filter word). Not defined yet.
8. In dark, state words use one step lighter colors than the theme (for example `#4ade80`), because the theme colors of running and failed fall below 4.5:1 on `base-300`. This is a theme fix to make in the renderer.

## 4. What I would not build, and why
- Model-written inline HTML in messages: security review, token cost, no theme, poor screen-reader result. Pages already cover it.
- Pie, donut, gauge, radar: poor reading accuracy; `meter` and the target marker cover the cases.
- An inline board of 700 tasks: counts + top rows + a link to the Tasks page.
- Free colors per element: theme tones only, so both themes and contrast stay correct.
- Auto-refresh timers in blocks: a display id update by the agent, or a host source, gives live state.
- General forms from text: only the decision card, which fills the composer.

## 5. Where the rules live
| Layer | Owns | Always on? |
| --- | --- | --- |
| Instruction hint (`ptah-ui-hint.ts`) | mechanics: fences, display ids, sources, "the host supplies values", page threshold, and the three truth rules (no invented values, visible unknown states, no hidden risk) | yes, Electron |
| Per-turn hook (`surfaceHookGuidance`) | an explicit page request publishes a page | yes |
| Skill `ptah-surface-authoring` | grammar, examples, recipes for each situation | on demand |
| "Visual reports" switch (section 6) | when to go visual, page for reports, blocks for smaller results, result first, page layout and look, word budget, honesty rules | default OFF; Electron main chat only |

Revision 3: with "a report is always a page", the hint ("Blocks alone never suffice for reports") and the hook ("Do not answer with ptah-ui blocks alone") agree with the style. Keep both. Only one small change: the hint names the new page templates (section 10) when they ship. The earlier proposal to say "a status fits in one block" is withdrawn.

### 5.1 One form table (review C1, C4, M6)

The hint, the hook, the skill, the switch text and the mock-up all use this table, and only this table. The first row that matches wins. The parent's interim style uses the same split ("quick status = block, report = page").

| Order | The answer is… | Form |
| --- | --- | --- |
| 1 | for a lane, a subagent, another agent, a file, a commit or a pull request | plain text |
| 2 | in a session that cannot render ptah-ui (no ptah-ui hint) | text form (Markdown) |
| 3 | a yes-or-no or one-fact answer, an explanation, code, or a question back | plain text, 1-4 sentences |
| 4 | an explicit request for a report, dashboard, audit or overview page | page |
| 5 | more than 3 sections, more than 20 rows, more than 6 phases, more than 3 options, or images | page |
| 6 | the same status that changes during long work | panel (`display <id>`) |
| 7 | a status of at most 12 items, a verdict, a comparison of 2-3 options, a plan of at most 6 phases, a decision, test or CI results, a recap, changed files, usage | one block |

Ownership: the hint keeps the mechanics and rows 4-5 (it is always on in Electron); the per-turn hook fires only for row 4 words; the switch text carries the whole table when it is ON; the skill copies the table for reference. So "Should I merge?" is row 6 (a verdict), and "Give me a status report" is row 4.

Delivery: the Claude binary knows only its own built-in names. Any Ptah text must carry its own body: Claude sessions take the append path, Codex chat and provider sessions take it as instructions. Section 6 decides the form.

## 6. Full output style or a "Visual reports" switch

Output styles are exclusive: one style at a time. A user who already uses a style (for example a writing-standard style) loses it when they select a "Visual reports" style.

| | A. Full output style | B. "Visual reports" switch (layer) |
| --- | --- | --- |
| What the user does | selects "Visual reports" in the style list | turns on one switch; the selected style stays |
| Works with another style | no, it replaces it | yes |
| Where the text goes | style slot: flag path is not possible (unknown name to the binary), so a new Ptah tier with a body on the inject path; Codex and provider sessions get `outputStyleBody` | appended next to the ptah-ui hint by the same builders (`assembleSystemPrompt`, Codex instructions, provider instructions) |
| Only where blocks render | no: a style also reaches VS Code and lanes, so it needs the "if ptah-ui is not described, use text" rule | yes: it rides with the Electron-only hint, so the text form rule is only a backup |
| Effect on coding instructions | needs `keep-coding-instructions: true` behavior on the inject path | none: the style slot is untouched |
| Build cost | S-M: new tier in `OutputStyleEntry`, discovery and activation changes, style page row, specs for the flag/inject truth table | S-M: one setting, one toggle on the Output styles page, one append in 3 builders, specs |
| Run cost | about 1,500 input tokens per request for the v3 text (5,886 characters; cached system text) | the same; a toggle change misses the prompt cache once |
| Risk | the user loses a style without notice; rules exist twice (style + hint) | two texts can disagree; mitigated by one source file for the layer and the hint |
| Fits "a new output style" wording | yes | shown on the Output styles page, named "Visual reports", but it is a switch |

**Decision (revision 4, parent): B, a "Visual reports" switch next to any style. Default OFF.** The user decides about default ON after the mock-up. The switch text keeps the user's page preference: a report is always a designed page; blocks are for smaller results (section 10). Section 11 plans the move from the interim personal style to the switch, so the two are never active together.

The switch rides with the Electron-only ptah-ui hint, so it does not reach VS Code. It must also not reach worker lanes: the lane prompt builders (`ptah-cli-spawn-options.service.ts`, `claude-sdk-lane-options.ts`) do not add the hint text, and the switch adds nothing there. The interim personal style does reach lanes today, because Ptah passes the selected style to every spawned lane (`ptah-cli-spawn-options.service.ts:450-458`, `claude-sdk-lane-options.ts:288-289`). That is one more reason to move to the switch.

## 7. Block feedback and the readable fallback

### 7.1 Feedback: one correction, then stop
- **Check.** At the end of each assistant turn the backend runs `compilePtahUiBlock` and the catalog validation (`libs/shared/.../ptah-ui-pipeline.ts`, the same code the renderer uses) on every fence that starts with `ptah-ui`, plus near-misses (an indented fence, `~~~ptah-ui`, a wrong opener).
- **Tell the agent (Claude).** A `Stop` hook (Ptah already uses one: `delegate-first-hooks.ts:75`, `stop-hook-handler.ts:37`) returns `decision: block` with a short reason: "ptah-ui block 2 did not render: depth 3 where 2 is expected (line 7). Send only the corrected block." The agent answers once in the same turn.
- **Tell the agent (Codex, provider sessions).** No stop hook: the reason goes into the next turn as a one-line reminder. No automatic extra turn.
- **Loop limit.** One correction per turn, for all blocks together. The hook does not fire when `stop_hook_active` is true, when the turn was stopped by the user, or when the session budget is low. A second failure is final: the block shows the text form (7.2), and the host logs the reason.
- **What the user sees.** The failed block shows its text form with "Corrected below". The corrected block renders. A `display <id>` block replaces the panel only when the correction is valid.
- **Before sending.** A read-only tool `ptah_ui_check { body }` returns `ok` or the reason, so an agent can check a large block first. It costs one tool call and no extra turn.
- **Never hide or repeat the answer.** The correction prompt asks for the corrected block only, not the answer again. The result line and the risk lines of the first reply stay visible (review M4). The renderer keeps the first answer text where it is; it shows the failed block as its text form (7.2) with "Corrected below", and the corrected block under it. If the correction reply has prose besides the fences, the renderer folds that prose under "Correction note" (collapsed), so the visible answer appears once.
- **Fallback when the correction fails.** If the corrected block is invalid too, or the agent does not answer, both blocks show their text form with the reason. The user always sees readable text, never only raw code.
- **Measure (per provider, in the session log and the usage view).** Failures per 100 blocks; corrections tried and valid; the input and output tokens of each correction turn (the cost of the loop); answers where the correction repeated prose (target 0). Report these numbers before default ON.

### 7.2 Readable fallback where blocks do not render
A raw fence with `$diff.files` in it is worse than text. One shared function turns a block into text: parse, resolve the sources with the values the host has, then `renderDashboardSpecText` (`libs/shared/.../dashboard-text-fallback.ts`, exists today).

| Host | Today | Proposed |
| --- | --- | --- |
| VS Code webview | raw fence | Markdown text form (title, stat lines, small table, notes) |
| CLI / headless output | raw fence | plain text form, no Markdown tables wider than 80 columns |
| Bots (Telegram, Slack, Discord) | raw fence | text form converted in the gateway before send; tables become `label: value` lines |
| Copy button | raw fence with unresolved `$` tokens | resolved text form; "Copy block source" as a second action |
| Voice | the block is dropped | the title, the verdict or first note, and the first 2 stat lines in one sentence |
| Streaming | raw code until the turn ends | skeleton card (rank 11) |
| Invalid block after the one correction | raw fence + reason | best-effort text: lines with `|` become rows, `- ` lines become items, keywords removed; reason line below |

## 8. Host sources for sessions, pull requests, CI and tasks

The orchestrator typed these values by hand into a status block and collected them by script for a page. That is slow and the values are old at once. These sources move up to rank 3 and 6.

| Source | Scalars | Rows | Origin | Freshness |
| --- | --- | --- | --- | --- |
| `$sessions` | total, running, waiting, done, failed | name, status, branch, pr, ci, updated | session registry: this tab and its child sessions | live in a live block; snapshot at turn end for history |
| `$prs` | open, failing, approved, merged | number, title, state, checks, review, updated | `gh` through the host for the branches of this workspace, cached 60 s, read only | live; "as of HH:MM"; `unavailable` with no `gh` login |
| `$ci` | total, passed, failed, running, skipped | job, state, duration, url | checks of the head of the session branch (or `$ci #41` for one PR) | live; "as of HH:MM" |
| `$tasks` | total, backlog, active, review, done, blocked | id, title, status, updated (max 50 rows, newest first) | task store | live; link to the Tasks page |

Unknown with a reason: when the host cannot read a value, the cell reads `unknown` with a short reason that the renderer shows as a tooltip and in the text form: `unknown: gh not installed`, `unknown: gh not signed in`, `unknown: offline`, `unknown: GitHub rate limit`, `unknown: no PR for this branch`. Never 0, never green.

Scope (review C2):
- `$prs` covers only pull requests of this workspace's GitHub remote whose head branch is a branch of this session or of its child sessions (the same set that `$sessions.pr` shows). `$ci` covers the head of the session branch, or of one of those pull requests (`$ci #41` works only when #41 is in that set; another number reads `unknown: not a pull request of this session`).
- `$sessions.ci` is a host join of `$sessions` and `$ci`, not a second read.
- Values: number, title, state, check names and states, review state, times, and links only to this remote's `github.com` pages. Never bodies, comments, tokens, e-mails or account names.

GitHub reads stay few:
- Reuse the existing GitHub client and its ETag cache (`libs/backend/review-github/src/lib/github-review.adapter.ts:263`, `listOpenPulls`), not a new `gh` loop.
- `$prs` and `$ci` read only when a valid block or page names them, never in the background.
- One shared cache per repository, 60 s for open work, 10 min after all checks end; one read serves all blocks of a turn.
- A frozen (old) block uses its turn-end snapshot and never calls GitHub.
- A live block refreshes only on an explicit "Refresh", at most once per 60 s. No refresh on view.
- On a rate-limit answer, stop for the reset time that GitHub gives, and show `unknown: GitHub rate limit`.
- An empty or missing check list reads `no checks reported`, never 0 and never green. Say only what the host knows (the same rule as the rank 0 fix for `$tests`, which reads `not detected`).

Rules: the host reads a source only when a valid block names it; no account, token, e-mail or private text in a value; a missing value is `unavailable`, never 0; old messages say "as of" with the snapshot time.

**Named item of PR 3: wider test detection.** `$tests` sees only Bash commands that the matcher knows, so today a turn that ran tests through `npm run verify`, `node scripts/verify.mjs`, `ptah_run_check` or a CLI lane reads `not detected`. In this repository that is the normal way, so the tests block is of little use without this item. PR 3 adds these paths to the collector (`test-command-matcher.ts`, `turn-tests.utils.ts`), plus `node --test`, `make test`, `mvn test` and `./gradlew test`, with a spec per path.

For pages: a read-only tool `ptah_report_data { sources: [...] }` returns the same rows as JSON with a read time, so an agent builds a page without a script, and the page prints "as of". Later, a page can ask the host to refill them (section 9).

## 9. Update a published page in place

A page published again creates a new card, so the user sees two versions.

- `ptah_artifact_publish` takes an optional `id` (same rules as a display id). A publish with a known id replaces the content of that card and moves no message.
- Safety (review C3): ids are scoped to the session that published the page. A child session, a lane or another tab has its own scope and can never replace a page of this session. The sandbox, the CSP and the frame bridge stay exactly as today. The replaced card shows "Updated HH:MM · version N", so a change is never silent.
- Height: the frame keeps its 1600 px cap; a taller page shows "Open full page", which opens it in the panel (or the remote viewer of slice A3) at full height.
- The switch text names `id` only after the tool accepts it (review M12). Until then: "A new publish is a new page."
- The card shows "Updated HH:MM · version 3" and keeps the earlier versions for "Show earlier version" (max 10; older ones are dropped).
- Without an id, the behavior stays as today (a new card). The tool result returns the id, so the agent can update the same page later.
- A replaced page keeps its scroll position when the layout allows it.
- Later step: a page may hold `data-ptah-source="$prs"` placeholders that the host fills on open and on "Refresh". This keeps pages current without a new publish. It needs a security review of the frame bridge, so it is not in the first PR.
- Effort M: schema field, artifact store keyed by session + id, card header, specs.

## 10. Pages: a shared page kit and templates

The user wants reports as designed pages, like the HTML status dashboard that the parent session shared. Today the agent writes each page from nothing: 10-30 k output tokens, minutes of work, a new look each time, and a new chance of a broken theme bridge. Two levels make pages fast and consistent.

### Level 1: page kit in the skill (S, phase 2 PR 2)
- `references/page-kit.html`: one inline CSS block (theme-bridge tokens, type scale with a clear headline / key number / body step, spacing, tabular figures, state colors with words) and small JS helpers that draw from a JSON object: key-number tiles, segmented bar, sorted horizontal bars, line with a named baseline, status table, steps, decision list ("Needs you"), risk list, footer with data time and sources.
- 4 templates built on the kit, in the order of the interim style's section 2 (headline, key numbers, main visual, needs you, risks, details, footer): status report, review report, comparison, plan.
- The kit uses the same names as the new blocks (status, steps, verdict, decide, tiles), so pages and blocks share one vocabulary.
- The existing `report-template.html` (12 KB) becomes the status template. The theme bridge stays exactly as in SKILL.md.
- The agent copies the template and replaces one `const DATA = {...}` object. It still writes the whole file, but the design work and the bridge are done. Expected: about 4-6 k output tokens instead of 10-30 k (estimate, not measured).

### Level 2: template publish (M-L, phase 2 PR 6, with the in-place update)
- `ptah_artifact_publish { template: "status-report", data: {...}, id? }`: the host joins kit + template + data and publishes the page. The agent writes only the JSON (about 1-2 k tokens, estimate).
- The host checks `data` against the template schema and returns short, path-specific errors (the A2UI pattern, `research-external.md` section 1). The agent corrects once.
- A data field may name a host source (`"rows": "$prs"`); the host fills it with the same values as the blocks, with the read time in the footer. This removes the script that the orchestrator used to collect values.
- With `id`, the page updates in place (section 9).
- Free HTML stays available for a page that no template fits. The style says: "Use a template when one fits; write free HTML only for a page that no template fits."

### Not chosen: host-rendered report documents
A report could also be a host-rendered document of ptah-ui blocks (no iframe). It is cheaper and always valid, but it gives less design freedom than the pages the user liked. Keep it as a later option if template pages prove too slow.

## 11. From the interim personal style to the switch (never both)

Today: the user tier holds `~/.claude/output-styles/visual-reports.md` (name "Visual Reports"), written by the parent session. It contains the visual rules and the user's language rules. When it is selected, the user's own language style is not active, and Ptah also gives it to every spawned lane.

Target: the user's own style is selected again, and the "Visual reports" switch is ON. Ptah ships no built-in style with the name "Visual Reports", so the list never shows two similar entries.

**Rule in code: never both.** While the selected style is named "Visual Reports" (any tier, exact name), the switch adds nothing, and the switch shows "Off while the 'Visual Reports' style is selected. It has the same rules." One check in the prompt builder, with a spec for each combination.

**Move, one action on the Output styles page.** When the style "Visual Reports" is selected and the switch exists, the page shows: "Move to the Visual reports switch". After confirmation, Ptah:
1. turns the switch ON;
2. selects the style that the user picks in the same dialog (preselected: the style that was selected before "Visual Reports" if Ptah recorded it, else `default`);
3. renames the personal file to `visual-reports.md.replaced-<date>`. Ptah never deletes it.
"Undo" restores the file name, the selection and the switch state. The move does not run without the user's click.

**Language rules.** The switch does not carry personal language rules. The user's own language style keeps them, so nothing is lost when the user selects it again.

**Text.** The switch text starts from the interim file sections 1-5 plus the fixes sent to the parent (lane rule, Markdown fallback, verdict is not a yes-or-no question, publish again only on change, file path for the visual check), and 2-3 block patterns. It stays one source file in `prompt-harness`, next to the hint.

## 12. The switch reaches only sessions that answer the user (enforced in code)

The parent requires a code rule, not only a sentence: the switch text must never reach a spawned lane or a child session that reports to another agent.

**One gate.** A pure function `visualReportsActive(sessionConfig, settings)` in `prompt-harness` is the only place that decides. It returns true only when all of these hold:
1. the ptah-ui hint is on for this session (`SdkQueryOptionsBuilder.ptahUiHintEnabled`, `sdk-query-options-builder.ts:3080-3086`: Electron, coding profile, `ptahUiFence`);
2. the "Visual reports" setting is ON;
3. the session answers the user: a new field `answerAudience: 'user' | 'agent'` on `AISessionConfig` (`libs/shared/src/lib/types/ai-provider.types.ts`, next to `ptahUiFence`) is `'user'`.
4. the selected style is not named "Visual Reports" (section 11, never both).

**Who sets `answerAudience`.** It is set where the session starts, and the default is `'agent'`, so a new caller that forgets it gets no switch text (fail closed).
| Session | Value |
| --- | --- |
| Chat tab that the user opened | `'user'` |
| Child session from `ptah_session_start` (reports to a parent) | `'agent'` |
| CLI lanes from `ptah_agent_spawn` (Claude SDK lane, Ptah CLI lane, other CLIs) | `'agent'`; their option builders (`claude-sdk-lane-options.ts`, `ptah-cli-spawn-options.service.ts`) never call the gate |
| Tribunal and review lanes, cron and headless runs | `'agent'` |
| Codex chat and provider sessions in a user tab | `'user'`, but only when the hint is on for them |
| Task subagents inside a session | not affected: the platform gives subagents their own system prompt, and the appended text does not pass to them |

**Specs (phase 2 PR 1).** A truth table for the gate (each of the 4 conditions false gives no text). A spec for each lane option builder and for the child-session start path: the built prompt does not contain the switch text, also with the setting ON. A spec that a missing `answerAudience` gives no text.

## 13. Decision log (new user requirement)

The user's words: save "a beautiful report for our decisions and the recommended options the agent had chosen and other options with small explanations so i can later on check or ask for it and agent send it back to me". Behavior: an open choice does not stop the work. The agent takes the recommended option, records it and continues. The user reads the log at any time, asks for it in chat, and changes a path later. Starting point: the parent's interim version (`decisions.json`, `template.html`, `decisions.md`).

### 13.1 Faults in the interim version that the design fixes
| Interim | Fault | Fix |
| --- | --- | --- |
| `by: open / agent` | one field mixes the state and the actor | separate `state` and `chosenBy` |
| `id: "D1"` | counts per file; collides across workspaces and sessions | stable id `dec_<ulid>`, plus a short display number per workspace (`D-14`) |
| `date: "29 Dec"` | no year, time or time zone | ISO 8601 times: `createdAt`, `decidedAt`, `changedAt` |
| no links | the user cannot see which session, task or PR made it | `sessionId`, `taskId`, `prNumber` (optional) |
| `change` free text | no rule how long a change is possible | `reversible: until-merge / until-release / any-time / not-reversible` + `changeNote` |
| one chosen = recommended | a user change has no history | `chosen` index + `history[]` of earlier choices |
| "Chosen by you" free-text list | user decisions have no options | the same record shape for all |
| template without the theme bridge | ignores the host theme and height | built on the page kit (section 10) with the bridge |
| copy button with `navigator.clipboard` | can fail in the sandboxed frame | a host action through the bridge (13.5), copy only as fallback |

### 13.2 Data shape (one shape for the log, the `decide` card and AskUserQuestion)
```ts
interface DecisionRecord {
  id: string;                 // dec_<ulid>, stable, never reused
  number: number;             // D-14: per workspace, display only
  workspaceId: string;
  sessionId: string;          // session that asked; child sessions use their own id
  rootSessionId: string;      // top coordinator, so a handed-over chain stays together
  taskId?: string; prNumber?: number;
  topic: string;              // short area label, max 40 chars
  question: string;           // max 160 chars
  options: { label: string; detail: string }[]; // 2-4; label max 80, detail max 140
  recommended: number;        // index
  chosen: number | null;      // null while it waits
  chosenBy: 'agent' | 'user' | null;
  state: 'waits' | 'taken' | 'changed' | 'closed';
  mustWaitReason?: 'release' | 'secret' | 'money' | 'deletion' | 'visible-to-others' | 'less-privacy-or-security';
  reason: string;             // why the recommendation, max 200 chars
  reversible: 'any-time' | 'until-merge' | 'until-release' | 'not-reversible';
  changeNote: string;         // what a change costs now, max 160 chars
  createdAt: string; decidedAt?: string; changedAt?: string;
  history: { chosen: number; chosenBy: 'agent' | 'user'; at: string; note?: string }[];
}
```
States: `waits` (needs the user; work on that path does not start), `taken` (agent took the recommendation; work continues), `changed` (the user chose another option; the session got the answer), `closed` (no longer relevant, for example the PR merged and the change window ended).

### 13.3 Store
- One log per workspace in the existing SQLite persistence (`persistence-sqlite`), not in a session file, so it survives session end, handoff and restart. Child sessions and handed-over successors write to the same log with their own `sessionId` and the shared `rootSessionId`.
- Write once per state change; the history keeps every earlier choice. No delete from agents; the user can close a record.
- Private data rules as for all reports: no secrets, tokens, home paths, e-mails or account names in any field; the host rejects a record that fails the check (`scripts/check-home-paths.mjs` rules reused).

### 13.4 Tools (host-validated)
| Tool | Who | What |
| --- | --- | --- |
| `ptah_decision_record { topic, question, options, recommended, reason, reversible, changeNote, mustWaitReason?, taskId?, prNumber? }` | agents | creates a record. If `mustWaitReason` is set, state is `waits`, `chosen` is null. Else state is `taken`, `chosen = recommended`, `chosenBy = 'agent'`. Returns the id and the display number. |
| `ptah_decision_list { sessionId?, taskId?, state?, limit? }` | agents | records of this workspace, newest first, max 50 |
| `ptah_decision_publish { filter? , id? }` | agents | publishes the decision page from the template with host data (no agent-typed values); with a page id it updates in place (section 9) |
Validation: 2-4 options, `recommended` in range, length caps, the must-wait list, private data check, at most 20 new records per session per hour (a loop guard). **No tool can set `chosenBy: 'user'` or change `chosen`.** Only a user action in the UI, or a user chat message that the host maps to a record (13.5), does that.

### 13.5 Changing a choice
- On the page or on a compact block, each record shows its options; a click on another option opens a confirmation: "Change D-14 to option 2? The session 'checkout-redesign' gets this as your answer." After confirmation the host writes `state: changed`, `chosenBy: user`, a history entry, and sends a user turn to the session that asked.
- Delivery: if the session is idle, the host starts the turn (`surface-submit-turn.service.ts` path). If it is busy, the answer is queued and delivered as its next turn. If it was handed over, the host sends it to the live successor in the same `rootSessionId` chain. If no session of the chain is live, the record shows "Delivered when a session of this task starts" and the next session start in that task gets it as its first message.
- The message names the record: "User decision D-14 (dec_…): option 2 'Merge PR #52 first'. Change your plan to follow it." 
- Version 1 fallback, if delivery is too large: the page shows the reply text with a "Copy reply" action (through the bridge), as the interim page does, and the user pastes it into the right tab.
- From chat: "Show my decisions" makes the agent call `ptah_decision_publish`; "Change D-14 to option 2" in a user message is resolved by the host (it matches `D-<n>`), and asks for the same confirmation.

### 13.6 What still waits
- These choices never become `taken`; they show first, as "Waits for you": a release or a store submission, a secret, a cost in money, a deletion, an action that other people see, less privacy or security (`mustWaitReason`). The list matches CLAUDE.md "Questions to the user".
- The log is not an approval channel for tool permissions. Permission cards stay as they are. A record cannot approve a tool call.

### 13.7 Where to find it
- A "Decisions" tab in the existing Tasks page (filters: waits, taken, changed, all; by session and task), not a new top-level page.
- A small count of waiting choices on the Tasks entry in the sidebar, and on the session tab that asked ("1 waits for you").
- The same page through `ptah_decision_publish` in chat, and in the remote browser (slice A3 transport).

### 13.8 Relation to AskUserQuestion and `decide`
- One data shape (13.2). A `decide` card is the compact block of one record; it shows the state and, for a `waits` record, the options.
- New setting "In full auto, record questions as decisions". Default (user choice, sent by the parent): ON in full auto mode only, OFF in every other mode; the user can turn it off. It applies only to a question with a recommended option that can be undone and that has none of the must-wait reasons. When ON and the session runs full auto: an AskUserQuestion that has one option marked "(Recommended)" and no must-wait reason becomes a `taken` record, and the tool answers the agent with the recommended option at once. Without a recommendation, or with a must-wait reason, the question waits as today. Hook point: the AskUserQuestion handling in `sdk-permission-handler.ts` and `unattended-session-policy.registry.ts`.

### 13.9 Remote browser and phone
- The Decisions tab, the page and the confirmation work in the remote browser and at 390 px; options stack vertically, each option is one tap target of at least 44 px.
- Acceptance: Electron and remote-client shots at 390 px in both themes.

### 13.10 Effort and PR
- One PR after the first blocks (rank 8b): store + 3 tools + template + Decisions tab + count. M-L. Delivery to sessions (13.5) can be a second PR; version 1 uses "Copy reply".
- Files that other sessions own: the composer (TASK_2026_2647) is not needed; the session-turn delivery touches `rpc-handlers` chat files; tell the parent first.

**The interim personal style.** Until the user moves to the switch (section 11), the personal style still reaches lanes through the style path (`ptah-cli-spawn-options.service.ts:450-458`). The same PR adds one rule there: a style named "Visual Reports" is not passed to a spawned lane or a child session. Other styles keep today's behavior.
