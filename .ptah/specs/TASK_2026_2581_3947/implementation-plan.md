# Implementation Plan - TASK_2026_2581_3947

Scope: the approved base (release 1): state contract, start and understood facts, native project page. Blueprint registry, preview, gaps screens and blueprints (a)(b)(c) are out of scope. The schema carries what they need later. Amended after `implementation-plan-review.md` (see "Review reconciliation" at the end).

## Inputs and constraints

- Requirements used: `design-spec.md` (sections 1, 2, 4, 6, 7), `prototype/index.html` (`renderWaiting`, `renderMap`, `setAnswer`, `renderCreate`, `applyState`), `blueprints/paid-community.blueprint.json` (23 KB, used as the size fixture), `task.md`, root `CLAUDE.md`, `implementation-plan-review.md`.
- Corrections applied: all 14 review findings plus three scope gaps (create action, stalled Retry, activity source).
- Design handoff used: `design-spec.md` plus the prototype. Two deviations: D9 (host), D13 (no new progress component).
- Missing decision-critical input: none. `context.md` and `task-description.md` do not exist; the coordinator brief is the scope.

## Codebase evidence

| Evidence | Location | Implication |
|---|---|---|
| Main shared barrel is zod-free; zod behind `@ptah-extension/shared/schemas`. | `libs/shared/src/schemas.ts:1-18`, `index.zod-free.spec.ts` | Types and the root helper go to the barrel. Schemas, merge, seed go to `schemas.ts` only. |
| `NewProjectIntake` and zod twin; silent defaults `audience`, `stack`, `platform`. | `rpc-harness.types.ts:491-518`, `harness-rpc.schema.ts:38-55`, `new-project-intake.model.ts:12-17`, `messages/payload-map.ts:156,255` | Extend both. `audience` and `stack` optional. `payload-map.ts` must still compile (B1 tsc). |
| `harness:start-new-project` params are only `{intake}`; seed root is `workspaceProvider.getWorkspaceRoot()`; launcher uses `tabs.activeWorkspacePath`. | `rpc-harness.types.ts:516`, `harness-rpc.schema.ts:53`, `harness-rpc.handlers.ts:1085`, `harness-chat-launcher.service.ts:67-70,118` | Pin `workspaceRoot` like `harness:initialize` (`handlers:503-514`, `findOpenWorkspaceRoot` in `utils/workspace-authorization.ts:26`). |
| Seed prompt: `NEW_PROJECT_IDENTITY`, `renderIntakeBlock`, `buildNewProjectSeedPrompt`. | `harness-constants.ts:~20-100,144-180,549-572`, `harness-constants.spec.ts:583-588` | Prompt changes; spec changes. |
| RPC registration points. | `rpc.types.ts:2644,4298`, `host-source-registry.baseline.ts:178`, `remote-capability-registry.ts:169`, `remote-rpc-gate.spec.ts:174`, `harness-rpc.handlers.ts:191-225`, `rpc-allowlist.spec.ts` | New methods use the `harness:` prefix. Both are `HOST_ONLY` and listed in the gate spec. New RPC types go to `rpc/rpc-project-state.types.ts` (`rpc.types.ts` has 4583 lines). |
| LLM runner options: `cwd`, `mcpServerRunning: true`, `maxTurns: 10`, 150 s. | `harness-suggestion.service.ts:495-523`, `harness-llm-runner.service.ts:67,169` | Reuse the runner. Facts extraction sets `mcpServerRunning: false`, `maxTurns: 1`. |
| MCP tool pattern, eager set, result budget table. | `artifact-tools.ts:1-27`, `artifact-tool-handlers.ts:32-83`, `protocol-dispatcher.ts:731-751` (`ALWAYS_EAGER_TOOLS`), `:823-846`, `:3004-3035`, `mcp-caller-policy.ts:155-163`, `tool-result-budget.ts:54-57,209-218` (default 2000 tokens / 8000 chars), `:124` (`TOOL_RESULT_BUDGET_OVERRIDES`), `:161` (`TOOL_CONTENT_HINTS`) | The tool needs an override, a content hint, an eager entry. Sweep spec: `PINNED_BUDGET_OVERRIDES` (`:1675`), `DESCRIPTION_BUDGETS` (`:2601`), `CONTROL_TOOL_EXCEPTIONS` (`:1539`), tool-count asserts (`:2136`, `:2167`). |
| Notification pattern and push handler. | `http-mcp-server.service.ts:82-83,224-228`, `phase-3-storage.ts:54-72`, `artifact-message-handler.service.ts:28-33` (lazy schema import), `message-router.types.ts:19-50`, `app.config.ts:279-283` | Copy for `project-state:changed`. Renderer validates by lazy `import('@ptah-extension/shared/schemas')`. |
| `IFileSystemProvider`: `readFile`, `writeFile`, `rename` (plain `fs.rename`), `delete`, `exists`, `createDirectory`. | `file-system-provider.interface.ts:22-170`, `electron-file-system-provider.ts:159`, mock `testing/mocks/file-system-provider.mock.ts` | State IO uses the port. Windows rename may fail with `EPERM`/`EBUSY`: retry in IO. |
| `rpc-handlers` already imports `vscode-lm-tools` in production code. | `chat-sdk-context.service.ts`, `web-search-rpc.handlers.ts` | The seed can call the IO module and share its write queue. |
| Tab lookup: `TabLookupResult {tab, workspacePath: string \| null}` in `chat-state`, `tab-manager.service.ts:721`; `TabState` has `workflow`, `status`, `lastActivityAt`, `messages`. `chat-state` is `scope:webview`, `type:data-access`. | `tab-workspace-partition.service.ts:28-31`, `chat-types.ts:539,591`, `tab-manager.service.ts:1878` | Page identifies wizard tabs and reads activity and user messages from the tab. |
| `ChatStore.isStreaming` reads the active tab only. | `chat.store.ts:170-173` | Not usable per page. Use `TabState.status` and `lastActivityAt` of the page's own tab. |
| Chat is hosted by the canvas; the dock is a window or rail panel; the rail embeds are read-only. | `canvas-detail-transcript.component.ts:17-60`, `display-window.component.ts:32-110`, `command-live-panel.component.ts:148`, `details-log.component.ts:80,130` | Page is hosted by the canvas transcript wrapper only. Command Center rail does not show it (stated to the user in visual notes). |
| Lane view focuses the first `textarea` inside the transcript element. | `canvas-lane-view.component.ts:468-474` | The page's textareas would win. Change the lookup (component 7). |
| Dependency rules. | `eslint.config.mjs:288-415`, `canvas` eager at `app.config.ts:112` | `project-page` (`scope:webview`, `type:feature`) may import `chat`, `chat-state`, `core`, `ui`. `canvas` imports `project-page`. `chat` must not. |
| `ComposerRestoreService.restore` appends to a pending queue; composer puts it before the draft; the draft is not readable. | `composer-restore.service.ts:58-69,76-80`, `chat-input.component.ts:1190-1204` | A second restore duplicates text. No send call exists. |
| Turn row: `logExpanded = logOpen() ?? (isStreaming && viewMode==='full')`; label from `turnElapsedLabel`; bubble injects `SESSION_CONTEXT`-style tokens only. | `message-bubble.component.ts:398-407`, `message-bubble.component.html:19-31`, `session-context.token.ts:9`, `turn-disclosure-row.component.ts` | Wizard override needs tab knowledge. See component 8. |
| `SESSION_WORKFLOW_ADDONS` slots are inspector sections and header chips; no outlet renders it. | `session-workflow-addons.token.ts:4-30`, only `chat/src/index.ts` exports it | Not used for the page or the progress line. |
| Nx registers libs by include lists; `tasks-ui` at `:255` (lint) and `:350` (test). `test-weights.json` has a default weight. | `nx.json:170-262,275-355`, `.github/ci/test-weights.json`, `tools/ci/assign-test-shard.mjs:20-27` | `project-page` must be added to both lists. Weights file: no change. |
| `tasks-ui` jest maps `ngx-markdown` to a mock; CI `ui-class-audit` fails raw DaisyUI classes. | `tasks-ui/jest.config.ts:16-19`, `src/__mocks__/ngx-markdown.ts`, `.github/workflows/ci.yml:115` | Copy the mock. Use `ptah-ui` atoms only. |
| UI atoms and the native modal (`isOpen`, `closed`; backdrop and Escape both emit `closed`). | `native-modal.component.ts:120-151` | Both mean "Decide later". |
| E2E shots: helpers in `support/`; shot pattern. | `apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.shot.ts:1-50`, `support/rpc-bridge.ts`, `support/show-canvas.ts` | See component 10. |

