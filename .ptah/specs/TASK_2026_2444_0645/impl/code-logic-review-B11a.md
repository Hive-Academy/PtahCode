# Code Logic Review — B11a (TASK_2026_2444_0645, #1733)

Verdict: REVISE
Review family: claude (implementer: codex)

Scope: the uncommitted B11a diff in `libs/backend/usage-analytics` (types, reconciliation service,
reconciliation spec, `codex.source.ts` + spec). I read the full changed regions of the service
(scan, pending resume, discovery loop, `listRoots`, `listCodexRoots`, `completeCycle`, `scanFile`),
the plan rows R1-G (663-673, 777-810) and B11a (1035), the implementer report, and the host
bindings (`apps/ptah-electron/src/activation/usage-import-start.ts`,
`apps/ptah-electron/src/di/phase-2-libraries.ts:327`, `libs/backend/cli-engine/src/lib/container.ts:752`,
`usage-import-worker-protocol.ts`, `codex-rollout-usage.reader.ts:84`). The auth-providers and
auth-providers-tokens changes were ignored as instructed.

Score: 6/10. The core logic (normalization, root dedup, per-file account delivery, unchanged
persisted keys) is correct and tested. It is not 7-8 because the batch breaks the Electron type
check of a project its own batch row lists as a check project, and because the per-file dedup change
lets a symlinked file be attributed to the wrong account. It is not 4-5 because no defect causes
double counting or a change to existing keys or figures.

## Defects

### 1. Serious — Electron type check fails (TS2322) if B11a is pushed without B11c

- Location: `apps/ptah-electron/src/activation/usage-import-start.ts:85` (consumer of the widened
  `ReconciliationSources.listCodexRoots` at `libs/backend/usage-analytics/src/lib/usage-reconciliation.types.ts:79`).
- Evidence: `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` gives exactly one error:
  `usage-import-start.ts(85,5): error TS2322: Type '(string | CodexImportRoot)[]' is not assignable to type 'string[]'.`
- Failure scenario: a commit of B11a alone fails the Electron `typecheck` and `build` targets in PR CI.
  The pre-push hook runs the Electron `validate-deps` build gate, so a push of B11a alone is
  probably refused there. It is a compile error, not a runtime parse failure today: both hosts
  still return `string[]` (`selectedCodexUsageRoots()`), so at run time the worker schema
  (`usage-import-worker-protocol.ts:20-26`) still receives absolute strings and parses them.
- Proposed fix: do not push B11a without B11c. Land B11c (worker schema union + client root key
  with `accountRef`) in the same push. Do NOT add a temporary `.map(r => typeof r === 'string' ? r : r.root)`
  at `usage-import-start.ts:85`: that drops `accountRef` at the process boundary and pools named
  homes under `ambient` in the worker.

### 2. Moderate — a symlinked rollout file can be attributed to the wrong account

- Location: `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts:405` (per-pass
  `seen` key now includes `accountRef`), together with the path-only cursor at `:734`
  (`this.cursors.load(collector.sourceId, file)` with the canonical file path).
- Root dedup (`:525-556`) covers only an alias of the root itself. It does not cover a symlink
  below the root (a year/month directory or one rollout file in home B that points into home A).
- Failure scenario: home A (`profile-1`) and home B (`profile-2`) have distinct root realpaths.
  `B/sessions/2026/12` is a symlink to `A/sessions/2026/12`. Before B11a, `seen` was keyed by the
  canonical path, so the second visit in the same pass was skipped. Now the key is
  `[accountRef, canonical]`, so the same physical file is scanned under both accounts. The
  cursor is shared (path key), so there is no double count, but the bytes go to whichever root
  reaches the file first. Roots are visited in reverse lexical order, and a pass that resumes in
  the middle of a cycle starts with an empty `seen`. Thus new lines of one physical file in home A
  can be imported under `profile-2`. After B11b these become `codex:profile-2:...` keys and
  ledger rows. This breaks the guard "no pooling of usage across accounts".
