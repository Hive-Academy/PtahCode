# Batches - TASK_2026_2581_3947

Plan: `implementation-plan.md` (component numbers match). One branch, one PR. Worktree: `.claude-worktrees/feat-new-project-visual-flow-ee3a36c71361`. Amended after `implementation-plan-review.md`.

## Rules for every lane (copy into each brief)

- Electron first. Work only in the worktree. Write only the files listed for your batch.
- Lanes run focused checks only: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <changed files>`. No `nx`, no `npm run verify`, no `build`, `serve`, `e2e`.
- No `git commit`, `git push`, or PR commands. The coordinator commits and pushes.
- Open every symbol, token and file the plan cites before you use it. Resolve each Assumption (A1, A6, A7) that touches your batch and report the result.
- Angular: standalone, `OnPush`, signal inputs and outputs, visible labels, no `innerHTML` for state strings. Use `ptah-ui` atoms. CI runs `tools/ui-class-audit`: raw DaisyUI classes (`btn`, `badge`, `card`, `alert`, `input`) in templates fail it.
- A lane that touches the `project-page` lib must not run `tsc` or `eslint` over the whole lib or over a folder another lane edits. Run `eslint` on your own files and jest on your own specs. The lib-wide `tsc` runs once at the start of B7.
- Do not start a check of a project while another lane edits files of that project.
- Any lane that copies the `tasks-ui` scaffold also copies `src/__mocks__/ngx-markdown.ts` and the `jest.config.ts` mapper (`ngx-markdown`), because the lib imports `chat`.

## Waves

| Wave | Batches (parallel) |
|---|---|
| 1 | B1, B8 |
| 2 | B2, B4, B9 (B4 starts after B8 reports: its jest loads `chat`) |
| 3 | B3 (needs B2), B5, B6 (need B4) |
| 4 | B7 (needs B5, B6) |
| 5 | B10 (needs all) |

## B1. Shared contract (component 1) - backend-developer

- Depends on: none.
- CREATE under `libs/shared/src/lib/types/`: `project-state.types.ts`, `project-state.schemas.ts`, `project-state.update.ts`, `project-state.seed.ts`, `project-state.root.ts`, `rpc/rpc-project-state.types.ts`, and specs `project-state.schemas.spec.ts`, `project-state.update.spec.ts`, `project-state.seed.spec.ts`, `project-state.root.spec.ts`.
- MODIFY: `libs/shared/src/index.ts`, `libs/shared/src/schemas.ts` (exports `update.ts`, `seed.ts`; they are not in the main barrel), `libs/shared/src/index.zod-free.spec.ts` (add `project-state.types.ts` and `project-state.root.ts`), `libs/shared/src/lib/types/rpc.types.ts`, `libs/shared/src/lib/types/rpc/rpc-harness.types.ts` (intake: optional `facts`, `groups`, `unknown`, `blueprint`; `audience`, `stack` optional; `workspaceRoot?` on the start params; `stateSeeded` on the result), `rpc/host-source-registry.baseline.ts`.
- Behaviours to test:
  - Schema accepts all `source` values, optional blueprint; rejects unknown keys, duplicate ids, dangling references, `answer` that is not an option id, `decided` without `answer`, `status` `sent` or `answered`, `stage.index > total`, a state over `maxStateChars`.
  - `stateId`: seed mints a new `stateId` on every call; recovery mints a new one; schema requires a uuid.
  - Merge: empty patch reads; `baseRevision` given and stale; `baseRevision` absent merges by id; two patches in sequence both apply; upsert new needs a full item; known id merges; guards (user fact, `decided` needs `answer`, leaving `decided` clears `answer`, `gate.briefConfirmed` and host fields refused); remove with referrers; issue paths and cap; recovery rule 8.
  - Digest fits 6,000 chars for a 120-item state; `read:'full'` shape.
  - Seed: facts to state, unknown stays null, `briefConfirmed: true`, classic-form intake seeds `audience` unknown.
  - Notification schema accepts `ok` and `rejected`; `schemaVersion: 2` is reported as newer.
  - `normalizeProjectRoot`: trailing slash, backslashes, drive letter case, bare root.
- Acceptance:
  - `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/project-state.schemas.spec.ts libs/shared/src/lib/types/project-state.update.spec.ts libs/shared/src/lib/types/project-state.seed.spec.ts libs/shared/src/lib/types/project-state.root.spec.ts libs/shared/src/index.zod-free.spec.ts`
  - `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` (also compiles `messages/payload-map.ts`, which references `NewProjectIntake`).
  - `npx eslint libs/shared/src/lib/types/project-state.*.ts libs/shared/src/lib/types/rpc/rpc-project-state.types.ts`
- Note: the new `rpc.types.ts` registry entries make these specs fail until B3 lands. Do not run them in B1: `libs/backend/rpc-handlers` manifest specs (`rpc-allowlist.spec.ts`, `rpc-surface.spec.ts` in the Electron app) and `libs/backend/remote-access` specs (`remote-capability-registry.spec.ts`, `remote-rpc-gate.spec.ts`).

## B2. State tool, IO, notification, budget (component 2) - backend-developer

- Depends on: B1.
- CREATE: `libs/backend/vscode-lm-tools/src/lib/project-state/project-state-io.ts` and `.spec.ts`; `.../code-execution/mcp-core/project-state-tool.ts`, `project-state-tool-handlers.ts`, `project-state-tool.spec.ts`.
- MODIFY: `.../mcp-core/protocol-dispatcher.ts` (+ `protocol-dispatcher.spec.ts`; add a case, copy the scope code, do not edit the artifact case; add the tool to `ALWAYS_EAGER_TOOLS`), `.../mcp-core/tool-result-budget.ts` (override `{ chars: 50_000, tokens: 21_000 }` and content hint `'preformatted'`), `effective-tool-list.ts`, `mcp-caller-policy.ts`, `mcp-contract.sweep.spec.ts` (`PINNED_BUDGET_OVERRIDES`, `DESCRIPTION_BUDGETS` at most 700, `CONTROL_TOOL_EXCEPTIONS` entry with a reason, the two tool-count assertions), `__snapshots__/effective-tool-list.spec.ts.snap`, `.../mcp-http/http-mcp-server.service.ts`, `libs/backend/vscode-lm-tools/src/index.ts`, `apps/ptah-electron/src/di/phase-3-storage.ts`.
- Behaviours to test:
  - Atomic write (tmp then rename, tmp removed on failure); rename retry 3 x 50 ms on `EPERM` and `EBUSY`, success on the second try, failure after the third.
  - One serialised queue for tool and seed writers of the same root key (different spellings of one root share it).
  - Stale `baseRevision` reply carries the digest; absent `baseRevision` merges.
  - Corrupt file refusal; `baseRevision: 0` recovery mints a new `stateId`; missing file create; newer schema message; file over `maxFileBytes`.
  - No path argument accepted; untrusted caller refused.
  - Notification sent on ok and on rejected with `rootKey` and `tabId`; notification failure does not fail the tool.
  - Tool listed once, eager flag set, description at most 700 chars.
  - Blueprint-size state (about 40,000 chars): `read:'full'` passes through `applyToolResultBudget` untruncated; the digest stays under 6,000 chars.
- Acceptance:
  - `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/project-state/project-state-io.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/project-state-tool.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-contract.sweep.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/effective-tool-list.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts` (the dispatcher spec keeps the artifact tests green)
  - `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` and `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`
  - `npx eslint` on changed files. Coordinator later runs `apps/ptah-electron/src/di/container.smoke.spec.ts`.

## B3. Host RPC, extraction, seeding, seed prompt (component 3) - backend-developer

- Depends on: B1, B2.
- CREATE: `libs/backend/rpc-handlers/src/lib/harness/ai/new-project-facts.service.ts` and `.spec.ts`.
- MODIFY: `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts` (+ spec), `harness-rpc.schema.ts` (+ `harness-rpc.schema.spec.ts`), `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts` (+ `harness-constants.spec.ts`), `harness/di.ts`, `harness/tokens.ts`, `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts`, `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.spec.ts` (add both methods to the host-only list).
- Behaviours to test:
  - Old payload (no `workspaceRoot`) parses; new payload parses; a `workspaceRoot` that is not an open folder is refused before any side effect; seed written to the pinned folder before the prompt.
  - Existing file moved to `.previous.json`; `.gitignore` line appended once when the file exists and lacks it, untouched when absent, a failure is logged and ignored.
  - Seed failure sets `stateSeeded:false` and the prompt says to create the file with `baseRevision: 0`.
  - Quote guard drops unsupported values; extraction runs with `mcpServerRunning:false` and `maxTurns:1`; instruction text inside the user text stays inside the delimited block; failure returns an error result.
  - Prompt keeps weigh, explain-term, no silent default, timeout not consent, page never speaks as the user; no artifact-per-stage rule; has the tool-loading line, the `decided` rule, the `gate.created` rule and the scaffold `.gitignore` rule.
  - get-state refuses a root that is not an open folder.
- Acceptance:
  - `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/harness/ai/new-project-facts.service.spec.ts libs/backend/rpc-handlers/src/lib/harness/harness-constants.spec.ts libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.schema.spec.ts libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/rpc-allowlist.spec.ts`
  - `npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-access/src/lib/policy/remote-rpc-gate.spec.ts libs/backend/remote-access/src/lib/policy/remote-capability-registry.spec.ts`
  - `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`; `npx eslint` on changed files.
  - Coordinator runs `apps/ptah-electron/src/di/rpc-surface.spec.ts`.

## B4. Project-page lib, store, outbox, Nx registration (component 4) - frontend-developer

- Depends on: B1. Starts after B8 reports (jest loads `chat`).
- CREATE: `libs/frontend/project-page/{project.json,tsconfig.json,tsconfig.lib.json,tsconfig.spec.json,jest.config.ts,eslint.config.mjs}`, `src/test-setup.ts`, `src/__mocks__/ngx-markdown.ts`, `src/index.ts`, `src/lib/state/project-state.store.ts`, `project-outbox.service.ts`, `apply-outbox.ts`, `project-state-message-handler.ts` and four specs. Tags `scope:webview`, `type:feature`, `platform:angular`. Copy the scaffold of `libs/frontend/tasks-ui`.
- MODIFY: `tsconfig.base.json` (path alias), `apps/ptah-extension-webview/src/app/app.config.ts` (handler provider), `nx.json` (add `libs/frontend/project-page/**/*` after `libs/frontend/onboarding/**/*` in the `@nx/eslint/plugin` `lint` include and the `@nx/jest/plugin` `test` include). `.github/ci/test-weights.json` needs no entry (default weight).
- Behaviours to test:
  - Pull ok, missing, invalid (keeps last good); push with lower or equal revision ignored; push with a new `stateId` and revision 1 accepted and the local record reset; push for another root ignored; `tabId` match; payload that fails the notification schema dropped.
  - Rejected outcome sets and ok clears the banner.
  - Outbox: compose only `drafted` entries; a second press does not duplicate; put back; `in-composer` becomes `sent-seen` when a user message in `TabState.messages` contains the text; confirmation stored for (decision, option); reconcile (file wins on a different answer); restore from localStorage; corrupt storage discarded; storage failure falls back to memory.
  - `applyOutbox` view: costly decision `decided` without confirmation is not confirmed; matching confirmation confirms; a changed answer drops the match.
- Acceptance: `npx jest --config libs/frontend/project-page/jest.config.ts --runInBand --coverage=false --runTestsByPath <the four specs>`; `npx tsc --noEmit --project libs/frontend/project-page/tsconfig.lib.json`; `npx eslint libs/frontend/project-page`. Check the new project passes the depConstraints with no suppression. This batch may run lib-wide checks: nothing else edits the lib in wave 2.

## B5. Decisions UI (component 5) - frontend-developer

- Depends on: B4. Files: `libs/frontend/project-page/src/lib/decisions/` only (four components, templates, four specs). Does not edit `src/index.ts`.
- Behaviours to test: costly first order; empty state text; defer never answers; option shows recommendation label, cost now, cost later; dialog has no timer, error without choice, Escape and backdrop both mean "Decide later", focus returns to the opener; "Put in chat box" composes only `drafted` entries, calls `restore`, never sends; "Put back" on an `in-composer` row; "Clear my answer" present until `sent-seen`; "Yes, this is my choice" writes a confirmation; "Recorded by Ptah, not answered on the page" text; live region text changes only when the saved count changes.
- Acceptance: jest on the four specs; `npx eslint libs/frontend/project-page/src/lib/decisions`. No lib-wide `tsc` or `eslint` (B6 edits the lib at the same time). The coordinator runs the template typecheck after B7.

## B6. Page content sections (component 6) - frontend-developer

- Depends on: B4. Files: `libs/frontend/project-page/src/lib/sections/` only (system map, settled facts, open questions, roadmap, create gate; specs). Part colors as CSS variables per theme in the component styles.
- Behaviours to test: every part shows glyph, name, class label; node detail lists "Talks to: ..." as text; auto layout when `grid` is missing; remove creates an outbox entry and Undo removes it; roadmap hides items of removed parts; gate matrix (brief not confirmed, costly decision not `decided`, `decided` without local confirmation, all confirmed, `created`); pressing the disabled gate focuses the first blocker; pressing the enabled button restores the fixed sentence and never sends; map observer released on destroy.
- Acceptance: jest on the five specs; `npx eslint libs/frontend/project-page/src/lib/sections`. No lib-wide `tsc` or `eslint`.

## B7. Page shell and canvas host (component 7) - frontend-developer

- Depends on: B5, B6. First step: `npx tsc --noEmit --project libs/frontend/project-page/tsconfig.lib.json` and `npx eslint libs/frontend/project-page` over B4 to B6 results (no lane edits the lib now); report failures to the coordinator, fix only your own files.
- CREATE: `libs/frontend/project-page/src/lib/page/` (`project-page.component.*`, `project-banners.component.ts`, `project-page-host.component.ts`, specs).
- MODIFY: `libs/frontend/project-page/src/index.ts`, `libs/frontend/canvas/src/lib/canvas-detail/canvas-detail-transcript.component.ts` (+ spec), `canvas-lane-view.component.ts` (+ spec; `back()` ignores textareas inside `ptah-project-page-host`).
- Behaviours to test: stalled (fake timers, 4 minutes; reset by tab activity and by Retry; Retry pulls and posts nothing), error, resumed; stalled and resumed use `role="status"`, error uses `role="alert"`; badge text; empty state; wizard tab shows page plus chat, other workflows unchanged; container-query tab fallback with arrow keys; chat embed stays mounted; narrow "Put in chat box" switches to the Chat tab, then focuses the composer; page textareas never win the lane-view focus; one stall timer, cleared on destroy; tab count text.
- Acceptance: jest on the new specs and the `canvas-detail-transcript` and `canvas-lane-view` specs (`libs/frontend/canvas/jest.config.ts`); tsc for both libs; eslint. Coordinator: `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.