## Architecture decision

- Chosen approach: one JSON file per workspace, `.ptah/project-state.json`, is the single source of the page. The host is its only writer: the seed step at start and one MCP tool `ptah_project_state_update`. The tool applies a patch (upsert and remove by id, scalar sections replaced), checks the whole result with zod, writes atomically, then pushes a notification. The renderer also pulls with `harness:get-project-state`. The renderer keeps a signal store (last good state, rejection), and a local outbox with local confirmations. The page is a native Angular component hosted by the canvas next to the chat.
- Rationale: design-spec sections 4 and 6. The page never talks as the user. Merge and overlay are pure functions. No watcher, no migration.
- Rejected alternatives:
  - Whole-file replace by the agent: drops user answers, costs tokens, coarse errors.
  - File watcher: the host is the only writer, so a push is exact. A watcher keeps an OS handle per workspace and sees half-written files.
  - Page as an artifact: cannot replace in place (`electron-artifact-store.ts:134-143,217`).
  - Page in `DisplayDockState`: dock is a detached window or rail panel in Electron.
  - Page lib under `chat`: unrelated feature in `chat`.
  - Agent writes `sent` for costly decisions: the host cannot see chat (finding 7). Replaced by D18.
- Assumptions (each with its check):
  - A1. Only the canvas hosts live chat in Electron. Check: grep `ptah-chat-view` hosts; `app-shell.component.html:364` is a comment.
  - A2. Reviewer confirmed A2, A3, A4, A5 (see Codebase evidence); no action.
  - A6. The new wizard lane is wide enough, else tabs layout. Check in the visual step.
  - A7. The shot can open a `harness-new-project` canvas tab by driving the real start screen with `harness:extract-facts` mocked; the first send may fail without a provider, the tab still exists. Check in B10; fallback is a test-only renderer hook in the shot file.
- Effect on existing code: `NewProjectIntake` gains optional fields. The classic form stays behind "Use the classic form". The seed prompt changes. `harness-constants.spec.ts` changes. The artifact flow and `protocol-dispatcher` artifact case are untouched.

## Contracts

Plain types: `libs/shared/src/lib/types/project-state.types.ts` (exported from `src/index.ts`).

```ts
export const PROJECT_STATE_SCHEMA_VERSION = 1 as const;
export const PROJECT_STATE_RELATIVE_PATH = '.ptah/project-state.json';
export const PROJECT_STATE_TOOL_NAME = 'ptah_project_state_update';
export const PROJECT_STATE_CHANGED_MESSAGE = 'project-state:changed';
export const PROJECT_STATE_LIMITS = { maxFileBytes: 262_144, maxStateChars: 48_000, maxItems: 120, maxText: 1_500, maxId: 48, maxIssues: 20, maxDigestChars: 6_000 } as const;
export type ProjectValueSource = 'text' | 'blueprint' | 'user' | 'agent' | 'unknown';
export type ProjectPartClass = 'build' | 'adopt' | 'outside';
export type ProjectPartColor = 'c1'|'c2'|'c3'|'c4'|'c5'|'c6'|'c7'|'c8'|'outside'; // palette slots
export type ProjectDecisionStatus = 'open' | 'deferred' | 'decided';   // 'sent' and 'answered' are not file states (D18)
export type ProjectStatus = 'working' | 'waiting' | 'ready';
export interface ProjectFact { id: string; label: string; value: string | null; source: ProjectValueSource;
  editedFrom?: string; quote?: string; why?: string }   // user + editedFrom = "You edited"; user alone = "You added"
export interface ProjectGroup { id: string; label: string; description?: string; source: ProjectValueSource }
export interface ProjectPart { id: string; name: string; class: ProjectPartClass; vendorClass?: string; role: string;
  talksTo: string[]; removable: boolean; included: boolean; color: ProjectPartColor; glyph: string;
  grid?: { col: number; row: number }; source: ProjectValueSource }
export interface ProjectDecisionOption { id: string; label: string; recommended?: boolean; description: string; costNow: string; costLater: string }
export interface ProjectDecision { id: string; title: string; explain: string; expensive: boolean; expensiveAfter?: string;
  affects: string[]; options: ProjectDecisionOption[];   // 2..4
  status: ProjectDecisionStatus; answer?: string /* option id; required when decided */; source: ProjectValueSource }
export interface ProjectQuestion { id: string; label: string; why?: string; answer: string | null; source: ProjectValueSource }
export interface ProjectRoadmapItem { id: string; label: string; weeks: string; items: string[]; dependsOnDecisions: string[]; dependsOnParts: string[] }
export interface ProjectState {
  schemaVersion: 1; stateId: string /* uuid, minted by seed or recovery */; revision: number; updatedAt: string; // host-owned
  title?: string; summary?: string; stage: { index: number; total: number; label: string }; status: ProjectStatus;
  blueprint?: { id: string; version: string };
  facts: ProjectFact[]; groups: ProjectGroup[]; parts: ProjectPart[]; decisions: ProjectDecision[];
  questions: ProjectQuestion[]; roadmap: ProjectRoadmapItem[];
  gate: { briefConfirmed: boolean; created: boolean } }
export interface ProjectStateIssue { path: string; message: string }
export type ProjectStateReadResult = { kind: 'ok'; state: ProjectState } | { kind: 'missing' }
  | { kind: 'invalid'; issues: ProjectStateIssue[]; newerVersion?: true };
export type ProjectStateOutcome = { kind: 'ok'; state: ProjectState } | { kind: 'rejected'; issues: ProjectStateIssue[]; at: string };
export interface ProjectStateChangedNotification { rootKey: string; tabId?: string; outcome: ProjectStateOutcome }
```

`normalizeProjectRoot(path): string` in `project-state.root.ts` (zod-free, in the barrel, listed in `index.zod-free.spec.ts`): backslash to slash, collapse repeated slashes, strip trailing slash (keep a bare root), lowercase the drive letter, lowercase the whole string when it starts with a drive letter. The tool, the IO queue key, the seed queue and the renderer all call it. Host file operations use the original spelling (`findOpenWorkspaceRoot`).

`ProjectStateArrayKey = 'facts'|'groups'|'parts'|'decisions'|'questions'|'roadmap'`. Update input (tool args, strict zod):

```ts
{ baseRevision?: number;   // optional; checked only when given. 0 = recovery (see below)
  read?: 'digest' | 'full' | ProjectStateArrayKey;   // only with no set/upsert/remove; default digest
  set?: { title?, summary?, stage?, status?, blueprint?, gate?: { created: boolean } };  // agent cannot set briefConfirmed
  upsert?: { [K in ProjectStateArrayKey]?: Partial<Item>[] };   // new id = full item; known id = shallow merge
  remove?: { [K in ProjectStateArrayKey]?: string[] } }
```

Merge rules (`applyProjectStateUpdate(current, update, now)` in `project-state.update.ts`):

1. No set/upsert/remove: a read. No revision change.
2. `baseRevision`, when given, must equal `current.revision`; else issue "stale: current revision is N" and the reply carries the digest. When absent the patch merges by id into the current file (two parallel calls in one turn both succeed).
3. Known id merges given keys shallowly. Nested arrays replace whole.
4. Guards: no change to a fact with `source: 'user'`; `decided` needs an `answer` that is an option id; leaving `decided` for `open` must clear `answer`; `stateId`, `revision`, `updatedAt`, `gate.briefConfirmed` are host-owned.
5. Removing an id with referrers is an issue naming them.
6. The result passes `ProjectStateSchema` (strict, unique ids, references exist, `stage.index <= stage.total`, `JSON.stringify(state).length <= maxStateChars`). Host sets `revision + 1`, `updatedAt`.
7. Issues capped at `maxIssues`, each with a path.
8. Recovery: file missing or corrupt, `baseRevision: 0`, patch is a full valid state: host mints a new `stateId`, sets `revision: 1`, `gate.briefConfirmed: true` (see D17). Otherwise the tool refuses to overwrite a corrupt file.

