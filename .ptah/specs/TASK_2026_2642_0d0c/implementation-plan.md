# Implementation Plan - TASK_2026_2642_0d0c (Bots phase 2b)

Labels: **V** = verified in source at `07e883c2b5`. **A** = assumption; the named check resolves it.
Path shorthand: `BE` = `libs/backend`, `SH` = `libs/shared/src/lib/types`, `SDK` = `BE/agent-sdk/src/lib`,
`RPC` = `BE/rpc-handlers/src/lib`, `DB` = `BE/persistence-sqlite/src/lib`, `BOT` = `BE/bots/src/lib`.

## Inputs and constraints

- Requirements: `context.md` (this task); `TASK_2026_2261_63e3/task-description.md:84-100,166-172,234-257`;
  `TASK_2026_2274_eb79/context.md:43-73` (UR2, UR3, UR4); `TASK_2026_2391_c203/context.md:22-38`.
- Design handoff: none. No Electron conversation design is approved, so PR 1 has no renderer change.
- "CLI" means the retained `cli-engine` host. `apps/` has no CLI application (V, directory listing), so PR 1
  proves CLI start/message/status/stop through the CLI composition and RPC, not a new command.

## PR split

| PR | Content | Needs |
|---|---|---|
| **1 (this plan)** | Storage, policy gate, conversation, queue/steer/stop, rollover, history, RPC, CLI host | nothing |
| **2 UI** | Electron "Talk to bot" | user-approved design reference; PR 1 merged |
| **3 delegation** | Bot delegates a phase; main agent uses a bot (UR2, UR4); lane runtimes (UR3); bot-aware memory tools | PR 1 merged |

PR 2 and PR 3 are independent. In PR 1 every delegation tool is denied in a bot session (fail closed), so no
child can hold wider memory or permissions before PR 3 defines the inheritance.

**PR 2 needs:** design reference (entry in `bots-ui` list row and editor, conversation view, queued rows, active
revision badge, rollover prompt and failure state, history list, archived and refused states); a push message
`bots:conversation-changed` through `MESSAGE_HANDLERS`; a bot-aware composer that calls `bots:message` rather than
`chat:continue`; replacement of the "no Talk to bot control" assertion (`bots-page.component.spec.ts:146`);
Electron before/after captures in both themes. Projects: `bots-ui`, `chat`, `core`, `ptah-extension-webview`, `shared`,
`rpc-handlers`.

**PR 3 needs:** `registerChild` on each child session (`BE/memory-contracts/src/lib/memory-owner.ts:365`, V, no
production caller today); parent policy copied to children and lanes as a ceiling; result link rows on the run; an
agent-facing tool to run a bot. It gets its own plan section and migration if a delegation table is needed.

## Codebase evidence

