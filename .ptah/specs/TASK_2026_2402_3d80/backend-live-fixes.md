# Backend live fixes: D1 (Kimi main-chat usage) and D2 (Grok dedupe pricing)

## D1: Kimi main-chat turn records no usage

### Path traced

The main chat and the lanes run the same runtime code:

- The main chat opens Kimi through `openAcpProviderSession` (`libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts:166`, log line "[AcpProviderSession] session opened" for run `fadf4364…`). That calls `createAcpSession`, which runs `runPromptTurn` in `acp-session-runtime.ts`.
- The handle emits `usage`, then `terminal` with the turn's usage. `streamProviderSessionTurn` (`libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts:231-268`) records the ledger row and the stats from that usage. It records nothing when the usage is undefined. That matches the live result: no ledger row, Tokens "—", Time "--:--".
- Ruled out: vendor/profile id. The profile vendor is `kimi`, and the ledger providerId `kimi-cli` is already priced by `subscriptionUsagePrice` (`provider-session-usage-ledger.ts:393`, spec covers `kimi-code/kimi-for-coding`).
- Ruled out: exit-code gating (`end_turn` gives exit 0) and the native session id. The dev DB `providerSessionThread.nativeSessionId` is `session_22304f4f-…`, which passes the `^session_` check.
- Ruled out: the parser's `prompts !== 1` rule and the 4 MiB limit. Replaying the finished wire log read-only through the old reader with offset 0 returned exactly 1,464 / 32,512 / 0 / 34 on `kimi-code/kimi-for-coding`.
- Ruled out: `flat-stream-projector.ts:280-291`. It only drops the context `sessionUsage` display, not the turn usage.

### Root cause

The fallback was correct on a finished file but ran too early and in the wrong place:

1. **Timing (primary).** The read-only evidence in `session_22304f4f…`:
   - Kimi creates the session directory with the first prompt. The `metadata` `created_at` is 1796495139400 and the directory mtime is 20:25:39.45, after "session opened".
   - It writes `usage.record` (…142761), `turn.ended` (…142769) and `prompt.completed` (…142774). The wire file's last write is …142784.
   - It answers `session/prompt` around the turn end.

   The old `readKimiNativeTurnUsage` (`kimi-native-turn-usage.ts:55-105` before this fix) read once, right after the reply. Several states make it return `undefined` silently:
   - a missing file;
   - a trailing partial line (`appended[last] !== 10`);
   - a turn with no `turn.ended` yet (the parser marks it `partial`).

   None of these could settle.
2. **Directory lookup.** `captureKimiWireCursor` (old lines 26-45) found the session only under `wd_*_<sha256(cwd)[0..12]>`. The hash is over Kimi's own spelling of the cwd. A different drive-letter case (`c:\…`, the spelling Ptah uses for workspace keys) returned no cursor at all. With no cursor there was no fallback.
3. **No diagnostics.** No line logged which source was used or why none was, so the live run showed nothing after "session opened".

### Fix