Tool replies: success `{revision, status, openDecisions:[ids]}` (under 400 chars). Digest: `{stateId, revision, status, stage, gate, decisions:[{id,status,answer?,expensive}], questions:[{id,answered}], facts:[{id,hasValue,source}], parts:[{id,included}]}`; lists are trimmed until it fits `maxDigestChars` (6,000). `read:'full'` and `read:<section>` return the JSON only when it fits 48,000 chars; with `maxStateChars` this always holds, so the budget never cuts it. Errors: `path: message` lines, no file content.

Wire:

- Push `project-state:changed`, payload `ProjectStateChangedNotification`. `rootKey = normalizeProjectRoot(callerWorkspace)`. `tabId = session.tabId` when known.
- Pull `harness:get-project-state` `{ workspaceRoot }` -> `{ success: true; result: ProjectStateReadResult } | { success: false; error }`.
- Extract `harness:extract-facts` `{ text }` -> `{ success: true; facts; groups } | { success: false; error }`.
- Start: `HarnessStartNewProjectParams` gains `workspaceRoot?: string` (zod optional, as `HarnessInitializeParams`); the launcher always sends it. `NewProjectIntake` gains optional `facts`, `groups`, `unknown`, `blueprint`; `audience`, `stack` optional. Result gains `stateSeeded: boolean`.
- Local outbox (renderer): `OutboxEntry {id; kind:'decision'|'question'|'part-removal'; targetId; value; text; phase:'drafted'|'in-composer'|'sent-seen'; createdAt}`. Local record in `localStorage` key `ptah.projectOutbox.v2:<rootKey>`: `{stateId, entries, confirmations: Record<decisionId, optionId>, deferred: string[]}`. A record whose `stateId` differs from the file is discarded.

## Component specifications

### 1. State contract, merge, seed (shared)
- Purpose: one definition of the file, its patch and its checks.
- Responsibilities: types; schemas (`ProjectStateSchema`, `ProjectStateUpdateSchema`, `ProjectStateChangedNotificationSchema`); `applyProjectStateUpdate`; digest builder; `buildSeedProjectState(intake, now, newId)` (mints `stateId`, sets `briefConfirmed: true`, `revision: 1`, `status: 'working'`); `normalizeProjectRoot`; issue formatting; RPC types.
- Contracts: `rpc-harness.schemas.ts:1-20` (one-way import), `schemas.ts:1-18`.
- Dependencies: `zod` on the schemas side only. No Node import. `update.ts` and `seed.ts` are exported through `schemas.ts` only; renderer code imports types and `normalizeProjectRoot` only.
- Failure: result unions, never throw on bad input.
- Quality: ids `^[a-z0-9][a-z0-9-]{0,47}$`; text trimmed, max 1,500; arrays max 120; strict objects.
- Verification seam: `project-state.schemas.spec.ts`, `project-state.update.spec.ts`, `project-state.seed.spec.ts`, `index.zod-free.spec.ts`. Cases include: seed mints a new `stateId` each call; recovery mints a new `stateId`; optional `baseRevision` merges by id; guards of rule 4; digest fits 6,000 chars for a 120-item state; `normalizeProjectRoot` cases (trailing slash, drive case, backslashes); `schemaVersion: 2` is reported as newer.
- Files: CREATE `libs/shared/src/lib/types/project-state.types.ts`, `.schemas.ts`, `.update.ts`, `.seed.ts`, `.root.ts`, `rpc/rpc-project-state.types.ts`, three specs plus `project-state.root.spec.ts`. MODIFY `libs/shared/src/index.ts`, `schemas.ts`, `index.zod-free.spec.ts`, `rpc.types.ts`, `rpc/rpc-harness.types.ts`, `rpc/host-source-registry.baseline.ts`.

### 2. State tool, IO, notification (vscode-lm-tools + Electron wiring)
- Purpose: let the agent read and patch the file safely and tell the renderer.
- Responsibilities: `readProjectState`, `updateProjectState`, `seedProjectStateFile` (all take `IFileSystemProvider`); one module-level write queue keyed by `normalizeProjectRoot`, used by the tool and the seed; MCP definition; handler; dispatcher case; policy; notification dep; result budget; eager listing.
- Contracts: `artifact-tools.ts:1-27`, `artifact-tool-handlers.ts:32-83`, `protocol-dispatcher.ts:419-423,3004-3035`, `mcp-caller-policy.ts:155-163`, `tool-result-budget.ts:209-218`.
- Mechanics: path `<callerWorkspace>/.ptah/project-state.json`, built by the host; no path argument. Read: refuse over `maxFileBytes`; if `schemaVersion` is a number above 1 return invalid with `newerVersion` ("This file is from a newer Ptah. Update Ptah to open it."). Write: `createDirectory('.ptah')`, `writeFile(tmp)`, `rename(tmp, final)`; on `EPERM` or `EBUSY` retry 3 times, 50 ms apart; on failure `delete(tmp)` best effort. The caller scope (workspace, `tabId`) is resolved by a new local helper in the tool handler file, copied from the artifact case; the artifact case is not edited. Handler sends the notification after ok and after rejected; a failed notification is logged and never fails the tool.
- Budget: `TOOL_RESULT_BUDGET_OVERRIDES[ptah_project_state_update] = { chars: 50_000, tokens: 21_000 }` (48,000-char state plus header; 2.4 chars per token as `ROUTE_DECIDE_RESULT_BUDGET`), `TOOL_CONTENT_HINTS` entry `'preformatted'`. Pins added to `PINNED_BUDGET_OVERRIDES`, `DESCRIPTION_BUDGETS` (description at most 700 chars), `CONTROL_TOOL_EXCEPTIONS` (with a reason) and the two tool-count assertions in `mcp-contract.sweep.spec.ts`. The tool name joins `ALWAYS_EAGER_TOOLS`; the seed prompt also tells the agent how to load it (component 3).
- Failure: no trusted workspace or session -> "requires a trusted workspace and session". Corrupt file -> issue list; overwrite only by recovery (rule 8).
- Verification seam: `project-state-io.spec.ts` (FS mock: atomic write, tmp cleanup, rename retry then success, rename retry exhausted, serialised writers, stale revision, absent `baseRevision`, corrupt file, missing file, newer schema); `project-state-tool.spec.ts` (replies, no path argument, untrusted caller, notification ok and rejected, notification failure, a state of about 40,000 chars read in full and untruncated by the real budget function); sweep spec and snapshot; `protocol-dispatcher.spec.ts` (state case plus the unchanged artifact tests).
- Files: CREATE `libs/backend/vscode-lm-tools/src/lib/project-state/project-state-io.ts` (+spec), `mcp-core/project-state-tool.ts`, `project-state-tool-handlers.ts`, `project-state-tool.spec.ts`. MODIFY `mcp-core/protocol-dispatcher.ts` (+spec), `tool-result-budget.ts`, `effective-tool-list.ts`, `mcp-caller-policy.ts`, `mcp-contract.sweep.spec.ts`, `__snapshots__/effective-tool-list.spec.ts.snap`, `mcp-http/http-mcp-server.service.ts`, `libs/backend/vscode-lm-tools/src/index.ts`, `apps/ptah-electron/src/di/phase-3-storage.ts` (mirror `registerArtifactNotification`). Check `expected-resolvable.ts` and `container.smoke.spec.ts`.

