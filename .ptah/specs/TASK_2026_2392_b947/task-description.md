# Requirements - TASK_2026_2392_b947
Revision: 4

## Context

Ptah's Settings screen has a "Background model roles" section with rows for Setup, Memory
curator and Enhancement, plus a separate Decision model row. The user has Claude
(Subscription), OpenAI Codex, Ollama Cloud and Kimi Code connected. The Setup picker offers
only Claude and Ollama Cloud. The user's words: "why we still can't use any of our main
providers as setup models, or memory or other background tasks ? it does show only claude !?"
and then "thats very critical and we need to get it done properly and systematically through
all of our providers please" (`context.md`).

Every background model job traced for this task (inventory under Scope, from
`research-report.md` section A) runs as a Claude Agent SDK internal query, by one of four
routes: direct auth resolution (C2, the C5 pin, C6, C7), the Setup route (C1a-C1f), the generic
workspace snapshot (C8-C10), and ambient SDK auth (the blank-provider path of C5). The Ollama
Cloud endpoint branch of the Decision model is the one traced exception: it posts to its own
endpoint and bypasses the SDK (`lane-routing/decision-model/decision-caller.ts:58`, `:84`). On
the direct route, credentials come from
`ProviderAuthResolver.resolve`, which first runs the quota gate (`assertNotCoolingDown`,
`libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts:151`). It then refuses
`openai-codex` with `codexNativeRuntimeRequired()` (`:153-155`) and every provider-session id
with `providerSessionNativeRuntimeRequired` (`:156-158`). The provider-session ids are
`antigravity-cli`, `copilot-cli`, `grok-cli`, `kimi-cli` and `opencode-cli`
(`libs/shared/src/lib/providers/provider-registry.ts:279`). The refusal runs on the id that
would actually be dialled (`requested || active`, `:149`). So an "inherit the main agent" call
also fails when the main agent is Codex or a provider session. Setup has its own copies of the
same refusal: `buildSetupProfile` (`workspace-provider-profile-resolver.ts:620-625`) and
`WorkspaceLlmResolver` (`workspace-llm-resolver.ts:331-341`, `:485`, `:657`). The proxy layers
repeat it too (`curator-proxy-manager.ts:55-58`, `provider-proxy-pool.ts:217-220`). The generic
workspace snapshot, which scheduled jobs, harness AI actions and commit-message generation use,
rethrows the same refusals (`workspace-llm-resolver.ts:90-133` into
`workspace-provider-profile-resolver.ts:558-566`, `:881-891`, `:938-941`). The scheduler catches
them and reports the job as unavailable (`libs/backend/cron-scheduler/src/lib/job-runner.ts:451-500`).

The renderer mirrors the restriction. `CURATOR_UNSUPPORTED_PROVIDER_IDS` (Codex plus the provider
sessions) applies to Setup and Memory curator. `BACKGROUND_UNSUPPORTED_PROVIDER_IDS` (provider
sessions only) applies to Enhancement
(`libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts:79-88`, `:343`,
`:366`, `:384`). The picker shows these providers as disabled "(not supported here)" options
(`libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts:556-578`).
`providerReadiness` blocks saving them (`provider-consumer-rows.ts:505-512`). The two lists
already disagree with the backend. The Enhancement picker offers Codex, but
`SkillEnhancerService.generateCandidate` sends the chosen provider through the same resolver
(`libs/backend/skill-synthesis/src/lib/skill-enhancer.service.ts:1051-1068`). The Codex refusal
becomes `PROVIDER_UNREACHABLE`, so a saved Codex Enhancement provider fails every time. The
Decision model row has no exclusion list at all, yet its backend resolves through the same
resolver (see Requirement 7).

