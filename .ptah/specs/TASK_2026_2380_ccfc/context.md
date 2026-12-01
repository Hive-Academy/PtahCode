# Context — Restore Kimi plan usage meter via official kimi web API

Child task of TASK_2026_2379_60cb (parent session's research task). Full research report at
`D:\projects\PtahCode\.claude-worktrees\host-routing-hooks\.ptah\specs\TASK_2026_2379_60cb\research-kimi-usage.md`
(read-only, belongs to the parent).

## Root cause (traced in this session, 2026-12-01)

The deleted reader called a private endpoint with the CLI's OAuth token (removed in commit
`f31b00639f`, correctly, per policy). But the "no usage source" status for Kimi is **not** only
the missing reader — it is hard-gated in three places that must all change together:

1. `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.ts:135-136` —
   `case 'kimi': return { kind: 'known', status: 'no-usage-source' };` — hardcoded, never even
   reaches a reader. This function is shared by the lane lookup AND the dashboard discovery
   service (`plan-limit-owner-discovery.service.ts`'s `entryFor`), so fixing it here fixes both.
2. `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts:133` —
   `NO_USAGE_SOURCE_CLIS` includes `'kimi'`, short-circuiting to a synthetic no-usage-source
   snapshot when no CLI-store owner is found at all.
3. `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts` — `this.readers` has no
   `kimi` entry, so even if (1)/(2) did not gate it, the service would return
   `provider-unsupported`.
4. `libs/shared/src/lib/utils/plan-limits/evidence-precedence.ts` — `SLOW_LIMIT_PROVIDERS`
   (3 s vs 12 s lane-lookup deadline) does not include `kimi`. A `kimi web` cold start + two HTTP
   round trips can exceed 3 s; without this, the lane lookup can time out before the reader
   answers even after everything else is fixed.

Owner resolution for Kimi (`ownerForCliStore('kimi')`, `cliStorePath('kimi')` = `~/.kimi-code`)
**already works** — `provider-owner.resolver.ts` and `lane-owner.resolver.ts` already have a
`'kimi'` case. Only the *read* path was gated.

## Live verification (this session, 2026-12-01, `kimi` v2.8.1 installed at
`C:\Users\<user>\.kimi-code\bin\kimi.exe`)

Ran `kimi web --json` once on a free port via a throwaway Node script (deleted after), confirmed
against the docs with two corrections:

- Ready line on stdout: `{"origin":"http://127.0.0.1:<port>","ws_url":"ws://...","token":"<43-char>","kimi_agent_protocol_version":"1.0.0"}`.
- `GET {origin}/api/v1/oauth/usage` with `Authorization: Bearer <token>` → 200, body:
  `{"code":0,"msg":"success","data":{"kind":"ok","quota":{"usages":{...},"extraUsage":null}},"request_id":"..."}`.
  **The payload is wrapped** in an outer `{code, msg, data, request_id}` envelope — `data.kind`
  and `data.quota` are one level deeper than the bare shape the docs page implies.
  `extraUsage` was `null` on this account (no wallet), not an object — handle both.
  Observed keys on this account: `limit5h`, `monthTotal`, `monthCode` (no `limit7d` — legacy-plan
  only, consistent with docs: "clients render whichever keys are present").
