# Implementation plan: agent bot drafts (TASK_2026_2695_12f6)

Source of truth: `design.md` (sections 1-6, 5a acceptance requirements, 5b design, 5c approval changes).
Contract (written by the coordinator, do not change names without the coordinator):
`libs/shared/src/lib/types/rpc-bot-drafts.schemas.ts`, exported at the end of
`libs/shared/src/index.ts`.

## Pull requests

| PR | Scope | Depends on |
|---|---|---|
| PR 1 (this branch) | Contract, draft domain, SQLite draft repository, MCP tools, bot draft card in chat, wiring, docs and agent skill text | #2084 merged (wiring only) |
| PR 1b | Skill drafts adopt `agent-proposal-caller-gate.ts` (lanes, gateway, bot sessions and their children refused; per-root-session limits). Coordinator of this task does it. | PR 1 and `fix/agent-skill-drafts` merged |
| PR 2 | Team builder: prompt rule, `bots`/`botUpdates` in `proposeConfig`, team review panel ("Open next", every agent-written item starts not included), ordered apply with per-item results; skills through `harness:skill-draft-accept` | PR 1, `fix/agent-skill-drafts` merged |
| PR 3 | Legacy designer adapter: `harness:design-agents` bot-draft output through the same store; old output stays | PR 1 |

## Overlap rules

- Merge order (parent, 2026-12-29): `fix/agent-skill-drafts` first, then PR 1. Merge `main`
  into this branch after it lands. Never copy its uncommitted code.
- Caller rule: the skill drafts branch has no own caller rule (only the `privileged` gate of
  the harness tools; it accepts `sessionId: null`). PR 1 adds the reusable
  `mcp-core/agent-proposal-caller-gate.ts`. It refuses CLI lanes, gateway sessions,
  bot sessions and their children, and a missing host-bound session (fail closed). Ordinary
  child sessions with their own tab are allowed. Skill drafts adopt it in PR 1b.

- Files of #2084 (`.ptah/tmp/pr2084-files.txt`) are not edited before #2084 merges. The only
  exception is one export line appended at the end of `libs/shared/src/index.ts` (git merges it
  without a conflict).
- Files that `fix/agent-skill-drafts` changes (uncommitted in its worktree) get only small,
  additive registration lines from this task. New logic goes into new files.
- No migration number now (design 5c f). The SQL lives in an unnumbered file.

## PR 1 batches

### B1 — Draft domain (lane, backend)

Write set: `libs/backend/bots/src/lib/drafts/**` (new folder only) and the new contract spec
`libs/shared/src/lib/types/rpc-bot-drafts.schemas.spec.ts` (defaults, patch without defaults,
control characters, limits, `isBotDraftProposalTool`, `canonicalBotDraftJson` key order).

Files:
- `bot-draft-ports.ts`: `BotDraftRow`, `BotDraftRepositoryPort`, `BotDraftBotsPort`,
  `BotDraftCaller`, `BotDraftViewer` (exact shapes below).
- `bot-draft-hints.ts`: remove zero-width and bidi control characters from every text field
  (U+200B-U+200F, U+202A-U+202E, U+2060-U+2064, U+2066-U+2069, U+FEFF) and report
  `hidden-characters-removed` with the line; report `link` (http, https, `www.`) and
  `sensitive-word` (secret, token, password, api key, credential, "ignore previous/all",
  "send ... to", upload, exfiltrate) with the 1-based line in `instructions`. Hints never block.
- `bot-draft-hash.ts`: `proposedHash = sha256(canonicalBotDraftJson({ operation, targetBotId,
  baseRevision, workspaceRoot, proposed }))` with `node:crypto`.
- `bot-draft-mapping.ts`: `BotDraftInput` + bound workspace root → `BotEditable`
  (scope `workspace` → `{kind:'workspace', workspaceRoot}`; `user` → `{kind:'user'}`; memory
  `private` → `{kind:'private'}`, `workspace` → `{kind:'workspace', workspaceRoot}` and refused
  for a user bot; skills → `[{id}]`; `triggers: []`; `approvalRules: {mode}`), and saved
  `BotRecord` → `BotDraftInput` for Before/After (`whyBot` is draft-only; use `''` for a saved
  bot; trigger notes from a legacy origin when present).
- `bot-draft-errors.ts`: `BotDraftError(code, message)` with the fixed codes of the contract.
  Messages are fixed text. No host paths.
- `bot-draft.service.ts`: `BotDraftService` (API below).
- Specs next to each file.