| Evidence (V) | Location | Implication |
|---|---|---|
| `bots` is `type:data-access`; that type may import only data-access and util | `BE/bots/project.json`, `eslint.config.mjs` | `bots` cannot import `agent-sdk` or `memory-contracts`. It declares ports; `rpc-handlers` implements them. |
| `BotApplicationService` with injected deps; lazy factory | `BOT/bot-application.service.ts:87`, `BOT/register-bots-services.ts:20` | Same pattern for the conversation service. |
| `executionAvailable` is `z.literal(false)` | `SH/rpc-bots.schemas.ts:165` | Becomes `z.boolean()`; no production frontend reader. |
| Revisions are immutable rows keyed `(bot_id, revision)` | `DB/migrations/0084_bots.ts:43-50` | A run references the pair by foreign key. |
| Delete accepts in-transaction hooks that run before the revision purge | `DB/bots/sqlite-bot-repository.ts:262-291` | The run owner purges in the same transaction. |
| Delete refuses any participant with `history !== 0` | `BOT/bot-application.service.ts:403` | Must learn a history owner, or a bot with runs could never be deleted. |
| Last migration is 104 | `DB/migrations/index.ts:670` | Next is 0105. |
| Interactive yolo auto-approves inside `canUseTool` | `SDK/sdk-permission-handler.ts:1019` | A deny check must run before it. |
| SDK allow rules decide before `canUseTool`; `PreToolUse` runs first and its deny wins | `SDK/permission/cron-approval-gate.ts:1-13` | The gate needs both seams. |
| Hook array is composed in one place | `SDK/helpers/sdk-query-options-builder.ts:1934` | Insert the bot gate first. |
| Child policy lookup returns undefined for a top-level session | `SDK/sdk-permission-handler.ts:904` | Bot policy must not depend on that registry. |
| Background agents get edits auto-approved below yolo | `SDK/sdk-permission-handler.ts:1041-1064` | Must not apply to a bot session. |
| No level passed means the **global** level, possibly yolo | `SDK/helpers/session-lifecycle/session-query-executor.service.ts:1979` | A resumed bot session must take the level from its policy. |
| A session start with no renderer already exists for handoff | `RPC/chat/session/chat-session.service.ts:2296`, `:2449` | Reuse `launchSdkSession`; no second launch path. |
| `launchSdkSession` accepts `expectedRuntime` and throws on mismatch | same file `:2561` | Pins bots to `claude-sdk`. |
| Provider profile is resolved per workspace, not per session | `RPC/chat/session/chat-runtime-profile.service.ts:171` | A bot with another main provider must be refused in PR 1. |
| `continueSession` has `admission: 'require-idle'` | `SH/rpc/rpc-chat.types.ts:284` | The bot service owns the queue and never uses the provider queue. |
| Provider steer is Codex only | `SH/rpc/rpc-chat.types.ts:359` | Claude steer = interrupt the turn, then send. |
| `interruptCurrentTurn` keeps the session | `SDK/sdk-agent-adapter.ts:3057` | Used for steer and stop. |
| Provenance: `registerRoot` is idempotent; the resolver is ready | `BE/memory-curator/src/lib/sqlite-bot-session-provenance.ts:145`, `memory-owner-resolver.ts:80` | Register before start; capture is then owned with no more work. |
| Bot recall builders exist but have no production caller; the builder uses the ordinary ones | `SDK/helpers/memory-prompt-injector.ts:194,241`; `sdk-query-options-builder.ts:2841,2910` | PR 1 must switch recall, or a bot reads ordinary memory. |
| `ptah_memory_search` has no owner input and can search globally | `BE/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts:3505` | Deny memory tools and `execute_code` in bot sessions until PR 3. |
| Read-only guard for sessions with another driver | `RPC/handlers/chat-rpc.handlers.ts:390` | Precedent for the bot ownership guard. |
| Metadata flag written with the session identity | `SDK/session-metadata-store.ts:1930` | Precedent for a durable `botId` marker. |
| Runtime context readings | `SDK/helpers/compaction/context-usage.port.ts:52-63` | Source for the rollover prompt. |
| Tool catalog lists only optional built-ins (for example `EnterWorktree`) | `SDK/helpers/claude-builtin-catalog.ts:42-72,212` | `Bash` in a deny list saves with a warning. The gate must match by tool name, not by catalog membership. |

## Architecture decision

- **Chosen:** `bots` owns conversations, runs, queue and rollover through a repository port and a session host port.
  `rpc-handlers` adapts that port to `ChatSessionService`. `agent-sdk` declares `BotRunPolicyProvider` and enforces it.
- **Policy is keyed by session identity, not by caller.** Watchdog recovery, tab resume and gateway resume all reach
  the same options builder, so none can start a bot session without its policy.
- **Rejected:** registering a bot as an `UnattendedSessionPolicy`. That table is for sessions nobody watches; it bounds
  prompts and allows everything at yolo (`sdk-permission-handler.ts:930-941`).
- **Rejected:** the provider follow-up queue. It is per live session and is withdrawn on stop, so rollover would lose it.
- **Rejected:** `ISessionHandoff` for rollover. It needs a handoff file in the workspace, which is outside the bot
  memory boundary, and the agent drives it, not the user.
- **Effect on existing code:** ordinary chat behaviour does not change. A bot session is a normal Claude session plus
  provenance, policy, a marker and a run row.

## Contracts

### Shared Zod schemas - new `SH/rpc-bots-conversation.schemas.ts` (all `z.strictObject`)

