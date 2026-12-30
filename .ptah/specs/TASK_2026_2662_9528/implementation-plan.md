# Implementation Plan - TASK_2026_2662_9528 (G26: bots as lane targets, sub-agent migration)

Labels: **V** = verified in source at `027fab21f7`. **A** = assumption; the named check resolves it.
Shorthand as in `subagent-system-map.md`, plus `BOT` = `libs/backend/bots/src/lib`,
`SDK` = `libs/backend/agent-sdk/src/lib`, `RPC` = `libs/backend/rpc-handlers/src/lib`,
`DB` = `libs/backend/persistence-sqlite/src/lib`, `SH` = `libs/shared/src/lib/types`.

Revision 3, after three rounds of independent review.

Depends on G25-1 (router, send-seam admission, `bots:open`) from `TASK_2026_2661_764f`.

## Goal

1. A bot is a lane target. `ptah_agent_list` lists it; `ptah_agent_spawn { botId }` runs it. Its
   instructions, model, tool rules and memory apply. Result, deliverables and verdict work like
   every lane.
2. Sub-agents move to bots step by step: import with preview, both run side by side, removal only
   at the end and only with a separate user approval. No user-written agent file is lost.

## Invariants (the review checks these)

- **D1 Stricter wins.** A delegated bot run never has more rights than its caller, and never more
  than its own bot rules. A caller whose limits cannot be expressed cannot delegate.
- **D2 Every delegated turn is a bot run.** It goes through the bot run pump with a pump admission
  (G25 I1, I4).
- **D3 Bounded.** Depth 1: a bot cannot delegate (the host deny list stays as it is). Parallel caps
  per caller, per bot and per host.
- **D4 No mixing.** A delegated task gets its own bot conversation. It never touches the user's
  direct conversation, and two tasks never share one. Every lookup names the conversation.
- **D5 Cost is visible** for every bot lane, in the lane status, the lane card and the bot history.
- **D6 No data loss.** Import only reads. Nothing is moved before the last step. The last step needs
  a verified backup of every copy, acts only on unchanged generated files, and never touches
  user-written or user-edited files.

## Codebase evidence