Rules the service enforces (all from design 5a and 5c):
1. Agent input is `unknown`; parse with the shared zod schemas; `INVALID_PARAMS` with the
   first issue path. Canonical JSON of the arguments at most 64 KB.
2. `caller.workspaceRoot` is bound at proposal. A `workspace` scope with a null root is refused
   (`NO_REVIEW_SURFACE`). The agent never names a root.
3. Limits: 5 pending per ROOT session, 20 pending in the store, 10 proposal calls per root
   session in 10 minutes (in memory), 20 revisions per draft → `DRAFT_LIMIT`. The view's
   `proposer` comes from `sessionKind` and `sessionTitle`.
4. Same session + same `clientKey` + same content → return the existing draft unchanged. New
   content → `draftRevision + 1`, new hash, `updatedAt`, `expiresAt = min(now + 72 h,
   absoluteExpiresAt)`. No `clientKey` + a pending create draft with the same normalized name in
   the same session → the old one becomes `superseded` with `supersededBy`.
5. Expiry: lazily on every read and in `expireDue(now)`: pending and `now > expiresAt` →
   `expired`. `absoluteExpiresAt = createdAt + 7 days`. `expireSession(sessionId)` expires all
   pending drafts of a session. An update draft whose target is archived or gone → `expired`.
6. Names: NFKC, trim, lower-case. Duplicate = an unarchived bot visible in the bound workspace
   (workspace bots of the same root and user bots), not the update target. Reported as a
   `DUPLICATE_NAME` diagnostic in the propose result and the view, checked by `checkName`, and
   refused at accept.
7. `suggested`: when the agent asks for `approvalMode: 'auto'`, `memory: 'workspace'` or
   `scope: 'user'`, the stored `proposed` keeps the agent's value and `suggested` names it. The
   card shows the safe option selected.
8. Accept (`bots:draft-accept`):
   - Viewer authorization: the draft root is one of `viewer.workspaceRoots`, or the draft is a
     user-scope draft. Else `NOT_FOUND`.
   - Status `created`/`updated` with a stored result → return it with `replayed: true`.
   - Status not `pending-review` → `DRAFT_NOT_PENDING`; expired → `DRAFT_EXPIRED`.
   - `draftRevision` and `proposedHash` must match the stored ones → else `DRAFT_CHANGED`.
   - `operation` must match the stored operation.
   - Confirmations (`CONFIRMATION_REQUIRED`): `autoApproval` when the final mode is `auto` and
     the saved mode (update) is not `auto`; `workspaceMemory` when the final memory is
     `workspace` and the saved one is not; `userScope` when the final scope is `user` and the
     saved one is not; `toolWidening` for an update that adds an `allow` id or removes a `deny`
     id.
   - Catalog: unavailable or partial → `CATALOG_UNAVAILABLE`. A skill that is not installed →
     `SKILL_UNRESOLVED`. An unavailable runtime → `INVALID_PARAMS` with field `runtime`.
   - Workspace: the bound root must still be one of `viewer.workspaceRoots` → else
     `WORKSPACE_CHANGED`.
   - Duplicate name → `DUPLICATE_NAME`. Update with a stale base → `REVISION_CONFLICT`.
   - Serialize all accepts in the process with one async mutex. Claim the draft with
     `repository.claimAccept` (conditional update to `accepting`), call `bots.create` (with
     `enabled = enableAfterCreate`) or `bots.update` (never changes `enabled`), then
     `completeAccept`. On an error, `releaseAccept` and rethrow. A claim older than 5 minutes is
     recovered: `bots.findByOriginDraft(draftId)` → complete, else release.
   - `editedByUser` = the hash of the accepted definition differs from the proposed one.
9. Agent read tools: only unarchived bots of the bound workspace and user bots. A foreign or
   archived id → `NOT_FOUND`. List: at most 50 rows, no instructions, `scopeKind` only.

Exact ports (B2 implements `BotDraftRepositoryPort` structurally):

