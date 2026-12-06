# Batch 1 report — TASK_2026_2405_c2fb (projects `shared`, `cli-agent-runtime`)

## Files

- CREATED `libs/shared/src/lib/utils/lane-limit-evidence.ts` — pure `deriveLaneLimitVerdict`, `worstLaneLimitVerdict`, `RECENT_FAILURE_RETRY_MS` and types.
- CREATED `libs/shared/src/lib/utils/lane-limit-evidence.spec.ts` — 23 table tests (U4, U5, F2 edges, T11 order).
- MODIFIED `libs/shared/src/lib/utils/index.ts` — new export block (not from `plan-limits/index.ts`).
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts` — private `ERROR_LIMIT_COOLDOWN_MS` removed; imports `RECENT_FAILURE_RETRY_MS` from shared (same 15 min value, T7).
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts` — `LaneLimitLookupOptions.refresh`; forwarded to `getOwnerSnapshot` only when set; synthetic no-usage-source snapshot now `snapshotWithoutRead(synthetic, NO_USAGE_SOURCE, this.ledger)`.
- MODIFIED `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts` — U8/U9 tests; two existing tests adjusted (see Deviations).

No D5-protected file was touched.

## Acceptance → spec

`lane-limit-evidence.spec.ts`:
- U4 engine wins when known: `keeps a known engine state and basis...`, `keeps confirmed room from the engine even with a fresh failure (T3)`.
- U5 (function level): `U5: a 10-minute-old usage-limit failure with no source is at-limit with an estimated reset` (`resetsAt = now+5min`, `resetEstimated`, `error-derived`); `an estimated reset is never before now`.
- success-since: `a success after the failure leaves unknown with expired success-since`, `an unverified outcome counts as a success too`.
- reset-passed: `a passed stopResetAt leaves unknown with expired reset-passed`.
- future reset beats a success: `a future stopResetAt gives at-limit with the exact reset, even after a success`; `takes the latest future reset...`.
- window: `ignores a failure outside the window`; ignored classes: `ignores user stops, auth failures and other stop reasons`; `a usage-limit stop without a reset is a signal on its own`; `skips non-finite times`.
- F2 edge 1 + counter-case: `describe('F2 edge 1 ...')` — outcome at now-10min after a reset at now-1h (stop now-2h) is `at-limit`/`recent-failure`/estimated, `lastUsageLimitAt = now-10min`; counter-case outcome at now-90min is `unknown`/`reset-passed`; plus cutoff = stop time when reset precedes it.
- F2 edge 2 + counter-case: `describe('F2 edge 2 ...')` — stop now-25h, reset now+3d, 24 h window → `at-limit`, `resetsAt = now+3d`, not estimated; reset now-1h → dropped, `unknown`, no `expired`.
- `worstLaneLimitVerdict`: `orders at-limit > near-limit > unknown > confirmed-room` (all pairs, both orders), `the first one wins a tie`, `rolls a pooled lane up ... (F3)`, `is unknown on no basis with no verdicts`.

`lane-limit-lookup.service.spec.ts`:
- U8: `describe('U8: refresh')` — `forwards refresh:true to every snapshot read`, `forwards an explicit refresh:false and omits the key when not set`; the existing `never forwards refresh ... agent.limits(rows)` still pins keys `['signal','allowCliFallback']`.
- U9: `describe('U9: synthetic no-usage-source snapshots carry ledger evidence')` — grok with no owner (evidence shows up, state `at-limit`), shared Copilot placeholder (same), cursor/pi read their synthetic key.

## Verification

1. `npm run verify -- --related -p shared,cli-agent-runtime` → exit 0, `NX 2 tasks: 2 succeeded` (log `.ptah/tmp/b1-related.log`; Nx hid the Jest lines, so counts were read from focused runs below).
   - `npx jest --config libs/shared/jest.config.ts ... lane-limit-evidence.spec.ts` (under the verify lock) → `Test Suites: 1 passed`, `Tests: 23 passed, 23 total`.
   - `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts ... lane-limit-lookup.service.spec.ts lane-limit-classifier.spec.ts` → `Test Suites: 2 passed`, `Tests: 109 passed, 109 total`.
