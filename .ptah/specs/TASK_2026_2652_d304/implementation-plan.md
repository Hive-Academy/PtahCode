# Implementation Plan - TASK_2026_2652 (phase 2 PR 1: "Visual reports" switch)

## Inputs and constraints

- Requirements used: `task.md`, parent `../TASK_2026_2646_36a8/design.md` sections 5, 5.1, 6, 11, 12, the switch text `../TASK_2026_2646_36a8/style-visual-reports.v4.md`, `CLAUDE.md`.
- Missing input: no `context.md` or `task-description.md` in this folder. The coordinator's brief and design.md are the requirements. Nothing is blocked.
- Out of scope: the section 11 "Move to the Visual reports switch" dialog. It is listed as a follow-up below.
- Line numbers are from main `4a3bb353d2`. Labels: **V** = verified at the cited line, **A** = assumption, with the check to run.

## Codebase evidence

| Evidence | Location | Implication |
| --- | --- | --- |
| V `ptahUiFence` sits next to `questionCards` on `AISessionConfig` | `libs/shared/src/lib/types/ai-provider.types.ts:265-266` | `answerAudience` goes on the next line |
| V Claude hint gate: electron host, coding profile, `ptahUiFence` | `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:3080-3086` | condition 1 of the gate |
| V Claude has two prompt routes: full prompt (`blocks`) and append (`assembleSystemPrompt`) | same file `:2852-2879`, `:2881-2891`, `:450-501` | both routes need the text |
| V `assembleSystemPrompt` is shared with the Ptah CLI lane | `libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-spawn-options.service.ts:251-260` | its new input must be an already-gated boolean that the lane never passes |
| V Codex appends `PTAH_UI_HINT_CODEX` | `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts:654-661` | Codex builder |
| V Provider sessions append the hint in `instructions` | `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-start-options.ts:138-158` | provider builder |
| V Codex and provider sessions **refuse** unknown config keys | `codex-chat-profile-options.ts:2-21,53-78`; `provider-session-chat-options.ts:9-45,66-80` | the new keys must be added to both allowlists, or a Codex/Pi start fails |
| V A Codex hint must not contain a skill-load sentence | `prompt-harness/ptah-ui-hint.ts:8-10,17-20` | Codex/provider get a text variant without the v4 "load the skill" sentence |
| V The `mainChat` flag already marks a user chat: no `surfaceMode`, not `apps`, not a known child | `chat-session.service.ts:1741-1743` (start), `:5154-5157` (resume), `chat-slash-command-router.service.ts:579-582` | `answerAudience: 'user'` comes only from `mainChat`, on the host side |
| V Child and handoff starts never set `mainChat` or `ptahUiFence` | `chat-session.service.ts:2171-2295`, `:2296-2448`; adapter `child-chat-session-host.adapter.ts:222-234,307-327` | they stay `'agent'` by default |
| V Session config is built in two places: launch and auto-resume | `chat-session.service.ts:2515-2551`, `:5093-5119` | the two write sites; the slash relaunch is a third (`chat-slash-command-router.service.ts:593-627`) |
| V The style selection is a `settings-core` def, read through `readOutputStyleSelection` | `settings-core/src/schema/output-style-schema.ts:35-42`; `output-styles/src/lib/output-style-selection.ts:95-142` | the new boolean def goes next to it |
| V The style is resolved per session start, not per turn | `output-style-session-activation.service.ts:160-223`; `chat-session.service.ts:2503-2506,5066-5069` | the switch is resolved at the same point, so a toggle applies to the next start or resume |
| V `outputStyle:` methods: METHODS list, registry, remote policy, remote fixtures | `output-style-rpc.handlers.ts:113-120,157-164`; `rpc.types.ts:3227-3250,4554-4559`; `remote-capability-registry.ts:559-564`; `remote-response-secrets.fixtures.ts:2596-2600`; `host-profile/manifest.ts:365-368` reads METHODS | a new `outputStyle:setVisualReports` touches these |
| V The host-source baseline only checks names that match `/turn\|recap\|ptah-?ui\|.../` | `libs/shared/src/lib/types/rpc/host-source-registry.contract.spec.ts:17-18` | the new name needs no baseline change |
| V Toggle pattern: native checkbox `ptahToggle` with role switch, `aria-describedby` for the reason it is blocked | `libs/frontend/ui/src/lib/form-controls/toggle.directive.ts`; `libs/frontend/chat/src/lib/settings/pro-features/claude-builtins-row.component.ts:30-48` | reuse it, no new control |
| V The store pattern is an optimistic write with rollback | `libs/frontend/chat/src/lib/settings/output-style/output-style.store.ts:80-82,173-247` | `setVisualReports` uses the same shape |
| V The hint is pinned verbatim and capped at 140 tokens | `prompt-harness/ptah-ui-hint.spec.ts:27-37` | the form-table sentence changes the pin and may change the cap |
| V Golden fixture holds the hint text (2 hits) and sha256 per case | `helpers/__fixtures__/sdk-query-options-builder.golden.json`; `sdk-query-options-builder.golden.spec.ts:246-256,284-293` | the switch (default OFF, no `answerAudience` in the inputs) leaves it unchanged; the hint sentence changes it |
| V First-call section metrics are a fixed SQLite column set | `session-lifecycle/first-call-metrics.ts:7-25`; `persistence-sqlite/.../session-store-migrations.ts:313` | count the switch text in `ui_chars`; no new column or migration |