| Evidence (V) | Location | Implication |
|---|---|---|
| Bot runtime `lane` with `system`/`ptah-cli` targets exists in the schema | `SH/rpc-bots.schemas.ts:29-50` | Running a bot on a CLI runtime is a later step. G26 runs bots on the Claude SDK runtime. |
| Lane runtime refused at run time | `BOT/bot-run-config.ts:284`; `RPC/bots/bot-session-host-resolution.ts:45` | Unchanged in G26. |
| Bot sessions deny `Task`, `Agent`, `SendMessage`, `Workflow`, all lane and child-session tools, memory search, `execute_code`; constant, checked by name | `SDK/permission/bot-host-denied-tools.ts:19-69`; `SDK/permission/bot-run-policy-gate.ts:205`; `SDK/helpers/sdk-query-options-builder.ts:2292-2298` | Depth 1 holds by construction. Nested delegation needs its own design. |
| Policy snapshot: mode `ask/auto/deny`, `initialLevel` `ask/yolo`, strict object; the gate decides by lists and mode; the session level decides the rest | `SH/rpc-bots-conversation.schemas.ts:46-55`; `bot-run-policy-gate.ts:197-260`; `RPC/chat/session/chat-session.service.ts:2835-2872` | A caller cap needs a new snapshot version and a new gate rule. |
| The bot gate runs before the unattended and cron policy | `SDK/sdk-permission-handler.ts:873` | Unattended callers are refused (their limits are not lists). |
| One conversation per bot and workspace; `findConversation(botId, workspaceRoot)` used across the service | `DB/migrations/0105_bot_runs.ts:25`; `DB/bots/sqlite-bot-run-repository.ts:127-148`; callers `BOT/bot-conversation.service.ts:377,396,416,454,797`, `BOT/bot-rollover.ts:95,479,863,927,966,1026`, `BOT/bot-run-pump.ts:1380`, `BOT/bot-reconcile.ts:139`, `RPC/bots/bot-transcript-reader.ts:377` | `findConversation` becomes direct-only; delegations use conversation-id variants. |
| Links and runs reference conversations with `RESTRICT`; foreign keys on; SQL migrations run inside `BEGIN IMMEDIATE` | `0105_bot_runs.ts:44`; `DB/sqlite-connection.service.ts:109` | Rebuild as a JS migration like `DB/migrations/0094_task_end_retired_reason.ts`. |
| Spawn dispatch, dedupe and limit gate | `mcp-core/protocol-dispatcher.ts:1614-2040` | Add a bot branch before the CLI branch. |
| Lane completion envelope and outcome recorder | `cli-agents/lane-completion-envelope.ts:156`; `lane-outcomes/src/lib/lane-outcome-recorder.service.ts:189` | A bot lane emits the same envelope and outcome. |
| Generated or user-written: origin hashes, no entry = user-written | `harness-sync/src/lib/targets/agent-origins-file.ts:5-6`; `cli-agent-runtime/src/lib/roles/agent-role-resolver.service.ts:192-262` | Classification rule for M0. |
| Retirement today works only for a static list of built-in slugs | `harness-sync/src/lib/targets/retired-agent-origin.ts:17,30`; `libs/shared/src/lib/types/retired-roles.ts:39-64`; `agent-role-resolver.service.ts:205` | A per-workspace retirement record is new work (G26-5). |
| Import preview reads preset and proposal containers only, never caller paths, without writes | `BOT/bot-ports.ts:75-85`; `BOT/bot-import-preview.service.ts:35` | Agent files become a new source kind with the same read-only rule. |
| Claude Agent/Task tool definitions come from `.claude/agents` through `settingSources` | `SDK/helpers/sdk-query-options-builder.ts:2384-2417` | Provider-owned; Ptah controls which files exist and the deny list. |

## Lane target design

### Listing

`ptah_agent_list` gets a "Bots" table after the CLI agents: name, `botId`, model, approval mode,
memory ("bot memory"), state (`idle`, `working N`), and "can run for this caller" (`yes` or the
refusal reason). Disabled and archived bots are not listed. The list stays allowed in bot sessions.

### Who may delegate (caller types)

| Caller | Allowed | Caller cap |
|---|---|---|
| Ordinary Claude SDK chat session (tab), including a child session | yes | live level (`plan`, `ask`, `auto-edit`, `yolo`), the session's `disallowedTools`, its role tool profile and phase `disallowedTools`; `attended` = a renderer is attached |
| Session with an unattended or cron policy | no (`BOT_DELEGATION_CALLER_UNSUPPORTED`) | its approval rules are not lists |
| CLI lane (any provider CLI) or Ptah CLI lane calling the MCP tool | no | its sandbox and level are outside Ptah. Detected by `binding.kind === 'agent'` (`mcp-core/spawn-bypass-audit.ts:8-14`, `mcp-core/protocol-dispatcher.ts:1633-1636`). Any caller id with no live Ptah chat session is refused. |
| Bot session | no (D3; host deny already blocks the tool) | - |
| MCP client without a Ptah session | no | no caller identity |

### Spawn

`ptah_agent_spawn { botId, task, deliverables?, workingDirectory?, idempotencyKey? }`. `cli`,
`ptahCliId`, `model`, `modelTier` and `role` are refused together with `botId`. `permission` is
accepted but only lowers the level.

1. The dispatcher bot branch resolves the bot, checks enabled and workspace scope, checks the caller
   type and builds the caller cap.
2. `BotConversationService.delegate(...)` (new) creates a conversation of kind `delegation` with a
   unique `spawn_id`, its link and `tabId`, and the caller cap in `bot_conversations.caller_cap_json`
   (a `CHECK` requires it when `kind = 'delegation'`). It queues the task as the first run with
   `channel: 'lane'`. The claim (`resolveForClaim`) merges the conversation's caller cap into the
   resolved config of **every** run of that conversation (follow-up, steer, rollover summary and
   kickoff), so the immutable `resolved_config_json` written at claim time always carries it.
