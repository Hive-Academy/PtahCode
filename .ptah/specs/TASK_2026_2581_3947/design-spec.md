# Visual New Project flow and blueprints: design spec (v2)

Prototype: the HTML draft files are not in the repository. Only `prototype/v3/dashboard-data.json` (sample data for the e2e pictures) stays. Where this spec names a prototype file, read it as a historical reference.
Blueprint reference: `blueprints/paid-community.blueprint.json` (in the blueprint pull request).
Screenshots: `screenshots/{dark,light}-NN-*.png` (git-ignored).
Related: `TASK_2026_2576_66a5` (merged guided setup).

## 1. Approved decisions

1. The project page is a native Ptah screen. It renders a structured state file.
2. First release = start, understood facts, project page and decisions on the page, together. Built in internal batches on one branch.
3. Costly decisions: deployment shape, data store and tenancy model (costly to change from the start). Sign-in, payout accounts and the legal seller (costly after launch). All of them block Create until decided.
4. A normal answer waits in the composer until the user presses Send.
5. User groups are a list. One journey per group is a follow-up.
6. The old form stays behind an advanced link for one release.
7. What waits for the user is at the top of the page, before the map. Map parts have distinct colors. Color is never the only signal.

## 2. Flow

1. **Start.** Two equal paths. Left: one large text box, attachments, optional examples. Right: three blueprint cards. No label choice is required. Provider, model and the classic form sit under "Advanced".
2. **Blueprint offer.** If the text matches a blueprint (two or more hint words), Ptah offers it. It never applies it. If nothing fits, Ptah says so and continues from the text.
3. **Blueprint preview.** A long page with a section index: when to use and when not, user groups and journeys, system map, data and owners, decisions with costs, concerns, gaps, first version and "not needed yet", roadmap. Button: "Use this blueprint".
4. **Fill in the gaps.** One label marks the whole prefilled section ("From blueprint: Paid community, v1.0.0"). A value keeps its own label only when its source differs: "You edited", "You added", "From your text", "Unknown". The user edits groups and turns features on or off. Four optional features are offered, all off: Courses, Events calendar, Member directory, Leaderboard. The smaller first version is the recommendation. Each optional feature adds a part (marked "Optional") and weeks to the roadmap.
5. **Understood facts (free text path).** Editable facts under one section label ("From your text"). A fact has its own label only when it differs: You edited, You added, Unknown.
6. **Project page.** Order: header and stage steps, **Waiting for you** (costly decisions first), system map, settled facts, open questions, data and concerns, roadmap, create gate. Chat is at the side. Below 900 px the chat is a tab.
7. **Decisions.** A row per decision. A normal one opens inline. A costly one opens a modal with no timer. Each option shows a recommendation label, cost now and cost to change later. "Decide later" keeps it open and never counts as a yes.
8. **Answers go through the user.** An answer is stored as "not sent yet". "Put in chat box" fills the composer. The user presses Send. A page never speaks as the user.
9. **Remove a part.** On a removable part, "Remove part". The map, decisions, roadmap and create gate follow. Undo is offered.
10. **Create project.** Disabled while a costly decision (either kind) is not decided and sent. Other open items are recorded as open.

States in the prototype: empty, working, waiting, costly decision, stalled, error, resumed, long content, narrow window. Both themes. Axe WCAG 2.1 AA: 0 violations in 17 screens and states at 1280 and 390 px.

## 3. Blueprints

**Proposed first three, with reasons.** They differ on the two choices that cost most to change: tenant separation and money flow.

| Blueprint | Tenant | Money | Why it is first |
|---|---|---|---|
| (a) Paid community or membership | A community, many small ones | Split payouts to creators | Most common idea in the user's own runs. Full content written. |
| (b) B2B SaaS workspace | An organization, hard separation | Plan or seat subscription, single sign-on | The default shape of team software. |
| (c) Two-sided marketplace or booking | None; two sides | Held funds, fee, disputes | Money flow and trust rules differ from (a) and (b). |

Later candidates: internal tool, content site with a CMS, API or data product.