- The `accountRef` in the `seen` key buys nothing for the stated goal: equal thread ids in two
  homes are two different canonical paths and are already kept apart by the canonical key.
- Proposed fix: (a) restore `seen` to the canonical path only, and (b) make the attribution
  deterministic. Keep the canonical root realpath on each scan entry (it is already computed in
  `listCodexRoots`). For Codex, skip a file whose canonical path is not inside the canonical root
  of its entry, and log one path-free warning. Add a spec with a realpath mock that maps a file
  under root B into root A and expects one collector call with root A's `accountRef`.

### 3. Minor — a relative Codex root is now dropped where it was scanned before

- Location: `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:24` (`path.isAbsolute`
  refine), applied to legacy strings through `normalizeCodexImportRoot`.
- Failure scenario: `codexHomeDir()` (`libs/backend/harness-sync/src/lib/targets/mcp/codex-home.ts:51-52`)
  returns `CODEX_HOME` unchanged. A user who runs the CLI engine with a relative `CODEX_HOME` got
  Codex reconciliation (relative to the working directory) before B11a. Now the root is skipped
  with a warning, so Codex import stops in the CLI host. Electron is not affected, because the worker
  protocol already requires absolute roots.
- This is a contract choice (plan: "absolute path"), but it is a behavior change for a plain
  string. AC-41 asks for unchanged behavior for existing setups.
- Proposed fix: for a plain string only, resolve it with `path.resolve` before validation, or
  record this as an accepted decision in `decisions.md`. Keep records strict.

### 4. Minor — attribution of a partly read file can change account between passes

- Location: `usage-reconciliation.service.ts:334` (pending resume takes `accountRef` from the
  current root list by `root` string equality) and `:545-552` ("keep the first" in host order).
- Scenario A: the same root string gets a different `accountRef` between passes (for example
  `ambient` → `ambient:<fp>` when the B11b/B11e key-scope claim changes, or a host that reorders
  two accounts that share one physical root). The pending file, and every file with a saved
  cursor, continues from its path cursor under the new account. Lines before the cursor stay under
  the old account. There is no re-import and no double count, because the cursor is keyed by path.
- Scenario B (removed root): the pending Codex file is skipped (`:336`), the key loses `pending`,
  and the cursor stays. This is safe: the file is not imported under another account. If the root
  comes back under a new account, the remaining lines go to the new account.
- Proposed fix: no code change is needed in B11a. Record the rule "a file's account is the
  account of its root at read time, and the cursor is per path" in `decisions.md`. Make the host
  order of `distinctRoots()` stable (B11b/B4a), so that "keep the first" does not flip.

### 5. Minor — test gaps for the new failure paths

- Location: `libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts:81-160`.
- No test covers these paths:
  - the pending Codex file whose root is no longer configured (`:334-336` skip branch);
  - a missing root (`isMissing` → `normalize` fallback at `:542`), and a non-missing realpath error
    that drops the root (`:537-540`);
  - legacy single string order and the unchanged discovery key root.
- Proposed fix: add these three cases. The removed-root case must assert that the collector is not
  called, and that the saved key keeps `root` and `file` without `pending`.

## Answers

### 1. Single string root: same behavior?

Mostly yes. The persisted keys are unchanged:
- The discovery key stores the configured root string, the same as before (`:404`, `:419`).
- The cursor key is `(sourceId, canonical file path)` (`:734`). The `accountRef` is not part of it.
- The root order is the same: the comparator at `:376` uses UTF-16 code unit order in reverse,
  the same as `.sort().reverse()`.
- The listed root is the configured string, not its realpath. Thus `startAfter` and `listCodexFiles`
  receive the same values.
- The `seen` key changes its format only in memory (`JSON.stringify(['ambient', canonical])`). The
  dedup result for a single root is the same.

Thus an upgrade does not re-import or skip existing files. The differences are:
- The collector now receives a 4th argument, `{ accountRef: 'ambient' }`. The current 3-argument
  collector ignores it.