3. The pump runs it like any bot turn (D2). The lane record stores the conversation id and run id.
4. `ptah_agent_status`, `ptah_agent_read`, `ptah_agent_stop`, `ptah_agent_message` and
   `resume_session_id` call new conversation-id methods: `statusById`, `transcriptById`, `stopById`,
   `messageById`. `messageById` and resume accept only the owning caller session. Before they queue a run, they
   write the stricter union of the stored and the current caller cap back to `caller_cap_json`, so
   the claim merge carries it.
5. When the run settles: lane completion envelope and lane outcome with the result text, deliverable
   check, verdict (existing parser) and usage.

### Effective policy (D1): snapshot v2 and one new gate rule

Snapshot v2 adds `callerCap = { callerSessionId, level: plan|ask|auto-edit|yolo, deny: string[],
attended: boolean }`, a `level` with all four values, and `available: string[] | null` (from an
imported `tools:` list; see M1). v1 snapshots keep their meaning. For G27 (`TASK_2026_2682_d964`)
snapshot v2 also has `runtime` and `enforcement`, and the caller cap has `callerRuntime`; G26 fills
them for the Claude SDK only (see "What goes into G25-1 and G26-1 now" in the G27 plan).

Gate order (both seams, `PreToolUse` and `canUseTool`):

1. Not active: deny.
2. In host deny, bot deny or `callerCap.deny`: deny. `available` is set and the tool is not in it: deny.
3. **Caller cap, before any allow.** Read the caller's live level through a new port
   `CallerCapProvider.current(callerSessionId)`. The stored level is only an upper bound: if the live
   level of a live caller cannot be read, the call is denied; a missing caller session denies every
   call and stops the run. A delegation snapshot without a caller cap denies every call. Classify the tool at that level with the permission
   handler's level classifier (A4). Caller would deny: deny. Caller would ask: the call asks (with
   `attended = false`: deny), and no later rule may turn it into an allow. The gate gets an `ask` outcome for this
   (today it returns allow, deny or no decision).
4. Bot mode `deny`: allow only safe reads, questions and the bot allow list; deny all else.
5. In the bot allow list: allow.
6. Otherwise: the normal path at `min(bot level, caller level)`.

Rules 4 and 5 are the old rules 3 and 4; the only change to the existing order is that rule 3 now
runs before any allow return (V: today rule 3 returns `allow` at `SDK/permission/bot-run-policy-gate.ts:227-245`).
For a direct conversation there is no caller cap, so rules 1, 2, 4, 5, 6 behave as today.

| Field | Rule |
|---|---|
| Level | lowest of caller live level, bot level, spawn `permission`. Order `plan` < `ask` < `auto-edit` < `yolo`. |
| Deny | union of caller deny, bot deny, bot host deny |
| Allow | bot allow list, only where rule 3 does not ask or deny |
| Memory | bot-private memory of this bot and workspace. No access to the caller's memory. The caller gets only the result text, admitted by the phase 2a delegated-result rule. |
| Workspace | `workingDirectory` inside both the caller's working tree and the bot scope root, else refused |

### Parallel limits and cost (D3, D5)

- Bot lanes count in the caller's lane limit and in the caller session's cost total.
- Per bot `bots.delegation.maxParallel` (default 2); per host `bots.delegation.maxParallelTotal`
  (default 4). Over a limit the spawn is refused with the reason; there is no hidden queue.
- Usage: the host event `turn-settled` gets `usage = { inputTokens, outputTokens, costUsd }` from the
  SDK result message (A5: confirm the field in the bot session host adapter). New nullable columns
  on `bot_runs`: `input_tokens`, `output_tokens`, `cost_usd`. Shown in `ptah_agent_status`, the lane
  card, the Bots tab history and the `$agents` source.