**Content.** The prototype and `paid-community.blueprint.json` show every required block: for whom and not for whom, groups and journeys, parts (build, adopt or outside, with a vendor class and never a product), entities and owners, decisions with options and costs, eleven cross-cutting concerns (including tax and invoices, and chargebacks), gaps, first version, "not needed yet" with an unblock condition, and a roadmap.

**Rules.** A blueprint is a proposal, never consent. A section from it shows one "From blueprint" label, not one per value. Costly decisions always wait for the user. The user can remove a part or change a value and the page follows. Free text that matches is only offered.

**Storage.** Versioned data files with a schema and a validation test. No blueprint text goes into the seed prompt. A new blueprint needs no UI change: the map layout, features and decisions are data. The host builds the first state file from the blueprint and the gaps. No agent turn is needed for that.

**Reuse check.** PR #1976 (knowledge ingestion) is about documents in agent memory and does not model projects. No project template exists in `plugins/*`. The skills `saas-platform-patterns` and `saas-workspace-initializer` hold patterns that can feed later blueprints. This work does not depend on #1976.

## 4. State file contract

`.ptah/project-state.json`, schema version 1, validated with zod in `libs/shared`. The page renders only from this file. It holds: stage, status, blueprint id and version (optional), facts with source, user groups, parts (class, included), decisions (options, status: open, deferred, answered, sent), open questions, roadmap, and the create gate. The agent updates it through one new tool that validates, writes atomically and returns precise errors. An invalid file leaves the last good page and shows an error banner. The page keeps "answered, not sent" locally. Resume reads the file.

## 5. Components

Reuse (all in `libs/frontend/ui` unless noted): `ptah-surface-card`, `ptahBadge`, `ptah-state-panel`, `ptah-alert`, `ptah-disclosure`, `button[ptahButton]`, `ptah-field`, `ptahTextarea`; `ptah-phase-list` (`onboarding/.../analyze/phase-list.component.ts`); `ptah-turn-disclosure-row` (`chat/.../molecules/turn/`); dock `DisplayDockState` (`chat-view.component.ts:247-256`) and `ptah-display-panel` (`chat-ui/.../display-panel/display-panel.component.ts:152`). Theme tokens: `ptah-glass` and `ptah-glass-light` (`tailwind.config.js:316,361`).

New: `ProjectStartComponent`, `BlueprintCardComponent`, `BlueprintPreviewComponent`, `GapsFormComponent`, `UnderstoodFactsComponent`, `ProjectPageComponent`, `WaitingPanelComponent`, `DecisionRowComponent`, `CostlyDecisionDialogComponent`, `SystemMapComponent`, `AnswersOutboxComponent`, `WizardProgressLineComponent`. Services: blueprint registry, project-state store, answers outbox.

## 6. Host changes: what exists and what is new

| Item | Today (file:line) | New work |
|---|---|---|
| Intake form | `new-project-intake.page.ts:41`, route `onboarding.routes.ts:97`. Silent defaults: `new-project-intake.model.ts:12-13`. | New start and gaps screens. Classic form behind an advanced link. |
| Intake payload | `rpc-harness.types.ts:491-518`; handler `harness-rpc.handlers.ts:1072,1141`. | Add `facts`, `unknown`, `blueprint {id, version}`. Old fields stay optional. |
| Seed prompt | `harness-constants.ts:27-84`, `:301-322`, `:462-486`. Keeps weigh, explain-term, deferral and timeout rules. | Say the state file exists. The agent updates it and asks nothing the state settles. Cheap decisions move to the page. |
| Page surface | Artifacts cannot replace in place (`electron-artifact-store.ts:134-143,217`) and send no message to chat (`artifact.schemas.ts:100-103`). | Not used. A native page needs neither. |
| State tool | Pattern: `artifact-tools.ts:3-27`, `artifact-tool-handlers.ts:32-83`. | New MCP tool, schema, file watcher and a change notification. |
| Dock | Per tab in Electron (`chat-view.component.ts:247-256`). | A "Project" surface opens beside the chat when the wizard starts. |
| Tool lines | Collapsed turn row exists (`message-bubble.component.html:20-31`). | Wizard progress line; collapsed by default in the wizard tab. |
| Question card | `question-card.component.ts:47`, rendered `chat-view.component.html:249-258`. | Wizard decisions leave chat. The card stays for other workflows. |
| Database | No change planned. No migration. | none |

