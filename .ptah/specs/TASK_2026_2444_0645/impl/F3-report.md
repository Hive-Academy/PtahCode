# F3 report: coverage contract through the usage import

Batch F3 of TASK_2026_2444_0645. Specification: design note revision 3, sections 2.5, 2.6, 2.7.
Thread fixed by the contract: `apps/ptah-electron/src/activation/usage-import-start.ts:93`
("Report incomplete usage import when Electron omits roots"). Coverage is now data on the wire and
in the source port, not an `onSkipped` side channel.

No commit, no push, no `npm run verify`, no `nx`. Only focused checks ran.

## Changes (all under `libs/backend/usage-analytics/src/lib/`)

### `usage-reconciliation.types.ts`
- `:1` imports `CodexImportCoverage` and `CodexRootListing` from `@ptah-extension/auth-providers-tokens`.
- `:73` the local `CodexImportRoot` interface is deleted. The three types are re-exported from
  `auth-providers-tokens`, so one declaration exists. `homePath?` comes from that declaration.
- `:81` `listCodexRoots(): Promise<CodexRootListing>`. The `onSkipped` callback is removed.
- `:86` NEW optional `claudeRootCoverage?(): Promise<CodexImportCoverage>`. It lets a host give the
  Claude coverage to a reconciliation pass without a change to `listClaudeRoots()`. A host without
  it means complete. See open item 2.

### `import-worker/usage-import-worker-protocol.ts`
- `:30` the strict Codex root record accepts `homePath` (optional, absolute, max 4096). A relative or
  empty `homePath` is refused. Unknown keys are still refused.
- `:34-47` `usageImportCoverageSchema` and `usageImportRootCoverageSchema`
  (`{ claude, codex }`, strict, each key defaults to `'complete'`), and `COMPLETE_ROOT_COVERAGE`.
- `:56` `usageImportRootsSchema.coverage` defaults to complete for both providers. `init` (extends
  it) and `roots` both carry it. The `.max(64)` caps are unchanged.
- `:59-77` host-facing types `UsageImportRoots` and `UsageImportInitPayload` are now `z.input`
  (coverage optional), so the current Electron host still compiles. NEW `ParsedUsageImportRoots`
  and `ParsedUsageImportInitPayload` (`z.output`, coverage always present) for the worker side.
- `toCodexImportRoot` is unchanged in behavior: a plain string gives
  `{ root, accountRef: 'ambient', routeFingerprint: '' }` with no `homePath`.
- `:86-120` NEW `toUsageImportRoots(claude, codex)`. It drops a root that the wire schema refuses,
  truncates a list longer than `MAX_IMPORT_ROOTS`, keeps an already partial listing partial, and
  strips record fields the strict wire schema would refuse (`toWireCodexRoot`, `:97`). Each case
  marks only that provider `'partial'`. The Electron lane can replace the truncation loop at
  `usage-import-start.ts:85-95` with this one call.

### `import-worker/usage-import-worker-client.ts`
- `:74` `rootsKey` includes `[coverage.claude, coverage.codex]`, so a coverage change is sent when
  the root array did not change.
- `:82` `toRootsMessage` sends `coverage` with every `roots` message. `init` sends the parsed payload,
  so it always carries explicit coverage.
- `:124`, `:233` the client keeps the roots that the running worker holds (`sentRoots`).
- `:320-336` refresh failure branch (required review item): it still logs at warn, keeps the
  previous roots, and now resends them with `{ claude: 'partial', codex: 'partial' }`. A later
  successful re-check gives a new key and restores complete coverage. A repeated failure sends
  nothing new.
- `:341` `sendRoots` is the one place that compares keys and posts `roots`.

### `import-worker/usage-import-worker-runtime.ts`
- `:56` NEW `UsageImportRootsSnapshot` (`claudeRoots`, `codexRoots` normalized, `coverage`).
  `UsageImportRootsHolder.current()` returns it.
- `:68`, `:73` NEW `codexRootListing(snapshot)` and `claudeRootCoverage(snapshot)`. The Electron
  composition can wire `listCodexRoots: async () => codexRootListing(roots.current())` and
  `claudeRootCoverage: async () => claudeRootCoverage(roots.current())`.
- `:131`, `:181` roots and coverage are swapped together on `init` and on every `roots` update. A
  `roots` message without coverage means complete. An invalid message keeps the previous state.

