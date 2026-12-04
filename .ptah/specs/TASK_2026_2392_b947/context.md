# Task Context - TASK_2026_2392_b947

## User Request

1. "why we still can't use any of our main providers as setup models, or memory or other
   background tasks ? it does show only claude !?" (with screenshots of Settings: connections
   show Claude (Subscription), OpenAI Codex, Ollama Cloud, Kimi Code connected; the Setup
   picker lists only Claude (Subscription) (inherited), Ollama Cloud, Claude (Subscription) and
   "anthropic (unavailable)").
2. After the explanation: "yeah thats very critical and we need to get it done properly and
   systematically through all of our providers please"

## Task Type

FEATURE

## Complexity

Complex

## Strategy

Full depth. Flow: plan -> document-review (Gate 1) -> research -> architecture ->
document-review (Gate 2) -> batch -> implement -> review -> tests -> completion.
No new or redesigned UI surface is planned: the existing Background models pickers stop
excluding providers. If the plan adds a surface, insert design -> Gate 1.7.

Worktree: `C:\projects\PtahCode\.claude-worktrees\background-roles-all-providers`
Branch: `feat/background-roles-all-providers` (from `main` at 8ade1eb8a6)

## CLI Lanes

Preference source: none (memory search returned no execution preference).
Mode: enabled. Approval: lane-review.

`ptah_agent_list` rows (2026-12-03):

| Agent | Type | Family | Status | Limit state |
| --- | --- | --- | --- | --- |
| codex | cli | codex | installed | confirmed room (Weekly 4%) |
| copilot | cli | copilot | not installed | no usage source |
| cursor | cli | cursor | not installed | no usage source |
| antigravity | cli | antigravity | installed | unknown (Gemini weekly 11%; Claude and GPT weekly 100%) |
| opencode | cli | opencode | installed | no usage source |
| pi | cli | pi | not installed | no usage source |
| grok | cli | grok | installed | no usage source |
| kimi | cli | kimi | installed | no usage source |
| claude | cli | claude | disabled (installed) | limits not tracked |
| Anubis Code - CC | ptah-cli (pc-16b828ce-ae65-48f6-9914-930c0b41532d) | anthropic-api | available | limits not tracked |

Gate 0.1 roster (`ptah_route_decide`, routeId ab1da316-7619-4e3b-b7d0-f614d7a02636):

| Phase | Executor | Model / tier / effort | Source |
| --- | --- | --- | --- |
| plan | subagent (project-manager) | opus / opus / high | model, confidence 0.68 |
| plan-review | lane opencode | lane-default / opus / high | ranking (rotation) |
| research | lane grok | lane-default / sonnet / medium | ranking (rotation) |
| architecture | lane opencode | lane-default / opus / high | ranking (rotation) |
| architecture-review | lane opencode | lane-default / opus / high | ranking (rotation) |
| batch | lane opencode | lane-default / opus / high | ranking (rotation) |
| review | lane grok | lane-default / opus / high | ranking (rotation) |
| tests | lane opencode | lane-default / sonnet / medium | ranking (rotation) |
| completion | lane opencode | lane-default / opus / high | ranking (rotation) |

Orchestrator overrides of this roster are recorded in `decisions.md`.

## Conversation Summary

Investigation on `main` at 8ade1eb8a6 (read-only, before this task):

- The background roles run as Claude Agent SDK internal queries. The gate is
  `ProviderAuthResolver.resolve` in
  `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts:153-158`: it throws
  `codexNativeRuntimeRequired()` for `openai-codex` and
  `providerSessionNativeRuntimeRequired(providerId)` for every provider-session id.
- Provider-session ids: `antigravity-cli`, `copilot-cli`, `grok-cli`, `kimi-cli`,
  `opencode-cli` (`PROVIDER_SESSION_PROVIDER_IDS`,
  `libs/shared/src/lib/providers/provider-registry.ts:279`).
- Other refusal sites of the same two errors: `curator-proxy-manager.ts:55`,
  `provider-proxy-pool.ts:217`, `provider-auth-resolver.ts:551` (`buildDraftOverride`),
  `draft-verification.service.ts:679`, `llm-rpc-app.handlers.ts:188`,
  `workspace-provider-profile-resolver.ts:939`.
- Frontend exclusions: `CURATOR_UNSUPPORTED_PROVIDER_IDS` (Codex + provider sessions, used by
  Setup and Memory curator) and `BACKGROUND_UNSUPPORTED_PROVIDER_IDS` (provider sessions, used
  by Enhancement) in
  `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts:79-88`, passed to
  the picker as `excludedProviders`
  (`provider-consumer-assignments.component.ts:279`) and to `providerReadiness`.
- The picker (`libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts:540-582`)
  lists an excluded connected provider as a disabled option "(not supported here)". The
  user's screenshot does not show Codex or Kimi at all; whether that is an older build or a
  defect is not verified.
- The Decision model row is a separate control (`ptah-decision-model-row`) and already works
  with Ollama Cloud in the screenshot.
- Runtime kinds: `providerRuntimeFor` (`provider-registry.ts:681`) returns `codex-app-server`
  for Codex, `provider-session` for the session ids and `claude-sdk` otherwise.

## Scope Clarification Answers (user, 2026-12-03)