## Architecture decision

- **Chosen approach:** the host resolves at session start, and one pure gate runs in each builder. At start and resume of a main chat, `ChatSessionService` writes two fields on the config: `answerAudience: 'user'`, and `visualReports: { enabled, selectedStyleName }`, read through `OutputStyleSessionActivationService`. Each builder that appends the hint calls `visualReportsActive({ ptahUiHint, answerAudience }, config.visualReports)` with its own hint condition. When the gate is true, it appends the text right after the hint.
- **Rationale:** the design wants a pure gate, a fail-closed default, and the same three builders. `mainChat` already defines "user chat", in code. Builders get no new DI: Codex and provider builders live in `rpc-handlers` and have no settings store. Style and switch are read together, so the page and the session cannot disagree.
- **Rejected:** (a) builders read the setting themselves. That needs new DI in 3 builders and in the lane path, and a second read of the selection. (b) The renderer sends `answerAudience`. The renderer is a trust boundary (remote browser too), and every send site is in files that other sessions own (`message-sender`, `session-loader`, `vscode.service.ts`). (c) Evaluate the gate fully at start and store one boolean. Condition 1 needs the builder's `hostKind`, and the 4-row truth table would test a call site, not a pure function.
- **Assumptions:** A1. `continuationRedelivery` relaunches with the stored launch config, so the fields survive. Check: `git grep -n continuationRedelivery libs/backend/agent-sdk/src`. A2. The remote browser sends `ptahUiFence: true` like Electron (`message-sender.service.ts:1006`, `isElectron`). If not, remote chats get no switch, which is fail closed and acceptable.
- **Effect on existing code:** additive. With the switch OFF, prompts are unchanged, except for the hint's one form-table sentence (component 3).

## Component specifications

### 1. Shared contract (`@ptah-extension/shared`)
- Purpose: the types and the exact style name.
- Responsibilities: in `ai-provider.types.ts` after `:266`, add `export type AnswerAudience = 'user' | 'agent'` and `readonly answerAudience?: AnswerAudience` (absent means `'agent'`). Add `readonly visualReports?: VisualReportsSelection` (`{ readonly enabled: boolean; readonly selectedStyleName: string | null }`). In `rpc/rpc-output-style.types.ts`, add `export const VISUAL_REPORTS_STYLE_NAME = 'Visual Reports'` and `visualReports: { readonly enabled: boolean }` on `OutputStyleListResult` (`:218-222`). Also add `OutputStyleSetVisualReportsParams { enabled: boolean }` and `OutputStyleSetVisualReportsResult { success: boolean; enabled: boolean; error?: OutputStyleOperationError }`. Register `'outputStyle:setVisualReports'` in `rpc.types.ts` `:3247-3250` and `:4559`.
- Failure: types only. Verification: typecheck of the dependents. Files: MODIFY the 3 files above.