The user chose a phased program (`context.md` "Scope Clarification Answers" and "Program
phases"). Phase 1 (this task's pull request) delivers a shared background execution capability
for OpenAI Codex and the provider sessions Electron already admits as a main-agent chat runtime,
plus Setup, Memory curator, Enhancement and their Settings pickers. Those provider sessions are
`antigravity-cli`, `copilot-cli` and `kimi-cli`: Electron admits the profiles `antigravity`,
`copilot` and `kimi` (`apps/ptah-electron/src/di/provider-session-composition.ts:92-96`). Phase 2
adds the Decision model and the skill-synthesis lanes. Phase 3 adds scheduled model jobs, harness
AI actions and commit-message generation. Phase 4 adds `grok-cli` and `opencode-cli`. Across all
phases, pickers must stay truthful: they offer only what the backend runs.

## Classification

- Type: FEATURE. It adds execution routes for providers that every traced background path
  refuses in the current code (Context). The classification rests on the current code only.
  Whether any of these roles ran on these providers in an earlier release was not established.
- Estimate: XL for the program. It crosses `auth-providers`, `agent-sdk`, `skill-synthesis`,
  `lane-routing`, `cron-scheduler`, `agent-generation`, `rpc-handlers` and the Settings renderer.
  It reaches three provider runtime kinds (`claude-sdk`, `codex-app-server`, `provider-session`;
  `providerRuntimeFor`, `provider-registry.ts:681`) and ten consumers (C1-C10), each with its own
  failure contract (stall, fall back, or report). Each phase ships as its own pull request.
- Priority: not defined here. No priority scale was found in the task contract. The user called
  the work "very critical" (`context.md`), and that is recorded as intent.

## Scope

In scope:

- Providers, by phase (user answer 2, `context.md`):
  - P1 to P3: `openai-codex`, `antigravity-cli`, `copilot-cli` and `kimi-cli` (the "admitted
    native" set below).
  - P4: `grok-cli` and `opencode-cli`. Electron does not admit either as a chat runtime
    (`provider-session-composition.ts:92-96`), and no OpenCode ACP profile was found
    (`research-report.md` section D). Until P4, pickers show them disabled with a truthful reason.
  - Unchanged next to them: the Claude-SDK-compatible providers (Claude subscription or CLI,
    Anthropic API key, the Anthropic-compatible third parties, proxy providers, Ollama and Ollama
    Cloud, OpenRouter).
- Background consumers that refuse these providers today, with the phase that delivers each.
  "User-triggered" means a user action starts the job and waits for it. "Unattended" means the
  job runs without the user waiting. A path that starts with a library name, such as
  `agent-generation/` or `rpc-handlers/`, abbreviates `libs/backend/<library>/src/lib/`, as in
  `research-report.md` section A.

  | # | Consumer | Entry point (file:line) | Kind | Phase |
  | - | -------- | ----------------------- | ---- | ----- |
  | C1a | Setup: multi-phase project analysis | `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts:295`, `:984`, `:997`, `:1015`. Setup-pair resolution `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts:313-341`, `:485`, `:657`; `buildSetupProfile` (`workspace-provider-profile-resolver.ts:615-625`) | User-triggered | P1 |
  | C1b | Setup: get/set Setup model, deep analysis, analysis skill recommendations | `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:438`, `:457`, `:477`, `:496`, `:633` | User-triggered | P1 |
  | C1c | Setup: single-pass agentic analysis | `agent-generation/services/wizard/agentic-analysis.service.ts:150-182` (generic workspace snapshot) | User-triggered | P1 |
  | C1d | Setup: dynamic template section fill | `agent-generation/services/content-generation.service.ts:396-441`; wizard entry `rpc-handlers/handlers/wizard-generation-rpc.handlers.ts:1525` passes the Setup snapshot, other callers fall back to the workspace snapshot | User-triggered | P1 |
  | C1e | Setup: workspace guidance (enhanced prompts) | `agent-generation/services/enhanced-prompts/enhanced-prompts.service.ts:1055-1070`; entry `rpc-handlers/handlers/enhanced-prompts-rpc.handlers.ts:794` (Setup route or workspace snapshot) | User-triggered | P1 |
  | C1f | Setup: skills.sh skill draft and recommendation judge (Setup pair through the harness runner) | `rpc-handlers/skills-sh/services/skill-draft-generation.service.ts:101`, `:137-152`; `setup-rpc.handlers.ts:1081`; `skill-recommendation.service.ts:652`, `:665`; `skills-sh/services/skill-judge.service.ts:645-720` | User-triggered | P1 |
  | C2 | Memory curator (extract and merge/resolve) | `SdkInternalQueryCuratorLlm.resolveCuratorAuth` / `inheritWorkspaceProvider` (`libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.ts:281-356`), `runQuery` (`:528-597`) | Unattended | P1 |
  | C3 | Task close-out curation | `close-curate` step (`libs/backend/task-end-hook/src/lib/steps/close-curate.step.ts:100-141`) through C2 | Unattended | P1 |
  | C4 | Manual "run curation now" | `memory-rpc.handlers.ts:842-873` through C2 | User-triggered | P1 |
  | C5 | Enhancement ("Enhance now"), pinned path and blank-provider path | `SkillEnhancerService.generateCandidate` (`libs/backend/skill-synthesis/src/lib/skill-enhancer.service.ts:983-1161`). A pin goes through the resolver (`:1051-1068`); a blank provider bypasses it and runs on ambient SDK auth (`:1023-1057`) | User-triggered | P1 |
  | C6 | Skill-synthesis lanes `archaeologist`, `synthesis`, `judge`, `replay` | `LaneResolverService.resolve` (`libs/backend/skill-synthesis/src/lib/lanes/lane-resolver.service.ts:193-282`), `skill-judge.service.ts:185`, run by `LaneRunnerService.run` (`lane-runner.service.ts:377`). A refusal stalls the lane with a 30-minute backoff (`lane-resolver.service.ts:269-280`) | Unattended | P2 |
  | C7 | Decision model (structured kind) | `StructuredDecisionAdapter.isReady` / `complete` (`libs/backend/agent-sdk/src/lib/lane-routing/structured-decision.adapter.ts:101-201`), read by `DecisionModelConfig.structuredStatus` (`libs/backend/lane-routing/src/lib/decision-model/decision-model.config.ts:610-642`), `RouteDecideService` (`route-decide.service.ts:733`) and `SkillRankingCallerService` (`skill-ranking-caller.service.ts:221`) | Unattended | P2 |
  | C8 | Scheduled (cron) model jobs: create, update, pinned dispatch, inherited dispatch | Save-time runtime check `libs/backend/cron-scheduler/src/lib/cron-job.service.ts:288-325`; dispatch `job-runner.ts:451-500`; inherited route `workspace-llm-resolver.ts:90-133` into `workspace-provider-profile-resolver.ts:558-566`, `:881-891`, `:938-941`; provider field `libs/frontend/cron-scheduler-ui/src/lib/components/cron-job-form.component.ts:327`, `:652` | Unattended | P3 |
  | C9 | Harness AI actions: suggestion and intent analysis, document generation, skill generation, subagent design | Runner `rpc-handlers/harness/ai/harness-llm-runner.service.ts:153-176`; call sites `harness-suggestion.service.ts:167`, `:504`, `harness-document-generation.service.ts:126`, `harness-skill-generation.service.ts:119`, `harness-subagent-design.service.ts:139` | User-triggered | P3 |
  | C10 | Commit-message generation | `agent-sdk/commit-message/commit-message-generator.service.ts:148-169` (workspace snapshot, falls back to active SDK auth) | User-triggered | P3 |

  Every consumer above also gains `grok-cli` and `opencode-cli` in P4.
- The provider selection and save surfaces for C1-C10: the Settings "Background model roles"
  rows for Setup, Memory curator and Enhancement (P1); the Decision model row
  (`provider-consumer-assignments.component.ts:652-655`, `decision-model-row.component.ts:91`,
  `:106`, `:192`) (P2); any surface that saves a skill-lane provider (P2, see Open questions);
  the cron job form's provider field and its server-side save check (P3).
- The user-facing texts that tell the user a provider "cannot run" a role:
  `setupModelIssue` (`provider-consumer-rows.ts:430-442`), `providerReadiness`
  (`:493-512`), the curator diagnostics label (`libs/frontend/memory-curator-ui/src/lib/components/diagnostics/event-feed.component.ts:35`),
  the task-end label (`libs/shared/src/lib/types/task-end-hook.types.ts:466`) and the wizard copy
  (`libs/frontend/setup-wizard/src/lib/utils/safe-failure-copy.ts:89`). Each text must be true
  for the providers it still applies to.

Out of scope:

- Chat and agent sessions on Codex and provider sessions. They already run on their native
  runtimes. The SDK guards stay where they protect SDK chat and SDK execution, including
  `buildProfile` (`workspace-provider-profile-resolver.ts:888-891`). That guard also serves the
  generic workspace snapshot used by C8-C10, so those consumers need a supported route in P3; the
  guard itself is not removed for SDK execution.
- Draft connection verification. Its separate SDK probe builds its override at
  `draft-verification.service.ts:348` through `provider-auth-resolver.ts:551-554`. Role support
  on native runtimes does not require extending that probe (review, "Scope findings").
- The internal default provider and the key and base-URL guards in
  `llm-rpc-app.handlers.ts:184-190`. `llm:setDefaultProvider` writes `llm.defaultProvider`
  (`llm-rpc-app.handlers.ts:556-568`). Its observed readers are LLM-panel status,
  effective-route reporting and legacy keyless-auth migration, and `effective-route.ts:40`,
  `:91-92` marks the setting as outside driver selection. No consumer in C1-C10 reads it.
- New providers, new roles, or a redesign of the Background model roles section
  (`context.md:23-26`).
- Running background jobs on hosts other than Electron. Electron comes first (CLAUDE.md). A
  shared host that supports a role today keeps that support; a host that lacks a native runtime
  shows the provider as not eligible for the role (Req 6), and does not crash.
- Changing quota cooldown windows, Enhancement timeout bounds, curator turn budgets or lane
  backoff durations. Behaviour is verified at the existing limits.
- Removing the bounded degraded result and retry that lanes use today when tools or schema
  output fail (`lane-runner.service.ts:474-550`). It is kept (Req 8).
- Guaranteeing that a vendor CLI keeps no local copy of a background prompt where the vendor has
  no no-persist mode. User answer 3 accepts best effort; the product documents it (Req 2.4).

## Requirements

Terms used below:

- **SDK class**: the Claude-SDK-compatible providers that work today.
- **Admitted native**: `openai-codex`, `antigravity-cli`, `copilot-cli`, `kimi-cli`.
- **Deferred native**: `grok-cli`, `opencode-cli` (P4).
- **Connected**: the provider appears in the Settings connection list. That list is filtered
  by `settingsProviderConnections`
  (`libs/frontend/chat/src/lib/settings/providers/provider-connection-options.ts:4-16`):
  configured, token not stale, key readable. A configured provider with a stale token or an
  unreadable key is therefore not connected.
- **Capability matrix**: the approved table, per host, role and provider, that Req 1 produces.
  Each cell is **supported**, **undecided gap**, or **approved exception**. Full coverage is the
  default: a cell is supported unless an exception is approved. An approved exception exists
  only when a recorded user decision (listed under `## Decisions`) approves it for that host,
  role and provider.
- **Eligible** (for a role, on a host): the provider is connected; the host has a runtime that
  can run it (for Electron native providers, the provider is in the admitted native set and its
  composition succeeded, `research-report.md` H, `bootstrap.ts:610`, `:630`); the phase that
  delivers that role for that provider has shipped; and the capability matrix records the cell as
  supported (neither an undecided gap nor an approved exception).
- **Auth state** (as the host reports it before dispatch, for a connected provider):
  - **authenticated**: the host has confirmed a usable sign-in;
  - **confirmed signed out**: the host has confirmed there is no usable sign-in;
  - **checked on open**: the host cannot confirm sign-in until a session opens. This covers
    Antigravity, which the existing host probe reports as unauthenticated until a session opens,
    and Kimi, which the probe reports as authenticated once installed with no freshness check
    (`provider-session-auth-status.ts:51-62`).
- **Selectable set** (for a role): the eligible provider and model pairs whose auth state is
  authenticated or checked on open on the current host. For a checked-on-open provider, a
  provider-specific sign-in preflight runs before the job's first model request; a failed
  preflight is reported as a sign-in cause that names the provider, and no model request is sent.
- **Disabled option**: a connected provider that is not in the selectable set (not eligible,
  approved exception, or confirmed signed out). The picker lists it, shows the reason, rejects
  selecting it, and blocks saving it, except where Req 6.11 keeps today's cron save behaviour.
- **Omitted provider**: a provider that is not connected. The picker does not list it.
- **Run-time failure**: a sign-in that expires or fails its preflight, a quota cooldown, a
  network or runtime error that happens when a job runs. A run-time failure does not change
  eligibility or the selectable set for that request. Each job reports it with its own cause.
  When a later connection refresh reports the credentials as stale, the provider is no longer
  connected and the omission rule (Req 6.3) applies.

Tags on every criterion: the phase (P1 to P4) that must deliver it, then **new** (behaviour
that no provider shows today, or that changes) or **baseline** (behaviour the SDK class shows
today, at the cited line, which must now also hold for the admitted native providers). A
baseline criterion with no cited line asserts parity with the SDK-class outcome that the tester
records for that consumer before the phase design; it does not claim a verified behaviour today.
A **new** criterion that changes an SDK-class outcome is a deliberate change (Non-functional
requirements, "No regression"). Every criterion that names "an admitted native provider" is
checked for each of the four providers on every cell the capability matrix records as
supported; on a cell it records as an approved exception, the criterion is replaced by the
disabled-option and refusal check of Req 1.3. P4 extends every criterion of a shipped phase to
the deferred native providers (Req 11).

### 1. Role outcomes and provider capability baseline

Requirement: the program team (researcher, architect, tester) establishes, from runtime
execution evidence, which admitted native provider can deliver each role's mandatory outcomes,
before the design for that role is approved. A capability gap is not an automatic exclusion.

Mandatory outcomes per role, from the code:

| Role | Phase | Mandatory outcome | Tool and output needs today |
| ---- | ----- | ----------------- | --------------------------- |
| Setup multi-phase analysis (C1a) | P1 | Each wizard phase writes its phase output, and later phases read earlier outputs | Hard-requires MCP and reads prior-phase files through the tool path (`multi-phase-analysis.service.ts:260-270`, `:950-955`, `:997-1002`) |
| Setup single-pass agentic analysis (C1c) | P1 | An analysis result produced by inspecting the workspace with tools | Hard-requires MCP: rejects a run without MCP (`agentic-analysis.service.ts:164-170`), passes MCP and asks the model to inspect the workspace using tools (`:182-195`) |
| Setup other sub-paths (C1b, C1d, C1e) | P1 | Analysis result, filled template sections, guidance prompts | Schema output, system instructions, SDK default tool policy, bounded turns (`research-report.md` A) |
| skills.sh draft and judge (C1f) | P1 | A structured skill draft; a judge verdict | Schema output, tools disabled (`skill-draft-generation.service.ts:146`; `skill-judge.service.ts:667`, `:711`) |
| Memory curator (C2-C4) | P1 | A final JSON object parsed into extract drafts, or into a merge/resolve result | JSON in text; MCP tools (memory lookup) optional, up to 6 turns (`sdk-internal-query.curator-llm.ts:573`, `:580-585`) |
| Enhancement (C5) | P1 | A replacement body for the artifact | Plain text, one turn. Effective tool contract today: the execution wires MCP and sets no tool restriction (`skill-enhancer.service.ts:1111-1120`); an omitted tool option means default Claude Code tools and allowed MCP (`internal-query.types.ts:107-114`). The synthetic lane-model descriptor's `toolUse: 'none'` (`:1040`) does not govern the execution |
| Skill lanes (C6) | P2 | Each lane's result | `archaeologist` defaults to required tool use; `synthesis`, `judge`, `replay` default to none (`skill-lane-config.ts:104-147`). Structured output with text/JSON recovery and bounded degradation (`lane-runner.service.ts:474-550`) |
| Decision model (C7) | P2 | A payload that matches the request's JSON schema | Schema output (`structured-decision.adapter.ts:138`), no tools (`:142`); JSON parsed from text accepted (`:220-225`) |
| Scheduled jobs (C8) | P3 | The job's collected output | Connector tools: the SDK runner itself sets `includeConnectors: true` on scheduled model dispatch (`job-runner.ts:483-528`; option `internal-query.types.ts:116`); this is not a per-job opt-in |
| Harness AI actions (C9) | P3 | The suggestion, document, skill spec or subagent design | Per request: schema, system prompt, turn limit, tool policy, timeout (`harness-llm-runner.service.ts:156`) |
| Commit message (C10) | P3 | A commit message | Final text, one turn, no tools (`commit-message-generator.service.ts:201`) |

Runtime evidence recorded so far (`runtime-capability-baseline.md`, all `observed`, single cold
samples, one each; direct CLI probes on Windows 11, no Electron integration run was made):

- Codex 0.172.0 (`codex-cli`, app-server): accepts an ephemeral thread that leaves no session
  file; accepts `outputSchema` and returned a schema-valid JSON sample; ran a read-only one-shot with no
  tool items, but no hard switch that removes tools was found; interrupt settled a turn
  mid-generation; one process served several independent threads.
- Kimi 2.8.1 and Antigravity ACP 1.5.23: return plain text, and JSON when asked by prompt (no
  schema parameter); cancel settled, but the cancel arrived on a late usage update before any text
  streamed, so it was not tested mid-generation; no ACP schema parameter was seen; each run added
  vendor-side state (Kimi: one session entry and one index line; Antigravity: conversation and
  brain counts rose, and the cause of three new conversation entries is unknown, possibly other
  Antigravity use on the machine). Kimi advertises session delete and a `plan` mode described as "no
  tool execution"; neither was tested.
- Copilot: not installed on the test machine; unverified. Native MCP execution and sign-in
  error shapes also remain unverified for every native provider.
- Not yet observed for any native provider: an MCP-backed, tool-using background run (needed by
  C1a, C1c and the curator's optional lookups), and sign-in error shapes (Open questions).

Acceptance criteria:

1. [P1 new] Before the P1 design is approved, the task folder shall hold a capability matrix
   with one cell per host (Electron first), P1 role and admitted native provider. Each cell
   states supported, undecided gap or approved exception, and cites the runtime execution
   evidence for it with its confidence (`observed` or `inferred`). P2, P3 and P4 add their roles
   and providers before their own designs are approved.
2. [P1 new] When a cell records that a provider cannot deliver a mandatory outcome by any
   feasible route, the gap shall be listed as a product decision (complete the runtime support in
   the phase, or approve a documented exception). No role design shall rely on an exception until
   a recorded user decision approves it for that host, role and provider.
3. [P1 new] While a cell is an undecided gap or an approved exception, the pickers for that role
   shall show the provider disabled with a reason that names the missing capability (Req 6.2),
   and dispatch shall refuse it with the same cause. The provider is never silently dropped. Each
   approved exception has a disabled-option and refusal check in place of the positive outcome
   checks for that cell.

### 2. Background run contract on native providers

Requirement: a background job that runs on an admitted native provider behaves, towards the
user and the rest of the app, like the same job on the SDK class: it is attributed, isolated,
invisible in chat history, cancellable and credential-safe.

Acceptance criteria:

1. [P1 new] When a background job completes on any provider, its result or diagnostic record
   shall name the provider id and model actually called. They shall equal the pinned pair, or
   the effective inherited pair the role's row shows, or, for the Memory curator only, the active
   pair used under the auth fallback of Req 4.6. In the fallback case the record shall name the
   active provider and model, and the saved curator pin shall be unchanged after the run.
2. [P1 baseline] When a background job runs on any provider class, no session belonging to that
   job shall appear in Ptah's session history, checked by an assertion correlated with that job.
   Chat sessions that the user opens during the job shall still appear and open. Baseline: SDK
   one-shot queries run with session persistence off (`internal-query.service.ts:126`,
   `sdk-query-runner.service.ts:770`). Absence from Ptah's history is this criterion; retention
   by the vendor's own CLI is governed by criteria 3 and 4.
3. [P1 new] When a background job runs on Codex, the run shall request the vendor's no-persist
   (ephemeral) thread mode (`context.md` answer 3; protocol field per `research-report.md`
   Clarifications, `codex-app-server-protocol.schema.json:25179`). The same holds for any
   admitted native provider whose vendor exposes a no-persist mode.
4. [P1 new] When an admitted native provider has no vendor no-persist mode, the provider shall
   still be offered, and user-visible product documentation for background roles shall state
   that this provider's CLI may keep the prompt locally.
5. [P1 new] When a background job runs on an admitted native provider, the active provider, the
   global auth state and the user's live chat session shall be the same after the job as before
   it. A chat session open on the same provider shall keep working during and after the job.
6. [P1 new] When a job-owned run is cancelled or times out while a request is in flight, the
   system shall stop that request, release the job's own runtime resources and report the job as
   cancelled or timed out. Other jobs and any chat session on the same provider shall keep
   running. A shared runtime process that also serves chat may stay alive.
7. [P1 baseline] When the provider a job would dial is cooling down from a quota error, the
   system shall send no request and shall report the cooldown. Baseline: the quota gate runs on
   the dialled provider before the native refusal (`provider-auth-resolver.ts:149-151`).
8. [P1 new] When a native background run fails with provider error text, the logs written for
   that run shall contain no credential and no provider error text that quotes one.
9. [P1 new] When the host has no runtime for an admitted native provider, the provider shall be
   a disabled option for every role on that host (Req 6.2), and a job that names it shall report
   a runtime-unavailable cause, not a sign-in cause, and shall not crash the host.

### 3. Setup runs on the admitted native providers (P1)

Requirement: the Setup wizard and every Setup sub-path (C1a-C1f) run their model work on an
admitted native provider, whether the provider is pinned for Setup or inherited from the
workspace, and produce the same outputs they produce on the SDK class.

Acceptance criteria:

1. [P1 new] When Setup is pinned to an eligible admitted native provider and model, and the
   wizard runs, the system shall call that provider and model (Req 2.1) and each multi-phase
   step shall write its phase output. A later phase shall read the earlier phase output through
   the tool path the step uses today (`multi-phase-analysis.service.ts:260-270`, `:997-1002`).
   The wizard shall reach its generated-agents result.
2. [P1 new] When Setup is unset (or model-only) and the workspace's active provider is an
   admitted native provider, the system shall run Setup on that provider. The Setup model state
   shall report that provider and its model as effective, not `invalid / provider-unsupported`,
   and the run shall meet criterion 1.
3. [P1 new] When C1b to C1f run with the Setup pair, or with the workspace snapshot, set to an
   admitted native provider, each shall return its own result (deep analysis result, skill
   recommendations, agentic analysis result, filled template sections, guidance prompts,
   skills.sh draft, judge verdict) from that provider, attributed per Req 2.1. For C1c, on each
   supported admitted native provider, a representative MCP-backed workspace inspection shall
   complete: the run record shall show at least one MCP tool call made by the provider, and the
   returned analysis shall contain facts from the inspected fixture workspace. A C1c run without
   MCP shall still be rejected as today (`agentic-analysis.service.ts:164-170`).
4. [P1 baseline] When the Setup provider is an admitted native provider that is not installed,
   or whose runtime is unavailable on the host, the system shall report `not-installed` or a
   runtime-unavailable cause that names the provider, and shall send no request.
5. [P1 baseline] When the Setup provider's auth state is confirmed signed out, or its token is
   stale, the system shall report `not-signed-in` or a re-authenticate cause that names the
   provider, shall not start the wizard step, shall send no request, and shall not report
   `provider-unsupported`. [P1 new] When its auth state is checked on open (Antigravity, Kimi),
   the provider-specific preflight shall run before the first model request of the step; when the
   preflight fails, the step shall fail with a sign-in cause that names the provider and no model
   request shall be sent. When sign-in fails after the preflight passed, the step shall fail with
   a sign-in cause that names the provider.
6. [P1 new] When the Setup provider is cooling down from a quota error, the system shall send no
   request and the wizard shall show the cooldown with its remaining time. The Setup resolver
   supplies cooldown metadata (`workspace-llm-resolver.ts:842-857`); the wizard's pre-dispatch
   behaviour today is not established, so this is new for every provider class.
7. [P1 baseline] When the Setup model is not offered by the chosen admitted native provider, the
   system shall report `model-stale` or `model-missing` for that provider, and shall send no
   request.
8. [P1 new] When the user cancels the wizard while a Setup request is in flight on any provider
   class, the system shall meet Req 2.6 for that request, and the wizard shall show the run as
   cancelled.

### 4. Memory curator runs on the admitted native providers (P1)

Requirement: the Memory curator's extract and merge/resolve passes, and the consumers that
drive them (C3 close-out, C4 manual run), produce their results on an admitted native provider.

Acceptance criteria:

1. [P1 new] When the curator is pinned to an eligible admitted native provider and an extract
   pass runs on a controlled transcript, the system shall call that provider and model (Req 2.1)
   and shall return `status: 'extracted'` with the drafts parsed from the provider's JSON.
2. [P1 new] When the curator is pinned to an eligible admitted native provider and a
   merge/resolve pass runs on a controlled pair of overlapping memories, the system shall call
   that provider and model and shall apply the parsed merge result to the memory store.
3. [P1 new] When no curator provider is pinned and the curated workspace's provider is an
   admitted native provider, extract and merge/resolve shall run on that provider with the
   results of criteria 1 and 2, attributed to it.
4. [P1 new] When a task closes and its curation runs on an admitted native provider, the
   `close-curate` step shall finish with a curated outcome that records the memories it stored,
   and shall not end with `provider-unsupported`.
5. [P1 new] When the user starts "run curation now" with an admitted native curator provider,
   the manual RPC shall return the pass result (extracted or merged counts) and the curator
   diagnostics shall name the provider used.
6. [P1 baseline] When the pinned curator provider fails authentication and the active provider
   is eligible and authenticated, the system shall run the pass on the active provider, shall
   record the active provider as the effective provider, and the row shall show it in the
   "saved override unavailable" note (`provider-consumer-rows.ts:247-259`). Baseline: the auth
   failure catch (`sdk-internal-query.curator-llm.ts:281`, `:291`, `:335`). This now applies
   when the pin or the active provider is an admitted native provider.
7. [P1 new] When the pinned curator provider fails authentication and the active provider is
   also unavailable, the system shall return a stalled outcome with an auth cause that names the
   pinned provider, shall send no request to any other provider, and shall keep the queued input.
8. [P1 baseline] When the provider that would be dialled is cooling down, the system shall
   return `stalled / provider-cooling-down`, shall send no request, shall not fall back to the
   active provider, and shall keep the queued input.
9. [P1 baseline] When the provider returns no final JSON, or is unreachable, the system shall
   return `no-output` or `stalled / provider-unreachable`, and the queued observations shall not
   be marked processed.
10. [P1 baseline] When the curation pass is aborted through its signal while a request is in
    flight, the system shall meet Req 2.6 and shall not record the input as processed.

### 5. Enhancement runs on the admitted native providers (P1)

Requirement: "Enhance now" on skills, agents and commands produces a candidate on an admitted
native provider, both when the provider is pinned and when the Enhancement provider is blank.

Acceptance criteria:

1. [P1 new] When Enhancement is pinned to an eligible admitted native provider and model, and
   the provider returns a controlled replacement body, the system shall produce a proposed
   candidate whose body is that replacement, attributed to that provider and model (Req 2.1).
   The existing artifact shall stay unchanged until the user applies the candidate.
2. [P1 new] When the Enhancement provider is blank and the row names an admitted native provider
   as the effective provider, the system shall run Enhancement on that provider and model, with
   the result of criterion 1. Today the blank path bypasses the resolver and runs on ambient SDK
   auth (`skill-enhancer.service.ts:1023-1057`), which need not be the main agent's provider.
3. [P1 baseline] When the Enhancement provider is blank and the row names an SDK-class provider,
   the system shall keep today's result for that provider.
4. [P1 new] When the Enhancement provider is an admitted native provider that is not installed,
   or whose runtime is unavailable on the host, the system shall leave the artifact unchanged
   and report a runtime-unavailable cause that names the provider.
5. [P1 new] When the Enhancement provider's auth state is confirmed signed out or its token is
   stale, or its checked-on-open preflight fails, the system shall leave the artifact unchanged,
   send no model request and report a sign-in cause that names the provider, not a network
   failure.
6. [P1 new] When the Enhancement provider is cooling down, the system shall send no request and
   shall report the cooldown, as a cause distinct from sign-in and from network failure. Today
   the auth catch collapses quota and auth into `PROVIDER_UNREACHABLE`
   (`skill-enhancer.service.ts:1051-1068`); `PROVIDER_UNREACHABLE` stays for an unreachable
   provider.
7. [P1 baseline] When the configured `skills.enhancement.timeoutMs` passes before the provider
   answers, on any provider class, the system shall stop the request (Req 2.6), report a timeout
   and leave the artifact unchanged. The timeout keeps its existing bounds
   (`skill-enhancer.service.ts:1011-1021`).
8. [P1 baseline] When Enhancement runs on any provider, the effective tool contract at execution
   shall be today's: MCP wired and no tool restriction supplied (`skill-enhancer.service.ts:1111-1120`,
   `internal-query.types.ts:107-114`). The tester verifies the contract on the executed run for
   each supported provider, not on the lane-model descriptor (`:1040`). On a supported admitted
   native provider the run shall not be more restricted than that contract; a provider that
   cannot honour it is a Req 1.2 gap. These requirements authorise no change to Enhancement's
   tool policy.

### 6. Provider pickers and save surfaces agree with dispatch (P1, P2, P3)

Requirement: every surface that selects or saves a provider for a background role offers
exactly that role's selectable set on the current host, and the backend runs every pair it
offers. Picker and dispatch must agree; how that agreement is enforced is the architect's choice.
Each save surface has its own phase gate: Setup, Memory curator and Enhancement rows (P1:
criteria 1-9, 12); Decision model row (P2: criterion 10); each skill-lane save surface (P2:
criterion 13); cron job provider field and its save check (P3: criterion 11). Criteria 1 to 9
and 12 apply to each surface in the phase that ships it.

Acceptance criteria:

1. [P1, P2, P3 new] For each surface of a shipped phase, when every provider in a fixture is connected,
   the surface's selectable options shall equal the role's selectable set, and the backend shall
   accept and dispatch every selectable pair. A test shall compare the two for every provider
   (SDK class, admitted native, deferred native) and every surface of the phase. The
   comparison applies to the options a surface offers; it does not make those options the set of
   valid SDK cron save inputs (Req 6.11).
2. [P1, P2, P3 new] When a connected provider is not in the role's selectable set (its phase
   has not shipped, the host lacks its runtime, the capability matrix records an undecided gap or
   an approved exception, it is a deferred native provider before P4, or its auth state is
   confirmed signed out), the surface shall list it as a disabled option with a reason that names
   that cause, shall reject selecting it, and shall block saving it. The backend shall refuse a
   saved value for it with the same cause. Criterion 11 keeps today's cron save behaviour.
3. [P1, P2, P3 new] When a configured provider is not connected (stale token or unreadable key), the
   surface shall omit it. When it is the saved pin, the row shall show the saved pin as
   unavailable with a re-authenticate cause, shall not show it as ready, and shall let the user
   save another selectable value. The curator row keeps its fallback note (Req 4.6).
4. [P1, P2, P3 new] When an omitted provider is re-authenticated and the Settings connection
   list then reports it as connected, the surface shall list it in the selectable set only when
   it is eligible for the role on the current host and its auth state is authenticated or
   checked on open; otherwise it shall list it as a disabled option with the cause (criterion 2).
   The saved pin shall not be changed.
5. [P1 baseline] When a run-time failure occurs (sign-in expires, quota cooldown, network error),
   the selectable set shall not change for that request, and the job shall report its own cause
   (Reqs 3 to 5). When a later connection refresh reports the provider's credentials as stale,
   the surface shall omit it and show a saved pin to it as criterion 3 describes.
6. [P1, P2, P3 new] When a row has a saved pin, made before this change or restored from saved
   settings, the row shall show it as a normal selection with no blocking message only when the
   provider is eligible for the role on the current host and its auth state is authenticated or
   checked on open. Otherwise the row shall show the saved pin with the cause from criterion 2
   or 3, and shall not show it as ready.
7. [P1 baseline] When a row has the retired id `kimi-code` saved, the row shall keep blocking the
   save and name the replacement (`provider-consumer-rows.ts:493-504`). For a role where
   `kimi-cli` is eligible, the message shall offer `Kimi Code` as the choice; for a role where it
   is not, the message shall say why. The backend shall keep treating `kimi-code` as
   `provider-unknown` (`retired-provider-ids.ts:6-12`).
8. [P1, P2, P3 new] For each row that supports inheritance (Setup, Memory curator, Enhancement; in P2 the
   skill lanes; in P3 cron jobs), when the main agent is an admitted native provider, the row
   summary shall name that provider and model as the effective pair, and dispatch shall use that
   pair (Req 2.1). When the main agent is not eligible for the role, the summary shall say so and
   give the cause.
9. [P1 new] After a supported selection succeeds, the texts listed under Scope (including "Choose
   Claude or another Anthropic-compatible provider", `provider-consumer-rows.ts:436`) shall not
   be shown for that provider. Where a text still applies to a provider, it shall be true for it.
10. [P2 new] The Decision model row (`decision-model-row.component.ts:91`, `:106`, `:192`) shall
    meet criteria 1 to 9 and 12 for its structured-output selections. In P1 the row is unchanged
    (Decisions). Its endpoint selections, including
    Ollama Cloud, keep today's behaviour (`decision-caller.ts:58`, `:84`).
11. [P3 new] The cron job form and its save check (`cron-job-form.component.ts:327`, `:652`;
    `cron-job.service.ts:288-325`): the provider id stays optional and the model stays free
    text. For SDK-class providers, create and update keep today's behaviour, including a job saved
    before its credentials are available; save validates the provider's identity and runtime kind,
    as today. Run readiness (auth state, model, quota) is checked at fire time (Req 9.6), not at
    save. For an admitted native provider, create and update accept a pin to a provider that is
    eligible for cron jobs, and refuse a pin to one that is not (phase not shipped, no runtime,
    undecided gap or approved exception, deferred native before P4) with a reason that names the
    cause. The form's provider field meets criteria 1, 2 and 8 for eligibility; a confirmed
    signed-out provider is not blocked at save.
12. [P1, P2, P3 new] When an eligible provider's auth state is checked on open, the surface
    shall list it as selectable and show that sign-in is checked when the job starts; selecting
    and saving it shall succeed. When its preflight fails at run time, the job shall report a
    sign-in cause that names the provider (Reqs 3.5, 5.5, 9.6).
13. [P2 new] Each surface that saves a skill-lane provider (located by the architect, Open
    questions) shall meet criteria 1 to 9 and 12 for the four lanes. When the lanes have no
    renderer save surface, the backend shall refuse a saved lane provider that is not eligible,
    with the criterion 2 cause, and a test shall show it.

### 7. Decision model runs on the admitted native providers (P2)

Requirement: the Decision model row, which already lists every connected provider
(`provider-consumer-assignments.component.ts:652-655`), works for its structured-output
selections on an admitted native provider. Today `isReady` lets the refusal propagate
(`structured-decision.adapter.ts:106-119`), `DecisionModelConfig.structuredStatus` turns it into
`unreachable` (`decision-model.config.ts:623-633`), and `complete` turns it into `auth`
(`structured-decision.adapter.ts:191-199`).

Acceptance criteria:

1. [P2 new] When the Decision model is an eligible admitted native provider and the provider
   returns a controlled schema-valid decision, the row shall show `ready`, and a route decision
   and a skill ranking shall each complete with that decision, attributed per Req 2.1.
2. [P2 new] When the provider returns prose with no JSON, or syntactically valid JSON that does
   not match the request's schema, the call shall fail with `bad-output` and shall not be used
   as a decision. JSON recovered from text that matches the schema is accepted
   (`structured-decision.adapter.ts:220-225`). The schema-invalid boundary is not verified for
   the SDK class today, so it is new for every provider class.
3. [P2 new] When the provider is not installed or its runtime is unavailable on the host, the
   row shall show a not-installed or runtime-unavailable state, distinct from the states in
   criteria 4 to 6.
4. [P2 new] When the provider is not signed in, the row shall show `no-credential` with its
   set-up link, not `unreachable`.
5. [P2 new] When the provider is cooling down, the row shall show a cooldown state distinct from
   `no-credential` and `unreachable`, and no request shall be sent.
6. [P2 new] When the capability baseline records the provider as unable to return
   schema-compatible output and the gap is undecided or excepted, the row shall show it disabled
   with that cause (Req 1.3).
7. [P2 baseline] When the decision request's signal is aborted while a request is in flight, on
   any provider class, the system shall throw `AbortError` and meet Req 2.6
   (`structured-decision.adapter.ts:124-147`).
8. [P2 new] When the Decision model runs on an admitted native provider, the run shall have no
   access to workspace tools, as on the SDK class (`structured-decision.adapter.ts:142`).

### 8. Skill-synthesis lanes run on the admitted native providers (P2)

Requirement: the `archaeologist`, `synthesis`, `judge` and `replay` lanes can be pinned to, or
inherit, an admitted native provider and produce their results, with the lane's existing
degradation, retry, stall and timeout behaviour kept.

Acceptance criteria:

1. [P2 new] When each lane is pinned to an eligible admitted native provider, and when it
   inherits one, and the lane runs on a controlled input, the lane shall record its completed
   result (mined candidates, drafted skill, judge verdict, replay outcome) attributed to that
   provider and model (Req 2.1). Resolver success alone does not pass this criterion.
2. [P2 baseline] When a lane's tools or schema output fail on a provider where the lane runs
   today, the lane shall return the same bounded degraded result or bounded retry as today
   (`lane-runner.service.ts:474-493`, `:506-550`). On an admitted native provider, the same
   rule shall apply.
3. [P2 new] When `archaeologist` keeps its default required tool use
   (`skill-lane-config.ts:104-147`) and the baseline records an undecided or excepted tool-use
   gap for the chosen provider, the provider shall be disabled for that lane with the cause
   (Req 1.3).
4. [P2 baseline] When the lane's provider is not signed in, the lane shall stall with
   `auth-unresolvable` and its existing retry backoff (`lane-resolver.service.ts:269-280`), and
   shall never run on the active provider instead.
5. [P2 baseline] When the lane's provider is cooling down, the lane shall stall with
   `quota-exhausted` and the provider's retry-after (`lane-resolver.service.ts:239-267`), and
   shall send no request.
6. [P2 baseline] When a lane's own budget timeout passes while a request is in flight, the
   system shall stop the request (Req 2.6) and record the run as a timeout. When the lane is
   cancelled from outside before its timeout, the run shall be recorded as cancelled, not as a
   timeout.

### 9. Scheduled model jobs run on the admitted native providers (P3)

Requirement: a scheduled (cron) model job can be created, updated and dispatched with an
admitted native provider, pinned or inherited from the workspace.

Acceptance criteria:

1. [P3 new] When a user creates or updates a cron job pinned to an eligible admitted native
   provider and model, the save shall succeed. Today the save-time check rejects native pins
   (`cron-job.service.ts:288-325`). For an SDK-class provider, create and update keep today's
   behaviour: optional provider id, free-text model, and a job may be saved before its
   credentials are available (Req 6.11).
2. [P3 baseline] When a user creates or updates a cron job pinned to a native provider that is
   not eligible (for example a deferred native provider before P4), the save shall be refused with
   a reason that names the cause (Req 6.11). This refusal is scoped to native eligibility. SDK-class
   saves keep identity and runtime-kind validation only and are not refused for missing
   credentials (Req 6.11).
3. [P3 new] When a pinned cron job fires on an eligible admitted native provider and the
   provider returns a controlled reply, the run record shall hold that output, attributed per
   Req 2.1.
4. [P3 new] When a cron job without a pin fires and the workspace's active provider is an
   admitted native provider, the job shall run on that provider with the result of criterion 3,
   instead of the unavailable outcome reported today (`job-runner.ts:451-500`).
5. [P3 baseline for the SDK class, new for native] When a scheduled model job is dispatched on
   a path that enables connectors today (the SDK runner itself sets `includeConnectors: true` on
   scheduled model dispatch, `job-runner.ts:483-528`), connector tools shall be available to the
   run, and a fixture job that needs a connector shall use one. This holds on the SDK class and
   on each supported admitted native provider, pinned and inherited. A native connector gap is a
   Req 1.2 product decision; until it is decided, Req 1.3 applies.
6. [P3 baseline] When the job's provider is cooling down, not signed in, or unavailable at fire
   time, the run record shall report that cause and no request shall be sent. This run-readiness
   check is separate from save validation (Req 6.11). For a checked-on-open provider, a failed
   preflight is reported as a sign-in cause.
7. [P3 baseline] When a running cron job is cancelled while a request is in flight, the system
   shall meet Req 2.6.

### 10. Harness AI actions and commit-message generation run on the admitted native providers (P3)

Requirement: the user-triggered harness AI actions (suggestion and intent analysis, document
generation, skill generation, subagent design) and commit-message generation produce their
results when the workspace's provider is an admitted native provider.

Acceptance criteria:

1. [P3 new] When the workspace's active provider is an eligible admitted native provider and
   the user starts each harness AI action, the action shall return its result (suggestions with
   intent analysis, generated document, skill specification, subagent design) from that
   provider, attributed per Req 2.1.
2. [P3 new] When the workspace's active provider is an eligible admitted native provider and the
   user asks for a commit message on a controlled diff, the system shall return a message from
   that provider, attributed per Req 2.1, with no workspace tool access
   (`commit-message-generator.service.ts:201`). It shall not run on a different provider's
   ambient SDK auth.
3. [P3 baseline] When the provider is not signed in, cooling down or unreachable, each action
   shall report that cause to the user and shall send no request where the cause is known before
   dispatch. No line is cited for this today: the tester records the SDK-class pre-dispatch
   behaviour per action before the P3 design, and native runs shall match it.
4. [P3 baseline] When the user cancels an action while a request is in flight, the system shall
   meet Req 2.6.
5. [P3 baseline] When the workspace's active provider is an SDK-class provider, every action
   shall return the result it returns today.

### 11. Grok and OpenCode as background providers (P4)

Requirement: `grok-cli` and `opencode-cli` become eligible for every role whose phase has
shipped, on Electron.

Acceptance criteria:

1. [P1 new] Until P4 ships, when `grok-cli` or `opencode-cli` is connected, every surface of a
   shipped phase shall list it as a disabled option with a reason that says background roles do
   not yet support it (Req 6.2), and dispatch shall refuse it with the same cause.
2. [P4 new] When P4 ships, each criterion of Reqs 2 to 10 that names "an admitted native
   provider" shall pass for `grok-cli` and `opencode-cli` on every cell the capability matrix
   records as supported. On each cell it records as an approved exception (backed by a recorded
   user decision, Req 1.2), the provider shall instead pass the disabled-option and refusal check
   of Req 1.3.
3. [P4 new] When the Electron host still has no runtime for one of them, the provider shall stay
   disabled with a runtime-unavailable reason (Req 2.9).

## Non-functional requirements

- Compatibility: Electron is the host that must pass every criterion above. Provider CLI lanes
  and the `platform-cli` and `cli-engine` libraries shall keep their current behaviour, and a
  shared host that supports a role today shall keep that support (CLAUDE.md "Product focus").
- No regression (observable outcomes; tests may be updated to express them):
  - For the SDK class (Claude subscription, Anthropic API key, Anthropic-compatible third
    parties, OpenRouter, proxy providers) and Ollama and Ollama Cloud, each consumer C1-C10 shall
    call the same provider and model, return the same result and report the same failure causes
    as before this change, compared per consumer with the outcome at the cited line or, where
    none is cited, with the outcome the tester records before the phase design. The only
    permitted differences are the deliberate changes tagged **new** that touch the SDK class:
    Req 2.1 (attribution record), Req 3.6 (Setup cooldown), Req 5.6 (quota cause distinct from
    `PROVIDER_UNREACHABLE`) and Req 7.2 (schema-invalid output). Public RPC and result codes that
    express an existing contract keep their values.
  - On the direct route, the quota gate shall keep running on the dialled provider
    (`requested || active`) before any request, for every provider class
    (`provider-auth-resolver.ts:149-151`, `:191-227`). On the Setup and workspace-snapshot routes,
    pre-dispatch cooldown behaviour is checked per consumer (Reqs 3.6, 9.6, 10.3), not inferred
    from that gate.
  - Lanes shall still never fall back to the active provider. The curator shall still fall back
    only on an auth failure, never on a quota stall.
  - A background job shall not mutate global auth state or repoint the user's live chat session
    (`lane-resolver.service.ts:45-52`; Req 2.5).
- Session hygiene: answered for the SDK class. `InternalQueryService.execute` uses `runOneShot`
  (`internal-query.service.ts:126`), which sets session persistence off
  (`sdk-query-runner.service.ts:770`). Native runs shall meet Req 2.2 to 2.4. Native runtime
  state that stays invisible to the user and is released when the job ends is acceptable.
- Security: a requirement for every new native integration, checked by Req 2.8. The cited
  redaction sites (`skill-enhancer.service.ts:1058-1066`, `decision-model.config.ts:624-628`)
  are examples; they do not establish redaction across all current jobs.

## Stakeholders

| Stakeholder | What they need from this change | How they will judge it |
| ----------- | ------------------------------- | ---------------------- |
| User with a Codex, Antigravity, Copilot or Kimi Code subscription only | Setup, memory and enhancement work without a Claude subscription (P1) | The pickers list their provider as selectable, and the wizard, curation and Enhance now produce results attributed to it |
| User with mixed providers | Background work placed on a chosen provider to spare the main quota | A pinned role runs on the pinned provider. A cooldown stalls it and does not spill onto the main provider |
| Orchestration / route-decide users | The Decision model and skill lanes on a native provider (P2) | The row shows `ready`, `ptah_route_decide` returns decisions, lanes record results |
| Users of scheduled jobs, harness AI actions and commit messages | These work when the main agent is native (P3) | The job or action returns its result from that provider |
| Grok and OpenCode users | A truthful picker now, support in P4 | Disabled option with a reason until P4, selectable after |
| Provider CLI lane users | Lanes unaffected | Lane spawn and run behave as before |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| ---- | ---------- | ------ | ---------- |
| An ACP provider exposes no common tool-free, JSON-schema or max-token control on the prompt path (`research-report.md` D, `acp-session-runtime.ts:1329`, `:1400`), so a role's mandatory outcome fails on it | MEDIUM | HIGH | Researcher: record the Req 1 baseline from runtime execution per provider and role. Orchestrator: raise each gap as a product decision before that role's design is approved |
| Setup's multi-phase path needs MCP and file reads through tools (`multi-phase-analysis.service.ts:260-270`); a native runtime cannot give them | MEDIUM | HIGH | Researcher: test the Setup tool path first in the P1 baseline. Architect: do not approve the C1a design until the entry is recorded |
| A native background run reuses or disturbs the user's live chat session. The Electron pool reuses live entries by Ptah session id (`provider-session-pool.ts:184-200`), so isolation must be proven; this does not show that every use of the pool disturbs chat | MEDIUM | HIGH | Architect: decide where background runs sit relative to the pool. Tester: the Req 2.5 concurrency and isolation checks with a chat open on the same provider |
| A vendor CLI keeps background prompts on disk with no no-persist mode | MEDIUM | LOW | Tech writer: the Req 2.4 documentation per provider. Researcher: record retention per vendor in the baseline |
| The renderer's lists and the backend's refusals drift again | HIGH (it has already happened for Enhancement) | MEDIUM | Tester: the Req 6.1 comparison test for every surface of each phase |
| Native-runtime work left running after timeout or cancel | MEDIUM | MEDIUM | Tester: in-flight cancel and timeout fixtures per provider class (Req 2.6) |
| The host probe reports installed Kimi as authenticated with no freshness check (`provider-session-auth-status.ts:51-62`) and Antigravity as unauthenticated until a session opens, so a binary auth rule would misstate Kimi readiness or hide a supported Antigravity | MEDIUM | MEDIUM | Architect: the checked-on-open preflight (Requirements terms). Tester: the Antigravity and Kimi auth-state fixtures (Reqs 3.5, 5.5, 6.12) |

## Phases

| Phase | Content | Entry condition | Observable exit condition |
| ----- | ------- | --------------- | ------------------------- |
| P1 | Shared background execution for the admitted native providers (Req 2); Setup C1a-C1f (Req 3); Memory curator C2-C4 (Req 4); Enhancement C5 (Req 5); the Setup, Memory curator and Enhancement rows (Req 6.1-6.9, 6.12); Grok and OpenCode disabled with a reason on those rows (Req 11.1). The Decision model row is unchanged | This document approved; the Req 1 capability matrix recorded for Electron, the four admitted native providers and the P1 roles; no undecided gap; every approved exception backed by a recorded user decision | In Electron, with each admitted native provider connected in turn, each supported host, role and provider cell is asserted on its own role surface and its own mandatory outcomes. A supported Setup cell: the Setup row lists the provider as selectable; the wizard reaches its result on it (C1a to C1f), including the C1c MCP-backed inspection; each result is attributed to that provider, and no job session appears in Ptah's history (Req 2.2). A supported Memory curator cell: the curator row lists it as selectable; curation extracts and merges; close-out and the manual run report results, attributed to it. A supported Enhancement cell: the Enhancement row lists it as selectable and Enhance now yields a candidate attributed to it. The disabled-option and refusal check applies only to the affected approved exception cell (that role's row shows the provider disabled with the cause and that role's dispatch refuses it). A mixed-status fixture for one provider across roles (supported on at least one role, approved exception on another) proves that neither status leaks into another role's row or dispatch. Grok and OpenCode show disabled with a reason; every P1 criterion passes, and the SDK class keeps its results. P1 is useful alone because none of these roles depends on P2 or P3 |
| P2 | Decision model C7 (Req 7); skill lanes C6 (Req 8); the Decision model row (Req 6.10) and each skill-lane save surface (Req 6.13), each meeting Req 6.1-6.9 and 6.12 | P1 merged; the capability matrix extended to the Decision and lane roles; no undecided gap; every approved exception backed by a recorded user decision | Each supported cell is asserted on its own role surface and outcomes only: a supported Decision model cell shows `ready` on the Decision row and route decisions and skill rankings complete on the provider; a supported skill-lane cell records a result for that lane on the provider (dispatch-only lanes have no picker check); each P2 save surface passes the Req 6.1 comparison test for the roles it covers. For an approved exception cell, only that cell's role surface and dispatch show the provider disabled with the cause and refuse it; no status leaks into another role. Every P2 criterion passes |
| P3 | Scheduled jobs C8 (Req 9); harness AI actions C9 and commit messages C10 (Req 10); the cron form and save check (Req 6.11, with Req 6.1-6.9 and 6.12 as 6.11 qualifies them) | P1 merged; the capability matrix extended to C8-C10; no undecided gap; every approved exception backed by a recorded user decision | Each supported cell is asserted on its own role's save or dispatch surface and outcomes only: a supported scheduled-job cell has a cron job pinned to, and one inheriting, the provider each record output, with connectors available on the scheduled path (Req 9.5), and its cron save check applies; a supported harness-action or commit-message cell returns results from it through dispatch (no picker check); SDK-class cron jobs save as today (Req 6.11). For an approved exception cell, only that cell's role is disabled with the cause and refused (at the cron save check or at dispatch as the role applies); no status leaks into another role. Every P3 criterion passes |
| P4 | `grok-cli` and `opencode-cli` for every shipped role (Req 11.2-11.3) | `grok-cli` and `opencode-cli` are admitted to the host and phase eligibility rule (Terms, Eligible) when their support ships. Every supported cell has an Electron runtime route (Grok is not admitted in Electron; no OpenCode ACP profile was found, `research-report.md` D); a provider with no runtime has every affected role recorded as an approved exception (a recorded user decision, Req 1.2). The capability matrix is extended to both providers for every shipped role; no undecided gap; every approved exception backed by a recorded user decision | For every supported cell: the provider is selectable on that role's surface (or dispatches, for a role with no picker) and passes the criteria of Reqs 2 to 10 for that role only. For every approved exception cell, including the roles of a provider with no runtime: only that role shows the provider disabled with the cause and refuses it at dispatch (Req 11.3). A runtime-unavailable result on a supported cell fails the exit |

Each phase updates its row in the `context.md` "Program phases" table in its own pull request.

## Verification fixtures

New fixtures the tester shall add (they back criteria tagged **new**). Baseline criteria are
checked with the existing fixtures, extended to the admitted native providers.

- Controlled provider replies per role: schema-valid decision; prose with no JSON; valid JSON
  with the wrong shape (Req 7.2); curator extract JSON and merge JSON (Req 4.1-4.2); Enhancement
  replacement body (Req 5.1); lane results (Req 8.1); cron reply (Req 9.3); harness results and a
  commit message (Req 10).
- Cancellation injected while a request is in flight, and a timeout at the configured budget,
  per provider class, with a chat session open on the same provider (Req 2.5-2.6).
- Curator auth fallback with a usable active provider, and with an unavailable active provider
  (Req 4.6-4.7).
- Per-cause fixtures with no dispatch: not installed, runtime unavailable on the host, signed
  out, stale token, cooling down, missing or stale model (Reqs 3, 5, 7).
- Picker fixtures, per save surface of each phase: every provider class connected; a configured
  but stale provider; a later refresh that reports stale credentials; a saved pin made before
  this change and a restored pin, each to an eligible and to an ineligible provider; a saved
  `kimi-code`; a re-authenticated provider that is eligible and one that is not (Req 6).
- Capability-matrix fixtures: a positive outcome fixture for every supported cell on its own
  role surface, and a disabled-option and dispatch-refusal fixture for every approved exception
  cell on its own role only (Req 1.3, Req 11.2, Phases). A mixed-status fixture for one provider
  across roles proves that neither a supported nor an exception status leaks into another role.
- Cron save: an SDK-class job created and updated with an optional provider id or free-text
  model and no current credentials, saved successfully, then the readiness failure reported at
  fire time (Reqs 6.11, 9.1, 9.6).
- Auth-state fixtures: confirmed signed out (no dispatch); Antigravity checked on open with a
  passing and a failing preflight; Kimi reported authenticated with no freshness check, with a
  failing preflight and with a sign-in failure after the preflight passed (Reqs 3.5, 5.5, 6.12,
  9.6).
- A C1c fixture workspace with facts only reachable through MCP inspection (Req 3.3).
- The Enhancement effective tool contract, read from the executed run per provider (Req 5.8).
- Cron: an SDK-class job created and updated with a free-text model and no credentials at save;
  a connector-using job on the scheduled dispatch path, pinned and inherited (Reqs 6.11, 9.1,
  9.5).
- Curator auth fallback attribution: the record names the active pair and the saved pin is
  unchanged (Reqs 2.1, 4.6).
- A job-correlated Ptah session-history assertion per provider class, with a chat session opened
  during the job (Req 2.2).

## Decisions

| Decision | Options | Evidence | Reversible |
| -------- | ------- | -------- | ---------- |
| skills.sh draft and judge (C1f) ship in P1 with Setup | P1 with Setup, or P3 with the harness runner | They run on the Setup pair (`skill-draft-generation.service.ts:101`; `setup-rpc.handlers.ts:1081`); a Setup pin they could not honour would make the P1 Setup picker untruthful (Req 6.1) | Yes |
| Wizard sub-paths C1c-C1e ship in P1 | P1, or list them as a later phase | They are wizard steps (`wizard-generation-rpc.handlers.ts:1525`, `enhanced-prompts-rpc.handlers.ts:794`); user answer 1 puts Setup in P1 | Yes |
| A blank Enhancement provider runs on the row's effective inherited pair | Keep ambient SDK auth, or follow the row | Picker and dispatch agreement (Req 6.8); ambient auth need not be the main agent's provider (`research-report.md` F) | Yes |
| A configured provider with a stale token or unreadable key is omitted, not disabled | Omit, or list disabled | It is not connected by the existing definition (`provider-connection-options.ts:4-16`); a saved pin to it still shows a cause (Req 6.3) | Yes |
| Bounded lane degradation and retry are kept | Keep, or hard refusal | Orchestrator decision; review finding 4; `lane-runner.service.ts:474-550` | Yes |
| A capability gap becomes a product decision, not an exclusion | Automatic exclusion, or a recorded decision | Orchestrator decision; review finding 2 | Yes |
| Support is defined per host, role and provider against an approved capability matrix; full coverage is the default; an exception needs a recorded user decision | Binary per-provider eligibility, or a per-cell matrix | Orchestrator decision; review round 1 recheck finding 1 | Yes |
| Three auth states (authenticated, confirmed signed out, checked on open) with a provider-specific preflight | Binary pre-dispatch auth, or three states | Orchestrator decision; recheck finding 2; `provider-session-auth-status.ts:51-62` | Yes |
| The Decision model row is unchanged in P1 and changes in P2 with its backend | Unchanged until P2, disabled in P1, or Req 7 in P1 | Orchestrator decision recorded for the earlier clarification; recheck finding 2 (decisions.md row 13) | Yes |
| Enhancement keeps its existing effective tool contract; no tool-policy change | Preserve, or restrict to tool-free | Orchestrator decision; recheck finding 3; `skill-enhancer.service.ts:1111-1120`, `internal-query.types.ts:107-114` | Yes |
| Cron save validation is separate from run readiness; SDK cron create and update are unchanged | One save rule for all providers, or separate save and run checks | Orchestrator decision; recheck finding 5; `cron-job.service.ts:288-325`, `job-runner.ts:483-528` | Yes |

## Open questions

- The screenshot shows neither Codex nor Kimi Code in the Setup picker. The current code would list
  them disabled. One cause may be `settingsProviderConnections` dropping a token-stale or
  key-unreadable connection (`provider-connection-options.ts:11-14`). Another may be an older
  build. The tester reproduces this in Electron with both connected. It does not block design.
- Runtime evidence still missing (architecture and test evidence items; they do not block
  design). Single cold runs so far (`runtime-capability-baseline.md`):
  - For every native provider: an MCP-backed, tool-using background run, needed by C1a, C1c and
    the curator's optional lookups. The researcher or tester records it in the capability matrix.
  - For every native provider: sign-in error shapes, needed by Reqs 3.5, 5.5 and 6.12.
  - Kimi and Antigravity: cancel during mid-generation streaming (Req 2.6).
  - Kimi: session delete and the `plan` mode described as "no tool execution" were advertised
    but not run; the architect decides whether either is used for Req 2.3-2.4.
  - Codex: no switch that removes tools entirely was found; whether the user's Codex config adds
    MCP servers to a background run was not inspected.
  - Copilot: not installed on the test machine; all capabilities unverified.
- No renderer surface that saves a skill-lane provider was confirmed; the picker binding cited in
  revision 1 is a documentation example (review finding 3). The architect locates the P2 save
  surface, or records that lanes are configured elsewhere.
- Kimi's model catalogue: the registered adapter exposes no model list, so its session fetcher
  throws `no-live-source` (`research-report.md` G, `kimi-cli.adapter.ts:42`, `:156`). The
  architect confirms how the pickers obtain Kimi models for Req 6.1.

## Clarifications Needed

None open. The earlier question about the Decision model row is settled: the row is unchanged
in P1 and changes in P2 with its backend (Decisions). Any capability exception the matrix
proposes later needs a recorded user decision before a role design relies on it (Req 1.2).

No existing capability is removed by these requirements.

## Handoff

- Next specialist: researcher-expert, for the Req 1 P1 capability baseline from runtime
  execution. The software-architect follows for the P1 design.
- Why: the P1 design depends on runtime facts the source cannot settle: whether Codex and each
  admitted ACP provider deliver Setup's tool path, the curator's JSON and Enhancement's text in a
  headless, cancellable run that leaves nothing in Ptah's history (vendor retention is best
  effort per provider, Req 2.3-2.4). The baseline so far comes from direct CLI probes on Windows
  11, not an Electron integration run; the runtime gaps under Open questions are architecture and
  test evidence items.

## Revision history

Revision 2 answers `task-description-review.md` (revise round 1).

| Finding | Severity | Resolution, and where it changed |
| ------- | -------- | -------------------------------- |
| 1 Incomplete consumer inventory | Serious | Scope consumer table now C1a-C1f, C2-C10, each with file:line, kind and phase; C8 covers cron create, update, pinned and inherited dispatch. Context paragraph 2 adds the workspace-snapshot refusal. Out of scope bullet 1 no longer calls the `buildProfile` guard chat-only. New Reqs 9 and 10 |
| 2 Coverage when a runtime lacks a capability | Serious | New Req 1: mandatory outcomes per role with the Setup MCP path and lane tool defaults; runtime-evidence baseline; gaps become product decisions before design; Req 1.3 disables instead of dropping. Old Req 5 removed; its content moved to Req 1, 7.2, 7.8 and 5.8 |
| 3 Picker parity | Serious | Requirements preamble defines connected, eligible, selectable set, disabled, omitted and run-time failure. Req 6 (was 7) covers every surface by phase, including the Decision row (6.10) and cron form (6.11); skill-lane picker example dropped (Scope, Open questions); saved-pin, re-authentication and run-time failure rules in 6.3-6.6 |
| 4 Bounded lane degradation | Serious | Hard-refusal criterion (old 5.2) removed. Req 8.2 keeps degradation and retry; Out of scope adds "removing degradation"; Decisions table |
| 5 Success without the promised job | Serious | Req 2.1 attribution; Reqs 3.1-3.3, 4.1-4.5, 5.1-5.3, 8.1, 9.3-9.4, 10.1-10.2 name the result per job; Enhancement pin (5.1) separated from blank path (5.2-5.3) |
| 6 Outcome boundaries and fixtures | Moderate | Every criterion tagged phase plus new or baseline; Req 7.2 schema-invalid case; Req 2.6 in-flight cancellation scoped to job-owned work; Req 4.6-4.7 usable and unavailable fallback; Req 3.6 Setup cooldown marked new; Req 5.6 separates quota from auth; new Verification fixtures section |
| 7 Unsupported summary claims | Minor | Context paragraph 2 narrowed to traced paths; Classification type and priority reworded; Non-functional "Session hygiene" records `internal-query.service.ts:126` and `sdk-query-runner.service.ts:770`; "Security" scoped to new integrations; resolved Open questions removed |

Also added: `## Phases`, `## Decisions`, `## Clarifications Needed`, revised Stakeholders and
Risks, and Req 11 (Grok and OpenCode, P4).

### Revision 3

Revision 3 answers `task-description-review.md`, "Round 1 recheck", New findings, and records
the runtime evidence in `runtime-capability-baseline.md`.

| Finding | Severity | Requirements and criteria changed |
| ------- | -------- | --------------------------------- |
| 1 Approved exceptions vs eligibility and exits | Serious | Terms: new capability matrix, eligible, tag rule for supported and exception cells; Req 1.1-1.3; Req 11.2; Phases P1-P4 entry and exit, P4 entry exception gate; Verification fixtures (matrix fixtures); Decisions row 7 |
| 2 Picker acceptance across phases and auth states | Serious | Terms: auth state, selectable set, disabled option, run-time failure; Req 3.5; Req 5.5; Req 6 preamble (per-surface phase gates), 6.1-6.6 and 6.8 tagged P1-P3, 6.2, 6.4, 6.6, 6.10, new 6.12, new 6.13; Req 9.6; Phases P2-P3; Risks (auth-state row); Verification fixtures; Decisions rows 8-9; Clarifications Needed (Decision row recorded) |
| 3 Enhancement tool contract | Serious | Req 1 table (Enhancement row); Req 5.8 (now baseline: preserve the effective contract, verified at execution); Verification fixtures; Decisions row 10 |
| 4 Setup C1c MCP dependency | Serious | Req 1 table (new C1c row); Req 3.3 (MCP-backed inspection); Phases P1 exit; Verification fixtures |
| 5 Cron save rule and connectors | Serious | Terms (disabled option exception); Req 1 table (C8 row); Req 6.11; Req 9.1, 9.5, 9.6; Verification fixtures; Decisions row 11 |
| 6 Curator fallback attribution | Moderate | Req 2.1; Verification fixtures |
| 7 Broad baseline and history claims | Moderate | Context paragraph 2 (routes); Terms (run-time failure refresh rule, baseline-tag rule); Req 2.2 (job-correlated assertion; Ptah history vs vendor retention); Req 6.5; Req 10.3; Non-functional "No regression" (deliberate changes, quota gate by route); Verification fixtures |
| 8 Pool citation | Minor | Risks (chat-pool row) |

Runtime evidence: Req 1 "Runtime evidence recorded so far"; Open questions (missing evidence
items, not design blockers).

### Revision 4

Revision 4 applies the approved corrections from `task-description-review.md`, "Round 2
recheck". Requirement and criterion numbers are unchanged.

| Correction | Severity | Changed |
| ---------- | -------- | ------- |
| 1 P1 exit asserts each cell on its own role surface and outcomes; exception check only on the affected cell; mixed-status fixture | Serious | Phases P1 exit; Verification fixtures (capability-matrix fixtures) |
| 2 Role-specific wording in P2, P3, P4 exits; P4 admits Grok and OpenCode, requires an Electron runtime route for supported cells, ties a no-runtime provider to recorded exceptions, fails the exit on runtime-unavailable for a supported cell | Moderate | Phases P2, P3, P4 entry and exit |
| 3 Cron save rule governs every criterion; Req 9.2 scoped to native eligibility; picker comparison does not define valid SDK save inputs; SDK create/update and fire-time readiness fixture | Moderate | Req 9.2; Req 6.1; Verification fixtures (cron save) |
| 4 Runtime summary and handoff qualified (direct CLI probes, no Electron run, single samples, cancel limitation, no ACP schema parameter, Antigravity attribution caveat, unverified items) | Moderate | Req 1 runtime evidence list; Handoff |
| 5 Citation anchors | Minor | Terms (auth state); Risks (auth-state row); Req 2.3; Risks (pool row); Decisions (auth-state row) |
