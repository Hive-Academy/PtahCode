# PR #1769 review fixes, round 3

1. The summary consumes billable Codex replay counts by workspace, account, native thread and timestamp. `usage-summary.service.spec.ts` keeps an unimported tail after a named replay. `provider-turn-queries.spec.ts` checks SQLite account, workspace and time boundaries.
2. Electron signals skipped homes through the root listing callback. `codex.source.spec.ts` verifies partial coverage with healthy named usage after an ambient failure.
3. Managed creation verifies parent identities, canonical containment and the created leaf before insertion. Linux creates through no-follow directory descriptors. `provider-account.service.spec.ts` swaps the provider parent immediately before mkdir on Linux and verifies no external directory or row remains. Other platforms use checked paths for mkdir and retain a race during the syscall. They were not tested here.
4. Ambient creation and provider changes reject conflicting named labels transactionally. `provider-account.store.spec.ts` checks both operations leave storage unchanged. Both auth fixtures now use Codex migration 97 because 96 repairs session organization.
5. Model lookup reports unreadable accounts separately and retains healthy evidence. `codex.source.spec.ts` checks a failed directory produces no conflict entry.
6. Fallback scans resolve rollout files and reject paths escaping the canonical sessions root. `codex.source.spec.ts` links a dated folder across accounts and verifies single attribution.
7. Summary revisions accept zero. `provider-account.schemas.spec.ts` parses a new account in a snapshot and rejects negative revisions.

## Focused checks

- Jest passed 329 tests in seven suites with --runInBand --coverage=false --runTestsByPath. SQLite passed 5, usage analytics 102, auth providers 146 and shared 76.
- TypeScript --noEmit passed nine configs covering Electron app and lib/spec for the four libraries.
- ESLint passed all 16 changed TypeScript files with zero errors. Warnings cover two long files and an unused rollbackError.
- No wide checks, commit or push. Changes remain local.