- **`POST {origin}/api/v1/shutdown` also requires `Authorization: Bearer <token>`.** Calling it
  without the header returned 401. With the header: 200,
  `{"code":0,"msg":"success","data":{"ok":true},"request_id":"..."}`. The docs text ("mounted on
  loopback binds") does not mention the auth requirement; treat it as required. After shutdown
  (or a `SIGKILL` fallback), no `kimi` process remained running (`Get-Process kimi` empty).
- No model turn occurred (zero inference by construction — the server start and these two routes
  run no prompt).

## Design decision: reuse `fallback-usage.runner.ts`, do not write a new process runner

`runFallbackUsage<T>()` already gives single-flight + cache + backoff + timeout + kill-as-backstop
for any `FallbackExecutor` whose `start()` returns a `FallbackProcess` with
`result: Promise<string>` and `closed: Promise<void>`. It does not require the child process to
exit on its own — only that `result` eventually settles with a string. The Kimi executor's
`start()`:

1. Picks a free loopback port (`net.createServer().listen(0, '127.0.0.1')`, close, reuse port).
2. Spawns `kimi web --json --port <port>` (argument array, `shell: false`, `windowsHide: true`,
   stdin ignored, allow-listed env with no provider keys — mirror `AGY_ENV_ALLOW` in
   `antigravity-cli-usage.source.ts`, add `kimi_home`/equivalent if `kimi --help` documents one).
3. Buffers stdout until the first `\n`-terminated line parses as JSON with an `origin` and
   `token` string (cap buffered bytes, same philosophy as `ANTIGRAVITY_CLI_MAX_STDOUT_BYTES`).
4. `GET {origin}/api/v1/oauth/usage` with the bearer token.
5. Always attempts `POST {origin}/api/v1/shutdown` with the bearer token (best effort, before
   resolving `result`), then lets the runner's own `stopRun()` (`kill`/`killTree`) backstop it on
   the child's `exit`/`close`.
6. Resolves `result` with the raw usage-endpoint response body (text) for the parser to
   `JSON.parse`; never includes the token in the resolved string, in a thrown error message, or
   in any `logger.*` call.

**No billing circuit breaker is needed** (unlike `antigravity-cli-usage.source.ts`'s
num_turns/kill-streak trip logic) — `kimi web` and `GET /oauth/usage`/`POST /shutdown` never send
a prompt, so there is no billing risk to prove or disprove. Keep only: single-flight+cache (free,
via `runFallbackUsage`), a bounded timeout (~8–10 s, matching the old reader's
`TIMEOUT_MS = 8_000` and the research's recommendation — long enough for a cold `kimi.exe` start
plus two HTTP calls, short enough that `SLOW_LIMIT_LOOKUP_DEADLINE_MS = 12_000` still covers it),
and ordinary failure backoff (`cli-not-signed-in` when `data.kind === 'error'`,
`cli-version-unsupported`-shaped reason when the route 404s / ready line never arrives).

## Window mapping

`PlanWindowKind` has no `monthCode`; map:
- `limit5h` → `{ key: 'five_hour', kind: 'five_hour', label: '5 Hour', durationMins: 300 }`
- `limit7d` → `{ key: 'weekly', kind: 'weekly', label: 'Weekly', durationMins: 10_080 }`
- `monthTotal` → `{ key: 'monthly', kind: 'monthly', label: 'Monthly' }`
- `monthCode` → `{ key: 'other:monthCode', kind: 'other', label: 'Monthly (Code)' }` (keep
  distinct from `monthTotal`; on this account both happened to carry the same value, but the docs
  treat them as separate keys — never merge them)

`used: { kind: 'percent', percent: usedRatio * 100 }` (round to 1 decimal). `resetsAt` from
`resetAt` (RFC3339, `Date.parse`) when present. **`usedSource`/`resetSource` must be
`'provider-api'`**, not `'provider-unofficial'` — this is Kimi's own *documented* Server API
endpoint, unlike Antigravity's reverse-engineered `/usage` TUI command. Reading-level
`source: 'provider-cli'` (per task policy — the ledger entry comes through a locally spawned CLI
server, not a public HTTP API Ptah calls directly with a user-supplied key).

`extraUsage` (balance/credits) is informational only; this task's acceptance is the quota windows
feeding the ledger/lane router. Mapping `extraUsage` into `PlanLimitAllowance` is out of scope
(no existing call site maps a reader's `extraUsage` into that shape without a bucket id, and the
task's goal is the window-based meter, not the wallet) — note it as a follow-up, do not block on it.

## Explicit scope decisions (see decisions.md)

- No 429-error-text window classification for Kimi (research Q5) — no existing call site parses
  CLI stderr/exit text for Kimi 429s; adding one is a separate, larger feature. Out of scope.
- No `prewarmKimiCliUsage()` (mirroring `prewarmAntigravityCliUsage`) — a latency optimization,
  not required for the meter to work. Out of scope; note as follow-up.
- No frontend/dashboard changes — `plan-owner-read.ts` is shared by the lane lookup and the
  dashboard discovery service, so fixing it there is sufficient; no UI surface is added or
  redesigned, so no `design` phase, no parity-inventory, no before/after screenshots.
- No pricing/Extra-Usage reference-data table (research Q4) — not required for the meter; a
  separate task if ever wanted.
