# Batch B34 · Electron integration verification

- Date: 2026-12-04.
- HEAD: `7cd33cfa8c` (`git rev-parse --short HEAD`). The supplied build was used without rebuilding. The worktree contained concurrent changes, and build provenance was not independently established.
- OS: Windows NT `10.0.26300.0`.
- Dev profile availability: `claude-cli`, `openai-codex`, `kimi-cli`, `antigravity-cli` and `copilot-cli` reported `present/available` and `connected/checked-on-open`. Copilot runtime work was excluded by Capability decision 5. `grok-cli` and `opencode-cli` reported `present/not-admitted`, `disconnected/signed-out`. The live Kimi model catalog was unavailable although the Kimi draft ran.
- Outcomes: **27 observed, 5 failed, 45 not run.** The lane sandbox launch denial was a harness limitation. The coordinator ran the same harness against the existing dev build and reached the renderer. [Sanitized live journal](spikes/b34/evidence.jsonl)

## Launch and host eligibility

| Cell | Provider | Outcome | Evidence |
| --- | --- | --- | --- |
| Launch the existing Electron dev build and reach a renderer | Electron | observed | Coordinator launched the existing build. The real renderer returned `provider:getBackgroundEligibility` with `success=true`. |
| admission | `claude-cli` | observed | All four cells `supported`. Host `present/available`. Facts `connected/checked-on-open`, `stale=false`. |
| cell status | `openai-codex` | observed | Setup tools, Setup tools-off and Curator `supported`. Enhancement `supported-with-difference`. Host `present/available`. Facts `connected/checked-on-open`, `stale=false`. |
| cell status | `kimi-cli` | observed | Setup tools and Curator `supported`. Setup tools-off and Enhancement `supported-with-difference`. Host `present/available`. Facts `connected/checked-on-open`, `stale=false`. |
| cell status | `antigravity-cli` | observed | Setup tools and Curator `supported`. Setup tools-off and Enhancement `supported-with-difference`. Host `present/available`. Facts `connected/checked-on-open`, `stale=false`. |
| cell status | `copilot-cli` | observed | All four `supported-unverified`. Host `present/available`. Facts `connected/checked-on-open`, `stale=false`. |
| deferred status | `grok-cli` | observed | All four `deferred`. Host `present/not-admitted`. Facts `disconnected/signed-out`, `stale=false`. |
| deferred status | `opencode-cli` | observed | All four `deferred`. Host `present/not-admitted`. Facts `disconnected/signed-out`, `stale=false`. |
| Uninstalled provider reports `not-installed` | Undetermined | not run | No tested provider with an admitted runtime reported `not-installed` in the live response. No installation was changed. |

## Settings pin save guard

| Cell | Provider | Outcome | Evidence |
| --- | --- | --- | --- |
| Setup admitted native pin saves | `openai-codex`, `kimi-cli`, `antigravity-cli` | observed | `wizard:set-setup-model` returned `state=set` and committed the requested provider and model for all three. |
| Memory curator admitted native pin saves | `openai-codex` | observed | `memory:setTriggers` succeeded and `memory:getTriggers` returned `curatorProvider=openai-codex`. |
| Enhancement admitted native pin saves | `openai-codex` | observed | `settings:set` accepted the provider and `settings:get` returned `openai-codex`. |
| Mixed-cell role save refusal sends `cause` and `blockingCell` | Undetermined | not run | No role had both an admitted and a blocked cell on this live host. The deferred-provider refusal below exercised the renderer error fields. |
| Deferred provider refusal sends both details | `grok-cli` | observed | Renderer returned `MODEL_NOT_AVAILABLE`, `cause=deferred-provider` and `blockingCell=setup-tools`. |

## Automatic mode

| Cell | Provider | Outcome | Evidence |
| --- | --- | --- | --- |
| Automatic mode before the prompt | `openai-codex` | not run | No approval configuration or mode acknowledgement was exposed by the renderer receipts. |
| Automatic mode before the prompt | `kimi-cli` | not run | No approval configuration or mode acknowledgement was exposed by the renderer receipts. |
| Automatic mode before the prompt and startup skip-permissions flag | `antigravity-cli` | not run | No ACP mode acknowledgement or process argument evidence was collected. |
| Automatic mode before the prompt | `claude-cli` | not run | No approval configuration or mode acknowledgement was exposed by the renderer receipts. |

