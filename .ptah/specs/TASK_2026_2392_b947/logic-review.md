# Logic Review: TASK_2026_2392_b947 (background roles on all providers)

Reviewer scope: read-only. Nothing was executed (no tests, no nx, no builds). Files read in full or in the relevant ranges:
`background-model-router.ts`, `background-run-owner.ts`, `background-native-runner-registry.ts`, `background-eligibility.service.ts`,
`background-admission.ts`, `background-target-resolver.ts`, `workspace-llm-resolver.ts` (outline plus the setup/freeze parts),
`codex-background-runner.ts`, `provider-session-background-runner.ts` (about 60 percent, middle sections omitted by the reader),
`background-approval-sink.ts`, `background-mcp-attachment.ts`, `background-json.ts`, `codex-background-thread-config.ts`,
`codex-context.ts` (open/start/ephemeral parts), `codex-execution-profile.ts` diff, `codex-runtime-composition.ts` diff,
`background-mcp-attachment-factory.ts`, `shutdown.ts` diff, `background-eligibility-facts.adapter.ts`,
`register-shared-rpc-handlers.ts` and `agent-sdk/di/register.ts` (wiring), `content-generation.service.ts` (native path),
`orchestrator.service.ts` diff.

NOT reviewed in depth (no verdict given): renderer (point 11: `provider-consumer-rows`, commit/state services, `safe-failure-copy`),
skill-synthesis phase-file writes and `user-layer-mirror.service.ts` (point 6, second half), `acp-session-runtime.ts` internals,
`skill-enhancer.service.ts`, the curator adapter body (point 4, apart from the fallback call site), checkpoint/retry persistence (point 10, only spot-checked).
These need a second pass.

## Findings (ordered by severity)

### Confirmed by reading the code