```ts
export type BotDraftRowStatus = BotDraftStatus | 'accepting';
export interface BotDraftRow {
  draftId: string; sessionId: string; rootSessionId: string;
  sessionKind: 'top-level' | 'child'; sessionTitle: string | null; workspaceRoot: string | null;
  surface: BotDraftSurface; operation: BotDraftOperation;
  targetBotId: string | null; baseRevision: number | null;
  status: BotDraftRowStatus; draftRevision: number; clientKey: string | null;
  normalizedName: string; proposedJson: string; proposedHash: string;
  rationale: string | null; hintsJson: string; suggestedJson: string;
  createdAt: number; updatedAt: number; expiresAt: number; absoluteExpiresAt: number;
  supersededBy: string | null; acceptClaim: string | null; acceptClaimedAt: number | null;
  resultJson: string | null; editedByUser: boolean; finalName: string | null;
}
export interface BotDraftRepositoryPort {
  insert(row: BotDraftRow): void; // unique (sessionId, clientKey) when clientKey is set
  get(draftId: string): BotDraftRow | null;
  findByClientKey(sessionId: string, clientKey: string): BotDraftRow | null;
  findPendingCreateByName(sessionId: string, normalizedName: string): BotDraftRow[];
  countPending(filter: { rootSessionId?: string }): number;
  /** Conditional on status 'pending-review' and the expected revision. */
  replaceRevision(draftId: string, expectedRevision: number,
    patch: Pick<BotDraftRow, 'draftRevision' | 'normalizedName' | 'proposedJson' |
      'proposedHash' | 'rationale' | 'hintsJson' | 'suggestedJson' | 'updatedAt' |
      'expiresAt'>): boolean;
  /** Conditional on the current status being one of `from`. */
  setStatus(draftId: string, from: readonly BotDraftRowStatus[], to: BotDraftRowStatus,
    patch?: Partial<Pick<BotDraftRow, 'supersededBy' | 'updatedAt' | 'expiresAt' |
      'draftRevision' | 'proposedHash'>>): boolean;
  claimAccept(draftId: string, draftRevision: number, proposedHash: string,
    claim: string, now: number): boolean;
  completeAccept(draftId: string, claim: string, status: 'created' | 'updated',
    resultJson: string, editedByUser: boolean, finalName: string, now: number): boolean;
  releaseAccept(draftId: string, claim: string): boolean;
  listStaleAccepting(claimedBefore: number): BotDraftRow[];
  expireDue(now: number): string[];
  expireSession(sessionId: string, now: number): number;
}
export interface BotDraftBotsPort {
  /** Unarchived workspace bots of `workspaceRoot` plus user bots. */
  listVisible(workspaceRoot: string | null): Promise<BotRecord[]>;
  get(id: string): Promise<BotRecord | null>;
  catalog(scope: BotScope): Promise<{ status: 'available' | 'partial' | 'unavailable';
    skillIds: readonly string[]; toolIds: readonly string[];
    runtimeAvailable(runtime: BotRuntime): boolean }>;
  create(input: { definition: BotEditable; enabled: boolean; origin: {
    kind: 'agent-draft'; draftId: string; surface: BotDraftSurface;
    inactiveTriggerNotes: string[] } }): Promise<{ id: string; revision: number; enabled: boolean }>;
  /** Throws BotDraftError('REVISION_CONFLICT') on a stale revision. Never changes enabled. */
  update(input: { id: string; expectedRevision: number; definition: BotEditable }):
    Promise<{ id: string; revision: number; enabled: boolean }>;
  findByOriginDraft(draftId: string): Promise<{ id: string; revision: number; enabled: boolean } | null>;
}
export interface BotDraftCaller { sessionId: string; rootSessionId: string;
  sessionKind: 'top-level' | 'child'; sessionTitle: string | null;
  workspaceRoot: string | null; surface: BotDraftSurface }
export interface BotDraftViewer { workspaceRoots: readonly string[] }
```

Service API:

```ts
class BotDraftService {
  constructor(deps: { repository: BotDraftRepositoryPort; bots: BotDraftBotsPort;
    now?: () => number; newId?: () => string; logger?: { warn(m: string, meta?: unknown): void } });
  listForAgent(raw: unknown, caller: BotDraftCaller): Promise<BotListToolResult>;
  getForAgent(raw: unknown, caller: BotDraftCaller): Promise<BotGetToolResult>;
  propose(raw: unknown, caller: BotDraftCaller): Promise<BotProposeToolResult>;
  proposeUpdate(raw: unknown, caller: BotDraftCaller): Promise<BotProposeToolResult>;
  statusForAgent(raw: unknown, caller: BotDraftCaller): Promise<BotDraftStatusToolResult>;
  view(draftId: string, viewer: BotDraftViewer): Promise<BotDraftView>;
  checkName(params: unknown, viewer: BotDraftViewer): Promise<{ available: boolean; conflictBotId?: string }>;
  accept(params: unknown, viewer: BotDraftViewer): Promise<BotDraftAcceptResult>;
  reject(params: unknown, viewer: BotDraftViewer): Promise<{ status: 'rejected' }>;
  renew(params: unknown, viewer: BotDraftViewer): Promise<BotDraftView>; // expired → pending, new revision, new expiry, max 7 days still apply from renew
  expireDue(): Promise<number>;
  expireSession(sessionId: string): Promise<number>;
}
```