## B8. Wizard progress line (component 8) - frontend-developer

- Depends on: none (wave 1). Files: `libs/frontend/chat/src/lib/components/organisms/message-bubble.component.{ts,html,spec.ts}`; `molecules/turn/turn-disclosure-row.component.ts` only if a label input is missing.
- Behaviours to test: wizard tab (via `SESSION_CONTEXT` or the active tab, and `sessionWorkflowKind`) starts collapsed even while streaming; label "Working: updating the project page - N steps" while live, "Done: N steps" after; other tabs unchanged; the user can expand.
- Acceptance: `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/message-bubble.component.spec.ts`; tsc; eslint.

## B9. Start screen and understood facts (component 9) - frontend-developer

- Depends on: B1 (types). Compiles against B3 RPC names only through shared types.
- CREATE: `libs/frontend/onboarding/src/lib/proposal/project-start.page.ts`, `understood-facts.component.ts`, `project-start.model.ts` and specs.
- MODIFY: `libs/frontend/onboarding/src/lib/onboarding.routes.ts` (+ `onboarding.routes.spec.ts`), `proposal/new-project-intake.model.ts`, `launcher/harness-chat-launcher.service.ts` (+ spec), `libs/frontend/webview-e2e-harness/src/lib/scenarios/onboarding/onboarding-proposal.fixtures.ts`.
- Behaviours to test: continue with empty text shows an error and focuses the box; extraction failure offers "Continue with my text only"; badge changes; empty is Unknown and sent as unknown; no default `audience` or `stack` in the payload; the start call carries `workspaceRoot` of the active tab; the "attached files are not read" line is shown; classic route unchanged; non-empty folder panel kept; focus on the heading per screen.
- Acceptance: jest on new specs plus `new-project-intake.page.spec.ts`, `harness-chat-launcher.service.spec.ts`, `onboarding.routes.spec.ts`; tsc; eslint.