### 3. Host RPC, extraction, seeding, seed prompt (rpc-handlers)
- Purpose: start the flow with a state file and a prompt that relies on it.
- Responsibilities: (a) intake schema extension and `workspaceRoot` param; (b) `harness:get-project-state`; (c) `harness:extract-facts`; (d) seed inside `harness:start-new-project`; (e) prompt rewrite; (f) remote policy.
- Contracts: `harness-rpc.handlers.ts:191-225,503-514,848-872,1072-1190`; `harness-rpc.schema.ts:38-55`; `harness-suggestion.service.ts:495-523`; `workspace-authorization.ts:26`.
- (a)(d) `start-new-project` validates `workspaceRoot` with `findOpenWorkspaceRoot`; not open -> error before any side effect. The seed goes to that folder. An existing file moves to `.ptah/project-state.previous.json`. If `<root>/.gitignore` exists and lacks the line `.ptah/project-state*`, append it (best effort; a failure is logged). If no `.gitignore` exists, the prompt tells the agent to include that line in the scaffold's `.gitignore` (D19). A seed failure sets `stateSeeded:false`; the prompt then says to create the file with `baseRevision: 0`. A start that is cancelled or fails adoption leaves the seed file; accepted (D20).
- (b) get-state: root must pass `findOpenWorkspaceRoot`, else error. Reads through the IO module.
- (c) `NewProjectFactsService` in `harness/ai/`: `llmRunner.run` with `operation: 'extract-new-project-facts'`, `timeoutMs: 45_000`, JSON schema, `maxTurns: 1`, `mcpServerRunning: false` (the extractor must not reach the state tool or any tool). The user text (max 4,000 chars) is data inside a delimited block with an instruction to ignore instructions in it. Attachments are not read for facts. Fixed ids (`what`, `earning`, `deadline`, `platform`, `scale`, `preferences`) plus groups; a stated value needs a `quote`; the host drops values whose quote is not a case-insensitive substring of the text. Failure returns `{success:false}`; no retry.
- (e) Prompt: add a `## Project state file` block (tool name, path, read first with an empty patch, `read:'digest'`). Add: "The tool is listed up front; if your client defers it, load it with tool search first." Replace the artifact-per-stage rule for this wizard with "update the state file; the page shows it". Keep: weigh the request, explain a term where it first appears, no silent default, timeout is not consent, a page never speaks as the user, date outside facts. New: never ask in chat what the file settles; an unknown fact is a page `question`; costly decisions live only on the page; record a decision as `decided` with the option id only after the user said it in chat; never record a costly decision the user did not state; never set `source: 'user'`; after scaffolding set `gate.created`; add `.ptah/project-state*` to the scaffold's `.gitignore` when no such file existed. `renderIntakeBlock` prints only fields that exist and prints facts when present.
- (f) Both new methods `HOST_ONLY` in `remote-capability-registry.ts` and in the list of `remote-rpc-gate.spec.ts`.
- Failure: validation before side effects; results carry `error` strings.
- Verification seam: `harness-rpc.schema.spec.ts`; `harness-constants.spec.ts` (new rules present, old kept, eager and `.gitignore` lines, no artifact-per-stage rule); `new-project-facts.service.spec.ts` (quote guard, failure, options `mcpServerRunning:false` and `maxTurns:1`, injection text stays inside the block); handler spec (pin accepted, unpinned root refused, seed before prompt, `.previous.json`, `.gitignore` append once, seed failure); `rpc-allowlist.spec.ts`, `remote-rpc-gate.spec.ts`, `rpc-surface.spec.ts`.
- Files: CREATE `harness/ai/new-project-facts.service.ts` (+spec). MODIFY `handlers/harness-rpc.handlers.ts` (+spec), `handlers/harness-rpc.schema.ts` (+spec), `harness/harness-constants.ts` (+spec), `harness/di.ts`, `harness/tokens.ts`, `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts`, `remote-rpc-gate.spec.ts`.

### 4. Renderer state store, outbox, message handler (new lib `project-page`)
- Purpose: hold the page's data, local answers and confirmations.
- Responsibilities: `ProjectStateStore` (per root key: `state`, `phase`, `lastGood`, `rejection`, `updatedAtMs`); order rule: a pull always replaces; a push applies when its `stateId` differs (reset) or its `revision` is higher; `ProjectOutboxService`; pure `applyOutbox(state, record) -> ProjectView`; `ProjectStateMessageHandler` (`MESSAGE_HANDLERS`, type `project-state:changed`).
- Contracts: `artifact-message-handler.service.ts:15-60`, `message-router.types.ts:19-50`, `app.config.ts:279-283`, `ClaudeRpcService.call` (`harness-chat-launcher.service.ts:97`).
- Dependencies: `core`, `shared` (types and `normalizeProjectRoot`), `chat` (`ComposerRestoreService`), `chat-state` (`TabManagerService`).
- Push filter: validate with `ProjectStateChangedNotificationSchema.safeParse` after a lazy schema import (invalid -> `console.warn`, drop). Match when `tabId` equals the page tab, else when `rootKey === normalizeProjectRoot(tab workspacePath)` (`workspacePath` null -> no match).
- Outbox: `drafted` entries compose into one sentence each; "Put in chat box" composes only `drafted` entries and marks them `in-composer`; "Put back" re-queues one `in-composer` entry. The service watches the tab's user messages (`TabState.messages`, role user, `rawContent`): an `in-composer` entry whose text appears in a user message becomes `sent-seen`; and its `(decisionId, optionId)` is stored in `confirmations`. Reconcile removes an entry when the file shows it recorded (decision `decided` with the same answer, question answered, part `included:false`); a different answer in the file drops the entry and the file wins. A new `stateId` discards the record.
- Failure: RPC error keeps `phase` and shows "Could not read the project file" with Retry. Storage failure -> memory only plus a one-line notice. Corrupt record discarded.
- Quality: `providedIn: 'root'`; no timers; one `window` focus listener owned by the page component.
- Verification seam: four specs: pull ok, missing, invalid keeps last good; push with lower revision ignored; same revision ignored; new `stateId` with revision 1 accepted and record reset; push for another root ignored; tab id match; rejected outcome sets and ok clears; outbox compose only drafted, no duplicate on a second press, put back, sent-seen from a user message, reconcile, confirmation survives reload, corrupt storage, storage failure.
- Files: CREATE the lib scaffold copied from `libs/frontend/tasks-ui` (`project.json`, `tsconfig*.json`, `jest.config.ts`, `eslint.config.mjs`, `src/test-setup.ts`, `src/__mocks__/ngx-markdown.ts`, `src/index.ts`), `src/lib/state/project-state.store.ts`, `project-outbox.service.ts`, `apply-outbox.ts`, `project-state-message-handler.ts`, four specs. MODIFY `tsconfig.base.json`, `apps/ptah-extension-webview/src/app/app.config.ts`, `nx.json` (add `libs/frontend/project-page/**/*` after `libs/frontend/onboarding/**/*` in the `lint` include and the `test` include). Tags `scope:webview`, `type:feature`, `platform:angular`.

### 5. Decisions UI (project-page)
- Purpose: the "Waiting for you" panel and decision answering.
- Components: `WaitingPanelComponent`, `DecisionRowComponent`, `CostlyDecisionDialogComponent`, `AnswersOutboxComponent`. Standalone, `OnPush`, signal inputs.
- Behaviour: rows sorted costly first, then `expensiveAfter`, then cheap. A cheap row expands inline (`fieldset`, `legend`); a costly row opens the dialog. Each option shows "Recommended" as text, cost now, cost later. "Decide later" sets local `deferred`; never a yes. The outbox bar says "N answers on the page, not sent to Ptah yet. You send them." It keeps "Clear my answer" (Undo) on each row until the entry is `sent-seen`; a toast is extra, not the only undo. An `in-composer` row shows "In your chat box" and "Put back". A costly row whose file state is `decided` without a matching local confirmation shows "Recorded by Ptah, not answered on the page" and a button "Yes, this is my choice" (writes a confirmation).
- Dialog: `ptah-native-modal`. No timer. Content scrolls. "Save answer" (disabled until an option; inline error if pressed). Escape and backdrop click both mean "Decide later", never "Save". Focus returns to the opener.
- Accessibility: row title is a `button` with `aria-expanded`, `aria-controls`; badges carry text; one `role="status"` live region, text updated only when the count of saved answers changes ("Answer saved on the page. Not sent yet."); heading order `h2`, `h3`; dialog `aria-labelledby`.
- Verification seam: `waiting-panel`, `decision-row`, `costly-decision-dialog`, `answers-outbox` specs (order, empty state, defer, no option error, Escape and backdrop -> later, focus return, restore called with drafted text only, no send call, undo present until sent-seen, put back, confirm button writes a confirmation).
- Files: CREATE `libs/frontend/project-page/src/lib/decisions/*.component.ts` (+ `.html` over 40 lines) and specs. Templates use `ptah-ui` atoms, no raw `btn`, `badge`, `card`, `alert`, `input` classes.