- Error codes in `SH/rpc/rpc-error-codes.types.ts`: `BOT_DELEGATION_CALLER_UNSUPPORTED`,
  `BOT_DELEGATION_LIMIT`.

### Many tasks, one bot (D4)

- Conversation kinds: `direct` (one per bot and workspace, the chat tab of G25) and `delegation` (one
  per spawn).
- Migration (JS, pattern of `0094_task_end_retired_reason.ts`): foreign keys off outside the
  transaction; create the new `bot_conversations` with `kind TEXT NOT NULL DEFAULT 'direct' CHECK
  (kind IN ('direct','delegation'))`, `spawn_id TEXT NULL UNIQUE`, and a partial unique index on
  `(bot_id, workspace_key) WHERE kind = 'direct'`; copy; drop; rename; `foreign_key_check` before
  commit; keys on again in `finally`. The usage columns use `ADD COLUMN`.
- For G27, the same migration adds `bot_conversations.runtime_key` (in the rebuild),
  `bot_session_links.runtime_key` and `runtime_session_id` (`ADD COLUMN`, partial unique index on
  `runtime_session_id`), and `bot_runs.runtime_handle`, `cost_source`, `result_text` and
  `transcript_ref` (`ADD COLUMN`). All are
  nullable; null keeps today's meaning (Claude SDK on the workspace provider).
- `findConversation(botId, workspaceRoot)` returns only `kind = 'direct'`. Every caller listed in the
  evidence table is checked; delegation paths use conversation-id methods. The pump resolves its
  conversation by `target.conversationId`, not by bot and workspace (today `findConversationOrThrow`,
  `BOT/bot-run-pump.ts:1377-1383`). Reconcile iterates unsettled runs by conversation id.
- Retention: a delegation conversation ends its SDK session when its run settles and the caller
  ends; its rows follow the existing run retention (`BOT/bot-run-retention.ts`).
- Bot memory is shared by all conversations of the bot (it is the bot's identity). Captures carry
  the conversation id, so the history shows where a memory came from.

### Permission prompts in a lane

Depends on Q5. Recommended: an `ask` prompt from a delegated run shows in the caller's chat tab
with the bot name. With `attended = false` it is denied, never auto-approved.

## Migration of sub-agents to bots

| Step | What happens | Reversible | Needs |
|---|---|---|---|
| M0 Inventory | Read-only list of every location: `.claude/agents`, `.codex/agents`, `.github/agents`, `.cursor/agents`, the opencode folder, the user-layer source `~/.ptah/user/agents/<key>/`, and saved designer definitions. Each file is classified: generated and unchanged (all copies match their recorded hashes), generated and edited (any copy differs), user-written (no origin entry). Shown in the Bots tab "Import" view. | yes | G26-2 |
| M1 Import with preview | Per source a bot draft: name, description, instructions (file body), model, tools. Every import creates a bot with approval mode `ask`. A `tools:` list limits which tools exist (`available`); the listed tools keep the normal approval path, and the allow list stays empty unless the user ticks a tool in the preview. The existing preset and proposal mapping changes the same way (today it copies legacy tools into `allow`, `BOT/bot-import-preview.service.ts:114`). `available` is a new field of the bot definition (`BotToolRequirementsSchema`, `SH/rpc-bots.schemas.ts:107-110`), added in the definition revision of G26-1, and goes into the snapshot. `disallowedTools` becomes deny rules. Unknown fields are kept in `origin.legacyFields`; if an unknown field may restrict the agent (for example a permission mode), the import of that source needs an explicit confirmation. The preview shows every mapping and warning. Import writes only new bot records with provenance `{ kind, path, contentHash }`. Re-import of a changed source offers a new revision. User-written files only if Q4 = (a), one by one, as a copy. | yes: delete the imported bot | G26-1 |
| M2 Side by side | Roles and bots both listed; a role with an imported bot shows "bot available: <name>". Prompts and skills (`ptah-core-prompt.ts:76`, `agent-lanes`, `orchestration`, `tribunal`) say: prefer a bot when one exists for the role; roles still work. Routing evidence keys bot lanes separately. | yes | G26-2 |
| M3 Hide in lists | New per-workspace retirement record in the host database: `agent_role_retirements(workspace_key, slug, state: 'hidden' or 'retired', copy_hashes_json, backup_id NULL, created_at)`, read through one port by the role resolver, `harness-sync/src/lib/sources/user-agent-source.ts`, `harness-sync/src/lib/targets/workspace-target.ts` and the user-layer mirror. `hidden` removes the role from `ptah_agent_list` and the `@` list only; the sync and mirror readers act only on `retired`. Readers apply a record only when the file's current hash equals a hash in `copy_hashes_json`; a file written or edited later under the same slug is treated as a normal (visible, synced) file. A setting (off by default) lets the user hide roles that have an accepted bot. Files stay; providers still see them. | yes: delete the record | user choice in Settings |
| M4 Retirement (separate user approval) | Only for generated roles where every copy still matches its recorded hash. 1) Back up every agent file of every location listed in M0 (also user-written ones) to the app data folder with a manifest of path and hash; read back and compare before going on. 2) Set the record to `retired`: harness-sync stops writing that role's copies, and the unchanged files are moved into the backup (so the provider no longer sees them). 3) The wizard proposes bots instead of agent files. Restore: copy each file back; if a file exists at the path with other content, keep it and write the restored copy beside it as `<name>.restored`; then delete the retirement record. | yes: restore from the backup | separate explicit approval of the user |