### 2. Setting and its resolution (`settings-core`, `output-styles`)
- Purpose: persist the switch and resolve it with the style selection.
- Responsibilities: add `OUTPUT_STYLE_VISUAL_REPORTS_DEF` = `defineSetting({ key: 'outputStyle.visualReports', scope: 'global', sensitivity: 'plain', schema: z.boolean(), default: false, sinceVersion: 2 })` in `output-style-schema.ts` after `:42`. Add it to `schema/index.ts:13,34` and export it from `src/index.ts:41`. In `output-style-selection.ts`, add `readVisualReportsEnabled(ctx)` and `writeVisualReportsEnabled(ctx, enabled)` that use `settingsStore.readGlobal` / `writeGlobal` with a zod parse (same shape as `:95-142`). A read failure gives `false`. In `OutputStyleSessionActivationService`, add `resolveVisualReports(selectionWorkspacePath?): VisualReportsSelection`. It returns `{ enabled, selectedStyleName: readOutputStyleSelection(...) }` and never throws (degrades to `enabled: false`, warn log, as `:212-221`). Export the helpers from `output-styles/src/index.ts`.
- Failure: a corrupt value parses to the default `false` (fail closed). Migration: none. A missing key reads as the default.
- Verification: `output-style-selection` / `output-style-session-activation.service.spec.ts` cases: absent key, `true`, a non-boolean, and a throwing store.
- Files: MODIFY `libs/backend/settings-core/src/schema/output-style-schema.ts`, `schema/index.ts`, `src/index.ts`; `libs/backend/output-styles/src/lib/output-style-selection.ts`, `output-style-session-activation.service.ts`, `src/index.ts`, and the 2 specs.

### 3. Gate and switch text (`agent-sdk/prompt-harness`)
- Purpose: the single decision, and the one source of the text.
- Responsibilities: CREATE `visual-reports-text.ts` with `VISUAL_REPORTS_TEXT` (the v4 body without the HTML comment) and `VISUAL_REPORTS_TEXT_CODEX`. In the Codex text, section 2's first sentence ("load the `ptah-surface-authoring` skill…") becomes one sentence that states the host theme and height message contract of the skill's "HTML artifacts" section (review fix: no bridge follows in the text). This follows the `PTAH_UI_HINT_CODEX` rule (`ptah-ui-hint.ts:8-10`). Both texts must contain the 5.1 table verbatim. CREATE `visual-reports-gate.ts` with `visualReportsActive(session: { ptahUiHint: boolean; answerAudience?: AnswerAudience }, setting: VisualReportsSelection | undefined): boolean`. It is true only when `ptahUiHint && setting?.enabled === true && session.answerAudience === 'user' && setting.selectedStyleName !== VISUAL_REPORTS_STYLE_NAME`. Export both from `prompt-harness/index.ts:42-50` and `agent-sdk/src/index.ts:709-717`.
- Hint (5.1 ownership, rows 4-5): append one sentence to `PTAH_UI_HINT_SHARED` (`ptah-ui-hint.ts:12`): "Also publish a page for more than 3 sections, 20 rows, 6 phases or 3 options, or for images." Update the pin in `ptah-ui-hint.spec.ts:27-28`. If `encode(...)` exceeds 140, raise the cap at `:32` to the measured value plus a small margin, and note why.
- Failure: pure, cannot throw. Verification: `visual-reports-gate.spec.ts`, see Specs.
- Files: CREATE the 2 files and `visual-reports-gate.spec.ts`; MODIFY `ptah-ui-hint.ts`, `ptah-ui-hint.spec.ts`, `prompt-harness/index.ts`, `agent-sdk/src/index.ts`.

