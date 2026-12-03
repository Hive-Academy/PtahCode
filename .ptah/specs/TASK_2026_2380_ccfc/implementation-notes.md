# Implementation notes — Kimi plan-usage reader (TASK_2026_2380_ccfc)

Restores the Kimi plan-usage meter: a new reader talks to the official
`kimi web --json` loopback server (never `kimi -p`/`--print`), and the three
hardcoded "no usage source" gates plus the lane-lookup deadline are fixed so
the reader is actually reached. Design and root cause: `context.md`;
write set and tests: `batches.md`; prior calls: `decisions.md`.

## What changed

- **New reader** `libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.ts`:
  picks a free loopback port, spawns `kimi web --json --port <port>`
  (argument array, `shell: false`, `windowsHide: true`, stdin ignored, fresh
  private temp cwd, allow-listed env without provider keys), waits for the
  ready JSON line, `GET {origin}/api/v1/oauth/usage` with the bearer token,
  always attempts `POST {origin}/api/v1/shutdown` with the bearer token
  before resolving, and hands the usage response body to the parser.
  Single-flight, success cache and failure backoff come from
  `runFallbackUsage` — no new cache/backoff layer. Windows map
  `limit5h`/`limit7d`/`monthTotal`/`monthCode` to
  `five_hour`/`weekly`/`monthly`/`other:monthCode` with
  `usedSource`/`resetSource: 'provider-api'`, reading-level
  `source: 'provider-cli'`. The owner guard mirrors the Antigravity reader
  (`kimiCliStoreOwnerKey()`).
- **Gates removed**: `plan-owner-read.ts` lost the hardcoded
  `case 'kimi' → no-usage-source` and gained `'kimi'` in
  `KEYLESS_READ_PROVIDERS`; `lane-limit-lookup.service.ts` lost `'kimi'` from
  `NO_USAGE_SOURCE_CLIS` (the unrelated `grok || kimi` owner-preservation
  branch untouched); `evidence-precedence.ts` gained `'kimi'` in
  `SLOW_LIMIT_PROVIDERS` (12 s lane deadline covers the 8 s reader window).
- **Registration**: `plan-usage.service.ts` registers
  `kimi: createKimiCliUsageReader(logger, now)` and
  `READER_SOURCE_LABELS.kimi = 'provider-cli'`.
- **Tests**: new reader spec (28 tests: ready-line parse incl. banner and
  malformed/silent close, all window keys independently, `extraUsage: null`,
  `data.kind: 'error'`, 404, timeout kill, token hygiene, single-flight,
  cache + refresh bypass, no `-p`/`--print`); updated the reversed
  lane-lookup and discovery (TASK_2026_2350_e21a) contracts; added a
  registration test to `plan-usage.service.spec.ts`.

## Decisions

1. **Typed-envelope executor over `runFallbackUsage`, no module-level backoff
   map.** The executor resolves `{kind:'usage'|'no-ready-line'|'bad-ready-line'|'fetch-failed'}`
   envelopes instead of rejecting for flow failures, so a late settle after a
   runner timeout is harmless (no unhandled rejection); it rejects only on
   spawn `error` and stdout overflow (mirrors the Antigravity executor).
   Parsed failure values are cached by the runner like successes (30 s
   `FALLBACK_CACHE_MS`); runner-level failures get the runner's ordinary
   backoff. An Antigravity-style backoff map was rejected: batches.md forbids
   a new backoff layer, and a persistent failure re-runs at most once per
   30 s per owner. Reversible without contract change.
2. **Failure-reason mapping.** `data.kind === 'error'` → `cli-not-signed-in`;
   usage route 404 or a silent close before the ready line → status
   `cli-version-unsupported`; close after unusable stdout → `cli-parse-failed`;
   other non-200 → `cli-exit-error`; fetch failure → `cli-unavailable`;
   runner timeout → `cli-timeout`. Evidence: context.md § Design decision and
   batches.md's test list ("malformed/missing line within timeout →
   cli-parse-failed-shaped"; "route 404s / ready line never arrives →
   cli-version-unsupported-shaped").
3. **Parsed `cli-not-signed-in` bypasses the runner's stderr downgrade.**
   `runnerFailure` keeps the Antigravity rule (runner-guessed
   `cli-not-signed-in` → `cli-exit-error`, `cli-busy` → `cli-unavailable`)
   for runner-level reasons only; the envelope's `data.kind: 'error'` is the
   CLI's own statement and is shown as `cli-not-signed-in` via `parsedFailure`.
4. **`KIMI_CODE_HOME` in the env allowlist.** `kimi --help` documents no env
   var, but a live `kimi doctor` probe this session showed `KIMI_CODE_HOME`
   (not `KIMI_HOME`) redirects the config home; forwarding it keeps the
   reading on the same account for users with a custom home. Provider keys
   (`KIMI_API_KEY`, `MOONSHOT_API_KEY`, …) stay excluded so the reading is
   the signed-in CLI account's.
5. **Windows candidates**: first `kimi.exe` on PATH, then
   `%USERPROFILE%\.kimi-code\bin\kimi.exe` (the install location verified
   live); `.cmd`/`.bat` shims skipped (no shell). POSIX: `kimi`.
6. **`refresh: true` → runner `bypassCache`.** A manual refresh re-runs the
   server; no Antigravity-style refresh pacing/invalidation — there is no
   billing risk to pace (decisions.md #12).
7. **Timeouts**: overall 8 s (the old reader's `TIMEOUT_MS`, inside the 12 s
   slow-lane deadline), usage HTTP 6 s, shutdown HTTP 2 s — both inside the
   overall window; shutdown is best effort with the runner's
   `stopRun()`/`killTree` as backstop.
8. **Skipped optional `provider-owner.resolver.spec.ts` addition.**
   batches.md conditions it on mirroring existing
   `antigravityCliStoreOwnerKey` coverage, which does not exist; the Kimi
   CLI-store owner key is already covered there via
   `ownerForCliStore('kimi')`.
9. **`extraUsage` not mapped** (context.md scope: wallet, not the window
   meter) and **`prewarmKimiCliUsage()` not added** (decisions.md #8) —
   both noted as follow-ups, non-blocking.

## Verification (focused checks, this worktree)

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath …/kimi-cli-usage.source.spec.ts` — **28/28 pass**
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath …/plan-usage.service.spec.ts` — **71/71 pass**
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath …/lane-limit-lookup.service.spec.ts …/plan-limit-owner-discovery.service.spec.ts` — **69/69 pass**
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath …/evidence-precedence.spec.ts` — **17/17 pass**
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — **clean**
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` — **clean**
- `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` — **clean**
- `npx eslint <all 10 changed files>` — **0 errors**, 2 warnings both verified
  pre-existing on HEAD (`plan-usage.service.ts` `_error`,
  `lane-limit-lookup.service.ts` `LIMIT_LOOKUP_DEADLINE_MS`).

## Acceptance cross-check

- No code path spawns `kimi -p`/`--print`: `kimiCliArgs` returns only
  `['web', '--json', '--port', <port>]`; asserted in the spec.
- The token appears only in `Authorization` headers: the spec asserts it is
  absent from the resolved result string, every logger call, the spawn args
  and every returned reading.
- Shutdown is always attempted with the bearer token after a successful usage
  read, before the result resolves (asserted in the executor test); the
  runner's kill backstops a server that stays up (asserted in the timeout
  test).
- Out of scope per context.md/decisions.md: 429-text classification,
  `extraUsage` mapping, prewarm, frontend changes. `npm run verify` /
  commit / PR belong to the coordinating session.
