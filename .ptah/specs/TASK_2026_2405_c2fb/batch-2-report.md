# Batch 2 report — TASK_2026_2405_c2fb (project `vscode-lm-tools`)

All paths are under `libs/backend/vscode-lm-tools/src/lib/code-execution/`.

## Files

- CREATED `agent-limit-evidence.types.ts`: `LaneLocalOutcome`, `LaneLocalEvidence`, `AgentLimitWithEvidence`, `AgentLimitsOptions`. `types.ts` re-exports all four (see Deviations).
- CREATED `namespace-builders/agent-limit-evidence.ts`: `attachLaneEvidence(limits, sources, { now, windowMs? })`, `LANE_EVIDENCE_READ_TIMEOUT_MS` (2 s), `DEFAULT_LANE_EVIDENCE_WINDOW_MS` (24 h), `LaneEvidenceSources`. It does the following:
  - reads each lane in parallel;
  - races the reader against 2 s and clears the timer in `finally`;
  - makes one agent-record read for all lanes and keeps the stops whose lane matches the row (`ptahCliId`, or `cli` with no `ptahCliId`);
  - maps the engine through `laneBlock`;
  - splits the evidence per pool with `modelPoolKeyForModel` (evidence with no pool goes to every pool);
  - sets the pooled lane verdict with `worstLaneLimitVerdict` in `poolAlternatives` order (F3);
  - keeps at most 20 compact outcomes, newest first.
- MODIFIED `types.ts`: `AgentNamespace.limits(rows, options?: AgentLimitsOptions) => Promise<readonly AgentLimitWithEvidence[] | undefined>`, plus the re-exports. The imports it no longer uses (`LaneLimitLookupOptions`, `LaneLimitResult`) are removed.
- MODIFIED `namespace-builders/agent-namespace.builder.ts`:
  - New optional deps `getLaneOutcomeReader?: () => Pick<LaneOutcomeReader,'recentOutcomes'> | undefined` and `logger.debug?`.
  - `limits` removes `includeLocalEvidence` and `recentWindowMs` before the lookup. A call with no options still passes `undefined`.
  - The throw-to-`failed` fallback moved into a local `lookupLaneLimits` helper. Its behaviour is unchanged.
  - Evidence is attached only when the flag is set, and also after a failed lookup (U11: `failed` lookup plus at-limit evidence).
- MODIFIED `ptah-api-builder.service.ts`: `getLaneOutcomeReader: () => this.resolveLaneOutcomeReader()`. The new private method resolves `LANE_OUTCOME_TOKENS.READER` when `container.isRegistered(..., true)`, using the same pattern as `outcomeReportDependencies`. It runs on each call and needs no DI change.
- MODIFIED `mcp-core/agent-limit.formatter.ts` (Component 4 and F1):
  - `AgentLimit = AgentLimitWithEvidence`.
  - `LaneBlock.kind` gains `'recent-failure'`.
  - New private `evidenceVerdict` uses the pool verdict when `'poolKey' in limit.state`, else the lane verdict. New private `recentFailureBlock` returns `undefined` for an estimated reset.
  - `laneBlock` checks the evidence before the `!limit.snapshot` return.
  - `blockedColumn` is now exported and adds ` [error-derived]` for the new kind.
  - `formatLimitColumnBase` adds ` · no usage source` for a recent-failure block only.
  - `alternativeLine` prints `at limit, recent usage-limit failure, <reset> [error-derived][ · no usage source]` and then skips `noWindowsDetail`.
  - `planLimitRows` gives a no-windows lane one `(none)` row, and adds one `(recent failure)` row after the measured windows of a lane with windows.
- MODIFIED `mcp-core/agent-limit.formatter.spec.ts` and `namespace-builders/agent-namespace.limits.spec.ts`: new tests (below).

No file under a do-not-edit path and no batch 3 file was touched.

## Acceptance → spec names

`mcp-core/agent-limit.formatter.spec.ts`, `describe('recent usage-limit evidence (TASK_2026_2405, U6/U7, F1)')`:

- U7 for grok, in `grok: the list column, the At limit line and the Plan limits row`. It checks these exact texts:
  - column `AT LIMIT (recent usage-limit failure, reset unknown) [error-derived] · no usage source`, also through `formatAgentList`;
  - `**At limit:**\n- grok: at limit, recent usage-limit failure, reset unknown [error-derived] · no usage source`, and no `no limit recorded`;
  - row `grok | (none) | no usage source | AT LIMIT (recent usage-limit failure) | reset unknown | error-derived`.
- U7 for cursor, in `cursor with no snapshot: blocked, with the exact line and row`:
  - `laneBlock` gives `recent-failure`;
  - the column text;
  - `formatAgentList` contains `- cursor: at limit, recent usage-limit failure, reset unknown [error-derived]` and the row `cursor | (none) | unknown | AT LIMIT (recent usage-limit failure) | reset unknown | error-derived`, with no `no limit recorded`.
- U6 (exported `blockedColumn`, the text the tool's `why` will start with): `prints a known reset and pins the blocked text the tool reuses (U6)`. For an exact reset it checks `AT LIMIT (recent usage-limit failure, resets 2026-10-03 14:00 UTC) [error-derived]`, and that the column equals `blockedColumn(laneBlock(...))`.
- No change without evidence: `leaves the lane untouched when the evidence is not a recent failure or is unavailable`. An `unknown` verdict and `{unavailable:true}` give the same column, alternatives and rows as the plain lane. All existing formatter cases pass unchanged.
- Antigravity, one pool only: `antigravity: only the pool with the recent failure is blocked`:
  - the Gemini pool line is `at limit, recent usage-limit failure, reset unknown [error-derived]. Weekly used unknown, reset unknown`;
  - Claude and GPT stays in confirmed room;
  - the plan-limits rows end with `antigravity · Gemini | (recent failure) | - | AT LIMIT (recent usage-limit failure) | reset unknown | error-derived`.

`namespace-builders/agent-namespace.limits.spec.ts`, `describe('buildAgentNamespace — limits with local evidence (TASK_2026_2405)')`:

- No flag: `without the flag returns the lookup results unchanged and never reads evidence`. The result has no `localEvidence` key, the reader is never called, and the lookup gets `{ allowCliFallback: true }` exactly.
- U5 for grok: `grok: a 10-minute-old usage-limit failure with no source is at-limit (U5)`. It checks:
  - `at-limit` / `recent-failure` / `error-derived` / estimated reset at now+5 min;
  - the reader is called with `('grok', { sinceMs: now-24h })`;
  - the lookup gets `{ refresh: true }` without the evidence keys;
  - the outcomes are compact;
  - the formatter column.
- Stops: `uses the recorded stops of the lane: an exact future reset and the last stop`. It checks the exact reset, that a codex stop is ignored, `lastStop`, and that `recentWindowMs` is honoured.
- U11: `marks the evidence unavailable and keeps the engine verdict when the reader is missing, throws or is slow (U11)`. The slow case uses fake timers and 2 s. Also `still attaches evidence when the lookup throws`.
- Per-pool split: `antigravity: splits the evidence by model pool`. A Claude failure puts only the claude-gpt pool at limit.
- F3: `F3: a near-limit pool does not hide an at-limit pool in the lane verdict`. Claude/GPT stays `near-limit`/`windows`, Gemini is `at-limit`/`recent-failure`, and the lane is `at-limit`.

The spawn gate is unchanged: it calls `agent.limits` without `includeLocalEvidence`, so `localEvidence` is absent. The no-flag test pins this.

## Verification

1. `npm run verify -- --related -p vscode-lm-tools`: exit 1, `NX 1 task: 0 succeeded, 1 failed`, after 10 min 34 s. Nx hid the Jest output, so I ran the same selection directly (`npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --maxWorkers=2 --changedSince=main`, under the verify lock): `Test Suites: 2 failed, 57 passed`, `Tests: 1 failed, 28 skipped, 2746 passed`. Both failures come from the environment, not from this batch:
   - `namespace-builders/code-namespace.nav.spec.ts` › `searches the canonical path it checked, not the symlink`: `EPERM: operation not permitted, symlink ...`. This Windows account has no symlink privilege. The batch does not touch this code.
   - `mcp-core/mcp-response-formatter.spec.ts`: `Jest worker ran out of memory` (2 GB heap).
     - The 2 GB heap limit is reached with the batch's source files swapped back to the HEAD content (`git show HEAD:`), so the out-of-memory failure predates this batch. Afterwards I restored the files and checked with grep and `git diff --stat`.
     - With `NODE_OPTIONS=--max-old-space-size=4096` it passes: `Tests: 175 passed, 175 total`.
   - Final focused run of the two batch specs (`--runInBand --runTestsByPath`): `Test Suites: 2 passed`, `Tests: 84 passed, 84 total`.
2. `npm run verify -- -t lint,typecheck -p vscode-lm-tools`: exit 0, `NX 2 tasks: 2 succeeded`. I ran it again after the last edit.
   - `npx eslint` on the changed files gives 0 errors. Warnings:
     - `max-lines` in `agent-limit.formatter.ts` (715 > 700; under 700 at HEAD). The builder, `ptah-api-builder.service.ts` and `types.ts` were already over 700.
     - `no-non-null-assertion` in specs only.

## Deviations and decisions

- **Types in their own module** (`agent-limit-evidence.types.ts`, re-exported from `types.ts`). The plan put them in `types.ts`. That would make the formatter, which the spawn gate loads, depend on the full `types.ts` graph. Consumers can still import them from `types.ts`. Reversible.
- **Evidence logic in `namespace-builders/agent-limit-evidence.ts`**, not inline in the builder. The builder is already 945 lines (over `max-lines`), and the separate file can be tested on its own. The builder change is the wiring only. Reversible.
- **Reader dep is a getter**: `getLaneOutcomeReader?: () => reader | undefined`, instead of `readRecentLaneOutcomes?`. This resolves the reader at call time and lets "missing" give `{unavailable:true}`. Reversible.
- **Outcomes are compact.** `LaneLocalEvidence.recentOutcomes` is `LaneLocalOutcome[]`, a subset of `LaneOutcomeSummary` (`runId, laneId, model, verdict, failureClass, endedAt, inputTokens, outputTokens, costUsd`), not the full type. The reader returns full store rows, so this is how "remove internal fields" is done. Batch 3's spend sums read these fields.
- **Stop time**: `completedAt ?? lastActivityAt ?? startedAt` (parsed ISO); non-finite times are skipped. Stop model: `observedModel ?? model`. `lastStop` is the newest stop with a `stopReason`.
- **Pool provider id**: `owner.providerId ?? snapshot.owner.providerId ?? row.cli`.
- **` · no usage source` in the column** is added only for a `recent-failure` block. Adding it to every block would change existing cooldown and full-window output, which breaks "byte-identical without evidence".
- **Evidence on a failed lookup**: when the lookup throws and the flag is set, the evidence is still attached, so U11 "retry-lookup unless evidence says at-limit" can apply.
- **Prettier**: `agent-limit.formatter.ts` was not Prettier-clean at HEAD either. If lint-staged runs Prettier at commit time, the coordinator will see a larger diff for that file.

## Names batch 3 uses

From `../types` (or `../agent-limit-evidence.types`): `AgentLimitWithEvidence`, `LaneLocalEvidence` (union with `{ unavailable: true }`), `LaneLocalOutcome`, `AgentLimitsOptions` (`LaneLimitLookupOptions & { includeLocalEvidence?, recentWindowMs? }`).

From `mcp-core/agent-limit.formatter`: `laneBlock`, `blockedColumn` (now exported), `effectiveLaneState`, `formatLimitStatusLines`, `unknownCause`, `rowName`, `targetRowKey`, `formatAlternatives`, `LaneBlock` (kind now includes `'recent-failure'`), `AgentLimit` (= `AgentLimitWithEvidence`).

From `namespace-builders/agent-limit-evidence`: `DEFAULT_LANE_EVIDENCE_WINDOW_MS`, `LANE_EVIDENCE_READ_TIMEOUT_MS`.

`ptah.agent.limits(rows, { refresh, allowCliFallback: true, includeLocalEvidence: true, recentWindowMs })` returns `readonly AgentLimitWithEvidence[] | undefined`.

## Out-of-scope observations

- `mcp-response-formatter.spec.ts` runs out of memory at the default 2 GB heap, with HEAD sources too. The related-test run and CI may hit this.
- `code-namespace.nav.spec.ts` needs symlink privilege on Windows.