1. Delivery: **phased program**. One shared native-runtime executor, shipped as several pull
   requests. Phase 1: Setup, Memory curator, Enhancement. Phase 2: Decision model and
   skill-synthesis lanes. Phase 3: scheduled (cron) jobs, harness AI actions, commit-message
   generation.
2. Providers: **main-agent providers now**. Cover Codex plus the CLI-session providers that
   Electron already admits as a main-agent chat runtime
   (`apps/ptah-electron/src/di/provider-session-composition.ts:92`). Build the executor so Grok
   and OpenCode plug in; they are a later phase (Phase 4).
3. History: **best effort**. A background run never appears in Ptah's history. Use the vendor's
   no-persist mode where one exists (Codex has an `ephemeral` thread flag in its protocol).
   Where a vendor has none, still offer the provider and document that the CLI may keep the
   prompt locally.

## Capability decisions (user, 2026-12-03, after evidence spike 2)

Evidence: `runtime-capability-matrix.md`.

4. Tools-off steps on Kimi and Antigravity: **allow without mitigation**. Those CLIs cannot
   switch file reading off (observed in every mode tried). A step that the SDK path runs with no
   tool access runs on Kimi and Antigravity from the workspace folder like a normal chat on that
   CLI. The user accepts that such a step can read project files. Every permission request is
   still rejected unless the role needs that tool. This is an approved, documented difference,
   not a disabled cell.
5. GitHub Copilot: **enable untested**. Copilot is offered for background roles in Phase 1 on
   the same ACP runner as Kimi and Antigravity, without a verification run (it is not installed
   on the development machine). The user accepts that it may fail at run time.

6. Enhancement tools on native runtimes (user, after the Gate 2 round 1 recheck): **read-only on
   native**. On Codex and the CLI providers a background Enhancement run gets file reading and
   Ptah's own tools but no direct workspace file writes. Ptah saves the output itself. This is
   an approved difference from the Claude path, which keeps its default tool set unchanged.

7. Permission mode for background jobs (user, at Gate 2): **auto mode, no permission gating**.
   User's words: "for background work we should use auto modr and i think we dont need
   permissions mode in background jobs ? so i dont know what is the blockers". Native background
   runs use each runtime's automatic mode and Ptah approves the requests it receives; they are
   not restricted to read-only and no write-refusal guarantee is promised. This supersedes
   capability decision 6 (Enhancement read-only on native) and closes the Antigravity
   write-protection finding, because there is no no-write rule left to enforce. Orchestrator
   reading, to be confirmed in the reply to the user: a step whose role asks for no tools still
   runs without tools where the runtime can do that (Codex); the SDK path is unchanged.

## Program phases

This task is the program. Its own pull request delivers Phase 1.

| Phase | Content | Task ID | Pull request | State |
| --- | --- | --- | --- | --- |
| 1 | Shared background executor for Codex and the Electron-admitted provider sessions; Setup, Memory curator, Enhancement; their Settings pickers | TASK_2026_2392_b947 | opened from `feat/background-roles-all-providers` (number recorded after the first push) | Implementation and independent logic review complete; in review. Electron integration verification (B34) pending before merge |
| 2 | Decision model (structured kind) and the skill-synthesis lanes | not created | none | not started |
| 3 | Scheduled (cron) model jobs, harness AI actions, commit-message generation | not created | none | not started |
| 4 | Grok and OpenCode as background providers | not created | none | not started |

## Gate record

| Gate | Artifact revision | Reviewer | Round | Verdict |
| --- | --- | --- | --- | --- |
| 1 | task-description.md rev 1 | codex lane ea3125bf (GPT-6) | 0 | REVISE, 5 Serious, 1 Moderate, 1 Minor |
| 1 | task-description.md rev 2 | codex lane 2a9972b2 (fresh lane, same review record) | 1 | REVISE, 5 Serious, 2 Moderate, 1 Minor |
| 1 | task-description.md rev 3 | codex lane 72952655 (fresh lane, same review record) | 2 (cap reached) | REVISE, 1 Serious (Phase 1 exit wording), 3 Moderate and 1 Minor notes for the architect. Escalated to the user |
| 1 | task-description.md rev 3 plus the round-2 corrections (rev 4) | user | - | APPROVED by the user on 2026-12-03 ("approved"), on the condition that finding 1 and the four architect notes are applied |
| 2 | implementation-plan.md rev 1 | codex lane e86ea2b1 | 0 | REVISE, 2 Blocking, 5 Serious plus notes. Evidence spike 2 runs before the revision |
| 2 | implementation-plan.md rev 2 | codex lane 3c1fb163 (fresh lane, same review record) | 1 | REVISE, 7 Serious. Round-0 Blocking findings resolved |
| 2 | implementation-plan.md rev 3 | codex lane 37d3faa1 (fresh lane, same review record) | 2 (cap reached) | REVISE, 1 Serious (Antigravity can write workspace files without a permission request under stock settings), plus 5 binding notes for decomposition. Round-1 findings resolved. Escalated to the user |
| 2 | implementation-plan.md rev 3 plus the auto-mode policy (rev 4) | user | - | Accepted by the user on 2026-12-03 with the instruction that background jobs use auto mode and need no permission gating; the open finding is closed by that policy |

User intent: every connected main provider must be usable for Setup, Memory curator,
Enhancement and other background jobs. The user asked for a proper and systematic solution
across all providers, not a per-provider patch.