## 7. Delivery (one branch, internal batches, one PR)

1. State contract: schema, tool, store, tests.
2. Start, understood facts, seed prompt change, classic form link.
3. Project page: waiting panel, decisions, outbox, map, roadmap, create gate, states.
4. Wizard progress line. Resume. Narrow layout.
5. Electron visual check in both themes with an isolated profile.

**Held until the user confirms the blueprint preview:** blueprint registry, preview and gaps screens, blueprint (a) data file, blueprints (b) and (c).

## 8. Open questions for the user (blueprints)

1. Is the set (a), (b), (c) right, or swap one for an internal tool?
2. Does blueprint (a) read as a design you would trust? Which section is thin?
3. Should "Use this blueprint" be allowed after free text was typed (keep the text as extra facts)? The prototype keeps both.
4. Who writes new blueprints later: you, or Ptah drafts and you review?
5. Should the user see the blueprint version on the project page and get a notice when a newer one exists?

## 9. Findings of the full wizard run (old flow, Sonnet)

Source: one real run of the merged wizard (8 pages, 10 cards with 26 questions, 4 permission prompts, about 34 minutes, $2.36). All stages ran. The first task was only offered as text. The verdict column says what this PR does. D4 (autopilot changed after "Always in session") is under separate investigation and is not part of this task.

| ID | Finding | Verdict | How the new design answers it |
|---|---|---|---|
| D1 | "Advanced: provider and model" has no control. | **Own work in this PR** | The start screen gets a real model list (the models of the current provider). A change applies to all Ptah sessions, and the text says so. The provider stays in Settings; a link explains that a provider change ends running chat sessions. |
| D14 | After a design edit the flow went on to the roadmap with no confirmation. | **Own work in this PR** | A decision can carry `blocksStage`. The host refuses to raise `stage.index` while such a decision is `open` or `deferred`. After a design edit the agent adds "Is this revised design right?" with that flag. A timeout or "Decide later" never counts as yes. |
| D12 | The flow wrote helper files outside the project folder. | **Own work in this PR** | The start result pins the project folder. The seed prompt names it, says that every file stays inside it, and sends scratch files to `.ptah/tmp/` in it. The prompt forbids generator scripts for the record: the state tool is the record. |
| D5 | "Explain this first" was on 1 of 10 cards. | **Fixed by the design + small own work** | Every decision row shows its explanation text as the first line. The schema requires a non-empty `explain` for each decision. No card needs an extra button. |
| D13 | A founder saw raw permission prompts for page publishing. | **Fixed by the design** | The page is native and is updated through `ptah_project_state_update`, an eager tool of the `mcp__ptah__` group that the permission handler already allows (`sdk-permission-handler.ts:833,1215`). No page publish call, no HTML argument, no helper script. No permission rule changes. The visual check confirms that the state tool raises no prompt in a normal session. Prompts for scaffold commands stay as they are. |
| D6 | Pages were white on a dark app. | **Fixed by the design** | The page is a native screen that uses the app tokens in both themes. |
| D11 | "Open" and "Full screen" stopped working. | **Fixed by the design** | No page needs a viewer. All page content shows in the canvas pane and scrolls there. The visual check covers a long state and a narrow window. |
| AC14, D7 | The decision record does not parse and an id is duplicated. | **Fixed by the design** | `.ptah/project-state.json` is the record: strict schema, unique ids (a duplicate is refused). The old `.ptah/scope-decisions.md` stays as a plain-language export for the plugin skills that read it. Follow-up: make those skills read the state file. |
| AC16 | The design entry has no tokens, journey or accessibility. | **Own work in this PR** | When the design stage ends, the agent records four facts with fixed ids: `design-colors`, `design-type`, `design-journey`, `design-accessibility`. Accessibility covers contrast, focus and keyboard use. |
| AC6, D8 | Design tokens not applied in the starter app (2 of 5 used, no type token). | **Own work in this PR (prompt) + follow-up** | The scaffold step must use every design token and the chosen font in the starter screen and must check this with a search before it says "done". A real run confirms it (follow-up). |
| D9 | The roadmap has no accessibility item. | **Own work in this PR** | The seed prompt requires one accessibility item in the roadmap. |
| D15 | Discovery has no page and no number. | **Fixed by the design** | The page shows the stage line and the facts from the first message on. |
| Cards repeat the page | A founder reads each recommendation three times. | **Fixed by the design** | Decisions live on the page only. Chat carries no card that repeats a page recommendation. |
| Asked twice | Form input asked again on a card. | **Fixed by the design** | Settled facts are in the state file. The prompt says never to ask again what the file settles. |
| D2, D3 | Run artifacts (cache file through a link, launcher inside the lock). | **Not product** | Notes for later runs. |
| D10 | The payments page omits 1099 reporting; the design page omits focus and type values. | **Follow-up** | Content of agent output. Blueprint (a) now has a "Tax and invoices" concern. |
| D16 | Helper model cost ($0.29). | **Follow-up** | The wizard cannot set this model. |
| D17 | Scaffold: Docker absent, web build and CI not run. | **Follow-up** | Outside this PR. |
| D4 | Autopilot changed. | **Not in this task** | Separate investigation. |