2. `npm run verify -- -t lint,typecheck -p shared,cli-agent-runtime` → exit 0, `NX 4 tasks: 4 succeeded`.
   - `npx eslint` on the 6 changed files → 0 errors, 1 pre-existing warning: `lane-limit-lookup.service.ts:32 'LIMIT_LOOKUP_DEADLINE_MS' is defined but never used` (import used only in a JSDoc link; present before this batch, not touched).

## Deviations and decisions

- Existing test `uses empty synthetic evidence for the shared unknown Copilot owner` asserted the ledger is never called. U9 requires the placeholder to read the ledger, so it now asserts the ledger is read with the synthetic key `copilot#unknown:no-usage-source` and never with the shared owner key (the original intent). The `never forwards refresh` test's ledger call count went from 1 to 2 for the same reason (Copilot synthetic key).
- `refresh` is forwarded whenever the caller sets it (`true` or `false`) and omitted otherwise, so the default call shape `{ signal, allowCliFallback }` is unchanged.
- `usageLimitFailures` = `max(usage-limit outcomes, usage-limit stops)` in the window, not the sum: one failed run usually leaves both an outcome row and a stop, so a sum would double-count. Reversible.
- `lastUsageLimitAt` is the newest usage-limit signal in the window in every branch (when any signal is active, the newest one is active, so it matches the plan's "newest active signal").
- The reset cutoff uses only stops kept by the window filter, as the plan orders the rules (filter first).
- `worstLaneLimitVerdict([])` returns `{ verdict: 'unknown', basis: 'none', usageLimitFailures: 0 }` (the plan's signature is total).
- When the engine is `unknown` and no evidence applies, `engine.basis` and a finite `engine.resetsAt` pass through unchanged.

## Exported signatures (from `@ptah-extension/shared`)

```ts
export const RECENT_FAILURE_RETRY_MS = 15 * 60 * 1000;

export type LaneLimitBasis = 'windows' | 'owner-evidence' | 'cooldown' | 'recent-failure' | 'none';

export interface LaneStopSignal {
  readonly stopReason?: LaneStopReason;
  readonly stopResetAt?: number;
  readonly at: number;
  readonly model?: string;
}

export interface LaneLimitEvidenceInput {
  readonly engine: {
    readonly state: LaneLimitState;
    readonly basis: Exclude<LaneLimitBasis, 'recent-failure'>;
    readonly resetsAt?: number;
  };
  readonly outcomes: readonly Pick<LaneOutcomeSummary, 'verdict' | 'failureClass' | 'endedAt' | 'model'>[];
  readonly stops: readonly LaneStopSignal[];
  readonly now: number;
  readonly windowMs: number;
}

export interface LaneLimitVerdict {
  readonly verdict: LaneLimitState;
  readonly basis: LaneLimitBasis;
  readonly provenance?: 'error-derived';
  readonly resetsAt?: number;
  readonly resetEstimated?: boolean;
  readonly usageLimitFailures: number;
  readonly lastUsageLimitAt?: number;
  readonly lastSuccessAt?: number;
  readonly expired?: 'reset-passed' | 'success-since';
}

export function deriveLaneLimitVerdict(input: LaneLimitEvidenceInput): LaneLimitVerdict;
export function worstLaneLimitVerdict(verdicts: readonly LaneLimitVerdict[]): LaneLimitVerdict;
```

`cli-agent-runtime` (`LaneLimitLookupOptions`): new `readonly refresh?: boolean`.

## Out-of-scope observations

- Pre-existing unused-import warning noted above (`lane-limit-lookup.service.ts:32`).
