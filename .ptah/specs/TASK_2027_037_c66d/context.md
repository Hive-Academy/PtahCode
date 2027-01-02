# Faster local verification

Short checks previously shared two slots and a 30-second delay with long builds.
In the recorded workload a focused Jest command ran for a median of 3 seconds
after waiting 140 seconds. Give explicitly selected, narrowly scoped commands
their own two slots. Limit heavy work to three slots across worktrees.

Keep the existing heavy ticket format and slot paths. Test admission under
memory pressure, queue fairness, stale holders, mixed clients and rejection of
broad commands from the light pool. Use private lock directories for tests.

## Local checks and CI

Keep the push hook and all checks. Leave full affected builds, tests, lint and
type checks to PR CI after focused local verification. The main CI workflow
excludes some paths and other target branches. It cannot replace every local
check on every push.

| Local check              | PR coverage and recommendation                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Fast preflight guards    | CI checks the same invariants. Task metadata also has a separate workflow. Keep fast local feedback.                             |
| Whole-tree guard specs   | Both use the shared list in `tools/ci/whole-tree-specs.mjs`. Keep reuse of a clean committed preflight result for the same HEAD. |
| Electron dependency gate | Both use affected `validate-deps`. Consider moving only after equivalent coverage is guaranteed for every relevant ref and base. |
| Related tests            | CI runs affected projects with coverage. It does not run the same Jest selection. Keep related tests for the local edit cycle.   |
| Lint and type checks     | CI runs affected lint and sharded type checks. Keep focused checks for changed files and projects.                               |

Run the standalone Node tests for the verification arguments and lock locally.
They are outside the affected Nx project graph.
