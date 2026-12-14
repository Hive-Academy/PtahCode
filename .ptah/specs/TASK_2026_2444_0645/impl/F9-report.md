# F9 whole-diff fixes

## Write set

- `libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.ts:1,5–15` Resolve the home first. Only ENOENT from lstat of its sessions entry returns undefined. Preserve strict containment.
- `libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts:1,20–37` Cover absent sessions, a vanished home, a dangling link and a regular file.
- `libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.ts:34` Skip absent entries before resolving account references.
- `libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.spec.ts:126–132` Verify a two-home listing keeps complete coverage and only the existing root.
- `apps/ptah-electron/src/di/codex-usage-roots.ts:101` Skip absent entries before reference lookup and deduplication updates.
- `apps/ptah-electron/src/di/codex-usage-roots.spec.ts:159–170,199–205` Verify a launched home is skipped until sessions appears. Retain partial coverage for a dangling link.
- `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts:536–544` Reject an empty fingerprint before resolving the root and always compare physical identity for a supplied home.
- `libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts:193–209` Check direct refusal, no discovery or import, and incomplete status. Keep the retargeting test on a valid fingerprint.
- `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.ts:31` Require a nonempty fingerprint with a home path in worker payloads.
- `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.spec.ts:38–42` Exercise both home-path cases for initialization and updates.
- `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:29` Enforce the same condition during source normalization.
- `libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts:28–32,99` Check both home-path cases and keep the escape fixture valid through parsing.
- `.ptah/specs/TASK_2026_2444_0645/impl/F9-report.md:1` Verification and handoff.

## Decisions

- A valid home before its first rollout has nothing to import. Skipping it preserves the incoming coverage. A missing home or dangling link still throws and both callers retain their partial-coverage handlers. The reader's `resolveCodexSessions` is unchanged because disappearance after listing is a failure.
- A regular file takes the existing success branch. Both lstat and realpath succeed, the resolved path is strictly inside the home, and the helper does not check file type. The explicit F9 contract preserves this behavior despite the review's assumption about non-directories.
- The existing lowercase hex field checks remain in place. Object refinements additionally require a nonempty value for a supplied home. Legacy strings and records without a home still accept empty fingerprints.

## Caller search

Repository-wide `ptah_grep` for `codexSessionsRootFor` before editing found 12 matches in five files. The only production calls are `libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.ts:33` and `apps/ptah-electron/src/di/codex-usage-roots.ts:100`. The other matches are the definition, its spec and the re-export at `libs/backend/auth-providers/src/index.ts:54`.

## Focused verification

All three projects used the requested `jest.config.ts` files. The final runs passed 180 tests in six suites. The separate Ptah diagnostics tool exceeded its 1024 MB limit on both the full write set of TypeScript files and the Electron spec alone. All six direct TypeScript checks completed successfully.

```sh
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.spec.ts
```

Exit 0. 2 suites passed, 17 tests passed. Node warned about ES module loading for the Jest config.

```sh
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.spec.ts
```

Exit 0. 3 suites passed, 150 tests passed.

```sh
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-usage-roots.spec.ts
```

Exit 0. 1 suite passed, 13 tests passed on rerun. The first run exited 1 with 12 passed and one obsolete assertion expecting partial coverage for absent sessions. That assertion now covers a dangling link.

```sh
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
```

Exit 0. No diagnostics.

```sh
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
```

Exit 0. No diagnostics.

```sh
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json
```

Exit 0. No diagnostics.

```sh
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json
```

Exit 0. No diagnostics.

```sh
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

Exit 0. No diagnostics.

```sh
npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json
```

Exit 0. No diagnostics.

```sh
npx eslint libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.ts libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.spec.ts apps/ptah-electron/src/di/codex-usage-roots.ts apps/ptah-electron/src/di/codex-usage-roots.spec.ts libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.ts libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.spec.ts libs/backend/usage-analytics/src/lib/sources/codex.source.ts libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts
```

Exit 0. No lint findings.

```sh
node scripts/check-home-paths.mjs libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.ts libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.spec.ts apps/ptah-electron/src/di/codex-usage-roots.ts apps/ptah-electron/src/di/codex-usage-roots.spec.ts libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.ts libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.spec.ts libs/backend/usage-analytics/src/lib/sources/codex.source.ts libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts .ptah/specs/TASK_2026_2444_0645/impl/F9-report.md
```

Exit 0. All 13 files passed.

## Open items

None.