`statusForAgent` only answers for drafts of the same `caller.sessionId`.

### B2 — SQLite draft repository (lane, backend)

Write set: new files only in `libs/backend/persistence-sqlite/src/lib/bots/`:
`bot-drafts.sql.ts` (exports `sql`, the `CREATE TABLE bot_drafts` and indexes; no number),
`sqlite-bot-draft-repository.ts` (class `SqliteBotDraftRepository` with the methods of
`BotDraftRepositoryPort`; it takes a `SqliteDatabase` like `SqliteBotRepository`), and a spec
that applies the SQL to a `node:sqlite` `DatabaseSync` in a temporary directory (copy the
pattern of `sqlite-bot-repository.spec.ts`). Columns follow `BotDraftRow` in snake case.
Indexes: `(session_id, status)`, `(status, expires_at)`, unique `(session_id, client_key)` where
`client_key IS NOT NULL`. Every conditional method is one `UPDATE ... WHERE` and returns
`changes === 1`. Do not import from `libs/backend/bots` (no dependency from persistence to bots);
declare a local row interface with the same fields.

### B3 — MCP tools (lane, backend)

Write set: new `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/bot-draft-tools.ts`
and `bot-draft-tool-handlers.ts` (+ specs); small additive registration lines in
`tool-description.builder.ts`, `protocol-dispatcher.ts` and `mcp-caller-policy.ts` (+ their
specs only where a registry test needs the new names). Copy the pattern of
`desktop-tools.ts` / `desktop-tool-handlers.ts`.

- Five tools with the names of `BOT_DRAFT_TOOL_NAMES`. JSON schemas match the shared zod
  argument schemas. Descriptions contain the rule of design section 1 and: "You propose; the
  user creates. Never say that a bot exists before ptah_bot_draft_status returns created."
- The handler validates nothing itself beyond "arguments is an object". It calls a port
  `BotDraftToolsPort` (`list|get|propose|proposeUpdate|status(raw: unknown, caller)`) and
  returns the JSON result. A `BotDraftError`-like error (`{ code, message }` with a code from
  `BOT_DRAFT_TOOL_ERROR_CODES`) becomes a tool error with that fixed message. Any other error
  becomes "Bot draft request failed." (log the detail).
- Caller gate (fail closed): a new tool class `BOT_DRAFT_TOOLS` in `mcp-caller-policy.ts`
  allowed only for `privileged` callers. The caller must have a session id from the host
  binding (`getCallerSessionId()`), not from arguments, else `NO_REVIEW_SURFACE`. CLI lanes
  and gateway (`gw-`) sessions → `NO_REVIEW_SURFACE`. A `BotSessionProbe`
  (`isBotOrBotChild(sessionId): Promise<boolean>`) returning true, or throwing → 
  `BOT_SESSION_REFUSED` ("A bot cannot create or change bots."). The workspace root comes from
  the session's own workspace in the host binding or session metadata, never the active window;
  unknown → `null` (the service then refuses workspace scope).
- The port and the probe are optional dependencies. When absent, every bot tool returns
  `UNAVAILABLE` ("Bots are not available in this host.").
- `execute_code` (`ptah.*`) gets NO bot functions. Add a spec that asserts the code-execution
  namespace has no `bots` key and no function whose name contains `bot`.

### B4 — Bot draft card (lane, frontend)

Write set: new `libs/frontend/chat/src/lib/components/molecules/bot-draft-card/**` and
`libs/frontend/chat/src/lib/services/bot-draft/**`; additive lines in
`libs/frontend/chat/src/lib/components/organisms/execution/execution-node.component.ts`
(new `sdkCardKind` `'botDraft'` with `isBotDraftProposalTool`, rendering the card with the tool
input and result). Angular standalone, signals, OnPush, DaisyUI classes of the app, both themes.

- `BotDraftClient`: calls the five `bots:draft-*` RPC methods through the existing RPC service
  of `@ptah-extension/core`. The methods are not in the typed RPC registry yet: keep one
  narrow cast inside this client with a `// TODO(wiring)` comment, nowhere else. Listens to the
  push `bots:draft-changed` (payload `{ draftId }`) and reloads that draft.