### `collectors/import-collector-ids.ts`
- `:22` NEW `ROOT_LISTED_PROVIDER_SOURCE_IDS = { claude: 'claude-ledger', codex: 'codex' }`, with
  `RootListedProvider` and `RootListedSourceId`. Claude and Codex stay out of
  `IMPORT_STATUS_PROVIDER_IDS`; their coverage is keyed by name, never by collector index.

### `usage-source-gating.ts`
- `:129` NEW `RootListedCoverage` type, `:132` `mergeCoverage` (partial wins), `:137`
  `rootListedCoverageBySourceId`. `planProviderReads`, `GATED_PROVIDER_IDS` and replay filtering
  are unchanged.

### `usage-summary-status.ts`
- `:70` NEW `PARTIAL_COVERAGE_REASON`.
- `:82` NEW exported `rootListedProviderStatus(sourceId, row, hasRows, coverage)`.
- `:100` the old `importedProviderStatus` body moved into `importStatusRowStatus`, which takes the
  coverage. `importedProviderStatus` passes `'complete'`, so the import collectors behave as before.
- `:112` partial coverage outranks a stale complete result: an `importing` or `caught-up` row with a
  previous caught-up timestamp and zero malformed records renders `partial`
  (`reasonCode: 'importing'`, `severity: 'actionable'`). A partial cycle is never reported
  `missing`. A durable `error` keeps its own reason. No new persistent status: `partial` is a
  summary-level value only. The caller must pass the coverage of the last cycle, not of the live
  listing, so a recovered listing does not hide a partial cycle.

## Tests added

`import-worker/usage-import-worker-protocol.spec.ts` (for both `init` and `roots`):
- a record with `homePath` parses; a relative `homePath` and an empty `homePath` are refused;
- a payload with no coverage defaults to complete for both providers;
- a coverage object with one key defaults the other key to complete;
- an unknown coverage value and an unknown provider key are refused;
- `toCodexImportRoot`: a plain string normalizes to ambient with no `homePath` property; a record
  keeps its `homePath`;
- `toUsageImportRoots`: complete case; Claude truncation and Codex truncation each mark only their
  own provider partial; a dropped Claude root and a dropped Codex root (relative string, relative
  `homePath`) each mark only their own provider partial; a partial input stays partial; extra
  record fields are stripped and the result passes the wire schema.

`import-worker/usage-import-worker-client.spec.ts`:
- `re-sends roots when only the coverage changes` (unchanged array, new key, sent; back to complete
  is sent too);
- `marks both providers partial and keeps the previous roots when a re-check throws` (partial sent
  with the previous roots; a second failure sends nothing; a later success restores complete).
- Existing expectations now include the explicit `coverage` on `init` and `roots`.

`import-worker/usage-import-worker-runtime.spec.ts`:
- `preserves coverage through init and roots updates and exposes it to the pass` (including an
  older host `roots` message without coverage);
- `keeps the previous roots and coverage when a roots message is invalid`.
- The real-service fixture now wires `listCodexRoots` through `codexRootListing`.

`usage-summary-status.spec.ts` (NEW file, see open item 3), for both `claude-ledger` and `codex`:
- partial coverage does not render complete with a previous caught-up timestamp and zero malformed
  rows; the same row renders complete after a covered cycle; partial with malformed records;
  never `missing` when partial; `error` keeps its reason; first cycle is importing;
- coverage maps by provider name independently for Claude and Codex; `mergeCoverage`;
- replay filtering is unchanged (Claude and Codex are never gated).

All fixtures use `/tmp/...` or `resolve('synthetic/...')` paths. `node scripts/check-home-paths.mjs`
on all changed files: exit 0.

## Commands and results

1. `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath <protocol.spec> <client.spec> <runtime.spec> <usage-summary-status.spec> <usage-source-gating.spec>`
   - `PASS` protocol spec, client spec, `usage-source-gating.spec.ts`.
   - `FAIL` (suite did not compile) `usage-import-worker-runtime.spec.ts` and
     `usage-summary-status.spec.ts`: ts-jest type-checks imported files of other lanes.
     The runtime spec imports `usage-reconciliation.service.ts` (`:530` TS2488). The summary-status
     spec imports `usage-summary-status.ts`, which imports `sources/codex.source.ts` (`:52` TS2554,
     `:54` TS2488). These are the expected transition errors.
   - `Tests: 90 passed, 90 total` in the 3 suites that compiled.