| Schema | Fields |
|---|---|
| `BotRunStateSchema` | `queued, starting, running, completed, failed, stopped, steered, interrupted, cancelled` |
| `BotRunPolicySnapshotSchema` | `mode: ask/auto/deny`, `initialLevel: ask/yolo`, `allow: string[]`, `deny: string[]`, `hostDeny: string[]` |
| `BotResolvedConfigSchema` | `schemaVersion: 1`, `runtime: 'claude-sdk'`, `providerId`, `model`, `effort?`, `accountLabel?` (non-secret), `skills`, `memoryScope`, `policy` |
| `BotRunSchema` | `id, sequence, kind: message/rollover, source: ui/cli/internal, state, prompt, revision/null, config/null, steersRunId/null, sessionId/null, error/null, queuedAt, startedAt/null, endedAt/null` |
| `BotSessionLinkSchema` | `id, ordinal, tabId, sessionId/null, state: candidate/active/superseded/failed, predecessorId/null, successorId/null, failure/null, createdAt, endedAt/null` |
| `BotConversationSchema` | `id, botId, botName, workspaceRoot, phase: idle/working/rolling-over, currentRevision, activeRun/null, queued: BotRun[], activeLink/null, rolloverPrompt: { usedTokens, limitTokens }/null, lastRolloverFailure/null` |

`successorId` is derived on read and not stored. Prompt length is bounded at 100,000 characters.

### RPC methods (prefix `bots:` is already allowed)

| Method | Params | Result |
|---|---|---|
| `bots:start` | `botId, workspaceRoot` | `{ conversation }`. Get or create. Starts no model turn. |
| `bots:message` | `botId, workspaceRoot, prompt, clientMessageId: uuid, mode: queue/steer/if-idle` | `{ run, conversation }` |
| `bots:stop` | `botId, workspaceRoot` | `{ stoppedRunId/null, cancelled: BotRun[], conversation }` |
| `bots:status` | `botId, workspaceRoot` | `{ conversation/null }` |
| `bots:rollover` | `botId, workspaceRoot` | `{ conversation, outcome: rolled-over / kept, reason? }` |
| `bots:runs` | `botId, workspaceRoot, cursor?, limit <= 100` | `{ runs, links, nextCursor/null }` |

`source` is set by the host composition, never by the caller. New error codes: `BOT_DISABLED`,
`BOT_RUNTIME_UNSUPPORTED`, `BOT_RESOURCE_MISSING`, `BOT_POLICY_UNAVAILABLE`, `BOT_ROLLOVER_IN_PROGRESS`,
`BOT_SESSION_OWNED`. All six methods are `HOST_ONLY` in the remote capability registry.

### Migration `0105_bot_runs` (additive, static SQL)

- `bot_conversations(id PK, bot_id -> bots RESTRICT, workspace_root, workspace_key, rollover_token NULL,
  rollover_started_at NULL, last_rollover_failure NULL, created_at, updated_at, UNIQUE(bot_id, workspace_key))`.
  `workspace_key` uses the same win32 case fold as `sqlite-bot-repository.ts:74`.
- `bot_session_links(id PK, conversation_id -> bot_conversations RESTRICT, ordinal, tab_id UNIQUE,
  sdk_session_id UNIQUE NULL, state CHECK, predecessor_link_id NULL self-FK, handoff_summary NULL, failure NULL,
  created_at, ended_at NULL, UNIQUE(conversation_id, ordinal))`. Partial unique indexes: one `active` link per
  conversation, one `candidate` per conversation, one non-failed successor per predecessor.
- `bot_runs(id PK, conversation_id, link_id NULL, bot_id, bot_revision NULL, sequence, kind CHECK,
  trigger CHECK (trigger = 'manual'), source CHECK, state CHECK, prompt, client_message_id, steers_run_id NULL,
  resolved_config_json NULL, host_pid NULL, host_started_at NULL, error_code NULL, queued_at, started_at NULL,
  ended_at NULL, FK(bot_id, bot_revision) -> bot_revisions RESTRICT, UNIQUE(conversation_id, sequence),
  UNIQUE(conversation_id, client_message_id))`. A CHECK requires revision and config unless the state is `queued`
  or `cancelled`. A partial unique index allows one `starting`/`running` run per conversation.
- Trigger `bot_runs_reference_immutable` aborts any change of `bot_id`, `bot_revision` or `resolved_config_json`
  after they are set. `trigger = 'manual'` in the schema keeps automatic triggers out until phase 3 migrates it.

0105 is also claimed by the unmerged plan of `TASK_2026_2604_e0c2`. Read the next free number again before the push.