### 6. Page content sections (project-page)
- Purpose: map, settled facts, open questions, data and concerns, roadmap, create gate.
- Components: `SystemMapComponent` (CSS grid, node with glyph, name, class label, `--proj-c1..c8` color; links only between adjacent cells as `drawLines`; one `ResizeObserver` on the map element; selecting a node shows role, a text list "Talks to: ..." (links are not visual only) and "Remove part" when `removable`, which creates a `part-removal` entry; Undo button stays on the outbox row); `SettledFactsComponent` (`ptah-disclosure`, source badges); `OpenQuestionsComponent`; `RoadmapComponent`; `CreateGateComponent`.
- Create gate: the button is enabled when `gate.briefConfirmed`, every costly decision (`expensive` or with `expensiveAfter`; helper `isCostlyDecision`) is `decided` in the file AND confirmed locally with the same option id, and `gate.created` is false. Disabled uses `aria-disabled` with the reasons listed; pressing it focuses the first blocker. Pressed while enabled, it puts one fixed sentence in the composer through `restore` ("I reviewed the project page and I am ready to create the project.") and never sends. The agent sets `gate.created` after it scaffolds; then the gate shows "Project created". The renderer never writes `gate`.
- Quality: no color-only meaning; contrast at least 4.5:1 both themes; no infinite animation; observer released with `DestroyRef`; no per-item timers.
- Verification seam: `system-map`, `roadmap`, `create-gate`, `settled-facts`, `open-questions` specs (letter and labels, "Talks to" text, auto-layout, remove entry, gate matrix: unconfirmed costly decision blocks, `decided` without confirmation blocks, pressing enabled button restores the sentence and does not send, created state).
- Files: CREATE `libs/frontend/project-page/src/lib/sections/*.component.ts` and specs.

### 7. Page shell, banners, host in canvas
- Purpose: assemble the page and show it beside the chat.
- `ProjectPageComponent` (`ptah-project-page`, inputs `tabId`, `workspaceRoot`; output `focusComposer`): header, `Stage N of M`, badge (Working / Waiting for you / Waiting: costly decision / Stalled / Page not updated / Resumed), banner area, the sections. Empty state "Ptah is reading your brief" while `phase==='missing'` and the agent runs.
- Agent activity: the page reads its own tab through `TabManagerService.findTabByIdAcrossWorkspaces(tabId)`: `status` in `streaming`/`resuming` means running; `lastActivityAt` is bumped on every changed update (`tab-manager.service.ts:1878`). `ChatStore.isStreaming` is active-tab only and is not used. Stalled = running and `now - max(lastActivityAt, last state change, retry time) >= 4 minutes`. One `setTimeout` per page, re-armed by an effect on those inputs, cleared on destroy. Error = `rejection` set. Resumed = first successful load for a tab not launched in this run while `status !== 'ready'`.
- Banners: stalled and resumed use `role="status"`; error uses `role="alert"`. Actions: "Retry" pulls the state, resets the stall timer to now, posts nothing; "Ask Ptah to fix it" and "Catch me up" put a fixed sentence in the composer (never send); "Stop and keep the page" dismisses.
- `ProjectPageHostComponent` inside `CanvasDetailTranscriptComponent` for `workflow === 'harness-new-project'`: two panes at 900 px or more (container query on the host; chat 40 percent min 360 px), tabs "Page" / "Chat" below (`role="tablist"`, arrows, `aria-selected`). The chat embed stays mounted, hidden with `[hidden]`. "N waiting" is text on the Chat tab. `focusComposer` at narrow width first switches to the Chat tab, then focuses `ptah-session-embed textarea` after render.
- Focus fix: `canvas-lane-view.component.ts` `back()` picks the first textarea or editable inside `ptah-canvas-detail-transcript` that is not inside `ptah-project-page-host`.
- Failure: RPC failure shows the read-failed notice. No tab found: render nothing.
- Verification seam: banner roles, stall with fake timers (4 minutes, reset by activity and by Retry, one timer, cleared on destroy), error, resumed, empty state, tab fallback with arrows, embed mounted, narrow `focusComposer` order; canvas specs for wizard vs other workflows and the lane-view focus filter.
- Files: CREATE `libs/frontend/project-page/src/lib/page/project-page.component.ts` (+html, css), `project-banners.component.ts`, `project-page-host.component.ts`, specs. MODIFY `project-page/src/index.ts`, `libs/frontend/canvas/src/lib/canvas-detail/canvas-detail-transcript.component.ts` (+spec), `canvas-lane-view.component.ts` (+spec), `libs/frontend/canvas/project.json` only if implicit dependencies are listed.

### 8. Wizard progress line (chat)
- Purpose: stop tool lines from flooding the wizard chat.
- Source of the workflow: `message-bubble` injects `SESSION_CONTEXT` (optional, `session-context.token.ts:9`) and `TabManagerService`; the tab is `findTabByIdAcrossWorkspaces(sessionContext() ?? activeTabId())`; `wizardTab = sessionWorkflowKind(tab) === 'harness-new-project'`.
- Change: `logExpanded = logOpen() ?? (!wizardTab() && isStreaming() && viewMode()==='full')`, so wizard rows start collapsed even while streaming. `disclosureLabel` keeps `live` but replaces `text` in wizard tabs with "Working: updating the project page - N steps" while live and "Done: N steps" after (N = `turnCounts().tools`). The user can expand. No new component (D13). `SESSION_WORKFLOW_ADDONS` is not used (evidence).
- Verification seam: `message-bubble.component.spec.ts` (wizard collapsed while streaming, label text live and done, other tabs unchanged, user expand).
- Files: MODIFY `message-bubble.component.ts`, `.html`, `.spec.ts`; `molecules/turn/turn-disclosure-row.component.ts` only if needed.

### 9. Start screen, understood facts, route (onboarding)
- Purpose: replace the rigid form as the default.
- Start page: one `textarea` with a visible label, attachments via `ComposerAttachmentsService` and `ptah-attachment-tray`, examples, "Advanced" disclosure, link "Use the classic form". A line under the attachments says: "Attached files are not read to find facts. Ptah looks at them after you start." "Continue" calls `harness:extract-facts` (`aria-busy`); failure shows `ptah-alert` and "Continue with my text only". Empty-folder check kept.
- `UnderstoodFactsComponent`: editable fact rows with badges that follow edits; groups as chips; "Add a fact"; empty stays Unknown. "Looks right, start" builds the intake and calls the launcher; this press is the brief confirmation that the seed records as `briefConfirmed`.
- Launcher: `launchNewProject` sends `{ intake, workspaceRoot: root }` where `root` is the active tab workspace (`workspaceRoot()`), and keeps `assertLaunchCurrent`. `isNewProjectIntakeValid` and `formatIntakeSummary` handle absent `audience` and `stack`. Classic form unchanged.
- Routes: `new-project` -> `ProjectStartPage`; `new-project/classic` -> `NewProjectIntakePage`.
- Verification seam: page, facts, model, launcher (params carry `workspaceRoot`), route specs.
- Files: CREATE `libs/frontend/onboarding/src/lib/proposal/project-start.page.ts`, `understood-facts.component.ts`, `project-start.model.ts` and specs. MODIFY `onboarding.routes.ts` (+spec), `proposal/new-project-intake.model.ts`, `launcher/harness-chat-launcher.service.ts` (+spec), `libs/frontend/webview-e2e-harness/src/lib/scenarios/onboarding/onboarding-proposal.fixtures.ts`.