User-written and user-edited files are never changed, moved, hidden or deleted in any step (D6).

## Provider-owned sub-agents

The Claude Agent/Task tool and the native agents of Codex, Copilot, Cursor and opencode stay. Ptah
cannot remove a provider tool. After M4 the provider no longer sees retired generated roles; it still
sees user-written files. Bot sessions keep denying `Task` and `Agent`. Decision (no user question,
nothing is lost, changeable later with a deny rule): keep the provider tool in the main chat for
quick unnamed helpers.

## PR split (G26)

| PR | Content | Projects | Needs |
|---|---|---|---|
| **G26-1 delegation core** | conversation `kind` and `spawn_id` (JS migration); usage columns; `caller_cap_json`; `delegate()`; claim merges the cap; conversation-id methods; `findConversation` direct-only with every caller checked; snapshot v2 (with the G27 `runtime`, `enforcement` and `callerRuntime` fields); G27 columns; one definition revision with the optional fields `available` and `runtimeAck`; run config `runtime` as a union; gate rule 3 (caller cap) and `CallerCapProvider`; caller-type check; parallel caps; error codes. No tool, no UI. | `persistence-sqlite`, `bots`, `agent-sdk`, `rpc-handlers`, `shared` | G25-1 |
| **G26-2 lane adapter** | `ptah_agent_list` Bots table; `ptah_agent_spawn { botId }`; status, read, stop, message, resume mapping; envelope; lane outcome; `$agents` | `vscode-lm-tools`, `cli-agent-runtime`, `lane-outcomes`, `rpc-handlers`, `shared` | G26-1 |
| **G26-3 lane UI** | lane card and sub-agent tile with bot identity and cost; prompts from a delegated bot in the caller tab; Bots tab history shows lane runs | `chat`, `chat-ui`, `bots-ui` | approved design (mockup state 4); G26-2; Q5 |
| **G26-4 import** | agent-file source kind; M0 inventory of all locations; `tools:` mapping into the `available` field; preset and proposal mapping to mode `ask`; preview UI | `bots`, `rpc-handlers`, `harness-sync` (read only), `bots-ui` | approved design for the import view; Q4 |
| **G26-5 side by side** | "bot available" in the list; prompt and skill text; routing evidence keys; retirement record with state `hidden` and its readers; M3 setting | `persistence-sqlite`, `cli-agent-runtime`, `harness-sync`, `user-layer-composition`, `vscode-lm-tools`, `agent-sdk` (prompt), `plugins/ptah-core`, `lane-routing`, settings UI | G26-2, G26-4 |
| **G26-6 retirement** | backup with manifest and read-back; state `retired`; harness-sync stops copies; move unchanged files; restore; wizard proposes bots | `harness-sync`, `agent-generation`, `bots`, `persistence-sqlite` | separate user approval |