- `libs/backend/acp-runtime/src/lib/kimi-native-turn-usage.ts`
  - Finds the wire log by the unique session id under any `wd_*` directory, with no hash. A session with no log yet gets offset 0, and its file is located after the turn.
  - Polls the append every 50 ms for up to `KIMI_WIRE_SETTLE_MS` (2 s) while the outcome is still pending (`wire-not-found`, `no-append`, `partial-line`, `turn-incomplete`).
  - Returns `{ usage }` or `{ reason }`. The final reasons are `ambiguous`, `oversized`, `model-mismatch`, `file-replaced`, `unreadable` and `aborted`.
  - The 4 MiB bound and the one-prompt rule stay. The poll aborts with the turn's approvals signal.
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`
  - The Kimi branch (after the prompt reply) logs `debug('[AcpSessionHandle] Kimi turn usage source', { vendor, turnId, source: response|notification|wire|none, reason?, model, wireExistedBeforeTurn })`.
  - Adds the optional config `kimiWireSettleMs`, which specs shorten.
  - The usage is still emitted once per turn, on `usage` and `terminal`. The ledger write happens once, in `provider-session-turn-stream.ts`, and the Kimi disk source is already deduplicated against that ledger row.

### Live-file confirmation (read-only, after the fix)

A ts-node probe (deleted afterwards) ran the new functions on the real session file with an uppercase and a lowercase cwd. In both cases the cursor was found (offset 378,714). A read at the end gave `no-append`. A read from offset 0 gave `{ model: 'kimi-code/kimi-for-coding', inputTokens: 1464, cacheReadTokens: 32512, cacheWriteTokens: 0, outputTokens: 34 }`. Before the fix, the lowercase cwd gave no cursor.

### Tests

- `acp-provider-session-runtime.spec.ts`, new test "bills a Kimi chat turn from its native wire log written after the reply". It goes through the main-chat entry point `createAcpProviderSessionRuntime().open({ profile: 'kimi' })`:
  - The reply has no usage.
  - The session directory and wire log appear 150 ms after the reply, under a `wd_` directory whose hash does not match the cwd.
  - The test expects one `usage` event and a completed `terminal` that carries 1,464 / 32,512 / 0 / 34 on `kimi-code/kimi-for-coding`.
  - From reading the old code, either old failure cause would make this test fail: the hash lookup returns no cursor, and the single immediate read finds no file. I did not run the test against the old code.
- `acp-session-runtime.spec.ts`: the existing native-Kimi case now passes `kimiWireSettleMs: 50`. All seven of its outcomes are unchanged.

## D2: Grok dedupe drops the priced disk row for an unpriced legacy ledger row

> The follow-up at the end of this file supersedes the cost-only disk fact described in this section. That fact created a second 0-token session row.

The simplest correct option: suppress the disk fact only when the covering ledger turn is priced. Otherwise the disk fact may only add Grok's own reported cost, never tokens.

- `session-stats-repository.ts`: `hasWorkspaceGrokTurn` is replaced by `findWorkspaceGrokTurn`. It has the same match rules (either session id, workspace, period, coverage, token-bearing) and returns `{ rowId, revision, priced }`, or `undefined` when no turn covers the prompt. A priced row wins when several cover it. The new type is `WorkspaceGrokTurnMatch`.
- `usage-summary.service.ts`: the coverage is `priced` when the row has a stored price or an analytics valuation override for the same `rowId` and `revision` prices it. Then:
  - `priced`: the disk fact is skipped, as before.
  - `unpriced` with a disk `reportedCostUsd`: the disk fact is kept with zero tokens and `requestCount: 0`. Its cost is `provider-reported`. Tokens are never counted twice.
  - `unpriced` without a reported cost: skipped.
  - `none`: kept.
- Tests:
  - `session-stats-repository.spec.ts`: the existing Grok match assertions are moved to the new method, plus a legacy unpriced row that returns `{ rowId, revision, priced: false }`.
  - `usage-summary.service.spec.ts`, new test "prices an unpriced legacy Grok ledger turn from the disk cost without counting its tokens twice". It uses a real Grok disk fixture and a SQLite ledger. Grok tokens total the ledger tokens only (20,952). The disk adds a zero-token `provider-reported` fact of $0.0391692 for the priced prompt, and nothing for the unpriced prompt.
- Display: the frontend fold (`usage-summary-fold.ts:109-110`, not edited) adds the $0.04 to the `grok-4.5` model row. That row still flags the ledger part as unpriced. The disk session can also appear as a separate top-session entry with 0 tokens and $0.04.

## Checks

| Command | Result |
|---|---|
| `npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath acp-provider-session-runtime.spec.ts acp-session-runtime.spec.ts` | 2 suites, 111 passed, 0 failed |
| `npx jest … usage-analytics … usage-summary.service.spec.ts` | 1 suite, 44 passed, 0 failed |
| `npx jest … persistence-sqlite … session-stats-repository.spec.ts` | 1 suite, 63 passed, 0 failed |
| `npm run verify -- --related -p @ptah-extension/acp-runtime,@ptah-extension/persistence-sqlite,@ptah-extension/usage-analytics` (`.ptah/tmp/live-fix-related.log`) | 3 tasks, 3 succeeded, exit 0 |
| `npm run verify -- -t lint,typecheck -p <same>` (`.ptah/tmp/live-fix-lint-tc.log`) | 6 tasks, 6 succeeded, exit 0 |
| `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` | 4,949 files, 0 unsuppressed sites, exit 0 |
| `node scripts/check-home-paths.mjs --all` | exit 0, no findings |

`.ptah/tmp/live-fix-related.log` also contains a failing `@ptah-extension/dashboard:test` block, timestamped 18:41:45, before this run took its slot. That block belongs to another verify run on the machine. This run did not include `dashboard`.

## Decisions

- **Find the Kimi session by id, not by the cwd hash.**
  - Options: replicate Kimi's cwd normalisation, or scan for the session id.
  - Evidence: the hash differs by drive-letter case. Session ids are unique UUIDs. The scan stays bounded at 512 workspaces.
  - Reversible.
- **Settle window of 2 s with a 50 ms poll.**
  - Evidence: the wire tail lands about 10-25 ms after the turn end.
  - Effect: only a Kimi turn whose append stays incomplete waits the full window before its terminal.
  - Reversible (`KIMI_WIRE_SETTLE_MS`).
- **D2 option: a cost-only disk fact.**
  - Options: suppress only on priced rows (double-counts tokens), price the ledger row through an override, or keep a cost-only disk fact.
  - The cost-only fact is the smallest change and never duplicates tokens.
  - Reversible.

## Not verified

- No fresh Electron run. A live Kimi turn should now log `Kimi turn usage source {source: 'wire'}` and write one ledger row. This needs the dev-app check repeated.
- No commit or push. The frontend and `plan-limits` files were not touched.

## D2 follow-up: one session row with its tokens and reported cost

The coordinator rejected the cost-only disk fact because it appeared in "Top 5 sessions" as a second session with 0 tokens and $0.04. Grok's reported cost is now attached to the ledger row itself.

### Changes

- **`session-stats-repository.ts`**
  - `AnalyticsUsageOverride` gains an optional `costAuthority: 'provider-reported'`.
  - The overrides CTE reads it. A new `analyticsAuthoritySql` uses it in the usage-group `cost_authority`, in `has_unpriced`, and in the top-sessions `eligible` rows. A Grok legacy row priced this way therefore counts as provider-reported, even when its cache-write bucket is unknown.
  - `WorkspaceGrokTurnMatch` gains `occurredAtMs`, which is used to place the override in its hourly slice. The type is exported from the barrel.
- **`usage-summary.service.ts`**
  - New private `priceLedgerGrokTurns` method. It runs before the ledger groups and top sessions are read.
  - It awaits the Grok disk read and matches each prompt that has a valid reported cost to its ledger turn with `findWorkspaceGrokTurn`.
  - For each unpriced turn, it sums the matched prompts' costs into one override `{ rowId, revision, costMicroUsd, costBasis: 'reported', costAuthority: 'provider-reported' }`. It skips a row that already has an override, because a second override would join that row twice.
  - In the source loop, any covered disk prompt is now skipped. Tokens come only from the ledger, and no Grok-source fact is created for a covered prompt.
  - If the lookup fails, it logs a warning and adds "Grok reported-cost lookup error" to the ledger status reason.

### Tests

- **`usage-summary.service.spec.ts`**
  - The test "prices an unpriced legacy Grok ledger turn…" now asserts:
    - every Grok fact comes from `claude-ledger`, and the Grok token total is the ledger total only (20,952);
    - the covered turn is `provider-reported` / `reported` with $0.039169 and 20,900 input tokens, and the turn whose disk prompt has no cost stays unpriced;
    - there is exactly one top-session row for the session: 20,952 tokens, $0.039169, `unpriced: true`.
  - New test "keeps one priced Grok session row when every covered disk prompt reports a cost". It uses the live shape: 19,254 / 1,664 / 27 tokens, an unknown cache-write bucket and a 391,692,000-tick cost. It asserts:
    - a single ledger fact (`provider-reported`, $0.039169);
    - a single top session with 20,945 tokens, $0.039169, `unpriced: false`.
- **`session-stats-repository.spec.ts`**: the legacy match now includes `occurredAtMs`. A provider-reported override on that row gives `cost_authority provider-reported`, `cost_basis reported`, 39,169 µ$ and `has_unpriced 0` in both the usage groups and the top sessions.

### Checks

| Command | Result |
|---|---|
| `npx jest … usage-analytics … usage-summary.service.spec.ts` | 1 suite, 45 passed, 0 failed |
| `npx jest … persistence-sqlite … session-stats-repository.spec.ts` | 1 suite, 63 passed, 0 failed |
| `npm run verify -- --related -p @ptah-extension/persistence-sqlite,@ptah-extension/usage-analytics` (`.ptah/tmp/live-fix2-related.log`) | 2 tasks, 2 succeeded, exit 0 |
| `npm run verify -- -t lint,typecheck -p <same>` (`.ptah/tmp/live-fix2-lint-tc.log`) | 4 tasks, 4 succeeded, exit 0 |
| `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` | 0 unsuppressed sites, exit 0 |
| `node scripts/check-home-paths.mjs --all` | exit 0 |

The first summary-spec run failed to compile (TS18048: `summary.topSessions` is possibly undefined). After an optional-chain fix it passed.

### Decision

- **Attach the cost through the existing analytics-override mechanism.**
  - Options: mutate the folded ledger facts and the top-session rows afterwards, or add an override before the ledger SQL reads.
  - The override path already prices unpriced rows by `rowId` and `revision` in every ledger view (facts, top sessions, repository totals). That keeps one session row with no double tokens.
  - Reversible.