## Codex protocol and process lifecycle

| Cell | Provider | Outcome | Evidence |
| --- | --- | --- | --- |
| Authenticated Ptah MCP call using the job-scoped attachment | `openai-codex` | not run | The tool-backed analysis ran and wrote files. The renderer did not expose a tool receipt identifying a scoped authenticated Ptah call. |
| Tools-off emits only message items | `openai-codex` | not run | The tools-off skill draft succeeded. The underlying protocol item stream was not captured. |
| Tools-off model-visible tool inventory (K4) | `openai-codex` | not run | No model-visible tool inventory was captured for the successful draft. |
| Tools-off disables user MCP servers by name (K5) | `openai-codex` | not run | No effective MCP inventory or thread configuration frames were captured. |
| Tools-off server from a source outside Ptah’s parser (K5) | `openai-codex` | not run | No permitted live observation of such a server. No Codex config was inspected or edited. |
| Ephemeral thread and refused resume | `openai-codex` | not run | No `thread/start` payload or resume refusal captured through the renderer. |
| No Codex session file on disk | `openai-codex` | not run | Auth-directory rule. No Codex home inspection. |
| Actual model confirmed | `openai-codex` | not run | The committed target and generation state identify `gpt-6-luna`. No runner model confirmation was captured for Codex. |
| Unknown model gives `model-unavailable` | `openai-codex` | not run | Setup save returned `SETUP_MODEL_INVALID` using the warmed catalog. No unknown model reached the Codex runner. |
| Cancel settles | `openai-codex` | observed | `enhancedPrompts:cancel` returned `cancelled=true, outcome=cancelled`. |
| Cancel exits the observed job PID | `openai-codex` | observed | New `codex.exe` PID `30200` appeared for the guidance job and was absent at the post-cancel census. |

## ACP protocol and process lifecycle

| Cell | Provider | Outcome | Evidence |
| --- | --- | --- | --- |
| Authenticated Ptah MCP call | `kimi-cli` | not run | No authenticated tool receipt exposed on the renderer RPC boundary. |
| Permission request auto-approved | `kimi-cli` | not run | No provider request/selection pair captured. |
| Tools-off attaches no MCP | `kimi-cli` | not run | The tools-off draft succeeded (771 characters). The session attachment inventory was not captured. |
| Actual model confirmed | `kimi-cli` | observed | Successful draft returned `pairUsed.model=kimi-code/kimi-for-coding-highspeed`. |
| Unknown model gives `model-unavailable` | `kimi-cli` | observed | Unknown model pin saved without a cached catalog. Draft returned `ok=false, category=no-model`, the draft handler’s mapping for runner `model-unavailable`. |
| Cancel settles | `kimi-cli` | observed | `outcome=cancelled`. The newly observed `kimi.exe` PID `23496` was absent in the immediate post-cancel census. |
| Authenticated Ptah MCP call | `antigravity-cli` | not run | No authenticated tool receipt exposed on the renderer RPC boundary. |
| Permission request auto-approved | `antigravity-cli` | not run | No provider request/selection pair captured. |
| Tools-off attaches no MCP | `antigravity-cli` | not run | The tools-off draft succeeded (667 characters). The session attachment inventory was not captured. |
| Actual model confirmed | `antigravity-cli` | observed | Successful draft returned `pairUsed.model=gemini-4-neon`, from a pin of `gemini-4-neon-low`. Effective effort was not captured. |
| Unknown model gives `model-unavailable` | `antigravity-cli` | not run | Setup save returned `SETUP_MODEL_INVALID` using the warmed catalog. No unknown model reached the runner. |
| Cancel settles | `antigravity-cli` | observed | `outcome=cancelled`. The newly observed `agy.exe` PID `18336` was absent in the immediate post-cancel census. |
| Copilot runtime cells | `copilot-cli` | not run | Explicit verification exception under Capability decision 5. |

## Role integration