### 4. Claude builder (`SdkQueryOptionsBuilder`)
- Responsibilities: in `buildSystemPrompt` after `:2852`, compute `const visualReports = visualReportsActive({ ptahUiHint, answerAudience: sessionConfig?.answerAudience }, sessionConfig?.visualReports)`. Full route `:2869-2871`: insert `visualReports ? VISUAL_REPORTS_TEXT : undefined` right after the hint, and add its length to `lengths.ui_chars` (`:2862`). Append route: pass `visualReports` to `assembleSystemPrompt` through a new `AssembleSystemPromptInput.visualReports?: boolean` (`:384-415`). Thread it through `buildPtahInstructionBundle` (`ptah-instruction-bundle.ts:4-28`, new `visualReportsText`), push it after `uiHint` (`:486-488`), and add it to `ui_chars` (`:473`). Only `SdkQueryOptionsBuilder` sets the input. `PtahCliSpawnOptions` (`:251`) and `claude-sdk-lane-options.ts:268-289` stay unchanged.
- Failure: none new. Verification: builder spec (Specs 3). Files: MODIFY `sdk-query-options-builder.ts`, `ptah-instruction-bundle.ts`.

### 5. Codex and provider builders (`rpc-handlers`)
- Responsibilities: Codex `codex-chat-host-ports.ts:654-661`. Inside the same hint condition, push `VISUAL_REPORTS_TEXT_CODEX` when the gate is true, with `ptahUiHint` = that condition. Provider `provider-session-start-options.ts:150`: after the hint entry, add `visualReportsActive({ ptahUiHint: config.ptahUiFence === true && coding, answerAudience: config.answerAudience }, config.visualReports) ? VISUAL_REPORTS_TEXT_CODEX : ''`. Add `'answerAudience'` and `'visualReports'` to `supportedKeys` in `codex-chat-profile-options.ts:2-21` and `provider-session-chat-options.ts:9-45`.
- Failure: if an allowlist entry is missing, the session start fails with `unsupported-option`. The specs below catch this.
- Files: MODIFY the 4 files and `codex-chat-host-ports.spec.ts`, `codex-chat-profile-options.spec.ts`, `provider-session-start-options.spec.ts`.

### 6. Audience at session start (`ChatSessionService`, slash router)
- Responsibilities: only where `mainChat` is true. (a) `launchSdkSession` config `:2515-2551`: spread `...(input.mainChat ? { answerAudience: 'user', visualReports: this.outputStyleActivation.resolveVisualReports(workspaceId) } : {})`. (b) `autoResumeIfInactive` `:5093-5119`: move the `mainChat` expression (`:5154-5157`) above the config, since its inputs are known at `:5076-5078`, and spread the same fields. (c) Slash relaunch `chat-slash-command-router.service.ts:593-627`: the same spread under `mainChat` (`:579`). The service there is optional (`?.`), so absent means no fields. A. The resume config at `:426-441` runs before `knownSessionChild` is known. Leave it without the fields (fail closed). Check whether that path's relaunch reads `:593`.
- Stay `'agent'` (no write): `startAgentChildSession` `:2171`, `startHandoffSession` `:2296`, the lanes (`ptah-cli-spawn-options.service.ts`, `claude-sdk-lane-options.ts`), and tribunal, cron and headless runs. None of these pass through `mainChat`. A: check with `git grep -n "mainChat" libs/backend`. Carry-over (`chat-carry-over.service.ts:444-454`) calls `startSession`, so a user tab moved to a provider stays `'user'`.
- Failure: `resolveVisualReports` never throws. With no setting, the fields are absent and no text is added.
- Files: MODIFY `chat-session.service.ts`, `chat-slash-command-router.service.ts`; specs in `chat-session-agent-child.spec.ts` and `chat-session.host-routing.spec.ts` (or the nearest start spec).

