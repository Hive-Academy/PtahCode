# G27 - Free provider choice for bots: implementation plan (revision 2)

Task: `TASK_2026_2682_d964`. Program: `TASK_2026_2261_63e3`. Depends on G26 (`TASK_2026_2662_9528`)
and G25 (`TASK_2026_2661_764f`). Stage: design only.

Path prefixes: `SH` = `libs/shared/src/lib`, `BOT` = `libs/backend/bots/src/lib`,
`RPC` = `libs/backend/rpc-handlers/src/lib`, `SDK` = `libs/backend/agent-sdk/src/lib`,
`CLI` = `libs/backend/cli-agent-runtime/src/lib`, `VL` = `libs/backend/vscode-lm-tools/src/lib`.

## Goal

1. A bot can run on any signed-in main provider, chosen per bot and session, not per workspace.
2. A bot can run on a CLI lane runtime: each installed CLI and each Ptah CLI agent. First when the
   main agent calls the bot (delegation, G26), then also in the bot's own chat tab (G25).
3. For each runtime Ptah knows which bot rules it can enforce. When a runtime cannot enforce a rule
   of the bot, Ptah refuses the run with a clear reason, or runs the bot at a coarser but stricter
   level. Ptah never ignores a rule silently. The editor shows the result when the user picks the
   runtime, and the user confirms a stricter result once.

## Invariants (add to I1-I6 of G25)

- **I7 One enforcement plan.** One pure function, `planBotEnforcement(rules, callerCap, profile)`,
  decides the outcome for a runtime. The editor, `ptah_agent_list`, the spawn result and the run
  claim all call it. The claim calls it again with the current profile and stores the result in the
  run snapshot. A claim never trusts an earlier result.
- **I8 Unknown means refuse.** A runtime without a declared enforcement profile is refused
  (`BOT_RUNTIME_UNSUPPORTED`). A capability that a profile does not declare counts as missing.
- **I9 One runtime per link.** A session link is bound to one runtime key. A change of the bot's
  runtime starts a new link with the bot's handoff summary at the next run. A runtime session is
  never resumed on another runtime. When the old runtime cannot make the summary (signed out,
  removed, not resumable), the tab asks the user to start without a summary or to keep the old
  runtime. The old link stays readable: its transcript and run history are kept.
- **I10 No input outside a run.** A lane process of a bot receives input only from the bot pump for
  an admitted run (the I4 rule of G25, applied to lanes). The check sits at two seams:
  1. The turn input of each lane host: the turn queue of `ClaudeSdkLaneRunner`
     (`CLI/claude/claude-sdk-lane-runner.ts:353-357`) and the send path of each CLI adapter. A turn,
     steer or message for a bot lane needs the run id of an admitted run of that link; covered
     senders: steer, `ptah_agent_message`, the lane card input, auto-resume and any notifier.
  2. Spawn and resume: the bot-session ownership lookup also matches
     `bot_session_links.runtime_session_id`. An ordinary `ptah_agent_spawn` with a
     `resume_session_id` (`VL/code-execution/mcp-core/protocol-dispatcher.ts:1683,1788`), a chat
     resume or a session start on that id is refused (`BOT_SESSION_OWNED`).
  The process ends when its run settles with an empty queue; the next run resumes it by its runtime
  session id. This keeps a lane from waking by itself after a background task (as A3 in G25).
- **I11 Stricter means blocked.** A fallback level counts as stricter only when the profile
  declares that this level blocks every tool kind that the affected rule covers (commands, file
  changes, MCP tools, fetch). A level that only sandboxes, or that still runs commands without a
  prompt, is not a fallback for a deny rule or for mode `ask` or `deny`; the run is refused.

## Codebase evidence

