# Logic Review 2: TASK_2026_2392_b947 (second pass, PARTIAL)

Read-only. Committed state (HEAD) only, read from a `git archive` export. Nothing executed.

## Coverage statement (read this first)

The review stopped early because the lane's token budget ran out.

- A, curator (`sdk-internal-query.curator-llm.ts`, now under `curator-llm-adapter/`): DONE against `main`.
- A, skill enhancer (`skill-enhancer.service.ts`, `readTarget`, apply path, mirror writers): DONE. Phase-file writer internals only skimmed.
- A, agent-generation: only `multi-phase-analysis.service.ts` native path (about 40 percent). NOT reviewed: content generation (beyond the first pass), orchestrator partial-success handling, agentic analysis, enhanced prompts, whether the SDK query config is unchanged from `main`.
- A, rpc-handlers (skills-sh services, setup-rpc, wizard-generation, enhanced-prompts handlers, Setup pin save guard, retained retry inputs, `setupLaunch` in checkpoints): NOT STARTED.
- B (renderer), C (ACP runtime diff and provider-session runner), D (Codex refactor and `codex-user-mcp-servers.ts`), E (docs): NOT STARTED.

No claim below should be read as "B to E are clean".

## Findings (confirmed by reading the code)

### G1 (moderate, regression) Curator now has a 120 s hard deadline that `main` did not have
- File: `libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.ts:47,163` (`CURATOR_TIMEOUT_MS = 120_000` passed as `timeoutMs`). Owner deadline covers resolution, queue wait and run (`background-model-router.ts` `runWithResolution`). `DEFAULT_QUEUE_TIMEOUT_MS = 60_000` (`internal-query-concurrency-gate.ts:132`).
- On `main` the curator only aborted on the caller's signal and the 60 s queue timeout. There was no run deadline (`curator.main.ts` `runQuery`).
- Scenario: a six-turn tool-using curator pass on a long transcript, or one that waited 40 s for a slot, runs past 120 s. The owner times out and the curator returns `stalled` with `provider-unreachable` (`failure()`, case `timeout`). The caller backs off and keeps the input, so no data loss. But the same session will hit the same deadline on every retry, so it is never curated.
- Fix: make the curator deadline start after slot acquisition, or raise it (for example 300 s) and keep 120 s for resolution only.

### G2 (moderate, regression) Enhancement default model moved from the haiku tier to the opus-first tier
- File: `skill-enhancer.service.ts` `generateCandidate` (about line 1066: `model: enhancementModel === 'inherit' ? '' : enhancementModel`). `workspace-llm-resolver.ts:216-240` `selectBackgroundModel` returns the first non-empty of `opus`, `sonnet`, `haiku`.
- On `main`: `resolveLaneModel({ defaultTier: 'haiku', ... })`, so a blank model meant the cheap tier.
- Scenario: user with a third-party provider tier mapping and no `skills.enhancement.model`. Each enhancement preview now runs on the opus mapping. Direct Claude with no tiers gets model `'default'`.
- Fix: pass `CURATOR_DEFAULT_MODEL_TIER`-style `haiku` for blank enhancement model, as the curator does in its resolution callback.

### G3 (moderate, regression for Enhancement SDK path) Any SDK error result or assistant error is a failure; `main` kept the text
- File: `libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.ts` `readOutput` (`failed = message.error !== undefined`; `failed ||= !hitTurnCeiling`). Turn ceiling is excused only for `role === 'memory-curator'`.
- Enhancement runs `maxTurns: 1` with `toolPolicy: 'default'` (`skill-enhancer.service.ts` request). If the model emits a tool call in turn 1, the SDK returns `error_max_turns`. `main` collected the text and judged it. Now the run fails as `unreachable`, no code, and the user sees `provider-unreachable`.
- Fix: treat `error_max_turns` as a ceiling for `enhancement` too (keep text), or run Enhancement with `toolPolicy: 'none'` if it needs no tools.

### G4 (minor) Main-file, agent and command mirror writes have no expected-body guard
- File: `skill-enhancer.service.ts` apply path (`readTarget` check, then `mirror.writeEnhancedSkill` / `writeEnhancedFileClone`); `user-layer-mirror.service.ts:1192-1293`.
- The stale check runs outside the slug lock, then the writer overwrites. An external edit in that window is overwritten (the writer snapshots the old directory or file to history, so it is recoverable). Phase files do pass `expectedBodyHash`. In-process double apply is guarded by `applying`.
- Fix: pass the same `expectedBodyHash` to `writeEnhancedSkill` and `writeEnhancedFileClone` and compare inside `withSlugLock`.

### G5 (note) Curator malformed output now maps to `no-output` (changed from `main`, safer)
- `main` returned `extracted` with zero drafts for unparseable text, which consumed the observations. The branch returns `no-output` (`parseDrafts` null, `curator-llm.ts:271-282`). Intentional improvement, listed so it is not mistaken for a regression.

## Suspected, not confirmed
- S1: native Setup phase write. `runNativePhase` validates the checkpoint path and hashes the destination, then calls `storageService.writePhaseFile` (`multi-phase-analysis.service.ts` about 922-932). A tools-on native job that can still run could plant a symlink between the hash and the write. Not confirmed: I did not read `analysis-storage.service.ts:289` to see whether the write itself refuses links.
- S2: in `readTarget` the `path !== resolve(canonicalRoot, ...parts)` comparison could refuse a valid clone on a case-insensitive filesystem when the registry slug casing differs from disk (`invalid-target`). Unverified.

## Checked and found sound
- Curator fallback: only `auth` falls back, quota never does (matches `main` rationale); fallback failure keeps `cancelled`, `queue-slot-timeout`, `sdk-query-failed` distinct; queue timeout error is renamed `InternalQueryQueueTimeoutError` so `CuratorWindowRunner` still recognises it; cancel becomes `AbortError`; `resolve()` degrades to unmerged drafts on every stall.
- Curator `cwd`, MCP wiring, lane choice and `maxTurns: 6` match `main`; blank workspace root now falls back to the home directory too.
- Enhancer `readTarget` rejects traversal (`slug` with separators, `..`, NUL) and any link below the clone root; `applying` set and `target.body !== proposal.currentBody` stop concurrent or stale applies; a failed generation writes no phase file and sets no cooldown (cooldown is only recorded by `markEnhanced` after a successful write); `retryAfterMs` is propagated only for quota.
- Native Setup phase: output capped at 1 MiB, empty or "Done." rejected, required headings checked outside code fences, `maxCorrections: 1`, SDK target refused in the native branch, failure text is a fixed `setup_phase_failed reason=... provider=... jobId=...` string with no raw provider text, checkpoint path and manifest hard-link checks before and after the run.
- Enhancer backoff only records network codes, and only SDK runners emit them (`backgroundRunNetworkSignal`).

## Verdict for the part reviewed
No blocker found in the reviewed part. Three regressions versus `main` (G1 to G3). The remaining scope (agent-generation rest, rpc-handlers, renderer, ACP, Codex, docs) needs another pass.