### 7. RPC `outputStyle:setVisualReports` and list field
- Responsibilities: `output-style-rpc.schema.ts` after `:98`: add `OutputStyleSetVisualReportsParamsSchema = z.object({ workspaceRoot, enabled: z.boolean() }).strict()` (A: match the strictness of the sibling schemas). Handler: add to `METHODS` (`:113-120`) and `register()` (`:157-164`). The method writes through `writeVisualReportsEnabled` and returns `{ success, enabled }`; a failure goes through `sanitize` (`:661-668`). `outputStyle:list` (`:167-186`) adds `visualReports: { enabled: readVisualReportsEnabled(ctx) }`. Remote: add `'outputStyle:setVisualReports': SHARED` at `remote-capability-registry.ts:559-564`, and a `drive(styles, …)` row at `remote-response-secrets.fixtures.ts:2596-2600`. The prefix `outputStyle:` is already allowed (`rpc-allowlist.spec.ts`, `apps/ptah-electron/src/di/rpc-surface.spec.ts`).
- Failure: invalid params give `INVALID_PARAMS` (`:641-653`). A write failure returns `success: false`, and the UI rolls back.
- Files: MODIFY `output-style-rpc.schema.ts`, `output-style-rpc.handlers.ts`, `output-style-rpc.handlers.spec.ts` (METHODS list at `:236-239`), `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts`, `apps/ptah-electron/src/remote-access/remote-response-secrets.fixtures.ts`.

### 8. Output styles page toggle (`@ptah-extension/chat`)
- Placement: inside `<ptah-form-section>` in `output-style-config.component.ts:71-108`, directly above `<ptah-output-style-list>`. It is a new presentational `OutputStyleVisualReportsToggleComponent` (`output-style-visual-reports-toggle.component.ts`). Its inputs are `enabled`, `blocked` and `saving`, and its output is `toggled`. Grid row as in `claude-builtins-row.component.ts:30-48`.
- Store (`output-style.store.ts`): `visualReportsEnabled = signal(false)` set in `refresh` from `list.data.visualReports.enabled` (`:183-187`). `visualReportsBlocked = computed(() => this.activeName() === VISUAL_REPORTS_STYLE_NAME)`. `setVisualReports(enabled)` is optimistic with rollback, like `activate` (`:210-247`). Add `'visualReports'` to `OutputStyleFailedOperation` (`:80`).
- States: **On** (checked); **Off** (unchecked); **Disabled**, while `blocked`: the control is disabled, shows as off, and the reason text reads "Off while the 'Visual Reports' style is selected. It has the same rules." The stored value is kept and shown again when another style is selected. **Busy**, while `saving`: `ptahBusyDisabled`. **Failed**: an inline error line (`role="alert"`) and the checkbox set back.
- Label "Visual reports". Description: "Shows results as visual blocks and report pages in your chat. Works with any style. Applies to new and resumed chats." Accessibility: a native checkbox with `role="switch"`, `aria-labelledby` for the label, `aria-describedby` for the description plus the blocked reason, a keyboard toggle with Space, and the visible focus ring from `ptahToggle`.
- 390 px: one grid `grid-cols-[auto_minmax(0,1fr)]`. The text wraps (`min-w-0`, no `truncate` on the description). No fixed widths. Remote browser: the same RPC is SHARED (component 7). There is no Electron-only API.
- Files: CREATE the component and its spec; MODIFY `output-style.store.ts`, `output-style-config.component.ts`, `output-style.store.spec.ts`, `output-style-config.component.spec.ts`. Visual-check fixtures: `apps/ptah-electron-e2e/src/design-preview/settings-advanced.fixtures.ts:53` area and `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-advanced-search-voice.fixtures.ts` (add `visualReports` to the `outputStyle:list` reply, plus one blocked case).

### 9. Form table in the skill (docs)
- Responsibilities: in both copies of `ptah-surface-authoring/SKILL.md` (`.claude/skills/...` and `plugins/ptah-core/skills/...`, identical today), replace the prose split at `:6-12` with "### Choose the form": the 5.1 table verbatim, plus a note that the switch text carries the same table. Keep the HTML-artifact rules. Then run `npm run manifest:generate` (`package.json:50`), which rewrites `content-manifest.json:4` `contentHash`.
- Agreement rule: the table rows in the skill, `VISUAL_REPORTS_TEXT` and the design match word for word. The hint carries only rows 4-5. Spec: `visual-reports-gate.spec.ts` reads the plugin `SKILL.md` and checks that each table row of `VISUAL_REPORTS_TEXT` appears in it. A: Jest can read repo files through `path.resolve(__dirname, …)`, as other content specs do.
- Files: MODIFY the 2 `SKILL.md` files and `content-manifest.json`.

