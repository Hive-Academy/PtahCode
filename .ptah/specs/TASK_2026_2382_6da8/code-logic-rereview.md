# Code Logic Re-review — TASK_2026_2382_6da8

## Verdict

REVISE

The scheduler preserves order and drains its workers, but a failed first preview can still release workers onto a cold cache. The failure-order test can pass without exercising out-of-order completion.

**Score 6/10.** The isolated success path and indexed worker queue are sound. The failed warm-up leaves a reachable version of the original race, and the watchdog masks a test regression. Both gaps can be fixed locally.

## Review family

Reviewer **codex**. Author **claude**.

## Findings

1. **Moderate — A failed first preview can leave the npx cache cold when workers start.** `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1412`, `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1479`, `libs/backend/rpc-handlers/src/lib/utils/skills-sh-cli.ts:106`. The RPC schema accepts any nonblank skill string. A malformed first name or a failed temporary-directory allocation rejects before the CLI starts. An npm bootstrap failure can also leave the cache cold. In every case, `previewAt` records the failure and resolves, allowing up to four later skills to start against the shared npx cache. The first error still wins, but the request waits for unnecessary work and can expose a later retry to shared-cache fallout. Short-circuit the rejected first preview after its cleanup. Add a case that rejects the first stage and proves peers never start. Once peers have been launched after a successful warm-up, preserve the current wait for all cleanup and input-order error selection.
2. **Moderate — The error-order test can pass solely because its watchdog releases blocked mocks.** `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc-skill-install.spec.ts:539`, `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc-skill-install.spec.ts:565`. With a serialized queue that still records errors and drains, `warm` completes, `second` waits, and `third` cannot open the gate. At two seconds the watchdog opens it. `second` hashes, fails and cleans up, then `third` fails and `fourth` cleans up. The test observes the same error identity, four calls and four missing directories. Even a first-observed-error policy would select the expected error in that schedule. Record the watchdog firing and fail the test if it fires. For direct evidence that the RPC waits for cleanup, hold a peer at a controlled gate and assert the RPC is still pending before releasing it. The current post-rejection stats can also pass if the removals finish before the stats run.

## Scheduler and watchdog trace

- **Zero skills.** The registered RPC rejects an empty array at `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.schema.ts:44`. If the scheduler were reached with zero names, it would skip the first call, create zero workers and map an empty result array.
- **One or two unique skills.** One skill completes in isolation and leaves a worker with no work. Two skills execute serially. The extra workers exit when the next index is out of range.
- **Five or more unique skills.** After the first preview settles, four workers start the remaining work. Five names produce one full group. Six or more reuse workers as they finish. The synchronous index claim prevents duplicates, and indexed writes preserve first-occurrence order after deduplication. `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1396`.
- **Failed first skill.** Its rejection occupies index zero. Remaining workers run and finish their cleanup, then the result map rethrows that first reason. The behavior is consistent with draining every scheduled preview. The first failure occurs before any peers are in flight, so the cleanup requirement also permits the short-circuit in finding 1.
- **First test.** The first stage bypasses the gate and completes. Four peers then enter the stage mock and the fourth opens the gate. A watchdog release cannot make a serialized or lower-cap scheduler attain a peak of four. Under unusually delayed I/O, the watchdog can release the gate first and the mock can still subsequently observe peak four, so a passing assertion does not certify which release fired. With the warm-up removed, the normal concurrent schedule starts a peer while the first stage is awaiting directory creation or writes, which fails the append-only `startedBeforeFirstDone` assertion even if the watchdog fires. That detection depends on filesystem scheduling because the first mock has no explicit hold. It also measures first-stage completion before the handler finishes hashing and cleanup. `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc-skill-install.spec.ts:500`.
- **Second test.** After `warm`, the third stage can open the gate and reject while the second and fourth are blocked. The second needs further filesystem work before its hash rejects. Under the intended schedule, it therefore fails later and wins by input index. The watchdog permits the opposite schedule described in finding 2. `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc-skill-install.spec.ts:539`.

## Five logic questions

1. **How does this fail silently?** The handler surfaces collected errors at `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1422`. The silent gap is in the second test, where the watchdog can stand in for a peer and still yield a passing result.
2. **What user action produces unexpected behaviour?** Reviewing several skills with an invalid or unavailable first skill on a cold cache can launch the remaining previews before returning the already known error. `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1412`.
3. **What input produces a wrong answer?** No wrong successful response found in this scheduler. Exact string duplicates retain the first occurrence, completions are written by input index, and validation and staging errors propagate. `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1396`.
4. **What happens when a dependency fails?** Staging rejection, unsuccessful staging, a missing or invalid staged directory, listing failure and hash failure enter the rejected result path. Staging failures clean up in the staging catch, and post-stage failures clean up in the preview finally. A cleanup rejection can replace the original error. `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1391`, `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1509`, `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1526`.
5. **What is missing from the requirements?** The warm-up contract needs an explicit failure branch. The earlier review permitted fan-out after the first attempt settles. A failed attempt can precede any CLI invocation, so settlement alone does not support the cache-safety assumption. `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:1410`.

## Decisions

- Prefer short-circuiting the first rejection over draining the remaining queue or retrying the first stage. Index zero already determines the RPC outcome, and no peer has started. This is a reversible scheduling change. Preserve draining for failures after fan-out.

## Verification

- Reviewed the working-tree diff, the two scoped files, the request schema, the CLI spawn path and the prior Moderate finding. `ptah_search_files` returned zero task-document hits and `ptah_inspect` does not support a full diff, so task-file discovery and the full diff used native read-only commands.
- The authorized focused Jest run passed all 23 tests. The CLI is mocked. The watchdog and warm-up-removal analysis is a source trace with no mutation of the code or tests.
- Ptah diagnostics could not type-check the two files within its 1 GB memory limit. No Nx or verify command was run.
