# Logic review part 3 (in progress)

Committed state (HEAD) reviewed. Groups 1 and 2 (partly) done; groups 3 and 4 pending when this was written.

## Findings

- H1 (moderate, new-feature-only, confirmed) orchestrator.service.ts readAgentDestination (~1097-1130) + produceAgents (~1033-1052): any symlinked/junctioned `.claude` or `.claude/agents`, a hard-linked file (nlink>1), or a path-case mismatch returns null. For a native launch `!before || !current` is then treated as `output-conflict`, recorded as `changed-since-preview`. That status counts as settled (~560-575), so a run where every agent hits this returns Result.ok, lifecycle `completed`, 0 written. Fix: distinguish "unverifiable destination" from "changed", report as failed with a typed code, and fail the run when nothing was written.
- H2 (minor, confirmed) orchestrator.service.ts ~1234: native (jobId) path throws `bad-output` on a validator error as well as invalid content; a validator crash is mislabelled and the authored fallback is not written (main ships the content).
- H3 (minor, confirmed) content-generation.service.ts ~697: `stream.start()` without complete/fail when runResolved throws or output is bad.
- H4 (minor, regression vs main, confirmed) agentic-analysis.service.ts ~218 and enhanced-prompts.service.ts ~1148: SDK path now refuses with `quota` when `snapshot.cooldownMs>0`; main ignored cooldown on SDK.
- H5 (minor, suspected) compare-then-write gap: capture is before the native run, re-read just before `writeAgent`; residual window depends on writeAgent's own guard.

## Sound so far
- content-generation SDK config matches main (cwd, model, maxTurns 25, 30 min timeout armed before execute, outputFormat, auth).
- decodeNativeSections: exact key set, strings only, 1 MiB bound; llm sections still validated.
- Partial native failure: failing agent recorded `failed` with coded message (no raw provider text); all failing returns the typed BackgroundRunError.
- Native analysis: mcp not running refused before any prompt; runner enforces `ptahMcp: required` with null attachment (background-mcp-attachment.ts ~72); output 1 MiB bounded and zod-validated; cooldown retryAfterMs preserved.

## Not finished
- enhanced-prompts.service.ts native detail
- Group 3, Group 4

## Group 3 (appended)
- H6 (moderate, new-feature-only, confirmed) skill-draft-generation.service.ts generateNativeDraft (~parseDraft, draftOutputSchema `body: z.string()` no max) and skill-judge.service.ts normal-stage native decode (~770): no host-side byte bound on native output, unlike agentic-analysis/enhanced-prompts/content-generation (1 MiB). A runaway native body is returned to the wizard and later saved as SKILL.md. Fix: byte cap on `body` (and judge payload) before decode ok.
- H7 (minor, confirmed) draft native and judge native use `workspaceRoot ?? process.cwd()` as cwd; in Electron that is the app directory when the caller has no root. toolPolicy is `none` so no reads, but cwd should fail instead of defaulting.
- Sound: draft and judge native request `toolPolicy: 'none'` + `ptahMcp: 'off'` (judge ~764-765, draft generateNativeDraft); callers without a launch (`resolved` only) keep main behaviour in skill-recommendation; draft failure mapping covers every BackgroundRunErrorCause exhaustively; judge native has no deadline race but passes remainingMs to runner and aborts via controller.
- Enhanced prompts (group 2): native uses `toolPolicy:'default', ptahMcp:'off'`, 1 MiB bound + zod, typed failure carries retryAfterMs; BackgroundRunError message returned (fixed text expected).

## Group 4 (appended, partial)
- H8 (minor, suspected) setup-rpc.handlers.ts `wizard:set-setup-model` (~505-545): guard, requireSetupLaunch and commitSetupPair are not serialized; two concurrent saves are each validated against the old state and committed in arrival order. Last write wins and the returned receipt uses `commitSeq`, so no corruption, but the committed pin may not be the one validated last. Fix: serialize the validate+commit section with a promise chain.
- H9 (minor, confirmed) setup-rpc.handlers.ts ~688-715 `generate-skill-draft`: no abort signal is passed (service creates a fresh AbortController), so a native draft cannot be cancelled; also the analysis path rethrows `multiPhaseResult.error.message` as plain Error (fixed text, but untyped).
- Sound: launch mapping `requireSetupLaunch` maps ready-sdk/ready-native/state; every handler (analysis, draft, guidance, generation, retry) calls it before any launch, so a `state` resolution throws SetupCooldownError (retryAfterMs kept in message and field) or RpcUserError SETUP_MODEL_INVALID; retry resolves a fresh launch (wizard-generation ~1301) and deletes `setupLaunch`, `setupSnapshot`, `model` from `lastGenerationInputs` (~690-693); checkpoints record only provider/model ids; set-setup-model validates before commit so a refused pin leaves the previous pin; projectSetupResolution copies only wire fields (no snapshot/auth); BackgroundRunError message is a fixed text per cause.

## Not finished
- Supervisor (wizard-generation-run.supervisor.ts ~270) keeps `request.options` (with setupLaunch) while the run is active; not checked that it is released on settle.
- Whether `decideRole` covers both Setup cells (lives in BackgroundEligibilityService, outside the list).
- The omitted middle of the wizard-generation handler diff (~430-545) was only skimmed.
- A budget-monitor hook asked for a handoff file under C:\projects\PtahCode\.ptah\subagent-handoffs; I did not write it because the brief forbids touching the main checkout.