## Tests (by PR)

- G26-1: deny-mode bot with `Bash` in its allow list: caller `plan` gives deny, caller `ask` gives
  ask (both seams); deny-mode bot, unlisted tool, caller `ask` gives deny; the claim of a delegated
  run carries the cap; follow-up, steer and rollover runs keep it; a delegation without a cap denies;
  an unreadable live level denies; `messageById` from another session is refused; `chat:continue` or a user stop on a delegation link is refused by the router and never reaches the direct conversation; `available` set: an unlisted tool is denied; a lane caller id and an unknown
  caller id are refused; one test per policy row for each allowed caller type; refusal for each unsupported caller
  type; a caller at `ask` spawning with `permission: 'yolo'` stays at `ask`; a bot allow rule asks
  when the caller would ask; with `attended = false` an ask becomes deny; caller level lowered during
  the run takes effect on the next call; caller session gone stops the run; a bot deny rule wins over
  the caller; parallel caps; two spawns of one bot use two conversations and never the direct one;
  `findConversation` never returns a delegation; migration spec on a filled database (links and runs
  kept, `foreign_key_check` clean).
- G26-2: list hides disabled and archived bots; spawn refuses `botId` with `cli`; status, read, stop,
  message reach the right conversation; envelope, deliverables, verdict; usage in status.
- G26-4: an imported `tools:` list keeps the listed tools on the normal approval path; import never writes to any source (hashes before and after for all locations); user-written
  files absent from the default import; an edited provider copy or user-layer source makes the role
  "generated and edited"; an import is mode `ask` with `available` set and an empty allow list; the preset and proposal importer no longer fills `allow`; re-import makes a revision.
- G26-5: `hidden` removes the role from both lists and keeps every file; deleting the record restores
  the lists; a user file written later under a hidden slug stays visible and synced; a sync after
  `hidden` leaves every provider copy unchanged.
- G26-6: no file moves before the backup read-back passes; a user-written or edited file is never
  touched; restore with a conflicting file writes `.restored`; restore deletes the record.

## Risks

| Risk | Mitigation |
|---|---|
| A delegated run gets more rights than the caller | Rule 3 (caller cap) with the live caller level; unsupported callers refused; test per row. |
| A spawn path bypasses the pump | The bot branch only calls `delegate()`; G25 I4 refuses any other input. |
| A lookup acts on the wrong conversation | `findConversation` direct-only; conversation-id methods; caller list checked in review. |
| Bot memory carries content of one task into another | Same workspace and owner; captures tagged with conversation id. Accepted as the meaning of "bot identity". |
| Rebuild of `bot_conversations` fails | JS migration with keys off outside the transaction and `foreign_key_check`. |
| Users lose agent files | D6; backup of every location with read-back before any move; user files never touched. |
| An import widens tools | Imports are mode `ask`; `tools:` maps to `available` only; allow only by explicit choice; restricting unknown fields need confirmation. |

## Assumptions to resolve in implementation

- A4: the permission handler has (or can expose) a pure "decision at level L for tool T" function.
- A5: the SDK result message carries tokens and cost that the host adapter can forward at settle.

## Questions for the user

Q4 and Q5 in `TASK_2026_2661_764f/implementation-plan.md` (one list for both tasks).

Answered on 2026-12-29: Q4 (a), one file at a time with a preview, the file never changes; Q5 (a),
the prompt appears in the calling chat and no answer means deny. See the answers table in
`TASK_2026_2661_764f/implementation-plan.md`. The retirement step (G26-6) still needs its own
approval.