## 10. No question cards in this flow (user feedback 2)

All questions live on the page. The costly-decision dialog is part of the page. An unplanned question becomes an open `question` in the state file and shows in "Waiting for you" (the waiting panel lists open decisions and open questions together).

How this is enforced (three layers; the first two are host-side):
1. **Tool removal.** `chat:start` and the resume path gain `questionCards: 'page'`. The renderer sends it only for a tab whose workflow is `harness-new-project` and only when the page host is available (Electron canvas). The query builder (`sdk-query-options-builder.ts`, near the `sessionRole` code at `:1834`) adds `AskUserQuestion` to `Options.disallowedTools`, so the model never sees the tool.
2. **Backstop.** `sdk-permission-handler.ts:900` (the `AskUserQuestion` branch) denies the call for a tab registered with the policy and returns the message "Do not ask here. Add the question to the project page with ptah_project_state_update (questions) and go on." A resumed or restarted session is covered because the renderer sends the flag again.
3. **Seed prompt.** The wizard prompt says: never use AskUserQuestion; unplanned questions go to `questions`; a costly decision is only recorded after the user says it in chat.

Fallback on a host without the page (VS Code, or a tab whose page host does not mount): no flag is sent, the tool stays, and the prompt uses the classic card wording. The classic form stays behind its advanced link. The start screen is shown only where the page exists, so this case is the old flow, unchanged.

## 11. Two depths of the same content (user feedback 2)

- **Simple view (default).** Plain words: what the choice means for customers, money and time; one recommendation and why; a small example. No technical term without an explanation: every such term is a `terms` entry in the state, shown as a dotted-underline button that opens a short explanation.
- **Technical details.** Opens the present depth in place, per decision and per part. A page-level switch ("Simple / Technical") sets the default and is remembered in local storage (`ptah.projectView.v1`, one value for the user, not per project).
- **Learn more** (per decision and per part): a short explanation, a comparison of the options, common mistakes, and "Ask Ptah about this". That button only puts the question into the composer; the user presses Send. If a knowledge base is available, its sources show under the text. The page does not depend on it.
- **Search and filter** across parts, decisions and terms on the page (one field, results grouped by kind, the filter keeps the current depth).
- **One source of data.** Simple text, learn-more text and terms are fields in the state file and in the blueprints (see the plan, component 1c). The agent fills them; a blueprint carries tested text, so nothing is improvised at each run.
- **Proof check.** A pure function lists each technical term found in the Simple texts and where it is explained (`terms` entry, inline explanation, or missing). A spec fails on "missing" for the blueprint data and for the prototype data. The prototype has a "Terms" table that shows the same list.

## 12. Build path: Supabase, Convex or custom (user feedback 3, corrected)