### Repository port - new `DB/bots/bot-run-repository.ts`, token `BOT_RUN_REPOSITORY`

`openConversation`, `findConversation`, `enqueue` (idempotent on `clientMessageId`), `claimNext` (CAS `queued` to
`starting`; refuses while a run is active or a rollover token is set; writes revision, config, link and host identity),
`markRunning`, `settleRun` (terminal states only once), `cancelQueued`, `bindSession(tabId, sdkSessionId)`,
`beginRollover(token)`, `addCandidate`, `commitRollover(token, candidateId)`, `failRollover(token, reason)`,
`listRuns`, `findLinkBySession(idOrTabId)`, `activeOrLatestRun(linkId)`, `listUnsettledRuns`, `countRuns(botId)`,
`purgeInTransaction(botId)`. Every multi-row change is one `BEGIN IMMEDIATE` transaction.

### Session host port - in `BOT/bot-ports.ts`, token `BOTS_TOKENS.SESSION_HOST`

```ts
interface BotSessionHostPort {
  resolve(input): Promise<BotHostResolution>;   // provider, model, account label, or a typed refusal
  start(input): Promise<BotHostStart>;          // registers provenance first, then launches
  send(input): Promise<BotHostSend>;            // idle only; resumes when the session is not live
  retireForRevision(tabId, sessionId): Promise<void>;
  interruptTurn(sessionId): Promise<boolean>;
  end(sessionId): Promise<void>;
  contextUsage(sessionId): { usedTokens: number; limitTokens: number } | null;
  summarize(input): Promise<{ ok: true; text: string } | { ok: false; reason: string }>;
  subscribe(listener: (event: BotHostEvent) => void): () => void; // session-bound, turn-settled, session-ended
}
```

### Application methods - new `BOT/bot-conversation.service.ts`

`start`, `message`, `stop`, `status`, `rollover`, `runs`, `reconcile` (host start), `dispose`. It has no renderer
dependency. `BotApplicationService` keeps record editing.

## Policy gate

`SDK/permission/bot-run-policy.provider.ts` declares the interface and `SDK_TOKENS.BOT_RUN_POLICY_PROVIDER`:

```ts
interface BotRunPolicyProvider {
  lookup(ids: { routingId?: string; sessionId?: string }): BotRunPolicyLookup;
}
type BotRunPolicyLookup =
  | { kind: 'none' }                                   // ordinary session
  | { kind: 'active'; botId: string; runId: string; policy: BotRunPolicySnapshot }
  | { kind: 'refused'; reason: string }                // superseded/failed link, dead bot, bad snapshot
  | { kind: 'unavailable'; reason: string };           // the store cannot answer
```

**At start and resume** (`SdkAgentAdapter`, then the options builder):

| Lookup | `botId` in config or stored marker | Result |
|---|---|---|
| `active` | any | bot session; level = explicit, else the policy level, never the global level |
| `none` or `unavailable` | present | refuse with `BOT_POLICY_UNAVAILABLE` |
| `refused` | any | refuse |
| `none` | absent | ordinary session |
| `unavailable` | absent | ordinary session with a warning; a SQLite fault must not stop normal chat |

**On each tool call.** One function `decideBotToolCall` serves both seams: a matcher-less `PreToolUse` hook placed first
in `hooks.PreToolUse`, and the top of `decide()` in `createCallback`, before the cron, unattended and yolo branches. The
provider is read live. Order:

1. Not `active`: deny.
2. In `hostDeny` or `deny`: deny, at every level, also for subagents (`agent_id` set). `Task` and `Agent` are one tool.
3. Mode `deny`: allow safe reads, questions and the explicit `allow` list; deny all else.
4. In `allow`: allow in `canUseTool`. The hook returns no decision, so the cron, gateway and paused gates still run.
5. No decision: the normal path at the live session level. Skip background-agent edit approval for a bot.

An exception in the gate denies the call. Mode maps to the start level: `ask` to `ask` (default), `auto` to `yolo`
(the shipped label is "Allow automatically", `bot-memory-approval-section.component.ts:114`), `deny` to `ask` plus
rule 3. The user can raise the live level; that never removes rules 1-3. `deny` and `hostDeny` also go into
`disallowedTools`.

