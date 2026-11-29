# Batch E1b report: shared `DecisionGuard` (TASK_2026_2354_d7a8, workstream E)

Status: complete. No caller uses the guard yet; E2 and later batches wire it in. No request went to Ollama or to any other server. Every test uses a fake fetch and a fake clock.

## Changes

- CREATE `libs/backend/lane-routing/src/lib/decision-model/decision-guard.ts`
  - Exports follow the Batch 0 contract: `DECISION_GUARD_BACKOFF_MS = 300_000`, `DecisionGuardTargetClass`, `DecisionGuardSkipCause` (= `SystemOneSkipCause`), `DecisionGuardRequest`, `DecisionGuardTicket`, `DecisionGuardDecision`, `DecisionGuardSettlement`, `DecisionGuardSeams`, and `DecisionGuard` with `constructor(logger, seams?)`, `admit`, `settle` and `probeStatus`.
  - State lives in a `Map` keyed by the normalised `(baseUrl, model)`. The base URL goes through `parseEndpointBaseUrl`, and a model with no tag gets `:latest` (CE2-1). The map holds at most 32 entries; the least recently touched entry with no load in flight is evicted first. In-flight `GET /api/ps` probes are shared per key.
  - `admit` runs plan E1 steps 1-8 in order:
    1. A load already in flight → skip `model-cold`.
    2. A known non-Ollama target → `GET /v1/models`. Any HTTP answer → send. A transport failure → skip `unreachable`.
    3. Probe `/api/ps` and update the classification. Resident → clear the backoff and send with the warm budget (no load).
    4. Backoff active → skip `backoff`.
    5. Residency is `null` → skip `unclassified` (custom target not yet classified) or `model-cold`, and start the backoff.
    6. The load budget is shorter than `SYSTEM_ONE_LOAD_TIMEOUT_MS` → skip `model-cold` and start the backoff.
    7. Loopback base URL only (`isLoopbackBase`): read `size` from `GET /api/tags` and free memory from the seam. A load needs free memory ≥ `ceil(size*1.25)`; otherwise, or when either value is missing → skip `low-memory` and start the backoff.
    8. After the last `await`, one synchronous block re-reads the entry, checks it again and reserves the load (CE2-9).
  - `admit` never throws. An internal error becomes `skip unclassified` with a `warn` log. Probe failures are logged at `debug` with `loggableErrorName` only: no URL, key or body.
  - Classification: `ollama` selection → always Ollama. Custom target: a 2xx ps list → `ollama`. HTTP 404, or a 2xx body that is not a ps list → `non-ollama`. Both are sticky. 401, 5xx, a transport failure or a timeout leave it unclassified (CE2-5).
  - `settle`: only a ticket with `loads: true` clears `loadInFlight`. `succeeded` clears the backoff. A load that ends `failed` or `aborted` starts the backoff; a warm ticket starts none.
  - `probeStatus`: GET requests only. It returns `loaded`, `cold`, `cannot-load`, `unknown`, `reachable` or `unreachable`, with target `ollama-daemon`, `non-ollama` or `unclassified`, and `backoffRemainingMs`. It updates the classification and clears the backoff when the model is resident. It never reserves a load. Kinds the guard does not own get `unknown`/`provider`.
  - Seams: `fetch` (defaults to global `fetch`), `now` (defaults to `performance.now()`), `freeMemoryBytes` (defaults to `os.freemem()`). A seam that throws or returns a non-finite value counts as unknown. The bearer header is sent only when `target.apiKey` is set.
- CREATE `libs/backend/lane-routing/src/lib/decision-model/__fixtures__/pass-through-guard.ts`
  - `PassThroughDecisionGuard extends DecisionGuard`. `admit` always returns `send` (warm budget, `loads: false`). `settle` records the call in `settlements`. `probeStatus` returns `unknown`. Its fetch seam rejects, so it never probes. It has no Jest import, so it compiles under `tsconfig.lib.json`.
- CREATE `libs/backend/lane-routing/src/lib/decision-model/decision-guard.spec.ts`: 41 tests.

## Tests