- There is one extra `realpath` call for each root in each pass.
- A duplicate string is now listed once (no data effect).
- A relative string is now dropped (defect 3).
- A root with a non-missing realpath error (for example EACCES or ELOOP) is now dropped with a
  warning. Before, it failed in the listing `catch` with "root scan failed". For Codex (index 1)
  neither path changes the import status, because `completeCycle` handles only index >= 2.

### 2. Two homes with an equal thread-id file

Yes, at the B11a boundary. The two files have different canonical paths, so `seen` and the cursor
keep them apart. The collector receives two calls with different `accountRef`. The test at spec
`:94-103` proves this. The current collector (`codex-rollout-usage.reader.ts`) still builds
`codex:${threadId}:0:${lineOffset}` and ignores `accountRef`. Thus, until B11b ships, the ledger
merges the two homes' equal keys. This is the planned B11b dependency, not a B11a defect. B11a
must not ship to users without B11b.

### 3. Dedup by realpath

- The same root twice → listed once (spec `:105`).
- The same physical root under two `accountRef` values → the first in host order is kept, and the
  conflict is logged once while it is present (spec `:115`).
- A symlink alias below the root can attribute one account's file to another account (defect 2).
- A missing root is not dropped: it is kept with its configured path, and `normalize(root)` is its
  dedup key.
- A non-missing realpath error drops the root for that pass, with a path-free warning. Its
  cursors stay. This is transient, and the root comes back on the next pass that can resolve it.

### 4. Pending-file resumption when the root list changes

- A removed root: the pending file is skipped, and it is not imported under another account
  (`:334-336`).
- A root that is re-pointed to a different `accountRef` with the same root string: the remaining
  bytes go to the new account, from the path cursor. There is no re-import and no double count
  (defect 4).
- An alias that lost the conflict: its root string is not in the list, so the file is skipped.
  The kept root reads the same physical file through its own path, from the same path cursor.

### 5. Validation

- `root`: native `path.isAbsolute`. On Windows this accepts drive and UNC paths, and also rooted
  `\x` paths (consistent with the worker protocol). There is no length limit. The worker protocol
  has a limit of 4096. A missing limit is harmless in-process.
- `accountRef`: 1..128 characters, any characters (it may contain `:`, which the plan uses for
  `ambient:<fp>`).
- `routeFingerprint`: `^[0-9a-f]*$` (empty or lower-case hex, no length check).
- Invalid entries are skipped. The diagnostics at `:532`, `:539` and `:549` are fixed strings with
  no path, `accountRef` or error object. No new path information leaks.

### 6. Host compatibility

- Providers that return `string[]` still satisfy the port: cli-engine and phase-2 compile
  (`cli-engine` lib tsc passed).
- `usage-import-start.ts:85` is a compile error (TS2322) in `apps/ptah-electron/tsconfig.app.json`
  today. It is not a runtime failure, because every host still returns strings and the worker
  schema parses them.
- If B11a ships alone, the Electron `typecheck` and `build` targets fail in CI and probably in the
  pre-push build gate (defect 1). If someone bypasses this with a cast, it works at run time
  only while every root is a string. The first `CodexImportRoot` record would then fail the
  worker `init` or `roots` parse, and the whole import worker would stop.

## What I ran

| Check | Result |
| --- | --- |
| `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath usage-reconciliation.spec.ts sources/codex.source.spec.ts` | 2 suites, 69 tests passed |
| `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json` | 0 errors |
| `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json` | 0 errors |
| `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` | 0 errors |
| `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | 1 error: TS2322 at `usage-import-start.ts:85` (defect 1) |
| `npx tsc --noEmit --project apps/ptah-electron/tsconfig.usage-import-worker.json` | 113 errors, all in `vscode-core` / `agent-generation` shim types. None are in usage-analytics or usage-import. This config is not a standalone type-check target, so the result is not evidence for or against B11a. |

I did not edit source files and did not run Git write commands. Logs are in `.ptah/tmp/b11a-review-*.log`.

## Decisions

- Defect 1 is rated Serious, not Blocking. It is a sequencing issue that B11c resolves, and the
  coordinator can avoid it if B11a and B11c land in one push. Reversible.