`hostDeny` in PR 1: `execute_code`, memory and corpus tools, `ptah_agent_spawn`, `ptah_agent_message*`,
`ptah_session_start/send/stop/handoff`, cron writes and `CronCreate`/`CronDelete`/`RemoteTrigger`. The list is a constant
with a test that compares it with the registered MCP tool names, so a new delegation tool fails the test.

**No child-policy entry:** the gate never reads `UnattendedSessionPolicyRegistry`. The fixture registers nothing there,
sets yolo, adds an SDK allow rule for the denied tool, and expects a deny from both seams.

## Conversation behaviour

- **Dispatch.** `message` writes a `queued` row, then the pump runs one chain per conversation. The pump reads the current
  record, checks enabled, not archived, scope root and resources, resolves configuration, then `claimNext`. "Durable
  edits apply on the next turn" is therefore true, and a queued run is rechecked at execution.
- **Revision change.** If the claimed revision differs from the live session's, the host retires the idle query and
  resumes it with the new instructions and policy under the same SDK id.
- **Missing resource** (skill, provider or model): the run ends `failed` with a visible code; the
  rest of the queue stays queued and the conversation is `idle`. The next message or a new `bots:start` retries the pump.
- **Runtime.** `default` and `main` with the workspace's active provider run. `main` with another provider, `lane`, and any
  runtime that is not `claude-sdk` are refused with `BOT_RUNTIME_UNSUPPORTED`. No silent substitution.
- **Steer.** Interrupts the active turn, settles it `steered`, and dispatches the steering message ahead of the queue with
  `steersRunId`. With no active turn it is an ordinary message. A failed interrupt leaves the active run and refuses.
- **Stop.** Settles the active run `stopped`, cancels queued runs and returns their text, like `chat:abort`.
- **Slash commands** are refused with `INVALID_PARAMS`; that path relaunches a session outside the bot service.
- **Prompt contents.** Bot instructions, the skill names and the stored handoff summary go in `systemPrompt`, rebuilt on
  each resume. They are marked as bot configuration.
- **Memory.** The adapter calls `registerRoot(tabId)` before launch and `rekey` when the SDK id resolves. The builder uses
  `buildBotSessionStartBlock` and `buildBotBlock` with access from `MEMORY_OWNER_RESOLVER`. A `MemoryOwnershipError`
  refuses the start; there is no fallback to ordinary recall.
- **Ownership guard.** `chat:start`, `chat:continue`, `chat:resume`, queued-message methods, `session:forkSession`,
  `session:rewindFiles`, `session:delete`, carry-over and gateway resume refuse a bot-linked session with
  `BOT_SESSION_OWNED`. `chat:abort` settles the run through the session event. Reading history stays allowed.
- **Reconcile at host start.** A `starting`/`running` run whose recorded process is gone becomes `interrupted`. A run of a
  live process (another host on the same data store) is left alone and reported as active. Queued runs stay queued and
  are not auto-started: the next user action pumps them, because PR 1 has manual triggers only.

### Rollover

1. `beginRollover(token)` in one transaction; refused while a run is active (`BOT_ACTIVE_WORK`) or a token exists
   (`BOT_ROLLOVER_IN_PROGRESS`). From here `claimNext` refuses, so new messages stay queued.
2. `summarize` runs a tool-free turn on the old session (a `rollover` run), bounded at 120 s and 8,000 characters. The text
   is stored only in `bot_session_links.handoff_summary`. No workspace file, no ordinary memory.
3. Add a `candidate` link with a new tab id, register provenance, start the session with a short kickoff turn.
4. When the candidate's SDK id is bound and its turn settles, `commitRollover` checks the token and in one transaction sets
   the old link `superseded` and the candidate `active`, then clears the token. The old session ends after the commit.
5. Any failure or a 180 s timeout: `failRollover` marks the candidate `failed`, stores the reason, clears the token and
   keeps the old link `active`. The candidate session ends. A late event for a failed candidate is ignored.
6. In both cases the pump then runs the queue, in the original order, on the active link.
7. A crash between steps leaves a token. Reconcile applies step 5 when the owner process is gone.

`rolloverPrompt` is set when the runtime reports a context reading at its limit, or a turn ends for prompt length. It is
advice only; there is no automatic rollover (decision 4).

### Delete and history