## B10. Electron visual check and shots (component 10) - visual-reviewer with frontend-developer

- Depends on: all. Coordinator runs it (lanes do not build).
- CREATE: `apps/ptah-electron-e2e/src/design-preview/new-project-page.shot.ts`, `new-project-page.fixtures.ts`. Any helper stays in the fixtures file; if that fails, record why in the PR and add one file under `apps/ptah-electron-e2e/src/support/`.
- Mechanism: isolated profile and scratch workspace; drive the real start screen with `harness:extract-facts` mocked, so `harness:start-new-project` creates the `harness-new-project` canvas tab and seeds the file (A7: the first send may fail without a provider, the tab stays). Each scenario overwrites `<scratch>/.ptah/project-state.json` with a fixture state and dispatches a window `focus` event to make the page pull. Push-only cases send `project-state:changed` through `RpcBridge` on the `to-renderer` channel.
- Steps, each under `node scripts/verify.mjs --exec --task <name> -- <command>`: `nx run ptah-electron:build-dev`, `nx run ptah-electron:copy-renderer-dev`, then `node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts new-project-page.shot`.
- Cover: start, understood, page states (waiting, costly dialog, working, empty, stalled, error, resumed, long, "Recorded by Ptah"), narrow tabs, removed part with undo. Dark and light. Axe: zero WCAG 2.1 AA violations at 1280 and 390 px. One manual wizard run with a real agent: the tool call updates the page; a user answer reaches the composer unsent; Create puts its sentence in the composer unsent.
- Put curated before and after images in a PR comment. PNGs under `.ptah/specs/**` stay git-ignored.