| Fact | Evidence (V = read) | Consequence |
|---|---|---|
| Three main runtime kinds: `claude-sdk`, `codex-app-server`, `provider-session` (ACP profiles, OpenCode, Pi) | V `SH/types/session-runtime.types.ts:10-11`; `SH/types/provider-session-profile.types.ts:8-22` | One profile per runtime kind, plus one per provider-session profile |
| Bot runs accept only `claude-sdk` today | V `RPC/bots/bot-session-host-resolution.ts:41-95`; `BOT/bot-run-config.ts:166-180,270-293`; `RPC/chat/session/chat-session.service.ts:2580,3241-3254`; `SH/types/rpc-bots-conversation.schemas.ts:58` | The refusal points become one call to `planBotEnforcement` |
| The bot definition already has `main {providerId, model, effort}` and `lane {target: system{cli} or ptah-cli{ptahCliId}, model, modelTier, effort}` | V `SH/types/rpc-bots.schemas.ts:20-50` | No change to the runtime field of the definition |
| The provider of a new session comes from the workspace: `resolveActiveAuthForPath(workspacePath)` | V `RPC/chat/session/chat-runtime-profile.service.ts:171-188`; `workspace-provider-profile-resolver.ts:205-218,320-323,416`; `active-provider-resolver.ts:93-98,135-155` | Per-session choice needs a requested provider in the profile request |
| A session stores its own `SessionRuntimeIdentity {providerId, runtime}`; resume and routing use it | V `SH/types/session-runtime.types.ts:25-45`; `workspace-provider-profile-resolver.ts:319-323`; `routing-agent-adapter.ts:437-460` | Stored identity already exists; only new-session choice and the checks are missing |
| Admission and four checks compare with the live workspace provider | V `chat-runtime-admission.ts:42-47`; `routing-agent-adapter.ts:157-161,388-413`; `chat-session.service.ts:1544-1562,1607-1641,3247-3254,3296-3300` | These compare with the requested provider of the session instead |
| A Claude SDK session without its own provider profile uses the shared environment of the active provider | V `chat-session.service.ts:1554-1557` | Bot sessions get their own per-session environment; no fallback |
| Claude SDK: bot gate in `PreToolUse` and `canUseTool`, prompts, `disallowedTools`, MCP, steer, interrupt, resume, cost | V `SDK/permission/bot-run-policy-gate.ts:1-15,203-261`; `SDK/helpers/sdk-query-options-builder.ts:2581-2632` | Full enforcement |
| Codex app-server: decisions by request kind (command, file change, MCP tool) for the calls the runtime submits; the approval policy decides which calls are submitted (`untrusted` for `ask` and `auto-edit`), and calls the sandbox allows can run without a request; sandbox levels; MCP config, steer, interrupt, resume, tokens; cost estimated | V `libs/backend/codex-runtime/src/lib/codex-permission-policy.ts:11-47`; `codex-execution-profile.ts:180-183,199-237`; `codex-mcp-config.ts:159-171`; `codex-protocol-methods.ts:140,218,227,480`; `codex-session-usage-owner.ts:235-238` | Level only until A-G4 proves which calls are submitted |
| Provider-session: permission requests through one approval sink; yolo auto-allows; MCP for ACP and OpenCode, not for Pi; steer per profile; cancel; resume; tokens; cost only when the vendor sends it | V `libs/backend/acp-runtime/.../acp-session-runtime.ts:1037-1114`; `SDK/.../provider-session/provider-session-approval-sink.ts:51-103`; `provider-session-chat-adapter.ts:344,878-886,932`; `flat-stream-projector.ts:363-382` | Mapped by tool kind only after check A-G2; else level only |
| Lanes: `ptah_agent_spawn` takes only a level; no tool lists; `laneToolGate` pauses all tools | V `VL/.../agent-spawn-args.schema.ts:176`; `CLI/cli-agents/cli-adapters/cli-adapter.interface.ts:182-191,219,231` | Per-tool rules on a lane need a runtime that runs a gate |
| Claude lane and Ptah CLI agents run the Claude Agent SDK in process (`ClaudeSdkLaneRunner`): `disallowedTools`, prompts except at yolo, MCP, system prompt, steer, interrupt, resume, live usage | V `CLI/claude/claude-sdk-lane-runner.ts:139-158`; `CLI/claude/claude-sdk-lane-options.ts:164-170,268-323`; `ptah-cli/ptah-cli-registry.ts:392-418,1161` | The bot gate can run in the lane runner: full enforcement |
| Codex lane forces approval policy `never`; sandbox read-only, workspace-write or full | V `CLI/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:324-348`; `codex-execution-profile.ts:234` | Level only, as Codex main, until A-G4 |
| Other CLI lanes: no per-tool rules, no prompts; levels per CLI (copilot and kimi plan to yolo; antigravity plan, accept-edits, full; opencode plan or yolo; cursor and grok yolo only; pi none and no MCP); no interrupt for copilot, opencode, pi | V adapters in `CLI/cli-agents/cli-adapters/*-cli.adapter.ts` (lines in the enforcement table below) | Level-only enforcement or refusal |