A new `ownsHistory` participant reports the run count and active work. Delete rechecks active runs **inside** the
transaction, because work can start after the first check. Purge removes runs, links and conversations before the
repository removes revisions. Keep leaves them with the tombstone id. Host transcripts are never deleted.

## Batches

Each batch is one component. Write sets are disjoint. New files are marked `+`. Specs sit beside their source.

**B1 shared** - `SH/rpc-bots-conversation.schemas.ts`+ and spec+; `SH/rpc-bots-conversation.types.ts`+;
`SH/rpc-bots.schemas.ts`, `.spec.ts` (`executionAvailable`); `SH/rpc/rpc-error-codes.types.ts`; `SH/ai-provider.types.ts`
(`botId?` on `AISessionConfig`); `libs/shared/src/index.ts`. Do not touch `rpc.types.ts` (B6).

**B2 persistence** - `DB/migrations/0105_bot_runs.ts`+ and spec+; `DB/migrations/index.ts`;
`DB/migrations/release-2.1.5-upgrade.spec.ts` (expects 104 as last); `DB/bots/bot-run-repository.ts`+;
`DB/bots/sqlite-bot-run-repository.ts`+ and spec+; `DB/di/tokens.ts`; `DB/di/register.ts`;
`BE/persistence-sqlite/src/index.ts`.

**B3 agent-sdk** - `SDK/permission/bot-run-policy.provider.ts`+; `SDK/permission/bot-run-policy-gate.ts`+ and spec+;
`SDK/permission/bot-host-denied-tools.ts`+ and spec+; `SDK/sdk-permission-handler.ts` and
`sdk-permission-handler.bot-policy.spec.ts`+; `SDK/helpers/sdk-query-options-builder.ts` and
`sdk-query-options-builder.bot.spec.ts`+; `SDK/helpers/session-lifecycle/session-query-executor.service.ts`;
`SDK/sdk-agent-adapter.ts` and `sdk-agent-adapter.bot.spec.ts`+; `SDK/session-metadata-store.ts` (`botId` marker) and
`session-metadata-store.bot.spec.ts`+; `SDK/di/tokens.ts`; `SDK/di/register.ts`; `BE/agent-sdk/src/index.ts`.
Run B3 as two lanes in sequence, never in parallel: B3a gate and permission handler; B3b builder, adapter, marker.

**B4 bots** - `BOT/bot-conversation.service.ts`+ and spec+; `BOT/bot-run-pump.ts`+ and spec+; `BOT/bot-rollover.ts`+ and
spec+; `BOT/bot-run-config.ts`+ and spec+; `BOT/bot-run-retention.ts`+ and spec+; `BOT/bot-ports.ts`;
`BOT/bot-application.service.ts` and spec; `BOT/bot-retention.spec.ts`; `BOT/bot-import-preview.service.ts` and spec;
`BOT/register-bots-services.ts` and spec; `BE/bots/src/index.ts`.

**B5 chat host** - `RPC/bots/bot-session-host.adapter.ts`+ and spec+; `RPC/bots/sqlite-bot-run-policy.provider.ts`+ and
spec+; `RPC/bots/bot-session-ownership.guard.ts`+ and spec+; `RPC/bots/register-bot-adapters.ts`;
`RPC/chat/session/chat-session.service.ts` (`startBotSession`, `continueBotSession`, both through the existing launch) and
`chat-session.bot.spec.ts`+; `RPC/handlers/chat-rpc.handlers.ts` and `chat-rpc.bot-guard.spec.ts`+;
`RPC/handlers/session-rpc.handlers.ts` and `session-rpc.bot-guard.spec.ts`+.

**B6 RPC** - `RPC/handlers/bots-rpc.handlers.ts` and spec; `SH/rpc.types.ts`;
`BE/remote-access/src/lib/policy/remote-capability-registry.ts`, `remote-rpc-gate.spec.ts`.

**B7 hosts** - `apps/ptah-electron/src/di/register-bots-composition.ts`, `bots-composition.spec.ts`,
`expected-resolvable.ts`; `BE/cli-engine/src/lib/register-bots-composition.ts`, `bots-composition.spec.ts`,
`bots-conversation-parity.spec.ts`+; `BE/platform-cli/src/bots-host-compatibility.spec.ts`;
`BE/gateway-chat-bridge/src/lib/gateway-chat-bridge.ts` and `gateway-chat-bridge.bot-guard.spec.ts`+.