### 10. Visual check and shots
- Purpose: mandatory Electron visual check.
- Mechanism (A7): the shot launches an isolated profile with a scratch workspace, drives the real start screen (`harness:extract-facts` mocked through the existing bridge) to create the `harness-new-project` canvas tab through `harness:start-new-project`, which seeds the file. Each scenario then overwrites `<scratch>/.ptah/project-state.json` with a fixture state and dispatches a window `focus` event so the page pulls. Push-only cases (rejected banner) send a `project-state:changed` message through `RpcBridge` on the `to-renderer` channel. Fixtures live in `new-project-page.fixtures.ts`. If a helper is needed it goes in that file, so no existing file changes.
- Scenarios: start empty, understood facts with an unknown fact, page: waiting, costly dialog, working, empty, stalled, error, resumed, long content, narrow (both tab states), map with a removed part and undo, costly decision "Recorded by Ptah". Dark and light. Axe at 1280 and 390 px, zero violations.
- Files: CREATE `apps/ptah-electron-e2e/src/design-preview/new-project-page.shot.ts`, `new-project-page.fixtures.ts`.

## Integration architecture

- Data flow (start): start page -> `harness:extract-facts` -> user edits -> "Looks right, start" -> `harness:start-new-project {intake, workspaceRoot}` -> host validates the pinned root, seeds the file (new `stateId`, `briefConfirmed`), builds the prompt -> renderer opens the wizard tab and sends the first turn -> canvas shows chat and page -> page pulls.
- Data flow (agent update): `ptah_project_state_update` -> caller scope from the transport session -> merge and schema check -> queue, temp write, rename -> push with `rootKey` and `tabId` -> handler validates, filters, orders by (`stateId`, `revision`) -> store -> page -> outbox reconciles.
- Data flow (user answer): option -> outbox `drafted` -> "Put in chat box" (`in-composer`) -> user presses Send -> renderer sees the user message (`sent-seen`, local confirmation) -> agent reads it and writes `decided` -> push -> entry removed -> gate re-evaluated.
- State or persistence: the file is host-written. Outbox, confirmations and deferred marks are renderer-local, keyed by root key and `stateId`. One state file per workspace: an older wizard tab in the same workspace shows the newest file (R8).
- External boundaries: tool arguments untrusted (strict schema, caps, fixed path, trusted scope). Extraction text is untrusted input to a tool-less model; output is untrusted (schema plus quote guard). The renderer binds strings as text.
- Failure and rollback: invalid patch writes nothing, pushes `rejected`; the page keeps the last good state and shows "Page not updated". A crash leaves at most a `.tmp`; the next write removes it. Corrupt file -> `invalid`, banner, recovery by `baseRevision: 0`. Missing file -> empty state, the tool can create it. Resume -> pull, "last updated" shown, record restored. Extraction failure -> raw text continues.
- Observability: `logger.warn/error` without file content; rejected outcomes show in the banner; invalid pushes log `console.warn`.

## Architecture-level quality requirements

- Functional: the page renders only from the file plus the local overlay. Costly decisions appear first. Create stays disabled until each costly decision is `decided` in the file and confirmed locally. The page sends nothing. Unknown facts are never filled by host or page.
- Performance: render under 100 ms for a 48,000-char state. One `ResizeObserver`. No timer per item. Extraction capped at 45 s. The tool read reply fits its budget without a cut.
- Security: path fixed by host; the extractor has no tools; no secret or file content in logs; no `innerHTML` for state strings; localStorage holds only user-typed answer text and option ids.
- Accessibility (WCAG 2.1 AA): visible labels; status regions debounced to count changes; `alert` only for errors; modal focus trap and return; Escape and backdrop mean "Decide later"; undo on the outbox row until sent; links also listed as text; keyboard operation; no color-only meaning; 4.5:1 text and 3:1 UI; reduced motion; 24 px targets; 200 percent zoom.
- Maintainability: no `vscode-core` import in host-neutral code; shared contract only in `libs/shared`; new project tagged `scope:webview`, `type:feature`; no boundary suppression; renderer imports types only.
- Testability: pure functions carry the logic; IO uses the FS mock.

## Decisions (made, with reasons)

- D1. Patch by id, `baseRevision` optional (checked only when given). Parallel calls merge by id. Reversible: tool args.
- D2. Host is the only writer; page actions travel through chat text.
- D3. Push after each write plus pull on open, activation, focus, turn end. No watcher.
- D4. Types in the zod-free barrel, schemas behind `shared/schemas`.
- D5. Reply to a write is tiny; reads default to a digest; the full state only on `read:'full'`, capped at 48,000 chars, with a per-tool budget of 50,000 chars and 21,000 tokens.
- D6. New RPCs under `harness:`.
- D7. `audience` and `stack` optional.
- D8. The classic form also seeds a file.
- D9. Page hosted by the canvas transcript wrapper, not the dock. Design-spec said "dock"; the user sees the same.
- D10. Narrow layout by container query.
- D11. "Sent" is seen by the renderer in the tab's user messages, not by a composer hook.
- D12. Gaps form, blueprint card, preview, registry are held.
- D13. No `WizardProgressLineComponent`; the turn row is reused.
- D14. Extraction uses the LLM runner without tools plus a quote check.
- D15. Part colors are palette slots.
- D16. A present seed file moves to `project-state.previous.json`.
- D17. Recovery writes `briefConfirmed: true`: recovery is only reachable in a session the user started with "Looks right, start", and the agent cannot pass the flag.
- D18. Costly-decision consent. The file knows `open`, `deferred`, `decided`. The agent sets `decided` only after the user said it in chat. The gate also needs a local confirmation held by the renderer: the user's own sent outbox text, or the button "Yes, this is my choice". The host cannot read chat, so a file-only gate would let a wrong agent write unlock Create. A changed answer drops the match. Testable as a pure function in `apply-outbox.ts`. Reversible: remove the confirmation term from the gate.
- D19. `.gitignore`: append the line only when a `.gitignore` already exists; otherwise the prompt tells the agent to include it in the scaffold. A new project folder is usually empty, so the agent writes the first `.gitignore`. The host does not create user files outside `.ptah/`.
- D20. A cancelled start keeps its seed file; the next start archives it (D16). Deleting it needs another RPC and failure path for no user harm.
- D21. Create press puts a fixed sentence in the composer and never sends; the agent sets `gate.created`.

## Risks

- R1. Agent records a costly decision the user did not state. Mitigations: prompt rule; schema rejects `sent` and `answered`; the gate needs a local confirmation; the row says "Recorded by Ptah, not answered on the page". Residual: a user may press "Yes" without reading.
- R2. Prompt rewrite lowers quality. `harness-constants.spec.ts` pins the old rules; one manual run.
- R3. Canvas pane too narrow. Container query falls back to tabs.
- R4. Rapid patches cause render churn. Revision equality, `OnPush`.
- R5. `protocol-dispatcher.ts` is large. One new case, a copied helper, the artifact case untouched; its spec stays in B2 acceptance.
- R6. New Nx project breaks `validate-deps`. Copy the scaffold; `nx.json` includes; CI reads at push.
- R7. Extraction needs a configured provider. Failure path continues from raw text.
- R8. One file per workspace. An older wizard tab shows the newest file; the page shows its "last updated" time.
- R9. `in-composer` text cleared by the user and sent as something else: the entry stays `in-composer` with "Put back" until the file records it.

## Team-leader handoff

- Recommended executors: backend-developer for 1, 2, 3. frontend-developer for 4 to 9. visual-reviewer with frontend-developer for 10.
- Complexity: HIGH (three layers, new lib, prompt rewrite, canvas change). Components are MEDIUM.
- Dependencies and ordering: 1 first. 2 and 4 and 9 need 1. 3 needs 1 and 2. 5 and 6 need 4. 7 needs 5 and 6. 8 needs nothing and finishes before 4 runs jest (4 loads `chat`). 10 needs everything.
- Parallel-safe work: 1 with 8; then 2, 4, 9; then 3, 5, 6. 5 and 6 edit disjoint folders and do not run lib-wide checks.
- Files affected: see each component; `rpc.types.ts`, `index.ts`, `schemas.ts` only in component 1; `nx.json` only in component 4.
- Verification points: open each cited definition; per-batch focused checks in `batches.md`; template check `npm run verify -- -t typecheck-templates -p ptah-extension-webview` after 5 to 9; coordinator runs the inner loop, pushes, reads CI; Electron visual check in both themes. Manifest specs that fail until B3: `rpc-allowlist.spec.ts`, `rpc-surface.spec.ts`, `remote-rpc-gate.spec.ts` (and `remote-capability-registry.spec.ts`, which reads the registry).