## Coordinator gates (not lane work)

- Inner loop after each wave: `npm run verify -- --related -p shared,vscode-lm-tools,rpc-handlers,remote-access,project-page,canvas,chat,onboarding,ptah-extension-webview,ptah-electron` then `npm run verify -- -t lint,typecheck -p <same changed projects>`. Use the exact Nx project names from each `project.json`. Confirm the new lib shows up as a `lint` and `test` target (`nx.json` includes).
- Push, then read PR checks with `gh pr checks`. CI is the full gate (including `ui-class-audit` and `validate-deps`).

## Added batches (full-run findings and user feedback 2 and 3)

Details: `implementation-plan.md` sections "Wizard full-run findings" and "Amendment 2". Same lane rules as above.

| Batch | Content | Depends on | State |
|---|---|---|---|
| B1b | `explain` non-empty, `blocksStage` and stage guard (shared) | B1 | done |
| B9b | Model list under Advanced on the start screen (D1) | B9 | done |
| B1c | Simple and learn texts, terms, build path fields, term check, limit 96,000 (shared) | B1b | running |
| B12 | `questionCards: 'page'`: tool removal, backstop, renderer flag | none | running |
| B3b | Seed prompt: no cards, build-path decision, simple and learn text, terms | B3, B1c | waits |
| B11 | Depth switch, simple text, terms, learn more, search, waiting panel with questions, roadmap by path | B5, B6, B1c | waits |
| B7 | Shell wires the switch and search | B11 | waits |
| Prototype v3 | Simple and Technical, learn more, terms table, build-path decision, search | blueprint fix lane | waits |
| B10 | Visual check (adds depth, term popover, learn more, search, build path dialog, question in waiting panel, denied AskUserQuestion) | all | waits |