- Card behavior: design 5c c (short default view, Details, Show full text), 5c b (Create
  enabled only after the full instructions were shown once; no "no hints" text), 5a (agent
  text in a marked area, Ptah controls outside it; full scroll box when hints exist; hint lines
  listed), after-create radio required ("Keep it off" preselected, Create opens Details at that
  choice if it was not shown), suggestions keep the safe option selected, confirmation boxes
  only after a wider selection and reset on revert, Required blockers listed first, live name
  check (debounced 300 ms, `bots:draft-check-name`), update drafts show Before/After per changed
  field with words, all states of the mock-up `chat-card-states` scene (created off/on, rejected,
  expired + Review again, superseded + Go to the newer draft, create failed + Retry, remote
  client: Create disabled "Create this bot on your desktop." through
  `VSCodeService.isAvailableRemotely('bots:draft-accept')`, desktop control: when the accept
  returns `DESKTOP_GRANT_ACTIVE` show "An agent controls this desktop. Stop desktop control to
  create this bot.").
- "Talk to bot" and "Turn on and talk" emit an output event only (wired after #2084). "Open in
  Bots" navigates to the Bots page with the bot id if a route exists; else emit an event.
- Specs with a mocked client: every state, the gating rules, keyboard order, accessible names.
- Reference: mock-up `.ptah/specs/TASK_2026_2695_12f6/design/bot-proposals-mockup.html`,
  scenes `chat-card-*`. Section 5c overrides the mock-up where they differ.

### B5 — Wiring (coordinator, after #2084 merges)

- `rpc.types.ts` registry entries for `bots:draft-*`; `MESSAGE_TYPES` and payload map for
  `bots:draft-changed`; remote policies (`bots:draft-accept` and `bots:draft-enable` HOST_ONLY,
  `bots:draft-get`, `bots:draft-check-name`, `bots:draft-reject`, `bots:draft-renew` SHARED);
  draft error codes in `RPC_USER_ERROR_CODES`.
- Migration `0107_bot_drafts` (reserved by the parent). After each merge of `main`, check the
  real highest migration number on `main`; never reuse a number.
- Desktop control check (decision G13-D1): one port `BOT_DRAFT_TOKENS.DESKTOP_CONTROL`, checked
  in accept and in `bots:draft-enable`. The first adapter reads the setting
  `ptah.desktopControl.enabled`, and a read failure counts as on. Specs required.
- Integration test: the five `ptah_bot_*` tools are listed in the real Electron composition.
- `BotOriginSchema` does not change. The bots adapter maps the port origin `agent-draft` to the
  existing `{ kind: 'wizard-generated', generationId: draftId }`, so older app versions read the
  bot as a normal bot (decision G13-D3). Surface and inactive notes stay in the draft row;
  `BotApplicationService.create` gets an `enabled` input (default `true` keeps the manual
  editor); `findByOriginDraft`.
- `bot-drafts-rpc.handlers.ts` in `rpc-handlers`; registration in Electron and CLI
  composition; `BotDraftsBotsAdapter` over `BotApplicationService`; `BotSessionProbe` over the
  #2084 ownership guard and `MemoryOwnerResolver`; `BotDraftToolsPort` adapter for
  `vscode-lm-tools`; expiry sweep on start and every hour; `expireSession` on session delete.
- Dispatcher dependencies `isChildCaller`, `getParentSessionId` and `getSessionTitle` from the
  session metadata store. The caller gate requires `getParentSessionId`: without it the bot
  tools are not listed and every call is refused, and a known child without a parent link is
  refused too.
- Migration `01NN_bot_drafts.ts` re-exporting `bot-drafts.sql.ts`, with the next free number
  after a check of `main` and the open PRs; migrations index; DI token.
- Card actions "Talk to bot" / "Turn on and talk" through the #2084 conversation API.
- Desktop guard: classify `bots:draft-accept` as an approval method and `bots:set-enabled` as an
  approval when it turns a bot on, when `assertNoAgentApprovalWhileDesktopGrant` is on `main`.

### B6 — Docs and agent skill text

`ptah-docs` page "Let an agent propose a bot" and the rule; the tool descriptions (B3) carry the
agent text.

### B7 — Verification and review

- Inner loop: `npm run verify -- --related -p <projects>`, then `-t lint,typecheck`.
- Independent security review by another vendor than the implementers.
- Electron visual check of the card in both themes (separate profile, low-cost model): ask for
  a bot in chat, review it, create it, talk to it.

## Lane rules (repeat in every brief)

Work only in this worktree. Write only the files of the write set. Do not run `git commit`,
`git push` or pull-request commands. Do not build. Do not run `npm run verify` or `nx`. Focused
checks only: `node scripts/verify.mjs --exec --task <name> -- npx jest --config <config>
--runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`,
`npx eslint <changed files>`. Electron is the priority host.