| Cell | Provider | Outcome | Evidence |
| --- | --- | --- | --- |
| Setup C1a deep analysis runs all four phases on one provider | `openai-codex` | failed | `wizard:deep-analyze` returned `lifecycle=failed`, with three completed phases. `elevation-plan` recorded `bad-output` at `turn`. |
| Four phase files contain required sections | `openai-codex` | failed | Fixture phase files matched 6/6, 8/8 and 9/9 required headings for the first three phases. Phase 4 had no output file. |
| Later phases read prior output through Ptah MCP | `openai-codex` | not run | Output files and job checkpoints do not provide a live MCP read receipt. |
| Completed checkpoint contains the analysis job ID | `openai-codex` | failed | Version 4 manifest recorded job IDs on all four phase records. Overall lifecycle was `failed` after the fourth phase. |
| Analysis job absent from Ptah chat history | `openai-codex` | observed | `session:list` for the fixture returned zero sessions during the analysis, including after three phases had completed. |
| Setup C1b analysis recommendations | `openai-codex` | not run | The prerequisite deep-analysis run failed, so no recommendations request was made. |
| Setup C1c agentic analysis uses Ptah MCP | `openai-codex`, `kimi-cli`, `antigravity-cli` | not run | Generation reported workspace discovery and failed. No distinct C1c run or tool receipt was captured. |
| Setup C1d first agent generation with no `.claude` | `openai-codex` | failed | `.claude` was absent beforehand. Preview and submit succeeded. Terminal state was `failed`, `agentsWritten=0`, `source=workspace-discovery` (`stale`); the target agent file was absent. |
| Setup C1e enhanced prompts | `openai-codex` | not run | The model-backed guidance jobs were used for cancellation and shutdown. No completed generation was verified. |
| Setup C1f skill draft, tools-off | `openai-codex`, `kimi-cli`, `antigravity-cli` | observed | Each provider returned a successful `wizard:generate-skill-draft` with its Setup pin. This is role dispatch evidence; tool inventories are separate checks. |
| Setup C1f skill judge, tools-off | `openai-codex`, `kimi-cli`, `antigravity-cli` | not run | No separate judge turn was run on the fixture. |
| Setup project guidance | Electron fixture | observed | `wizard:get-project-guidance` returned four facts and wrote `.ptah/project-guidance.md` in the fixture. This route uses local evidence. |
| Curator extract | `openai-codex` | not run | The native pin saved, but no native extraction pass with pending observations was run. |
| Curator merge | `openai-codex` | not run | No native merge candidate was prepared and processed. |
| Enhancement replacement body saved by Ptah | `openai-codex` | not run | No fixture-owned registered clone with the required usage history was available for preview/apply. |
| Signed-out provider gives `auth` | Undetermined | not run | All admitted test providers were connected/checked-on-open. Grok and OpenCode were already deferred. No provider connection was altered. |
| Tiny timeout gives `timeout` | `openai-codex` | not run | No eligible Enhancement target with a short supported timeout and a fixture clone was prepared. |
| Same-provider chat remains live during a background job | `openai-codex`, `kimi-cli`, `antigravity-cli` | not run | The fixture chat was used for the Claude curator trigger. No concurrent same-provider native job was attempted. |
| Concurrent background job absent from chat history | `openai-codex`, `kimi-cli`, `antigravity-cli` | not run | History was checked during Codex analysis with zero sessions. The simultaneous chat variant was not run. |

## Claude SDK regression and Settings screenshots

| Cell | Provider | Outcome | Evidence |
| --- | --- | --- | --- |
| Curator still runs on Claude | `claude-cli` | not run | Fixture manual pass returned `ran` with 0 extracted, merged and created. The same outcome is possible with no input; runtime model dispatch remains unproven. |
| Enhancement still runs on Claude | `claude-cli` | not run | No fixture clone had the usage prerequisite for the model-backed preview. |
| One Setup step still runs on Claude | `claude-cli` | observed | Saved `claude-cli` with model `haiku`; `wizard:generate-skill-draft` returned `ok=true`. |
| Unpinned Enhancement resolves the haiku tier | `claude-cli` | not run | Baseline and read-back were empty provider and model `inherit`. Settings showed `haiku tier`; eligibility reported inherited `anthropic/runtime-default`. Neither exposes the model used by a real Enhancement job. |
| Settings allows Claude selection and save during eligibility loading | `claude-cli` | not run | Claude saved through the normal RPC, and the picker rendered after eligibility settled. A save within the loading interval was not captured. |
| Dark Background models screenshot | Electron Settings | observed | Rendered four rows in `ptah-glass`. [Dark screenshot](spikes/b34/settings-dark.png) |
| Light Background models screenshot | Electron Settings | observed | Rendered four rows in `ptah-glass-light`, with the theme menu closed. [Light screenshot](spikes/b34/settings-light.png) |
| Fixture manual curator RPC completed | `claude-cli` | observed | With the restored Claude pin, `memory:runNow` returned `ran`, with 0 extracted, merged and created. This verifies the trigger path. |