Amendment 3 (user feedback 4): B5 and B6 finish logic only. B11, B7 wait for the visual choice. New: Research (running), V1 data file, V2 two directions, V3 review and fixes, V4 switch page and artifact, then B13 artifact template. B1c carries the new path values and the dashboard data fields.

Amendment 4: add blueprint content batches BP-b (B2B SaaS workspace) and BP-c (online store) after the research; both with `pathMap` for supabase, convex, custom and `features`. HANDOFF.md holds the consolidated list.

## DECISION 2026-12-22: the user selected direction A (control deck) for all screens

Source: Command Center orchestrator, relaying the user. Supersedes any older text that leaves the look open or HELD (B5/B6 visual part, B7, B11 UI and the blueprint UI are now released). If an older message says otherwise, answer "superseded".

1. **Direction A (control deck) is the look of every screen** of the visual New Project flow: project page, decision view, start screen, understood facts, blueprint registry, blueprint preview and the gaps step. Reference file: `prototype/v3/direction-a.html` (and `dashboard-directions.html`, tab A). Direction B is not built.
2. **Taken from B** (recommended to the user): (1) the zoned map (ready-made, built by you, outside) with A's clear edge routing, (2) B's plain wording in the Simple view, (3) B's collapsible sections at narrow width.
3. **Blueprint UI is released.** Content approved: (a) paid community, (b) B2B SaaS workspace, (c) online store, built in direction A style: registry, preview, fill-in-the-gaps step. Blueprint cost figures stay marked as draft estimates. The colour and owner field mapping (named colours to the `c1..c8` slots, `owner` to `ownerPartId`) is fixed by a schema and a validation test, never by hand at run time.
4. **Small fixes in A**: the label row under the risk gauges was crowded; "What Ptah suggests" has an empty icon space. Use Ptah theme tokens, not hard-coded colours, so every Ptah theme works.
5. **Order**: B11, B7, blueprint UI, B13, B10 (Electron visual check: both themes, also 768 px width, real keyboard focus, isolated profile and temporary database), coordinator gates, independent code review, fixes, one push, ONE PR against main, CI and review watch. If the PR is too large to review well, propose a split before the push: base plus dashboard first, blueprint UI second.
6. **PR body** carries a short manual test: free text start, blueprint start, a costly decision, Simple and Technical view, proof that no AskUserQuestion card appears. Then report READY FOR USER REVIEW with the PR URL, head SHA, CI counts and real Electron screenshots. No merge. Sonnet only.

