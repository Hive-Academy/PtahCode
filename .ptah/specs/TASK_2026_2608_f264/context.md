# Context: startup-hardening spec timeout on slow CI runners

## Problem

`code-execution.startup-hardening.spec.ts` failed in CI with `Execution timeout (20000ms)`.
The suite took 113 s on a runner (25 s locally). Different cases of the same suite failed in
different runs, so the suite sat near its limit.

## Cause

- A run with a real execution process costs 54-71 ms. Process start and probe are not the cause.
- Five cases (`setTimeout`, `setInterval`, `clearTimeout`, `clearInterval`, `console.log`) use 40
  rounds. Each round recurses until the stack is full (about 33,000 frames). Every frame caught
  the same re-thrown error and ran `bad(e)` (four routes, one reads `e.stack`). That was about
  1.32 million checks for each case. These five cases took 3.4-3.8 s each locally, about 18 s of
  23 s.
- The cost is CPU work in the test code, so it grows with the slowness of the runner. About 5.3
  times slower reaches the 20 s run limit of one case.
- This is a test problem. A normal script does not run a full-stack loop, and the start costs
  about 60 ms. The product limit is not changed.

## Change

Test only. No product file changes.

- Full-stack cases of `code-execution.startup-hardening.spec.ts`: the same error object passes up
  through every frame, so a check of every frame ran 1.32 million times for each case. Now each
  distinct error gets:
  - Checks near the full stack. A check counts only if it ran to the end (`starved` counts a
    swallowed stack overflow). The first 64 checks that count are made while the error unwinds
    from the bottom, then one check at each depth that is a multiple of 1024. A check that did not
    count runs again in the next frame up.
  - One check with free stack. Each error is kept without a call (in a list with its size set
    from the start), and `drain()` checks all kept errors after the stack has unwound, in each
    round.
  - The map methods are taken with `Function.prototype.call.bind` before any test code runs, and an
    error is told apart by identity only.
  - Rounds, the `strict` rule and every assertion stay.
- `lane-stderr-redaction.spec.ts`: the 250 ms limit stays. Each case runs three times and the best
  time is tested, so one stall (305 ms was seen once, normal 0-2 ms) does not fail it. A raise of
  the limit to 1000 ms was rejected: the old quadratic version (commit 893fab6037) takes about 500
  ms on the input "a quote then many secret words", so 1000 ms would not catch it. With the best
  of three, that old version still fails with 502 ms.

## Measurements (focused run, `taskset` on 2 CPUs with 6 busy loops on them)

| Run | Suite wall time | Slowest case | Result |
| --- | --- | --- | --- |
| before 1 | 122.9 s | 19.8 s | pass |
| before 2 | 124.3 s | 20.05 s | 2 cases fail with the 20 s limit |
| before 3 | 124.6 s | 20.05 s | 1 case fails with the 20 s limit |
| after 1 | 43.8 s | 4.7 s | pass |
| after 2 | 43.6 s | 4.6 s | pass |
| after 3 | 43.9 s | 4.8 s | pass |

Without load: 25.2 s before, 9.0 s after.

## Mutation proof (not committed)

In `sandbox-child-source.ts`, `throw hostFailure(e)` of one helper was replaced by `throw e`.
clearTimeout, clearInterval and console.log: three runs each, the same result every time. setTimeout and setInterval: one run each.

| Case (line) | Old spec | New spec |
| --- | --- | --- |
| setTimeout (74) | fails | fails |
| setInterval (80) | fails | fails |
| clearTimeout (77) | passes 3 of 3 | fails 3 of 3 |
| clearInterval (83) | passes 3 of 3 | fails 3 of 3 |
| console.log (89) | passes 3 of 3 | passes 3 of 3 |

A mutation of `hostFailure` itself (`return failure`) passes for all five cases in both versions.
The `console.log` case does not detect the removal of its own protection, before or after this
change. The new version is not weaker than the old one for any case. This is a gap in the old
test, left for a follow-up.

The `hostFailure` mutation passes because `return failure` adds a call frame that overflows first
and hides the host error. So the cases prove that a catch does not rethrow a host error directly.
They do not prove that the body of `hostFailure` is correct. This gap and the `console.log` gap are
follow-ups.

## Review

One code-logic-reviewer checked three versions. Version 1 (one check for each object) had a Major
finding: the first check could run out of stack and pass. Version 3 (this one) has no Critical or
Major finding. Its two Minor points are fixed: the list has a fixed size, and the comment on
`e.stack` is reworded.