**Order:** B1, then B2 and B3a in parallel, then B3b and B4 in parallel, then B5, B6, B7 in sequence.
B4 needs B1 and B2. B5 needs B3 and B4. **Merge rule:** the PR does not leave draft unless B3 is in it. No commit
registers the RPC methods (B6) before the gate (B3) and the ownership guard (B5).

### Focused checks for CLI lanes

No `nx`, no `npm run verify`, no git writes. Run from the worktree root. Replace `<...>` with the batch's specs.

```
node scripts/verify.mjs --exec --task bots2b-<batch> -- npx jest --config <config> --runInBand --coverage=false --runTestsByPath <specs>
npx tsc --noEmit --project <project>/tsconfig.lib.json
npx tsc --noEmit --project <project>/tsconfig.spec.json
npx eslint <changed files>
```

| Batch | Jest config | Projects for `tsc` | Also run these existing specs |
|---|---|---|---|
| B1 | `libs/shared/jest.config.ts` | `libs/shared` | `rpc-bots.schemas.spec.ts` |
| B2 | `BE/persistence-sqlite/jest.config.ts` | `BE/persistence-sqlite` | `0084_bots.spec.ts`, `sqlite-bot-repository.spec.ts`, `release-2.1.5-upgrade.spec.ts` |
| B3 | `BE/agent-sdk/jest.config.ts` | `BE/agent-sdk` | `sdk-permission-handler.unattended`, `.child-parity`, `.cron-tools`, `cron-approval-gate`, `sdk-query-options-builder`, `sdk-permission-mode.guard` |
| B4 | `BE/bots/jest.config.ts` | `BE/bots`, `BE/memory-curator` | all of `BOT/*.spec.ts` |
| B5 | `BE/rpc-handlers/jest.config.ts` | `BE/rpc-handlers` | `chat/di.spec.ts`, `chat-session.follow-up-queue`, `child-chat-session-host.adapter`, `chat-rpc.handlers`, `session-rpc.handlers` |
| B6 | `BE/rpc-handlers/jest.config.ts`, `BE/remote-access/jest.config.ts` | `libs/shared`, `BE/rpc-handlers`, `BE/remote-access` | `rpc-allowlist.spec.ts` |
| B7 | `apps/ptah-electron/jest.config.ts`, `BE/cli-engine/jest.config.cjs`, `BE/platform-cli/jest.config.ts`, `BE/gateway-chat-bridge/jest.config.ts` | those four (`tsconfig.app.json` for Electron) | `container.smoke`, both `rpc-surface`, `memory-ownership-parity` |

Coordinator inner loop, then push and read CI: `npm run verify -- --related -p <projects>`, and separately
`npm run verify -- -t lint,typecheck -p <projects>`. PR 1 changes no template or style, so it needs no visual check.

## Acceptance tests

| Program 2b text | Test | PR |
|---|---|---|
| Open Talk to bot from the manual record | Service `start` from a phase 1 record; Electron control and captures | 1 / 2 |
| Send, steer and stop a turn | `message` in three modes, `stop`; exact run states and `steersRunId` | 1 |
| Reopen history after rename and restart | File database: run, rename, close, reopen in a new container; same bot id, old revision and name on the old run | 1 |
| Rollover links sessions, keeps queued input | Queue three messages during rollover; they run once each, in order, on the successor | 1 |
| Failed rollover retains the old link | Fail at summary, start, bind timeout, commit, and crash; old link active, reason shown, queue intact | 1 |
| Top-level bot with no child-policy entry honors deny at yolo | Both seams; main agent and subagent; with an SDK allow rule; after a live raise to yolo; after resume with global yolo | 1 |
| Exact revision and resolved policy recorded | Edit between two messages: run 1 keeps N, run 2 has N+1; SQL update of the reference aborts | 1 |
| Delegated phase returns a result, no role files, no wider memory or permissions | PR 1: every delegation tool is denied. PR 3: child result linked, no new agent file, parent ceiling holds | 1 / 3 |
| CLI uses the same application service | `bots-conversation-parity.spec.ts`: one scenario in both compositions, same rows | 1 |
| Automatic triggers unavailable | Schema rejects another `trigger`; record schema still rejects triggers; cron writes denied | 1 |
| Memory boundary (2a carried forward) | Two bots, two roots: recall and capture isolated; ownership error refuses the start; no ordinary recall call | 1 |
| Retention (decision 6) | Four keep/purge combinations with runs; a run claimed after `inspect` blocks delete | 1 |