## DECISION 2026-12-22 (2): PR split accepted; build-path suggestion from facts

Source: Command Center orchestrator, relaying the user.

1. **PR split accepted.** PR 1: start screen, understood facts, project dashboard, decisions, depth views, quiet chat, no AskUserQuestion cards. PR 2: blueprint registry, preview, gaps step and the host seeding from a blueprint. B13 (artifact template) goes where it fits best. PR 1 must work and be testable alone: no dead link or button to a blueprint screen. No history rewrite of pushed commits, no force push. If the local, unpushed commits do not separate cleanly, make the PR 1 branch from origin/main with the needed files and explain it. If the split costs more than it helps, say so with the diff size before the push.
2. **Build path suggestion from facts.** All three blueprints suggested Supabase. Do not hard-code one winner. A small, tested rule uses the user's facts and the blueprint's needs (relational and reporting data, live collaborative screens, TypeScript-only team, self-hosting or data location rules, special business rules, existing systems, expected scale, budget). Supabase, Convex and custom each win in at least one realistic test case. Show the user which facts led to the suggestion. Show "not enough facts yet" when facts are missing, never a default. Wording stays a suggestion.
3. **Order**: finish B7, then B10 as early as possible: take the first real Electron screenshots before polishing. Send one short report with those screenshots, then continue without waiting. No merge. Sonnet only.

## DECISION 2026-12-22 (3): type scale, white space, layout fixes (before PR 1)

Source: Command Center orchestrator, relaying the user ("the font and text is quite large, not following our overall designs, fix and enhance white space visuality"). Required before PR 1. Earlier decisions stay (direction A, Simple/Technical, PR split).
1. Keep the screenshots of the first real run as the "before" set (`screenshots/electron-before/`).
2. Measure first in Electron (computed size, weight, line height, padding, gap of title, section title, body, label, number, card) on Settings, Setup Hub, Memory tab and the new screens; check root font size and zoom; short table into design-spec.md.
3. ONE type scale of about 5 roles (page title, section title, body, label/meta, key number) from existing app tokens; remove hardcoded rem sizes and text-5xl/3xl/2xl/xl in project-page and the new proposal screens; hierarchy by weight, colour and space first; one key-number size, used rarely; do not go below the smallest readable size the app already uses; WCAG AA and 200% zoom.
4. ONE spacing scale (small in a group, medium between items, large between sections); same card padding; aligned edges; line length 65 to 75 characters; no nested cards or extra borders; first view shows summary, open decisions and the start of the map without a scroll.
5. Apply to start, understood facts, registry, preview, gaps, dashboard (header, map, risks, timeline, journeys, entities, features), decision view, costly dialog, waiting panel, B13 template. Report mismatches in other screens, do not restyle them.
6. Prevent return: a small test or lint rule against raw font-size or oversized text classes in project-page.
7. Verify in Electron (light and dark, desktop, narrow, Simple and Technical; also one large window of 1600 to 1920 px). Independent visual review against the 3 existing surfaces.
8. Concrete findings: map "Talks to" hidden behind next card (fix layout, add overlap check at 1280, 768, 390); map as 2 to 3 compact cards per zone with thin borders and "Talks to" inside; header and "Needs you now" repeat the same 5: say it once, one accent for one next action, no text-5xl; compact summary strip instead of four tall cards; at most two badges per decision row; decision view options comparable in the first view, "Back to the page" a small link; start screen: space under the title, one attach control plus drop and paste, folder name once; Simple wording plain (no tenant, tables, community id) with the depth term check extended to option titles and suggestion text; PR 1 has no blueprint link and no "From blueprint" badge; `.page-main` is a region (done); check tab bar visibility in 04/07; capture Resumed banner, undo of a removed part, term popover, learn more.
9. Report EARLY (before the final gates and the push) to the orchestrator: before and after images of the same screens at the same size and themes (dashboard top, map, decisions, start; both themes) and the final type and spacing scale. Then continue to PR 1 without waiting.
