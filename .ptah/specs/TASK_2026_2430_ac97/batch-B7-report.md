# Batch B7 — Kimi 5-hour quota → AT LIMIT (item 10)

Status: DONE. All acceptance points implemented and verified with the focused
CLI-lane checks below. No commits, staging or pushes made.

## Files changed (write set + specs only)

| File | Change |
|---|---|
| `libs/backend/provider-session-contracts/src/lib/kimi-wire-usage.ts` | Capture the provider error of a failed turn. |
| `libs/backend/provider-session-contracts/src/lib/kimi-wire-usage.spec.ts` | +7 tests, incl. the sanitised real-wire fixture. |
| `libs/backend/acp-runtime/src/lib/kimi-native-turn-usage.ts` | New miss reason `turn-failed` carrying the error. |
| `libs/backend/acp-runtime/src/lib/kimi-native-turn-usage.spec.ts` | NEW spec (3 tests). |
| `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts` | `turn-failed` → `emitError` + exit code 1. |
| `libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts` | +1 test (quota turn → error segment + failed terminal). |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts` | `matchKimi`, `KIMI_LIMIT_REGEX`, `kimi` in `MATCHERS`, `'kimi-5-hour-usage-limit'` in `LaneLimitPattern`, header doc. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts` | +4 Kimi tests. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts` | Grok caveat only: `failureKind` fallback for `usageMatched && !rateLimited`. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts` | +4 tests (Kimi path, plain failure, Grok caveat, transient 429 guard). |

No edits in `libs/shared` or `libs/backend/platform-core` (owned by the
parallel lane). The git worktree contains other batches' in-flight edits;
the files above are the only ones this lane touched.

## Design

1. **Wire parse** (`kimi-wire-usage.ts`): `wireRecord` gained optional
   `error` and `message` fields. A failed `turn.ended` is read with a zod
   `safeParse` of `{code?, name?, message, details.statusCode?}`; the text is
   capped at 500 chars and control-char-stripped. When `turn.ended` carries
   no usable error, the matching `turn.step.interrupted` message is the
   fallback. The parse result gains `turnError?: KimiWireTurnError`, set by
   `finishTurn` and reset when a new `turn.prompt` starts. Malformed error
   objects are ignored without counting the record malformed. Fixture: the
   four-record quota sequence from the real
   `~/.kimi-code/sessions/.../session_985a2b17-.../agents/main/wire.jsonl`
   (cross-checked against two more sessions), with prompt/trace ids replaced,
   as an inline constant.
2. **Native reader** (`kimi-native-turn-usage.ts`): `KimiWireMiss` gains
   `'turn-failed'` (kept OUT of `PENDING`, so polling stops immediately).
   `readOnce` returns `{reason: 'turn-failed', error}` when the parse has a
   `turnError` and no usage — checked before the `turn-incomplete` miss,
   because a failed turn is also `partial` (interrupted). The error type is
   derived from `ReturnType<typeof parseKimiWireUsage>` because
   `provider-session-contracts/src/index.ts` is outside this batch's write
   set.
3. **ACP runtime** (`acp-session-runtime.ts`, Kimi usage block): on
   `native.reason === 'turn-failed'` the runtime calls the existing
   `emitError(native.error.message)` and sets `exitCode = 1`. The turn then
   ends with an `error` segment (instead of the bare "turn telemetry
   unavailable" info) and a `failed` terminal with `reusable` disposition;
   `handleExit` classifies it through `laneFailureTexts`.
4. **Classifier** (`lane-limit-classifier.ts`):
   `KIMI_LIMIT_REGEX = /\b429\b[^\n]{0,80}\b5[- ]hour usage limit\b|APIProviderQuotaExhaustedError/i`,
   `quota('kimi-5-hour-usage-limit', {windowKey: 'five_hour'})` with no
   `resetsAt` (none stated in the wire; reset is estimated by retry
   downstream). A generic Kimi 429 without the quota wording stays
   unclassified; other CLIs never see the Kimi wording.
5. **Grok caveat** (`agent-process-manager.service.ts`, `handleExit`):
   `failureKind: copilotLimit?.kind === 'quota' ? 'quota' : (limit?.failureKind ?? (usageMatched && !rateLimited ? 'quota' : undefined))`.
   An exit-zero stop whose structured 402-shaped line matches
   `STRUCTURED_EXIT_ZERO_LIMIT_ERROR` but is claimed by no CLI wording now
   carries `failureKind: 'quota'`, so `classifyLaneFailureClass` yields
   `usage-limit` and the run reaches the AT LIMIT verdict. A transient 429
   (`rateLimited`) keeps `failureKind` undefined, preserving the existing
   specs byte-for-byte.

End-to-end: a Kimi 5-hour quota stop now ends `usage-limit` with
`failureKind: 'quota'` and `stopWindowKind: 'five_hour'`, files five-hour
window evidence in the plan-limit ledger, and `ptah_agent_list` shows
AT LIMIT via the existing `recentFailureBlock` — no new store, no schema
change.

## Checks (exact commands, all PASS)

- `npx jest --config libs/backend/provider-session-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/provider-session-contracts/src/lib/kimi-wire-usage.spec.ts`
  → PASS, 15/15 tests.
- `npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/kimi-native-turn-usage.spec.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts`
  → PASS, 59/59 tests.
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts`
  → PASS, 459/459 tests.
- `npx tsc --noEmit --project libs/backend/provider-session-contracts/tsconfig.lib.json`
  → PASS (both `tsconfig.lib.json` and `tsconfig.spec.json` exist; lib config checked per batch rules).
- `npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json` → PASS.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` → PASS.
- `npx eslint <the 10 changed files above>` → PASS, 0 errors. 4 warnings,
  all pre-existing on untouched lines (max-lines on the two large service
  files, `no-explicit-any` at agent-process-manager.service.ts:835,
  `no-empty-function` at :3868).

`npm run verify` / `nx` were NOT run, per CLI-lane rules. Note the jest runs
executed with the other W1 lane's in-flight edits present in the tree and
stayed green.

## Notes

- Required skills `javascript-typescript-jest` and `typescript-advanced-types`
  are NOT installed locally (marketplace-only on skills.sh, `not-invocable`);
  standard Jest/strict-TS practice was followed instead. No `any` introduced;
  new parsing goes through zod `safeParse`.
- `laneLimitEvidence` accepts the Kimi owner with `five_hour` and no reset:
  Kimi has no model pools, so the classification files window evidence
  (`recordWindowEvidence`) with exhaustion-only data; the reset is estimated
  by the existing retry path.
- Behavior for other errors/adapters is unchanged: new specs pin the
  non-quota Kimi failure, the transient exit-zero 429, and the completed-turn
  wire read; all 459 pre-existing cli-agent-runtime tests pass unmodified.