## Risks

| Risk | Control |
|---|---|
| **Policy bypass** by another resume path | Lookup by session id in the adapter and builder, plus the durable marker. Test watchdog recovery, tab resume and gateway. |
| Bypass by an equivalent tool: denying `Write` does not stop `Bash` | Rules match exact tool names. Record it in PR 2's copy. No shell parsing in PR 1. |
| **Session ownership**: a chat tab or a second host drives the session | Ownership guard; one-active-run index; host identity on the claim. Lease and takeover stay in phase 3a. |
| **Rollover races**: double click, late bind, stop during rollover | Token compare-and-set in every write; candidate state checked on each event; stop cancels the rollover first. |
| `chat-session.service.ts` and the options builder are large and busy files | Additive entry points only; one lane each; merge `main` before B3b and B5. |
| Turn-settled event missed, so a run stays `running` | Listen to turn state and session end; reconcile at start; `status` compares with the live session. |
| Migration number collision | Recheck before the push. |

## Assumptions to resolve in implementation

- **A1** The interactive metadata write can carry `botId` as it carries `questionCards`. Check: B3b spec at the three
  write sites in `session-metadata-store.ts` (about lines 2064, 2284, 3787).
- **A2** A terminal state is observable for every turn, including abort. `SessionTurnStateRegistry` only signals that
  the generating set changed (`onGeneratingChange`, V); the listener must then read `get(id)`. Check: B5 spec for
  completed, failed, aborted; add the session-end registry for ended sessions.
- **A3** Ending an idle query and resuming with a new `systemPrompt` keeps the SDK id. Check: B5 spec, then one live run.
- **A4** The final text of the summary turn is available in full; the turn state copy is truncated
  (`SH/execution/stream-background.ts:314`). Check: `SessionHistoryReaderService.readSessionHistory`.
- **A5** SDK subagents inherit `PreToolUse` hooks. The Command Center gate relies on it
  (`SDK/helpers/command-center-tools.ts`). Check: one live subagent call with a denied tool before merge.

## Decisions

| Decision | Why | Reversible |
|---|---|---|
| Three PRs, delegation last and denied until then | Smallest safe backend; the ceiling needs its own review | yes |
| A run is one dispatched message | Matches "which revision an active turn uses" and makes the reference exact | no (stored) |
| The bot service owns a durable queue | Only way to keep queued input through rollover and restart | no (stored) |
| Mode `auto` starts at yolo | Matches the shipped label; deny rules still hold | yes |
| The `allow` list works in mode `deny` | Otherwise the list has no effect there | yes |
| Stop also cancels queued messages and returns the text | Same as `chat:abort` today | yes |
| Queued runs do not start by themselves after a restart | Manual trigger only in 2b | yes |
| Bot sessions are read-only in the ordinary chat until PR 2 | Turns outside the service would have no run record | yes |

## Open questions for the user

1. **UI design (resolved by the user: full auto).** No design reference exists. The "Talk to bot" UI is built from existing
   Electron chat patterns. The PR body states that the design is not approved.
2. **Scope confirmation (resolved by the user).** UR3 lets a bot use another main provider or a CLI lane. The chat runtime
   selects its provider per workspace. Recommended: PR 1 refuses those bots with a clear reason, and PR 3 adds lane
   runtimes. A second main provider in the same workspace needs per-session provider selection. Should that be a separate
   task (Recommended) or part of phase 2b?

## Team-leader handoff

- Executors: `backend-developer` for B1-B7; `senior-tester` for the parity and rollover fixtures; `code-logic-reviewer`
  for B3 and the rollover code before the push.
- Complexity: HIGH. The gate, the ownership guard and the rollover transactions are security or data-loss boundaries.
- Verification points: hook order in `sdk-query-options-builder.ts:1934`; no `bots` import of `agent-sdk`; no new
  `vscode-core` import in host-neutral code; the phase table in `context.md` updated in the same PR.