## Specs (named)

1. `libs/backend/agent-sdk/src/lib/prompt-harness/visual-reports-gate.spec.ts`: 16-row truth table over the 4 conditions (only all-true gives true). `answerAudience` undefined gives false. `setting` undefined gives false. `selectedStyleName` `'Visual Reports'` gives false, while `'visual reports'` and `'plugin:Visual Reports'` give true (exact name). Both texts contain the 5.1 table. The Codex text has no "load" or skill sentence. The skill agreement check from component 9.
2. `ptah-ui-hint.spec.ts`: the new pin, the cap, and the row-5 sentence.
3. `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.spec.ts` (or a new `sdk-query-options-builder.visual-reports.spec.ts`): both routes contain `VISUAL_REPORTS_TEXT` right after the hint only with `answerAudience: 'user'`, an enabled setting and electron. No text with `answerAudience` absent, with `'agent'`, on a `vscode` host, with the `apps` profile, or with the style named "Visual Reports". `ui_chars` includes the length.
4. Golden: `sdk-query-options-builder.golden.spec.ts` keeps its inputs (no `answerAudience`), so the switch does not change it. The hint sentence changes the digests and representative payloads of the `ui: true` cases. Regenerate the fixture entries from the spec's own serializer (`:284-293`) and review the diff: only the added hint sentence may differ.
5. Lanes: `ptah-cli-spawn-options.output-style.spec.ts` and `claude-sdk-lane-options.spec.ts`. With an activation mock that returns `resolveVisualReports → { enabled: true, selectedStyleName: null }`, the built prompt does not contain `VISUAL_REPORTS_TEXT` or `VISUAL_REPORTS_TEXT_CODEX`, and `resolveVisualReports` is not called.
6. Child session: `chat-session-agent-child.spec.ts`. With the setting ON, the launch config has no `answerAudience`/`visualReports`. Same for the handoff start. Main chat: start and auto-resume set `'user'`. A known child resumed from its tab does not.
7. Codex/provider: `codex-chat-host-ports.spec.ts` and `provider-session-start-options.spec.ts` (text only when the gate is true); `codex-chat-profile-options.spec.ts` (the new keys are supported, not rejected).
8. RPC: `output-style-rpc.handlers.spec.ts`: set true, then false; invalid params; a write failure is sanitized; the list carries `visualReports`. Settings: specs from component 2.
9. Frontend: `output-style.store.spec.ts` (refresh, optimistic set, rollback, blocked computed), and the toggle component spec: the 4 states, the reason text, aria attributes, and a click while blocked emits nothing.

Nx projects: `@ptah-extension/shared`, `@ptah-extension/settings-core`, `@ptah-extension/output-styles`, `@ptah-extension/agent-sdk`, `@ptah-extension/rpc-handlers`, `@ptah-extension/cli-agent-runtime`, `@ptah-extension/remote-access`, `ptah-electron`, `@ptah-extension/chat`, `ptah-extension-webview`.

## Integration architecture

- Data flow: the toggle calls `outputStyle:setVisualReports`, which writes `~/.ptah/settings.json` `outputStyle.visualReports`. On the next main-chat start or resume, `ChatSessionService` resolves `{ enabled, selectedStyleName }` and puts it on the config with `answerAudience: 'user'`. The builder runs the gate and appends the text after the hint.
- State: a global boolean, owned by `settings-core`. Per session, a snapshot taken at start or resume. A live session is not changed, which matches the output-style behavior (`OutputStyleActivateResult.decision` "NEXT session").
- Trust: the renderer sends only `enabled: boolean`, validated with zod. The host decides the audience. The renderer cannot request it.
- Failure: every read degrades to "no text". Only a missing allowlist key is loud, and specs 7 cover it.
- Observability: `ui_chars` in first-call metrics shows the added length per session.

## Risks

