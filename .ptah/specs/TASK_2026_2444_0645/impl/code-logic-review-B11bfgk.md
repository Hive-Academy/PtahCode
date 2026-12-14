# Code-logic review: B11b, B11f, B11g, B11k and merge `c8f6186e19`

Scope: `git diff c8f6186e19..HEAD` (4 commits) and the conflict resolutions in `c8f6186e19`.

## Verdict: REVISE

One Serious defect stops all Codex fallback reads in the two hosts. Two Moderate items must also be handled.

## Serious

### S1. `CodexSource` reads `<home>/sessions/sessions`

- Location: `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:89` and `:127`.
- The hosts give `listCodexRoots` entries that are already sessions directories:
  - Electron: `apps/ptah-electron/src/di/phase-2-libraries.ts:341` (`path.join(canonicalPath, 'sessions')`).
  - CLI: `libs/backend/cli-engine/src/lib/container.ts:752` (`selectedCodexUsageRoots()` returns `<home>/sessions`).
  - Reconciliation uses the same entry directly as the sessions directory.
- `CodexSource` now takes the same provider and appends `sessions` again.
- Proof: I ran a temporary spec with a rollout at `<home>/sessions/2026/10/20` and the root `<home>/sessions`. The result was `[0,{"status":"unavailable","reason":"Codex session store missing"}]`. I removed the spec after the run.
- Effects in Electron and CLI:
  - All Codex fallback usage disappears from the summary.
  - The model lookup for old `__unattributed__` ledger rows finds nothing, so these rows have no price.
  - The D-26 correction has no effect.
- The tests do not find this defect. `codex.source.spec.ts` and `usage-summary.service.spec.ts:1206-1260` give a home directory as `root`, which no host does.
- Fix:
  1. Define `CodexImportRoot.root` as the sessions directory in `CodexSource`.
  2. Use `home.root` at line 127 and `resolved.root` at line 89.
  3. Change the default at lines 46-47 to `path.join(<codex home>, 'sessions')`.
  4. Change the fixtures to give `<home>/sessions` as `root`.
  5. Add one test that uses the host shape (`selectedCodexUsageRoots()` or the phase-2 entry).

## Moderate

### M1. A non-owner ambient home counts a live turn two times until B7a, B7d and B8a are in

- Locations: `codex-chat-host-ports.ts:655-658`, `apps/ptah-electron/src/di/codex-runtime-composition.ts:901` and `lane-completion-outcome.ts:247`.
- No production code supplies `execution.usageRef`, `usageRefFor` or `info.codexAccount`. Thus each live chat turn and lane turn is stored as `'ambient'`.
- B11b and B11k now mark imported and fallback rows of a non-owner home as `ambient:<fp>`.
- `hasWorkspaceCodexRun` and the `sameAccount` predicate (`usage-analytics-sql.ts:124-130`) do not match the two values. The turn is counted two times.
- The model lookup also searches the `'ambient'` home for these live rows, not the current home.
- Condition: the user changes `CODEX_HOME` after the first ambient home claimed the legacy scope on the ledger.
- S1 hides the fallback half of this defect now. The import half is active.
- Fix: make B7a, B7d and B8a a merge condition for PR #1769, and record it in the PR. Then add one test from a non-owner live writer to the import. The current test at `usage-summary.service.spec.ts:1240` supplies `accountRef` by hand.
- Related: the CLI host still gives plain string roots, which become `'ambient'`, until B12. If CLI and Electron share one ledger, B12 must be in before release.

### M2. A registry error rejects the full root list

- Location: `apps/ptah-electron/src/di/phase-2-libraries.ts:328-347`.
- Only `resolver.resolve` is in the `try` block.
- `registry.distinctRoots()` can throw. Examples are an account store read error, an ambient path that cannot be checked and a missing credential revision.
- `usage-import-start.ts:85` calls this function in `init`. A rejection there stops the complete import start, which includes Claude. In the summary, the Codex source becomes unavailable.
- The old `selectedCodexUsageRoots()` did not throw.
- Fix: put the registry and resolver resolution and `distinctRoots()` in a `try` block. On an error, log a warning without paths and return `[]`. Do not return the ambient path as `'ambient'`, because that can pool accounts.
- Missing test: no spec runs this factory. Add cases for two homes, one resolver failure and one registry failure.

## Minor

- **m1.** `codex.source.ts:128`: a root without a `sessions` directory sets `partial = true`. A new named account with no sessions makes the Codex status `partial` on each summary. Ignore `ENOENT`, and set `partial` only for other errors.
- **m2.** `codex.source.ts:55`: for a duplicate root path, `CodexSource` keeps the last entry. Reconciliation keeps the first entry and logs a warning (`usage-reconciliation.service.ts:545-555`). Keep the first entry in the two places.
- **m3.** `phase-2-libraries.ts:342`: the `catch` block drops the error type. Add `error.name` or the `ProviderAccountStoreError` code to the log. Do not add the message or a path.

## Items checked with no finding

- **Concurrent sessions:** `usageRef` is a field of each session object (`codex-chat-adapter.ts:785-817`). The write reads it from that session (`:1187`). I found no shared state. A test covers two open sessions.
- **Billing:** `resolveBilling` does not set or clear `usageRef`. `ownerKey` stays API-key only.
- **Legacy owner:** `'ambient'` keeps the `codex:<thread>:0:<offset>` key. Other references add a prefix. I found no key collision.
- **Grouping:** the session and model keys are JSON tuples that include `accountRef`.
- **Secrets and paths:** the new logs contain no home path, account ID or credential. The tests use synthetic values.
- **Migration numbers:** each `0095` reference in `libs` and `apps` is for `0095_session_organization_origin`. The Codex tables use `0096`. `implementation-plan.md` (B2 row and "Data and migration") still shows `0095` for these tables. Add a short note there.
- **Merge resolutions:** `register-providers.ts` uses `CodexHomeAuthService.forHost`, which supplies the probe, the state storage and the key access. The spec imports and the migration list are correct.

## Verification limits

- I ran only the temporary probe spec for S1.
- I did not run the lane test suites, type checks or lint again.
- I did not run `npm run verify` or `nx`.