| Test | Rule it proves |
| --- | --- |
| sends providers that load no Ollama model at once | `jev`/`ollama-cloud`/`structured` pass through with no probe |
| R26: local cold model with a short budget is skipped and sends zero POST requests | R26, AC7 (local) |
| a resident model gets the warm budget and no load ticket | warm path, no load |
| R19/R26: resident === null (local 500, local transport, remote timeout, remote non-ps body) | R19/R26 null rule, local and remote |
| R20: local load allowed when free ≥ ceil(size*1.25) | R20 formula boundary |
| R20: low local memory (5.8 GB / 1.9 GB incident) | R20 low-memory skip |
| R20: missing memory evidence (free unknown, size missing, tags unreachable, model not installed) | R20 "missing evidence forbids" |
| R20: throwing / non-finite free-memory seam | seam treated as unknown |
| CE2-8: loopback cloud-tagged target uses the local memory rule | CE2-8 (`isLoopbackBase`, not `locality`) |
| R26/R28: remote cold model with a short budget → zero POST | R26 remote, AC7/AC10 |
| R20: remote cold model with a load budget loads without a memory check | no memory check for a remote target |
| custom: HTTP 404 → non-Ollama, sends after `/v1/models`, sticky, status `reachable` | R19, R28, R34 |
| custom: 2xx non-ps answer → non-Ollama | R19 "another non-Ollama response" |
| custom: non-Ollama `/v1/models` transport failure → `unreachable`, never cold | R28, AC10 |
| custom: timeout / transport / 401 / 503 → skip `unclassified`, still unclassified later | R19, CE2-5 |
| sends the bearer header only when a key is set | key travels only when set (R29 left as is) |
| backoff blocks the second load attempt inside 5 min and allows it after (fake clock) | R27 |
| backoff shared by the normalised key across `ollama`/`custom` selections (trailing slash, `:latest`) | R34, CE2-1 |
| failed/aborted load starts backoff; failed warm request does not | R27 + settle rules |
| resets early on a positive residency probe or a successful request | R27 reset rules |
| a later attempt after backoff must pass the guards again | R27 |
| CE2-9: three concurrent admits → at most one load ticket; reservation holds until settle | CE2-9 concurrency |
| never throws: internal failure → logged `skip unclassified` | `admit` never throws |
| probeStatus: loaded / cold local / cold remote / cannot-load (memory, not installed) / unknown, no POST | R18/R19/R28 status, GET only |
| probeStatus reports remaining backoff, never reserves a load, clears backoff on resident; every call is a GET with no body | R19 (D24), R27 |
| probeStatus: unknown/provider for selections the guard does not own | scope |
| pass-through fixture guard always sends and records settlements | fixture contract |

## Verification

1. `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/decision-model/decision-guard.spec.ts`
   ```
   PASS lane-routing libs/backend/lane-routing/src/lib/decision-model/decision-guard.spec.ts (126.659 s)
   Test Suites: 1 passed, 1 total
   Tests:       41 passed, 41 total
   Time:        129.003 s
   ```
   The 129 s is mostly ts-jest compile time. Each test takes 1-3 ms (46 ms for the first).
2. `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` → no output, exit 0. No errors in `matrix/seed/` either.
3. `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json` → no output, exit 0.
4. `npx eslint decision-guard.ts decision-guard.spec.ts __fixtures__/pass-through-guard.ts` → no output, exit 0.

Before step 1, I ran `npx prettier --write` on the three new files only.

## Exports needed

Add to `libs/backend/lane-routing/src/index.ts`:

```ts
export {
  DecisionGuard,
  DECISION_GUARD_BACKOFF_MS,
  type DecisionGuardTargetClass,
  type DecisionGuardSkipCause,
  type DecisionGuardRequest,
  type DecisionGuardTicket,
  type DecisionGuardDecision,
  type DecisionGuardSettlement,
  type DecisionGuardSeams,
} from './lib/decision-model/decision-guard';
```

Do not export `PassThroughDecisionGuard` from the public index; specs import it by relative path. DI registration (W-batch, `register.ts`):
`container.register(LANE_ROUTING_TOKENS.DECISION_GUARD, { useFactory: instanceCachingFactory((c) => new DecisionGuard(c.resolve(<logger token>))) })`.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| `settle` clears `loadInFlight` only for a `loads: true` ticket | clear on every settle (plan wording) | if a warm ticket settled while another caller's load was in flight, it would release that reservation and allow a second concurrent load (breaks CE2-9) | yes |
| A custom target first classified as non-Ollama in step 3 continues with the step-2 `/v1/models` probe in the same `admit` | send right after the ps answer | R34: a non-Ollama target "may proceed only after its read-only reachability probe succeeds" | yes |
| The shared `/api/ps` probe is bounded only by its 1000 ms timeout; each caller checks its own `signal` after the await (aborted → skip `unreachable`) | combine the first caller's signal | if one caller aborted, it would cancel the probe for the others that share it | yes |
| `/api/tags` is absent or the model is missing from it → `admit` skips `low-memory` (detail "model not installed"); `probeStatus` returns `cannot-load` | treat it as unknown size only | R20 "missing size evidence forbids"; plan E3 table names absence as `cannot-load` | yes |
| A remote cold target whose `/api/tags` probe fails shows `cold` in `probeStatus` | `unknown` | R28 allows cold for a remote daemon; tags are not needed without a memory rule | yes |
| `guardKey` stays module-private | export it | the API stays small; tests prove key sharing through behaviour | yes |
| The pass-through fixture extends `DecisionGuard` | a structural object | `DecisionGuard` has private fields, so only a subclass is assignable where a `DecisionGuard` is expected | yes |
| Bodies are read with `response.text()` (no byte cap) | `readBoundedBody` | the `SystemOneFetch` seam exposes only `text()`, the same as the client's own residency probe | yes |

## Not done

- No wiring into callers, DI, `index.ts`, `expected-resolvable.ts` or the badge DTO producer. Those belong to E2 and later batches by assignment, and the coordinator adds the exports.
- Plan open question 2 (`/api/tags` `size` is in bytes) is still unverified against a live body. No live request was allowed. The schema comment already says bytes.
- No skill was assigned ("Required Skills: none"), and none matched beyond the repository instructions, so none was loaded.