- **Prompt cache:** the hint sentence misses the cache once for every Electron session after upgrade. A toggle change misses it once per new or resumed session, never mid-session, because the text is fixed at start. The Codex and provider texts change their instructions only at open.
- **Settings migration:** none. A new key with a total default of `false`, read with a zod parse. Downgrade: an older build ignores the key. `settings:export/import` may carry the key; A: check `settings-export` has no allowlist that rejects unknown keys.
- **Owned files:** this plan changes none of `artifact-viewer.component.ts`, `display-panel.component.ts`, `permission-request-card`, `question-card`, `agent-card-permission`, `composer-compact-bar`, `chat-input`, `vscode.service.ts`, `message-sender.service.ts`, `session-loader.service.ts`. `chat-session.service.ts` (5,553 lines) and `sdk-query-options-builder.ts` are shared hot files. Keep the edits to the cited blocks, and rebase before the push.
- **Two texts can disagree:** the agreement spec (spec 1) pins the skill table against the switch text.
- **The interim personal style still reaches lanes** (design section 6). This PR does not change that. The follow-up dialog removes the cause.

## Team-leader handoff

- Executors: backend-developer for components 1-7; frontend-developer for component 8; technical-content-writer (or backend-developer) for component 9.
- Complexity: MEDIUM. Many small edits across 8 backend projects, and one hidden trap: the allowlists in component 5.
- Ordering: component 1 first (types). 2 before 6 and 7. 3 before 4 and 5. 8 needs the types from 1 and 7. 9 is independent, but its table must match the text from component 3.
- Batches (file-disjoint):
  - **B-backend** (components 1-7, specs 1-8). Inner loop: `npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/settings-core,@ptah-extension/output-styles,@ptah-extension/agent-sdk,@ptah-extension/rpc-handlers,@ptah-extension/cli-agent-runtime,@ptah-extension/remote-access,ptah-electron`. Then `npm run verify -- -t lint,typecheck -p <same>`, and `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` (and the same for rpc-handlers, cli-agent-runtime).
  - **B-frontend** (component 8, spec 9, e2e fixtures). `npm run verify -- --related -p @ptah-extension/chat`; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat,ptah-extension-webview`; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`. Then the mandatory Electron visual check of the Output styles page in both themes at 390 px and wide, for the On, Off and Blocked states, under `node scripts/verify.mjs --exec`.
  - **B-docs** (component 9). `npm run manifest:generate`, then `cmp` the two `SKILL.md` copies, then `npm run verify -- --related -p @ptah-extension/agent-sdk` for the agreement spec.
- Files: CREATE `prompt-harness/visual-reports-text.ts`, `visual-reports-gate.ts`, `visual-reports-gate.spec.ts`, `output-style-visual-reports-toggle.component.ts` (+ spec). MODIFY: every file listed in components 1-9.

## Follow-ups (not this PR)

- Section 11 "Move to the Visual reports switch" dialog (rename `visual-reports.md` to `.replaced-<date>`, reselect the previous style, Undo).
- A handoff session (`startHandoffSession`) that continues a user tab could be `'user'` (see Q2).

## Open questions

1. Should the switch be global or per workspace like the style selection (`writeOutputStyleSelection` uses `scopeResolver`, `output-style-selection.ts:137-139`)? **Recommended: global.** It is a preference for how answers look, and one value keeps the toggle state the same in every workspace. The "never both" check still reads the per-workspace style.
2. Should a handoff session that continues a user tab get `'user'`? **Recommended: not in PR 1.** It has no `mainChat` and no `ptahUiFence` today, so the hint is off too. Change it together with the hint in a follow-up.
3. Should the row-5 hint sentence ship in this PR, though it changes every Electron prompt and the golden fixture? **Recommended: yes.** Design 5.1 puts rows 4-5 in the hint, and one cache miss at release is the normal cost of any prompt change.
4. Should Codex and provider sessions get a text without the skill-load sentence? **Recommended: yes** (`VISUAL_REPORTS_TEXT_CODEX`). The existing rule in `ptah-ui-hint.ts:8-10` says a load sentence makes Codex search the filesystem.