## Wizard full-run findings (amendment)

Source: report of one full run of the old wizard. The verdict table is in `design-spec.md` section 9. Changes to the plan:

- **B1b (shared, new small batch):** `ProjectDecision.explain` must be non-empty (`.min(1)`). `ProjectDecision.blocksStage?: boolean`. `applyProjectStateUpdate` refuses `set.stage` with a higher `index` while a decision with `blocksStage: true` is `open` or `deferred`; the issue names the decision. Specs: guard, a `decided` decision lifts it, a patch that changes only `label` is unaffected, empty `explain` refused. Files: `libs/shared/src/lib/types/project-state.types.ts`, `.schemas.ts`, `.update.ts` (+ their specs) only.
- **B3 (seed prompt, add to component 3 (e)):** the prompt (1) names the absolute project folder and says every file stays inside it, scratch files in `.ptah/tmp/`, no generator or helper scripts for the record; (2) after a user edit of the design, adds a decision with `blocksStage: true` and does not raise the stage until it is `decided`; (3) at the end of the design stage records the facts `design-colors`, `design-type`, `design-journey`, `design-accessibility`; (4) requires one accessibility item in the roadmap; (5) the scaffold uses every design token and the chosen font in the starter screen and checks this with a search before it reports done; (6) the state file is the record; `.ptah/scope-decisions.md` is written as a plain export at the end, with unique ids; (7) every decision has a plain `explain` text. The scaffold `.gitignore` rule also lists `.ptah/tmp/`. Spec: each rule is a test in `harness-constants.spec.ts`.
- **B5:** the decision row shows `explain` as its first line, not behind a click. A row that has `blocksStage` and is not `decided` shows "Ptah waits for your answer before the next stage". Spec: both.
- **B9 (start screen, D1):** the "Advanced" part gets a model list from `ModelStateService` (`libs/frontend/core/src/lib/services/model-state.service.ts`: `availableModels`, `currentModel`, `switchModel`, `refreshModels`). The text says that the choice applies to all Ptah sessions. The provider is not changed here. A link opens Settings with the note that a provider change ends running chat sessions. States: loading, no models (text and link to Settings), error. Spec: list shows, change calls `switchModel` once, error keeps the old value, label is visible, keyboard works.
- **B10:** add checks: the state tool raises no permission prompt in a normal session; the start screen model list changes the model pill; a `blocksStage` decision shows in the waiting panel; a long state and a narrow window show all content in the pane (D11).
- **Not changed:** permission rules, plugin skills, the old wizard pages. Follow-ups: plugin skills read the state file; a second real run to confirm AC6; helper model cost (D16); D4.

## Amendment 2: no cards, two depths, build path (user feedback 2 and 3)

Scope this release: no question cards, Simple and Technical views with Learn more and search, the build-path decision recorded and used by the roadmap. Next release: assisted setup (design only, `design-spec.md` section 13). Fields are in the schema now. Evidence: `design-spec.md` sections 10 to 14.

**Component 1c, state fields (shared, batch B1c).** All new fields are optional, so committed fixtures stay valid. `schemaVersion` stays 1 (nothing is released).

```ts
export type ProjectBuildPath = 'ready-made' | 'custom' | 'mixed';
export interface ProjectSimpleText { what: string; meaning: string /* customers, money, time */; why?: string; example?: string }
export interface ProjectLearnMore { explain: string; compare?: string[]; mistakes?: string[]; ask: string /* text for the composer */; sources?: { title: string; url?: string }[] }
export interface ProjectTerm { id: string; term: string; plain: string }
// ProjectState += terms?: ProjectTerm[]
// ProjectPart += simple?: ProjectSimpleText; learn?: ProjectLearnMore; coveredBy?: ProjectBuildPath[]; gapNote?: string
// ProjectDecision += simple?: ProjectSimpleText; learn?: ProjectLearnMore; kind?: 'build-path'
// ProjectDecisionOption += simple?: { label: string; meaning: string };
//   profile?: { cost?: string; limits?: string; lockIn?: string; leave?: string };
//   examples?: { name: string; type: string }[]   // allowed only in a decision with kind 'build-path'
// ProjectRoadmapItem += paths?: ProjectBuildPath[]   // absent = every path
// ProjectFact, ProjectQuestion += simple?: ProjectSimpleText  (questions only: `why` in plain words)
```

- Option ids of a `kind: 'build-path'` decision must be the three `ProjectBuildPath` values (schema check). `selectBuildPath(state)`: the `answer` when the decision is `decided`, else `null`. The roadmap hides items whose `paths` do not contain the answer; an unanswered path shows all items with the note "Depends on how you build it".
- `maxStateChars` and the tool result override rise to 96,000 (the blueprint with simple text is near 40 KB). `maxFileBytes` stays 262,144.
- Term check: `listSimpleViewTerms(state, termList)` in `project-state.terms.ts` returns rows `{ term, where: 'glossary' | 'missing', usedIn: string[] }` for each term of `TECHNICAL_TERM_LIST` (a constant of about 60 words, for example API, database, tenant, webhook, deployment, migration, row-level access, authentication, token, cache) found in the `simple` texts. A spec fails on any `missing` row for the blueprint data. The prototype has the same table.
- Write set B1c: `libs/shared/src/lib/types/project-state.types.ts`, `.schemas.ts`, `.update.ts` (merge of new fields; nested objects replace whole), new `project-state.terms.ts`, `project-state.build-path.ts` (`selectBuildPath`, `filterRoadmapByPath`), their specs, `libs/shared/src/index.ts` and `schemas.ts` exports, `libs/shared/src/index.zod-free.spec.ts`, and `libs/backend/vscode-lm-tools/src/lib/code-execution/tool-result-budget.ts` (override value) with its spec.

**Component 12, question cards off (batch B12, backend plus one renderer edit).**
- `libs/shared/src/lib/types/rpc/rpc-chat.types.ts`: `ChatStartParams.questionCards?: 'page'` (and the resume params).
- `libs/frontend/chat/src/lib/services/message-sender.service.ts` (the `chat:start` call near `:880`) and the resume call: send `questionCards: 'page'` when the tab workflow is `harness-new-project` and the page host is available (`ProjectPageAvailability` token or a simple tab check; the lane decides, with the check "page host mounts" kept in one place).
- Backend: the chat handler maps the field to the session config; `sdk-query-options-builder.ts` adds `AskUserQuestion` to `disallowedTools` (merged with existing, unique) near the `sessionRole` code (`:1834`); `sdk-permission-handler.ts:900` denies a call from a registered tab with the page message (backstop).
- Specs: builder adds the name only with the flag; handler denies only with the flag and returns the message; start and resume both carry the flag; other workflows unchanged; no flag when the page host is missing.

**Component 3b, prompt (batch B3b, after B3, same files as B3).** The wizard prompt: never use AskUserQuestion in page mode (classic wording otherwise); an unplanned question is added to `questions`, with plain `simple` text; the early decision `build-path` (id `build-path`, `kind: 'build-path'`, `expensive: true`) with a recommendation computed from the facts, the four profile lines for each option, product examples only here and marked "Example only. Check current terms."; the agent fills `simple` and `learn` for every decision, part and option and defines each technical word of the Simple text in `terms`; Technical text stays as the present depth. Spec: each rule is a test.