## Teardown

| Cell | Provider | Outcome | Evidence |
| --- | --- | --- | --- |
| Quit while a native job runs and verify the owned process tree is gone | `openai-codex` | not run | Codex PID `9136` was alive after pin restoration and absent in the immediately-before-close census. A live native child at quit was not established. |
| Shutdown race with another job and same-provider chat live | `openai-codex` | not run | No same-provider chat was driven concurrently with a native background job. |
| Tracked processes absent after closing the dev app | Electron | failed | Electron close settled. The harness still listed 8 tracked `cmd.exe`/`node.exe` PIDs two seconds later. PID reuse limits descendant attribution. |

## Plan assumptions

| Cell | Provider | Outcome | Evidence |
| --- | --- | --- | --- |
| B1 · Dispose during pending open waits for process exit | `openai-codex` | not run | Active-job cancel reaped the job PID. A dispose during a demonstrably pending open was not captured. |
| B2 · Initial permission and automatic mode | `kimi-cli`, `antigravity-cli` | not run | Both runtimes executed jobs. No initial permission envelope, mode exchange, or Antigravity skip flag was captured. |
| B3 · Actual model confirmation | `kimi-cli`, `antigravity-cli` | observed | Both ACP draft results exposed a used model ID. Antigravity returned the base model without its pinned effort suffix. |
| B4 · ACP stopped settles after tree termination | `kimi-cli`, `antigravity-cli` | not run | Cancel settled and the observed CLI PIDs disappeared. Internal stopped-promise ordering versus whole-tree cleanup was not instrumented. |
| B5 · Kimi exposes `mcp__ptah__` against scoped Ptah HTTP | `kimi-cli` | not run | No live scoped tool invocation identity was captured. |

## Failures and contradictions

- **Codex deep analysis, phase files and completed checkpoint.** Expected four validated files and a completed checkpoint with job correlations. Three files passed every heading check. The fourth phase reached `turn`, failed with `bad-output` and had no file. All four phase records carried a job correlation, but the manifest lifecycle was `failed`. The failure is surfaced by the native output validation and checkpoint path in `MultiPhaseAnalysisService.runNativePhase`. The journal does not distinguish an empty reply from a reply missing a required heading.
- **Codex first agent generation.** Expected the first generation in a workspace without `.claude` to create the chosen agent. The request was accepted, but completed with `status=failed` and `agentsWritten=0`. The run selected workspace discovery because the analysis was stale. `WizardGenerationRpcHandlers.executeSubmitInWorkspace` resolves the analysis context and `afterSettled` publishes the terminal state. The recorded result does not isolate the underlying cause.
- **Tracked processes after dev app close.** Expected the owned process census to empty. Eight tracked PIDs remained after the two-second wait. At least one PID changed executable identity during the run, and the census tracked PID numbers without creation times. This failed the census assertion and leaves ownership of the remaining processes unresolved. Native-active shutdown was not established because the last observed Codex process had already exited by the immediate pre-close census.

## Not run

- The renderer receipts exposed dispatch, lifecycle, model identity on ACP drafts, and save refusal fields. They did not expose Codex item frames, model-advertised tools, thread ephemerality or resume, MCP config layering, authenticated tool-call receipts, or ACP permission/mode exchanges. The Codex on-disk check was excluded by the auth-directory rule. No CLI authentication or provider configuration was altered.
- The live host exposed no mixed-cell blocking candidate or demonstrated uninstalled provider among the tested IDs. Codex and Antigravity unknown-model pins stopped at the Setup catalog guard. Kimi reached dispatch with its unknown model. Copilot remains the explicit runtime exception.
- Fixture requirements and quota limited the role checks. No eligible used clone was prepared for Enhancement, and the Claude manual curator result had zero counters. A loading-state save, a cheap timeout, judge, native extract/merge, and concurrent chat variants were not completed. The screenshot design reference was the existing [Electron Settings screenshot fixture](../../../apps/ptah-electron-e2e/src/docs-screenshots/workspace-settings.shot.ts). Both B34 screenshots were inspected.