#### F1 (major) Claude SDK fallback target is refused for most Claude users (regression of curator/Enhancement fallback)
- File: `libs/backend/agent-sdk/src/lib/background-run/background-model-router.ts:109-111`, `libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.ts:63-69`, call site `sdk-internal-query.curator-llm.ts:254`.
- What happens: the curator falls back with `resolveFallbackTarget` (`authSource: 'fallback-active'`). The router then throws `auth` whenever the decision carries the `checked-on-open` disclosure. For Claude, the facts adapter returns `AUTHENTICATED` only if the in-memory connection check is `verified`, an API key/auth token env is present, or an `apiKey` secret is stored. A user signed in with the Claude subscription/OAuth login and no recent explicit check gets `CHECKED_ON_OPEN`, so the fallback job always fails with `auth`/`signed-out`-style refusal even though the SDK would have used the ambient login (the adapter's own comment says so).
- Why it matters: on `main` the active-provider fallback worked for the default configuration. Now a pinned provider that cools down or fails leaves the curator with no fallback for the common OAuth case. Silent degradation of memory curation.
- Fix: treat `checked-on-open` as dispatchable for the SDK runtime (the SDK checks credentials on open), and apply the fallback refusal only to native runtimes where the runner cannot confirm sign-in. Or have the facts adapter mark Claude OAuth as `authenticated` when the CLI credentials file/session exists (cheap passive check).

#### F2 (major) `BackgroundEligibilityFactsBinding` missing makes every SDK background run refuse (hosts that skip `registerSharedRpcHandlers`)
- File: `libs/backend/agent-sdk/src/lib/di/register.ts:1042-1045`, `background-eligibility.service.ts:~186-192` (`readFacts` catches and returns `undefined`), `libs/backend/cli-engine/src/lib/container.ts:1015,1046`.
- What happens: the binding is registered only in `registerSharedRpcHandlers`. In Electron and CLI `bootstrapMode: 'full'` this runs, so those are fine (traced: container.ts:1046 sits under `if (bootstrapMode === 'full')`). Under CLI `bootstrapMode: 'minimal'` (and any embedder that calls `registerSdkServices` without the shared RPC handlers, e.g. the benchmark `with-engine` mode `minimal`) the factory throws "adapter is not registered"; `readFacts` swallows it; `normalizeFacts(undefined)` yields `connection: 'disconnected'`; `decideBackgroundAdmission` returns `disconnected`; the router refuses every run, including the Claude SDK path, with `unreachable/disconnected`.
- Why it matters: on `main` curator/Enhancement/Setup worked in those hosts. The failure also looks like a real network problem (`provider-unreachable`) rather than a wiring error.
- Fix: for the SDK runtime when no facts binding is present, fall back to `connected/checked-on-open` (what Electron effectively reports), or register a default binding in `registerSdkServices` that Electron/CLI-full override. Add a minimal-mode DI test that runs `decideCell('memory-curator','claude-cli')`.

#### F3 (major) Direct-Anthropic ids other than `anthropic` are not mapped in the router (unsupported-on-host for a valid Claude target)
- File: `background-model-router.ts:95-97` maps only `ANTHROPIC_DIRECT_PROVIDER_ID`; `background-target-resolver.ts:42-46` (`isKnownProvider`) and `:56-83` accept `'apiKey'`, `'claudeCli'`, `'claude-cli'` and return `target.providerId = request.providerId` unchanged; `background-eligibility.service.ts` `cellFor` has no entry for `apiKey`/`claudeCli`.
- What happens: an explicit request with providerId `apiKey` or `claudeCli` (the resolver's own quota code and `selectBackgroundModel` treat these as legitimate stored ids) produces a `claude-sdk` target. `decideCell(cell,'apiKey')` finds no matrix cell and no custom entry, so `admissionCause` returns `unsupported-on-host` and the run is refused.
- Status: confirmed that the code path refuses; NOT confirmed that any current caller persists those ids as a background pin (pin save guard and picker use `claude-cli`/`anthropic`). Treat as latent.
- Fix: normalise once, in `toBackgroundMatrixProviderId` (shared), for `anthropic`, `apiKey`, `claudeCli`, and use that single function in router, eligibility service (`cellFor`, `hostFor`), pin guard, facts adapter and renderer. Add a table test over all four ids.

#### F4 (major) Ptah MCP credential is always `privileged` with a 4 h TTL and cannot be narrowed
- File: `apps/ptah-electron/src/di/background-mcp-attachment-factory.ts:13,34-39`; factory input type `background-mcp-attachment.ts:19-25` carries only `jobId`, `workspaceRoot`, `signal`.
- What happens: every attachment (Codex default tool policy, ACP runners) gets `capability: 'privileged'` (which gates `execute_code`) valid for 4 hours, regardless of role or the request's `timeoutMs`. Content generation uses `ptahMcp: 'optional'` with a few minutes budget.
- Revocation (confirmed): the attachment is adopted by the owner (`acquireBackgroundMcpAttachment`, closers run in `drain`); `release()` is idempotent; revocation happens on success, failure, cancel and shutdown as long as `owner.settle()` completes. If settlement hangs (see F6) or the host process is killed, the credential lives until TTL, but the issuer is in-memory so a host crash drops it.
- Why it matters: policy says no automatic permission gating inside the background job itself, but a 4 h privileged bearer for a 1-5 minute job widens the window if the bearer leaks into model output (the runners do redact/ban it, which is good).
- Fix: pass `timeoutMs` (plus a small margin) as TTL; pass a capability hint from the role/toolPolicy (privileged only for Setup analysis that needs `execute_code`); keep revocation in `finally`.

#### F5 (minor-to-major) Setup/wizard SDK branch bypasses admission recheck at dispatch
- File: `content-generation.service.ts:516`, `agentic-analysis.service.ts:237`, `enhanced-prompts.service.ts:1156` (direct `internalQueryService.execute`), versus `agentic-analysis.service.ts:194` and `enhanced-prompts.service.ts:1121` (quota-only `assertTargetDispatchable`).
- Native branch: rechecked in the router via `runResolved` (`assertTargetDispatchable` + `decideCell`), confirmed, and the resolution phase is abortable (`signal` passed to `resolveWorkspaceTarget`; `whileActive` guards in router).
- SDK branch: only a cooldown (quota) check, no `decideCell`, no facts recheck. A Claude user who signed out between selection and dispatch is not refused up front, but the SDK would fail itself, so this equals `main` behaviour. Not a regression; recorded because the shared decision is not "one decision" on this branch.
- Fix (optional): route the SDK branch through `runResolved` as well, or document the intentional exemption.

#### F6 (moderate) A hung closer hangs the caller forever; failed owners stay in the registry set
- File: `background-run-owner.ts` `drain()` (`while (this.pending.size > 0) await Promise.all(...)`), `background-model-router.ts` `finally { await owner.settle(); }`, `background-native-runner-registry.ts:44-47`.
- What happens: after timeout or abort the router awaits `owner.settle()`. If a closer never resolves (a CLI process that ignores termination, `exited` receipt never fires), `drain` never completes, so `run()` never returns and the consumer (curator/Setup UI) hangs past the owner's own deadline. Only host shutdown calls `failSettlement()`. Owners whose settlement failed are never removed from `owners`, so a long session leaks them and later `shutdownAll` re-reports them.
- Fix: give `settle()` a bounded wait (e.g. kill-after-grace then `failSettlement`), and delete failed owners after reporting.

#### F7 (moderate) Shutdown can leave a native process running
- File: `registry.finishShutdown` (budget 2000 ms, `shutdown.ts` `BACKGROUND_RUN_DISPOSE_BUDGET_MS`), `CodexBackgroundRunner.shutdown` (only sets `stopping`).
- What happens: shutdown aborts all owners and waits up to 2 s for `settled`; when the budget expires it only logs `settlement-timeout` and continues. The Codex runtime close is also bounded afterwards by the existing Codex dispose budget, but a still-running app-server child is not force-killed by the registry. On Windows, Electron quit does not necessarily kill grandchildren.
- Answer to point 9: normal path settles and terminates (closers run `runtime.close()` / session stop); abnormal path can outlive app exit. Fix: after budget expiry, call a kill hook (pid is tracked via `owner.pid`) on remaining owners.

#### F8 (moderate) Unbounded accumulation of native text
- File: `codex-background-runner.ts:315-319` (drafts map), `background-json.ts` (no size cap on `text`), ACP `turnText.join('')`.
- Only the content-generation decoder caps size (`MAX_NATIVE_SECTION_OUTPUT_BYTES`). Memory is bounded only by the job deadline. Fix: cap accumulated text per turn in the runners and fail with `bad-output`.

#### F9 (minor) `BackgroundTargetResolver` in-place freeze (point 2)
- `background-target-resolver.ts` freezes `snapshot.auth.env` and `snapshot.auth` in place. For Setup, `toSetupSnapshot` (workspace-llm-resolver.ts:1040) builds a fresh `auth` and a copied `env`, so nothing shared is frozen: refuted for Setup. Residual risk: any downstream SDK code that mutates `auth.env` (proxy injection, tier overlays) will now throw `TypeError` in strict mode. `resolveWorkspace` does not freeze `snapshot.auth` (only the target shell), so the two branches are inconsistent. Fix: freeze a copy (`freezeAuth`) in both places and never freeze the snapshot's own object.

#### F10 (minor) Raw SDK exception text at `sdk-query-runner.service.ts:~539`
- That block is pre-existing and unchanged on this branch (not in the diff). It logs `e.message` of `conversation.close()` at debug. It is not new, but it is outside the "no raw provider error text in logs" rule; consider code-only logging.

#### F11 (note) Provider-session runner sink accepts every request (point 8)
- `BackgroundApprovalSink.request` returns `accept` for any request that is not aborted; an unknown tool/permission is accepted too (it only extracts a Ptah tool name for telemetry). Scope is per session: the runner spawns its own ACP process per job and passes its own sink, so a concurrent chat session on the same CLI is not affected. For `antigravity-cli`, `setMode('auto')` is skipped (`provider-session-background-runner.ts:211`) and then `session.currentModeId !== 'auto'` (line 214) must hold, so the runner relies on the adapter reporting `auto` at start; if it does not, the run fails closed with `mode-unconfirmed` (good).

### Suspected, not confirmed

- S1 Setup/wizard TOCTOU on the destination compare and write (`orchestrator.service.ts` `readAgentDestination` vs `fileWriter.writeAgent`). The destination is derived from template ids, not model output, and the file writer has a create-only/guard mode, so traversal via a model-supplied name is not possible in this path. A race between the second capture and the write remains (symlink swap in `.claude/agents`), but only a local attacker with workspace write could exploit it. Needs a check that `writeAgent` itself uses no-follow/exclusive create.
- S2 Codex tools-off user MCP disable depends on `readCodexUserMcpServerNames` being complete (`discovery.complete`, checked at `codex-background-runner.ts:158`). MCP servers contributed by sources the reader does not parse (managed/requirements config, profiles) would stay enabled. Thread config also sets `features.plugins/apps=false` and shell/exec tools off, so residual exposure is limited to those unknown sources.
- S3 `codexFailure` maps unknown error codes to `unreachable` (`codex-background-runner.ts:89-105`), including rate limits and usage-limit errors, so Codex quota exhaustion shows as unreachable instead of `quota` with retryAfter.
- S4 Renderer behaviour on eligibility RPC failure, pin refused-save state, and copy for tools-off Codex: not reviewed.
- S5 Point 4 parity (queue-slot timeout vs 120 s deadline, `no-output` mapping, Enhancement network back-off) only spot-checked: `sdk-background-runner.ts:118,131-132` maps empty output to `bad-output` and queue timeout to `timeout/queue-slot-timeout`; the owner deadline starts at `openJob` and covers resolution plus run. Whether `bad-output` is mapped back to the consumer's old `no-output` status was not traced.

## Checked and found sound

- Codex background thread is ephemeral in every path: `ephemeral` derives from `profile.consumer === 'background'` (`codex-context.ts:338-339`), `thread/start` always includes `ephemeral: true` (line 387), `open(resume)` throws for background (line 356-357), identity is never persisted (line 412), profile builder sets `ephemeral: true` and zod literal enforces it (`codex-background-thread-config.ts`).
- Codex tools-off (`toolPolicy: 'none'`): read-only sandbox, `shell_tool`, `unified_exec`, `apply_patch_freeform` off, plugins/apps/web search off, no Ptah attachment is acquired (`codex-background-runner.ts:162`), user MCP servers explicitly disabled by discovered names with a hard failure if discovery is incomplete, and any tool event under `none` aborts the job (line 226). The schema is strict and validated.
- No config leak into chat/lane: each job creates its own `CodexRuntime` and process (`codex-runtime-composition.ts` `createScope`), with its own sink, a no-op identity store, a closed fallback selection and a sanitising logger. The only shared object is the read-only selection snapshot.
- Cancellation of Codex runs: abort rejects `raceOwner` steps, `dispose` closes the runtime and the owner waits for the exit receipt.
- Pre-owner abort on the native route: resolution goes through `awaitBackgroundResolution`/`checkBackgroundSignal`; the router does `assertTargetDispatchable` and `decideCell` after `setTarget` for both claude-sdk and native targets.
- Retry/persistence (spot check): the mapped failure events carry only cause/code/stage/providerId/jobId/retryAfterMs; orchestrator warnings contain the same fields. No auth, snapshot or `setupLaunch` appears in what was read. Checkpoint serialisation was not traced.
- CLI host (point 12): CLI `full` bootstrap registers the binding via `registerSharedRpcHandlers`; Electron likewise. Only the cases in F2 regress. The VS Code host no longer registers SDK services in this repo.
- Credential redaction: bearer is checked in model name, tool names, output text and JSON for both runners; Codex runtime logger drops message and metadata.

## Coverage statement

Findings F1-F4 should be fixed before merge; F5-F11 are follow-ups. Confidence: MEDIUM overall (HIGH for points 7, 9 partial, 12; LOW for 6 second half, 10, 11).