An early decision in simple words: **"How do you want to build it?"** Three options. A ready-made platform means less custom code to start. The user chose the two platforms below because both are familiar and easy to start with.
1. **Supabase.** Hosted Postgres with sign-in, file storage, realtime and row-level access rules.
2. **Convex.** Hosted reactive backend. The data model and the server functions are TypeScript, and the data updates live by default.
3. **Custom application.** The present path.

"Mixed" is not a fourth option. The text says that both platforms can work with custom code for the core of the product.

For each platform path the state and the blueprint define: when it fits and when not; how sign-in, access rules, files, background jobs, payment webhooks and tenant separation work there; the starter project shape; local development; what costs money; the limits; the lock-in and how to leave. These claims come from the current official documentation, with source and date, and anything not confirmed is marked "not confirmed" (`research/build-paths.md`). Product names appear only in this decision and in the blueprints, marked "Check current terms". Each blueprint maps each part to each path in `pathMap`: covered, partly, custom or gap. The answer is recorded in the state file, marked costly, and the roadmap changes by path.

## 13. Next release: assisted setup (design only now)

Goal: a guided checklist that sets up the chosen ready-made platform. One flow per platform (Supabase, Convex). The user creates the account, connects it with a scoped credential or the provider's own sign-in, sees a preview of each change and approves it.

Rules (fixed now):
- Secrets go only to the host's secret storage. Never to chat, the state file, logs or Git.
- Development project first. Nothing that costs money without explicit approval for that step.
- Row-level access rules are on and tested before real data.

Existing Ptah features that help (file:line):
- Secret storage: `AuthSecretsService` (`libs/backend/vscode-core/src/services/auth-secrets.service.ts:128`; `setCredential` `:199`, `setProviderKey` `:301`). Its key types are fixed, so a generic per-project secret slot is new work.
- MCP registry and install: `McpInstallService.install` (`libs/backend/cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.ts:234`), `listInstalled` (`:425`), RPC `mcpDirectory:*` (`libs/backend/rpc-handlers/src/lib/handlers/mcp-directory-rpc.handlers.ts:157-163`), stdio approval (`mcpDirectory:setStdioApproval`).
- Approval flow and unattended policy: `sdk-permission-handler.ts` (a cost step needs its own approval type: new).
- State file and page: the checklist is a section of the project page; each step is a decision with `blocksStage`.

Research needed before the build: (1) which providers offer a scoped token or OAuth for project creation, and the exact scopes; (2) whether each provider has an MCP server in the registry and what it can change; (3) a dry-run or preview form for each change (SQL migration text, settings diff); (4) how to test row-level rules automatically before data; (5) cost approval: which actions can create cost; (6) legal text and terms review per provider; (7) how to revoke access when the user leaves.

## 14. Open questions added by this feedback

1. Is "Simple" the right default for users who start from a technical description? (Plan: yes; the switch is one click and remembered.)
2. Should the build-path decision be skipped when the user's text already names a platform? (Plan: no; it is recorded as `source: text` and shown as settled.)

## 15. Visual dashboards, not documents (user feedback 4, main acceptance criterion)

The pages are good but read like Markdown. The project page must be a dashboard: a person understands it by looking.

Direction rules (both candidate looks follow them):
- First screen answers four questions at a glance: what am I building, how far am I, what needs me now, what are the risks to time and money.
- Visuals replace text where they carry information: system map as the hero with hierarchy and flow; journeys as a step path; roadmap as a timeline with the deadline marked; decisions as a side-by-side comparison with cost now against cost later; build, adopt or outside on the map; data ownership as a small relation view; progress as a compact stage track.
- Every number or chart reads from a field of the state file (`deadline`, `roadmap.startWeek/endWeek`, `risks`, `scoreNow/scoreLater`, `entities`, `journeys`). Nothing decorative or invented. An estimate is labelled "estimate".
- Text in layers: headline, one simple sentence, details on request (the Simple and Technical depths of section 11).
- Avoid: stacks of equal bordered boxes, a badge on everything, tables of sentences.
- Type scale, spacing, iconography and restrained motion with `prefers-reduced-motion`; light and dark; narrow width; WCAG 2.1 AA.
- Native Ptah screen from the state file. Pages that the agent publishes as artifacts for reports use the same visual system through a shared template (see plan, B13), so they never fall back to a white sheet or plain document style in a dark app.