## Dev profile changes and restoration

- Setup started unset. Curator started with provider `claude-cli` and an empty model. Enhancement started with an empty provider and model `inherit`. All three were restored through the save RPCs and matched the baseline on final read-back.
- The renderer theme was restored to `ptah-glass` after the light capture. No provider connection changed. No source was edited or rebuilt.
- The fixture retains its analysis checkpoint, guidance file and one test chat in the dev workspace history. The probe scripts, screenshots and journals remain in `spikes/b34/`.

## Processes started and their end state

| Check | PIDs and result |
| --- | --- |
| Initial owned census | `cmd.exe` 16292. `electron.exe` 26888, 29764, 7848, 2716, 30608. |
| Runtime exit checks | Codex analysis 20756 and cancelled guidance 30200 were absent on follow-up. Kimi 23496 and Antigravity 18336 were absent immediately after their cancels. |
| Last shutdown candidate | Codex 9136 was present at the end of step 16 and absent from the close-time census. |
| Immediately before close | `cmd.exe` 16292, 19080, 4204, 28412, 27108. `electron.exe` 26888, 29764, 7848, 2716, 30608, 28204, 23624, 28804, 8112, 29364, 11284. `claude.exe` 26984. `conhost.exe` 14332. `node.exe` 6620, 20984, 23496, 19984, 14244, 20968. |
| Two seconds after close settled | `cmd.exe` 19080, 4204, 27108. `node.exe` 6620, 20984, 23496, 14244, 20968. PID 23496 had earlier been reported as `kimi.exe`, so its post-close identity cannot be attributed to that Kimi child. |

The probe issued no explicit process kill or signal. Production Ptah was not targeted.


## Coordinator addendum (from the dev app's own log and a later process check)

The lane could see only what the renderer RPC boundary returns. The coordinator read the dev
profile's application log for the same run (generation, analysis, MCP and runner lines only) and
checked the processes again. These points change or sharpen the cells above.

| Cell | Provider | Outcome | Evidence |
| --- | --- | --- | --- |
| Ptah MCP calls from a native background job | `openai-codex` | observed | 10 Ptah MCP tool results with caller kind `agent` between 01:44 and 01:46 UTC, inside the Codex deep-analysis window (01:44:29 to 01:47:19). 9 succeeded; 1 `ptah_read_symbol` call returned a tool error. |
| Later phases read prior output through Ptah MCP | `openai-codex` | observed | During phase 4 the job called `execute_code` to read `.ptah/analysis/b34-fixture/03-quality-audit.md`; the call succeeded. |
| One Setup step still runs on the Claude SDK | `claude-cli` | observed | With the Setup pin on Claude, the tools-off draft started an SDK internal query with model `haiku` (01:42:49 UTC) and returned a draft. |
| Setup C1d first agent generation with no `.claude` | `openai-codex` | **not run** (was `failed`) | The run stopped before any model call: `Template file not found: backend-developer.template.md`. The dev bundle built for this run (`build-dev` plus `copy-renderer-dev`) does not contain the agent templates. This is a gap of the test build, not of the feature. The cell needs a build that ships the templates. |
| Tracked processes absent after closing the dev app | Electron | failed at 2 s, **gone later** | The 8 `cmd.exe`/`node.exe` PIDs listed 2 s after close were all absent when checked again about 4 minutes later, and no `electron.exe` remained. The exact exit time was not observed, so a slow exit is established and a leak is not. |
| Codex deep analysis, phase 4 (`elevation-plan`) | `openai-codex` | failed, cause open | The log records only `reason=bad-output stage=turn` for the job. It does not say whether the model's answer missed the required sections or the runner rejected an item. Model was `gpt-6-luna` on a two-file fixture. One attempt, not repeated. |

Corrected totals: 30 observed, 4 failed, 44 not run.

Still open after this run, by design of the method (they need protocol-level capture inside the
main process, which a renderer-driven harness cannot see): automatic mode acknowledgement on each
runtime, the Codex tools-off item stream and tool inventory (K4), disabled user MCP servers (K5),
the ephemeral flag on `thread/start`, runner-side model confirmation, ACP permission auto-approval,
and a native job that is provably alive at quit.