2. To execute the two blocked suites now, I used a temporary config with ts-jest diagnostics off
   (`.ptah/tmp/f3-jest-nodiag.config.js`, git-ignored, same preset and tsconfig):
   - `usage-summary-status.spec.ts`: `Tests: 17 passed, 17 total`.
   - `usage-import-worker-runtime.spec.ts`: `Tests: 6 failed, 16 passed, 22 total`. All 6 failures
     are the 6 tests that use `realServiceFixture`, which runs the real, not yet migrated
     `UsageReconciliationService`. It still iterates `await this.sources.listCodexRoots()` as an
     array (`usage-reconciliation.service.ts:530`), and the log shows
     `TypeError: (intermediate value) is not iterable`. Both new coverage tests pass
     (`-t coverage`: `2 passed`). These 6 tests pass again when the reconciliation lane reads
     `listing.roots`.
3. `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json` — exit 2, only:
   - `sources/codex.source.ts(52,124)` TS2554 Expected 0 arguments, but got 1.
   - `sources/codex.source.ts(54,25)` TS2488 `string[] | CodexRootListing` is not iterable.
   - `usage-reconciliation.service.ts(530,25)` TS2488 `CodexRootListing` is not iterable.
   Zero errors in F3 files.
4. `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json` — exit 2, only the
   3 errors above plus errors in specs of other lanes that still mock the old array contract:
   - `sources/codex.source.spec.ts` lines 83 (TS2322, TS7006), 96, 111, 148 (TS2322);
   - `usage-reconciliation.spec.ts` lines 85, 95, 106, 120, 130, 150, 161, 181, 203, 216, 232 (TS2345);
   - `usage-summary.service.spec.ts` line 1268 (TS2322).
   Zero errors in F3 files.
5. `npx eslint <11 changed files>` — exit 0, no findings. (The only output is the usual
   "No cached ProjectGraph is available" warning, so `@nx/enforce-module-boundaries` was skipped.
   No new library edge is added: `auth-providers-tokens` is already a dependency.)

## Expected transition errors left for other lanes

- `sources/codex.source.ts:50-56`: drop `onSkipped`, read `listing.roots` and `listing.coverage`,
  and widen `normalizeCodexImportRoot` to keep `homePath` (design 2.5).
- `usage-reconciliation.service.ts:527-530`: read `listing.roots`; carry `listing.coverage` and
  `sources.claudeRootCoverage?.()` into the cycle state (use `mergeCoverage`), and do not mark a
  partial cycle caught-up or advance the watermark (design 2.6).
- Specs: `codex.source.spec.ts`, `usage-reconciliation.spec.ts`, `usage-summary.service.spec.ts`
  mock `listCodexRoots` with an array.
- Outside this project (not checked here; owned by the Electron lane):
  `apps/ptah-electron/src/usage-import/usage-import-worker-composition.ts:73` must return
  `codexRootListing(roots.current())`; `usage-import-start.ts:85-95` should build the payload with
  `toUsageImportRoots(...)` and send its `coverage`; `di/phase-2-libraries.ts:336` `onSkipped` must
  become the listing coverage. `cli-engine` callers of `listCodexRoots` must migrate as well.

## Open items

1. `src/index.ts` is not in my write set. Electron imports from `@ptah-extension/usage-analytics`, so
   the coordinator or the Electron lane must export the new public symbols from `src/index.ts`:
   `toUsageImportRoots`, `codexRootListing`, `claudeRootCoverage`, `UsageImportRootsSnapshot`,
   `ParsedUsageImportInitPayload`, `UsageImportRootCoverage`, and `CodexImportCoverage`,
   `CodexImportRoot`, `CodexRootListing` if the hosts want them from this library.
2. `claudeRootCoverage?()` on `ReconciliationSources` is my addition, because the brief requires
   Claude coverage independent of Codex but changes only `listCodexRoots`. It is optional and
   additive. If the coordinator prefers that `listClaudeRoots()` returns a listing too, that is a
   wider change across lanes.
3. `usage-summary-status.spec.ts` is a NEW spec file outside the listed write set. The brief requires
   the summary-status test case, and no other lane owns this new file.
4. The summary service (`usage-summary.service.ts`, other lane) must call
   `rootListedProviderStatus` for Claude and Codex with the coverage of the last cycle. That
   coverage is not persisted as a status (design 2.6). It must come from the saved continuation
   state that the reconciliation lane adds.
5. The client marks both providers partial on a refresh failure, because one `init()` call lists
   both providers and a failure does not say which one failed.
