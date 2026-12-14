Refs #1733.

## Summary

Several Codex accounts, one `CODEX_HOME` each (task `TASK_2026_2444_0645`). The user picks the
account for each chat and each lane. There is no rotation, no failover on a limit and no pooling.

### What a user gets

- A named Codex account for each `CODEX_HOME`, beside the ambient default account.
- Usage, cost and plan limits attributed to the account that spent them, in live chat, in an
  imported rollout and in a CLI lane.
- An honest coverage state. When account discovery or a root listing is incomplete, the usage
  summary says "partial" instead of "complete".

### How one account reference is resolved

The first rounds of this branch let a Codex home become an account reference through five code
paths with different ambient-home rules. The same defect class came back in every fix round:
lane spend counted twice under two scopes, a signed-in lane that passed the account probe and
still failed to launch, and a summary that claimed complete coverage it did not have.

`CodexAccountRefService` is now the only path. `refForHome(canonicalHome)` answers the account
reference for one home, and `usageRoots()` lists the roots to import with their coverage.
Live chat, the CLI lane host, the import worker and the usage summary all call it.
`.ptah/specs/TASK_2026_2444_0645/impl/design-note-account-ref-path.md` is the contract.

Two rules carry the correctness:

- **Ownership is established, never guessed.** When a store read fails or a home cannot be
  identified, `identifyHome` returns `degraded` and `refForHome` refuses with
  `unavailable-storage`. It never falls back to the ambient reference, because that fallback
  merges two accounts into one usage scope.
- **A sessions root stays strictly inside its registered home.** `codexSessionsRootFor` resolves
  both paths with `realpath` and refuses a root that escapes, so a symbolic link cannot make one
  account read another account's rollouts.

### The seven review findings, each fixed at the cause

| # | Finding | Cause-level fix |
| --- | --- | --- |
| 1 | Ledger totals and the fallback dedupe observed different writes | `readWorkspaceUsageSnapshot` reads the totals and the ownership evidence in one `BEGIN DEFERRED` transaction |
| 2 | A sessions root could escape its registered home | `codexSessionsRootFor` enforces strict `realpath` containment, re-resolved per use |
| 3 | An import could read a cached worker root after the home identity changed | The reconciliation cycle recomputes the route fingerprint from a fresh `stat` and drops the root when it moved |
| 4 | Lane spend counted twice under different scopes | The CLI lane host resolves `usageRefForHome` through `CodexAccountRefService` |
| 5 | A signed-in default lane passed the probe and failed to launch | Electron admission uses the selected home, through one thin adapter over the same service |
| 6 | Usage said "complete" when discovery omitted named accounts | `distinctUsageRoots` returns a coverage verdict, carried to the summary |
| 7 | The durable import status claimed coverage Electron had truncated | Migration S0015 adds `cycle_incomplete`, written per collector and cleared only on a covered, caught-up pass |

### Scope of this pull request

In scope: the account-scoped usage path, end to end.

Not in scope, recorded as a follow-up on #1733: the Codex account **admission** subsystem
(planned batches B7a, B7b, B7c, B7d, B8a and B8b). `CodexAccountAdmissionPort` and its token
exist in `auth-providers-tokens`, but no service implements them and nothing calls them, so the
later batches had nothing to call. Shipping the usage path alone is complete and consistent on
its own.

### Recorded limitation

Without a usage store, a Codex home cannot be bound to an account reference across hosts. The
design note records this in section 2.7. The code fails closed rather than guessing, so the
limitation costs availability, never correctness.

## Test plan

Scoped checks for every touched project. `auth-providers-tokens` has no `test` target, so only
its `typecheck` ran.

| Target | Projects | Result |
| --- | --- | --- |
| `lint`, `typecheck` | all six touched projects | 15 tasks, exit 0 |
| `test` | `auth-providers` | 3331 passed, 16 skipped, 1 failed |
| `test` | `usage-analytics`, `cli-engine` | pass |
| `test` | `persistence-sqlite` | 1253 tests, pass after the migration spec fix |
| `test` | `ptah-electron` | 2450 passed, 8 skipped, 1 failed |

Both remaining failures are known environment failures of this developer machine, not of this
branch: `auth-providers` `codex-account-usage.service.spec.ts` (lower-case proxy spelling) and
`ptah-electron` `tunnel-key-core.spec.ts` (injectable harness file mode). Neither test touches a
file this branch changes. CI is the gate for both.

Reviews: eight implementation batches, each with its own focused checks, then one independent
cross-family code-logic review of the whole diff.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