**Component 11, two depths (batch B11, frontend, after B5 and B6).** New folder `libs/frontend/project-page/src/lib/depth/`: `ViewDepthService` (signal `'simple' | 'technical'`, `localStorage` key `ptah.projectView.v1`, default `simple`), `DepthSwitchComponent` (page-level, `role="radiogroup"` or a labelled switch), `TermButtonComponent` (dotted underline, opens a `ptah-ui` popover with `plain`; keyboard and screen reader), `SimpleTextComponent` (renders `ProjectSimpleText` and wraps listed terms; text is never injected as HTML), `LearnMoreComponent` (explain, compare, mistakes, sources if present, "Ask Ptah about this" through `ComposerRestoreService.restore`, never a send), `ProjectSearchComponent` (one field; filters parts, decisions, questions and terms; groups results; no match text). B11 also edits the B5 and B6 components to host them: a row or node shows the Simple text by default and "Technical details" (a disclosure with `aria-expanded`) opens the present text in place; a row without `simple` text shows the technical text and a small "No simple text yet" note; `WaitingPanelComponent` lists open questions with their answer field next to open decisions; `build-path` shows the profile lines and the example note. Roadmap items follow `selectBuildPath`.
- Spec: default Simple; page switch sets and remembers; per-row disclosure; term popover opens and closes with Escape and returns focus; "Ask Ptah" restores, never sends; search groups and empty state; a question appears in the waiting panel; roadmap path filter; the term-check spec over the blueprint fixture.

**Order.** B1c, B12, then B3 (running) and B3b; B5 and B6 (running), then B11, then B7 (shell wires the switch and search), then the prototype lane (after the blueprint fix lane), then B10. B10 adds: Simple and Technical in both themes, a term popover, Learn more, search, the build-path costly dialog, a question in the waiting panel, a session that tries `AskUserQuestion` (denied).

## Amendment 3: Supabase, Convex, custom; dashboards (user feedback 3 corrected, 4)

- **Build path values are `supabase`, `convex`, `custom`.** Amendment 2 values (`ready-made`, `mixed`) are replaced; "mixed" is an explanation, not an option. `ProjectPart.pathMap` replaces `coveredBy` and `gapNote`. B1c carries this.
- **Dashboard data (B1c).** Optional fields so every number has a source: `risks`, `deadline`, `journeys`, `entities`, `roadmap.startWeek/endWeek`, option `scoreNow/scoreLater` (relative estimates).
- **Research (done before claims are written).** `research/build-paths.md`, dated, with sources; unconfirmed items are marked. The blueprint and the seed prompt use only confirmed facts or say "not confirmed".
- **Order change.** The page UI (B5, B6 logic is kept, B11, B7) waits for the visual choice. Work that does not depend on the look continues: B1c, B12, B3, B3b (prompt, with path facts from the research), start and facts logic.
- **Visual stage (before B11 and B7):** V1 dashboard data file; V2 two directions (designer lanes, design skills loaded first); V3 independent visual review and fixes; V4 one page with a switch, published as an artifact and saved with screenshots; the user chooses. Then B11 and B7 build the chosen look; the B5 and B6 components get their final style in B11.
- **B13, artifact template (after the choice).** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/artifact-tools.ts` and `artifact-tool-handlers.ts`: a shared stylesheet and theme tokens (light and dark by `prefers-color-scheme`) that `ptah_artifact_publish` wraps around report content, and the prompt hint in `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-ui-hint.ts` that tells the agent to use the template classes. Scope to be confirmed after the choice.

## Amendment 4: consolidated decisions and optional features

- The consolidated decision list is in `HANDOFF.md` ("Decisions added after the first handoff"). Items 1 to 7 are covered by amendments 1 to 3 and `design-spec.md` sections 9 to 15.
- **Optional features in the state (B1c):** `ProjectState.features?: { id; label; description; partIds: string[]; roadmapItemIds: string[]; included: boolean; recommended: boolean; source: ProjectValueSource }[]`. Turning a feature on includes its parts and shows its roadmap items; off hides them. The first version stays the recommendation.
- **Legal seller:** a normal costly decision (`expensive: true`) from blueprint (a); no special field.
- **Blueprint content (held UI, content now):** (a) fixed, (b) B2B SaaS workspace, (c) online store, each with `pathMap` for the three paths, `features`, one source label per section. Written after the research is ready.
- **Order:** B3 now; B5, B6, B7, B11 visual parts held until the user selects a direction.

## Amendment 5: costly means `expensive` or `expensiveAfter`

The blueprint (a) fixes encode "Costly after launch" as `expensive: false` with `expensiveAfter` set (sign-in, creator payouts, legal seller). So "costly" is `expensive || expensiveAfter !== undefined`. B1c adds `isCostlyDecision(decision)` to `libs/shared` (pure, barrel). The create gate, the waiting panel sort and the costly dialog must use it. B5 and B6 as built test `expensive` only: B11 (or a small fix lane before it) replaces those checks with the helper and adds specs. The blueprint data is the source of the six costly decisions in blueprint (a).

## Review reconciliation

| # | Change in this plan |
|---|---|
| 1 | `stateId` in `ProjectState`; seed and recovery mint it; store orders by (`stateId`, `revision`); tests in C1 and C4. |
| 2 | Per-tool budget 50,000 chars and 21,000 tokens, `preformatted` hint, sweep pins; digest default; `read:'full'` capped at 48,000; `maxStateChars` lowered from 256 KiB (raw file guard kept). |
| 3 | `nx.json` lint and test includes, ngx-markdown mock, ui-class-audit rule (C4, B4). Weights file needs no change. |
| 4 | Create action, `briefConfirmed` by seed, `created` by agent, consent rule D18 and D21. |
| 5 | `workspaceRoot` pinned in `harness:start-new-project` (C3, C9); orphan seed accepted (D20). |
| 6 | `normalizeProjectRoot`, `tabId` in the push, lazy schema validation (C1, C2, C4). |
| 7 | Eager tool plus prompt line; optional `baseRevision`; local confirmation for costly decisions. |
| 8 | Outbox composes `drafted` only; Put back; narrow switch before focus; lane-view focus filter. |
| 9 | Wave and check split (batches); remote-access spec; B10 mechanism (A7); artifact case copied, not refactored. |
| 10 | Extractor: no tools, one turn, untrusted text; attachments not read, start screen says so. |
| 11 | Wizard knowledge via `SESSION_CONTEXT` and `TabManagerService`; label override; collapsed even while streaming; addons token rejected. |
| 12 | `status` vs `alert`; undo on outbox row; "Talks to" text; debounced live region; Escape and backdrop mean later. |
| 13 | Rename retry; one queue; newer-schema message; `update.ts` and `seed.ts` via `schemas.ts` only. |
| 14 | D19 `.gitignore` decision; `payload-map.ts` in B1 tsc. |
| gaps | Stalled "Retry" and activity source defined in C7. |

## DECISION 2026-12-22: the user selected direction A (control deck) for all screens

Source: Command Center orchestrator, relaying the user. Supersedes any older text that leaves the look open or HELD (B5/B6 visual part, B7, B11 UI and the blueprint UI are now released). If an older message says otherwise, answer "superseded".

1. **Direction A (control deck) is the look of every screen** of the visual New Project flow: project page, decision view, start screen, understood facts, blueprint registry, blueprint preview and the gaps step. Reference file: `prototype/v3/direction-a.html` (and `dashboard-directions.html`, tab A). Direction B is not built.
2. **Taken from B** (recommended to the user): (1) the zoned map (ready-made, built by you, outside) with A's clear edge routing, (2) B's plain wording in the Simple view, (3) B's collapsible sections at narrow width.
3. **Blueprint UI is released.** Content approved: (a) paid community, (b) B2B SaaS workspace, (c) online store, built in direction A style: registry, preview, fill-in-the-gaps step. Blueprint cost figures stay marked as draft estimates. The colour and owner field mapping (named colours to the `c1..c8` slots, `owner` to `ownerPartId`) is fixed by a schema and a validation test, never by hand at run time.
4. **Small fixes in A**: the label row under the risk gauges was crowded; "What Ptah suggests" has an empty icon space. Use Ptah theme tokens, not hard-coded colours, so every Ptah theme works.
5. **Order**: B11, B7, blueprint UI, B13, B10 (Electron visual check: both themes, also 768 px width, real keyboard focus, isolated profile and temporary database), coordinator gates, independent code review, fixes, one push, ONE PR against main, CI and review watch. If the PR is too large to review well, propose a split before the push: base plus dashboard first, blueprint UI second.
6. **PR body** carries a short manual test: free text start, blueprint start, a costly decision, Simple and Technical view, proof that no AskUserQuestion card appears. Then report READY FOR USER REVIEW with the PR URL, head SHA, CI counts and real Electron screenshots. No merge. Sonnet only.