## Enforcement profiles

A profile is declared in code per runtime, not probed: `BotRuntimeEnforcementProfile` in `SH`,
with a `profileKey` (for example `main:claude-sdk`, `main:codex-app-server`,
`main:provider-session:<profile>`, `lane:claude-sdk`, `lane:system:<cli>`) and a `version`.
Each control has one of these values:

- `exact`: Ptah decides each call by tool name.
- `mapped`: Ptah decides each call that the runtime submits, by request kind (command, file change,
  MCP tool, fetch). A rule on a tool that the runtime does not submit (for example a read) is not
  enforceable by mapping.
- `level`: only a coarse level (read-only, edits, full).
- `none`.

Capabilities: `ask` (a per-call prompt that Ptah answers), `ptahMcp` (Ptah tools with a bot
binding), `steer`, `stop` (`interrupt` or `end-process`), `resume` (`verified`, `unverified`,
`none`), `usage` (`tokens`, `cost-reported`, `cost-estimated`, `none`), `levels` (the levels the
runtime offers, each with a declared `blocks` list of tool kinds that the level stops without a
prompt, tested per profile), `nativeHelpers` (`deniable` or `fixed`: can Ptah turn off the
provider's own helper agents).

### Table per runtime

Ptah-side tools (spawn, session, memory, code execution) are always filtered by the bot binding of
the Ptah MCP server, on every runtime that has `ptahMcp`. The table is about provider tools.

| Runtime | Per-tool deny | Per-tool allow | Ask with prompt | Private memory | Steer | Stop | Resume | Usage and cost | Levels | Result |
|---|---|---|---|---|---|---|---|---|---|---|
| Main: Claude SDK, any Claude-compatible provider | exact | exact | yes | yes (Ptah MCP) | yes | interrupt | verified | tokens, cost reported | all four | all rules kept |
| Main: Codex app-server | level only until A-G4 | none until A-G4 | not for bot rules until A-G4 | yes | yes | interrupt | verified | tokens, cost estimated | read-only, workspace-write, full (sandboxes; commands still run) | level only: per-tool deny, `available` and mode `ask` or `deny` are refused until A-G4 |
| Main: provider-session ACP and OpenCode | mapped by tool kind after A-G2, else level | mapped after A-G2, else none | yes | yes | per profile | cancel | verified | tokens; cost when sent | per profile | after A-G2 like Codex; before A-G2 level only |
| Main: provider-session Pi | none | none | no | no (no MCP) | no | end-process | unverified | tokens | none | refused |
| Lane: Claude lane and Ptah CLI agents | exact (bot gate in the runner) | exact | yes, never at yolo bypass | yes | yes | interrupt | verified | tokens, cost reported | all four | all rules kept |
| Lane: codex | level only until A-G4 | none | no | yes | yes | interrupt | verified | tokens, cost estimated | read-only, workspace-write, full (sandboxes) | as main Codex |
| Lane: copilot, kimi | none | none | no | yes | no | copilot: end-process; kimi: interrupt | verified | tokens; cost per profile | plan, edits, full | level only |
| Lane: antigravity | level by tool kind per mode | none | no | yes | no | interrupt | verified | tokens; cost per profile | plan, accept-edits, full | level only |
| Lane: opencode | none | none | no | yes | no | end-process | verified | tokens | plan, full | level only |
| Lane: cursor, grok | none | none | no | yes | no | interrupt | verified | tokens at turn end | full only | refused unless the effective level is full and the bot has no deny, `available` or ask rule |
| Lane: pi | none | none | no | no (no MCP) | yes | end-process | unverified | tokens | none | refused |
| Any other CLI id, or a profile that is not declared | - | - | - | - | - | - | - | - | - | refused (I8) |

Evidence for the lane rows: `CLI/cli-agents/cli-adapters/` copilot `:43,80-89,142`, cursor
`:228,308-318,473-477`, grok `:146,198-200`, kimi `:45,125-133`, opencode `:43,333,426-458,495,765,911-916,945`,
pi `:54,269-271,360-382,420,665-666`, antigravity `antigravity-acp-lane.ts:58-88` and
`antigravity-acp-profile.ts:168-250`; usage per profile `provider-session-lane-handle.ts:227-231`.

### How each bot rule is applied (`planBotEnforcement`)

| Bot rule | Kept when | Coarser but stricter fallback | Otherwise |
|---|---|---|---|
| Deny list, host deny, caller deny, `available` | deny is `exact`; or `mapped` and every denied provider tool is submitted | a level whose `blocks` list covers the kind of every denied tool (I11) | refuse, naming the tools |
| Provider helper agents (host deny of `Task`, `Agent` and their equivalents) | `nativeHelpers: deniable`, or helper calls proven to pass the same gate | - | refuse (recommended in Q6). If the user picks Q6 (b), the result gets a `loosened` entry, which needs the confirmation below |
| Mode `ask` (per-call prompt) | `ask` and the caller is attended | a level whose `blocks` list covers commands, file changes, MCP tools and fetch (I11) | refuse |
| Mode `auto` | effective level = min(bot, caller live level, spawn `permission`) is offered | the next lower level that the runtime offers | refuse if none is lower |
| Mode `deny` (safe reads, questions and the allow list only) | allow is `exact` or `mapped` | a level that blocks every kind except reads (I11); the allow list is not applied | refuse |
| Allow list | allow is `exact` or `mapped` | not applied: those tools follow the level (stricter) | - |
| Private memory | `ptahMcp`: bot memory tools bound to this bot and workspace; never the caller's memory | no memory tools in this run | - |
| Live caller cap (G26) | the gate reads the live level at each call (`exact`, `mapped`) | the level is fixed at process start: the lane host subscribes to `CallerCapProvider.subscribe(callerSessionId)`, which emits on a level change, a deny-list change and the end of the caller session; any change that the fixed level does not satisfy stops the run (`interrupted`, with reason). The host reads the cap again right after the process starts | - |
| Steer | `steer` | a steer is refused with a reason; the message can be queued | - |
| Stop | `interrupt` | `end-process`: the process ends; the next run resumes by session id | - |
| Resume | `verified` | a new runtime session with the bot's handoff summary | - |
| Usage and cost | reported | tokens only; cost shown as "unknown" or "estimated", never as zero | - |

Result shape: `{ ok: true, effectiveLevel, kept[], stricter[], loosened[], unavailable[], resultHash }` or
`{ ok: false, code, reasons[] }`. Codes: `BOT_RUNTIME_UNSUPPORTED` (I8),
`BOT_RUNTIME_RULE_UNENFORCEABLE` (with the rules), `BOT_RUNTIME_NEEDS_CONFIRMATION`,
`BOT_PROVIDER_UNAVAILABLE` (provider not signed in or not installed).

### Confirmation of a stricter result

A result with any `stricter` or `loosened` entry that comes from the bot's rules and the profile
runs only after the user confirmed it in the editor. The bot definition stores
`runtimeAck = { profileKey, profileVersion, resultHash }`. The hash covers only the bot rules and
the profile, never the caller, so the editor can compute it. The claim recomputes it; when it
differs (new profile version, changed rules) the run is refused with
`BOT_RUNTIME_NEEDS_CONFIRMATION` and the editor shows the new result. A lower level that comes from
the caller cap needs no confirmation; it is reported in the spawn result and the run record. A
result with only `kept` and `unavailable` entries (for example "steer not available") needs no
confirmation; the editor still shows it. A delegated spawn returns the same result to the main
agent, so the caller sees the level the bot runs at.

## Per-session provider choice (goal 1)

1. `ChatRuntimeConfig` and `ExecutionProfileRequest` get an optional `requestedProviderId`. The
   resolver uses it instead of `resolveActiveAuthForPath` when it is set; `providerSessionTargetOf`,
   `servingProviderId` and admission use it the same way.
2. The carry-over, preparation, dispatch and `expectedRuntime` checks compare with the session's
   requested provider (stored in `SessionRuntimeIdentity`), not with the live workspace provider.
3. Each Claude SDK provider of a bot session gets its own per-session environment. A bot session
   never falls back to the shared environment of the active provider.
4. Only bot sessions set `requestedProviderId` in G27. Ordinary tabs keep the workspace provider;
   widening that is a separate decision.
5. The bot's provider must be signed in. A missing sign-in refuses the run with
   `BOT_PROVIDER_UNAVAILABLE`. The workspace provider setting has no effect on a bot session.
6. Main runtimes other than Claude SDK need a bot check inside their approval sink: the Codex chat
   approval sink and the provider-session approval sink call `decideBotToolCall` with the request
   kind mapped to tool names. This check is a second line only. A profile becomes `mapped` only
   after A-G4 (Codex) or A-G2 (provider-session) lists exactly which calls reach the sink; until then
   the runtime is level only.

## Lane runtimes (goal 2)

1. **Delegated bot on a lane (first).** `ptah_agent_spawn { botId }` (G26-2) starts the bot on its
   lane runtime. The lane runner gets the bot instructions (role delivery of the CLI), the Ptah MCP
   binding of the bot (filtered tools, bot memory), the effective level from the enforcement plan,
   and the bot gate where the profile allows it. The run record, caller cap, parallel limits, usage
   and lane outcome work as in G26.
2. **Order:** Claude lane and Ptah CLI agents first (full enforcement), then codex and the other
   level-only CLIs, which need confirmed stricter results and so the editor display.
3. **In the chat tab (second).** The bot tab of G25 shows a lane conversation: the pump sends each
   admitted run to the lane process, and the tab renders the lane stream. Stop, steer and queue use
   the capabilities of the profile and show a reason when one is missing.

## What goes into G25-1 and G26-1 now (no second migration)

| Part | Where | Change |
|---|---|---|
| Admission rule written for any runtime | G25-1 | I4 checks a run id, not an SDK session. The same admission port is used later by lane runtimes (I10). No schema change. |
| Snapshot v2 fields `runtime` and `enforcement` | G26-1 | `runtime = { kind: 'main' or 'lane', profileKey, providerId?, target? }`; `enforcement = { profileVersion, effectiveLevel, kept[], stricter[], unavailable[], resultHash }`. G26-1 fills them for Claude SDK only. Replaces the `z.literal('claude-sdk')` field. |
| Caller cap field `callerRuntime` | G26-1 | Stored with the cap. G26 still accepts only Claude SDK callers; the field lets G27 widen the caller table without a new cap format. |
| `bot_conversations.runtime_key` | G26-1 (in the table rebuild) | Nullable; null = Claude SDK on the workspace provider (old rows). |
| `bot_session_links.runtime_key` and `runtime_session_id` | G26-1 (`ADD COLUMN`, partial unique index on `runtime_session_id`) | The link of a lane runtime keeps the CLI session id here; `sdk_session_id` stays for Claude SDK. I9 compares `runtime_key`. |
| `bot_runs.runtime_handle` and `cost_source` | G26-1 (`ADD COLUMN` with the usage columns) | `runtime_handle` = lane agent id for stop and reconcile; `cost_source IN ('reported','estimated')`, null when unknown. |
| Lane transcript and result | G26-1 | `bot_runs.result_text` (nullable) and `bot_runs.transcript_ref` (nullable: the lane's stored output log with its hash). A superseded link stays readable. |
| Runtime home of a link | G26-1 | `runtime_key` holds the profile key and provider id; a null key is resolved from the stored `SessionRuntimeIdentity` of the session. |
| Run config `runtime` as a union | G26-1 | `BotResolvedConfig.runtime` is a union; only the Claude SDK member can be built until G27. One refusal point calls the enforcement plan later. |
| Definition fields `available` and `runtimeAck` | G26-1 (one definition revision) | Both optional, added in one revision upgrade; G26-4 fills `available` from imports; G27 fills `runtimeAck`. |

## PR split (G27)

| PR | Content | Projects | Needs |
|---|---|---|---|
| **G27-1 enforcement core and Claude-based lanes** | profiles and `planBotEnforcement`; refusal codes; `bots:checkRuntime` RPC; claim recompute; delegated bots on the Claude lane and Ptah CLI agents with the bot gate in `ClaudeSdkLaneRunner`; lane process ends at settle (I10); lane links with `runtime_key`; result in the spawn response and the `ptah_agent_list` Bots table. The editor shows the result in its existing diagnostics list. Only runtimes with all rules kept run. | `shared`, `bots`, `cli-agent-runtime`, `vscode-lm-tools`, `rpc-handlers` | G26-2 |
| **G27-2 editor display** | runtime picker shows the table of kept, stricter and unavailable rules; confirmation stores `runtimeAck` | `bots-ui` | approved design; G27-1 |
| **G27-3 codex and level-only lanes** | codex and the other level-only CLIs with confirmed stricter results and declared `blocks` lists; `CallerCapProvider.subscribe` stops fixed-level runs | `cli-agent-runtime`, `bots`, `codex-runtime` | G27-2 |
| **G27-4 per-session main provider (Claude SDK providers)** | `requestedProviderId`; checks compare with the session provider; per-session environment; sign-in check | `rpc-handlers`, `agent-sdk`, `auth-providers`, `bots` | G27-1 |
| **G27-5 Codex and provider-session main runtimes** | bot check in both approval sinks as a second line; level only until A-G4 and A-G2 prove which calls are submitted | `agent-sdk`, `codex-runtime`, `acp-runtime`, `bots` | G27-4 |
| **G27-6 lane runtime in the bot tab** | pump sends tab runs to the lane; tab renders the lane stream; capability reasons for stop, steer and queue | `bots`, `rpc-handlers`, `chat`, `chat-ui` | approved design; G25-3; G27-3 |

Order with G25 and G26: G26-2, then G27-1, then G26-3 and G27-2 (both need approved designs),
then G27-3 and G27-4, then G27-5, then G27-6. G26-4 to G26-6 are independent of G27.

## Tests (by PR)

- G27-1: one `planBotEnforcement` test per table row and per bot mode; unknown profile refuses; a
  claim with a stale `resultHash` refuses; a stricter result without `runtimeAck` refuses; a Claude
  lane bot with a deny rule is denied in both seams of the runner; a bot lane cannot call spawn,
  session or caller memory tools through Ptah MCP; the lane process ends at settle and a background
  task does not start a turn; a change of runtime starts a new link; an ordinary spawn, chat resume
  or session start on a bot lane's `runtime_session_id` is refused; one admission test per lane
  sender (steer, message, lane card, auto-resume); exact enforcement also at `yolo` and with a
  settings allow rule, where only `PreToolUse` sees the call; a caller-driven lower level needs no
  confirmation.
- G27-2: the editor shows each result kind; a confirmation stores the hash; a rule change shows the
  result again.
- G27-3: a level-only CLI with a bot deny rule refuses unless a declared `blocks` list covers it;
  a bot in mode `ask` refuses on a level that still runs commands; cursor with an `ask` bot refuses;
  a caller drop from `auto-edit` to `ask`, a new caller deny and the end of the caller session stop
  a fixed-level run; an unknown CLI version refuses.
- G27-4: two bot sessions on two providers in one workspace; a workspace provider switch does not
  change a running bot session; a provider without sign-in refuses; no shared environment fallback.
- G27-5: the Codex and provider-session sinks deny a denied call and ask for an ask-mode call.
- G27-6: tab send, queue, stop and steer on a lane bot, with the capability reasons.

## Risks

| Risk | Mitigation |
|---|---|
| A profile claims more than the CLI does | Profiles are code with a version and a test per control; I8; claims recompute |
| A CLI changes its flags in an update | Each profile lists the CLI versions it was tested with; an unknown version refuses (I8) |
| A coarse level is stricter than the user expects | The editor shows it; the user confirms once; the spawn result names the level |
| Cost of lane bots unknown | Shown as unknown or estimated, never as zero |

## Assumptions to check

- **A-G1:** the Ptah MCP server can filter its tool list by a bot binding for a lane token, as for
  a bot session. Check in G27-1 before the lane runner work.
- **A-G2:** for each provider-session profile, which tool kinds always reach the approval sink
  when the mode is not yolo. Until checked, the profile is level only.
- **A-G4:** for Codex, which calls reach the approval sink under each approval policy, including
  user exec rules, pre-approved MCP tools and web search. Until checked, Codex is level only.
- **A-G3:** Pi resume in rpc mode works. Until checked, resume is `unverified` and each run starts
  a new session with the handoff summary.

## Question for the user

**Q6:** A CLI that cannot turn off its own helper agents (most CLIs except Claude-based ones):
(a) refuse the bot on that CLI (recommended; it keeps the host deny rule); (b) allow it as a
`loosened` result that the user confirms per bot; the helpers run in the same process, sandbox and
level and count in the bot's usage.

Decision (2026-12-29, reversible): (a). A bot is refused on a CLI that cannot turn off its own
helper agents. Changing to (b) later needs the confirmation step above.