Process: two distinct visual directions for the dashboard and one decision, with the same data (`prototype/v3/dashboard-data.json`), an independent visual review of both, fixes, one self-contained page with a switch (`prototype/v3/dashboard-directions.html`), published with `ptah_artifact_publish` and saved with screenshots in the task folder. The user chooses; the page UI is built only after that choice.

## DECISION 2026-12-22: the user selected direction A (control deck) for all screens

Source: Command Center orchestrator, relaying the user. Supersedes any older text that leaves the look open or HELD (B5/B6 visual part, B7, B11 UI and the blueprint UI are now released). If an older message says otherwise, answer "superseded".

1. **Direction A (control deck) is the look of every screen** of the visual New Project flow: project page, decision view, start screen, understood facts, blueprint registry, blueprint preview and the gaps step. Reference file: `prototype/v3/direction-a.html` (and `dashboard-directions.html`, tab A). Direction B is not built.
2. **Taken from B** (recommended to the user): (1) the zoned map (ready-made, built by you, outside) with A's clear edge routing, (2) B's plain wording in the Simple view, (3) B's collapsible sections at narrow width.
3. **Blueprint UI is released.** Content approved: (a) paid community, (b) B2B SaaS workspace, (c) online store, built in direction A style: registry, preview, fill-in-the-gaps step. Blueprint cost figures stay marked as draft estimates. The colour and owner field mapping (named colours to the `c1..c8` slots, `owner` to `ownerPartId`) is fixed by a schema and a validation test, never by hand at run time.
4. **Small fixes in A**: the label row under the risk gauges was crowded; "What Ptah suggests" has an empty icon space. Use Ptah theme tokens, not hard-coded colours, so every Ptah theme works.
5. **Order**: B11, B7, blueprint UI, B13, B10 (Electron visual check: both themes, also 768 px width, real keyboard focus, isolated profile and temporary database), coordinator gates, independent code review, fixes, one push, ONE PR against main, CI and review watch. If the PR is too large to review well, propose a split before the push: base plus dashboard first, blueprint UI second.
6. **PR body** carries a short manual test: free text start, blueprint start, a costly decision, Simple and Technical view, proof that no AskUserQuestion card appears. Then report READY FOR USER REVIEW with the PR URL, head SHA, CI counts and real Electron screenshots. No merge. Sonnet only.

## Type and spacing scale (measured in Electron, 1280 px window, dark theme)

Root font size 16 px, no zoom, device pixel ratio 1 on every surface. Source: `.ptah/tmp/ui-measure.json` (script `ui-measure.shot.ts`).

| Role | Settings | Memory | Setup Hub | New screens before | Scale now |
| --- | --- | --- | --- | --- | --- |
| Page title | 20 px / 600 | 18 px / 600 | 27 px hero | 24 px start, 21.6 px page | 20 px / 600 |
| Section title | 16 px / 600 | none | 18 px / 600 | 16 px, 13.6 px, 24 px | 16 px / 600 |
| Item title | 14 px / 500-600 | 13 px | 14 px / 600 | 16 px / 700 | 13 px / 600 |
| Body | 12 px (most text), 13-14 px | 12-14 px | 14 px | 14 px, 12.8 px, 12 px | 13 px |
| Label, meta | 11-12 px | 12 px | 12-13 px | 11 px, 11.2 px, 12 px | 12 px |
| Key number | none | none | none | 24 px and 48 px | 24 px / 700, rare |
| Card padding | 12-24 px | 12-20 px | 12-20 px | 16-17.6 px | 16 px |

The project page used 15 different font sizes; the finished surfaces use 5 to 6. The scale is in `apps/ptah-extension-webview/src/styles.css` (`--np-*` tokens, `.np-*` classes). Space steps: 8 px in a group, 16 px between items, 28 px between sections. Text lines stay under 70 characters.
