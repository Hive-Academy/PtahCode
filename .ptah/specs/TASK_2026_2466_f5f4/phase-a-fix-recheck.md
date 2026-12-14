VERDICT: REVISE (3 defects)

## B3 — Defect 1. Rollback can reactivate a dormant permission

`config-rpc.handlers.ts:507-514` and `native-session-controls.ts:100-119,147-156`. The forward writes are ordered correctly, but fallback recovery starts both restores concurrently and native recovery follows the original insertion order. If disabling from enabled/plan to disabled/yolo persists the second value and then rejects, either path can restore enabled before plan, briefly exposing enabled/yolo. The inverse transition has the same risk when restoring a dormant level. Restore in safe order for the **previous** state and stop if the prerequisite restore fails. The native test observes the second write before mutation (`native-session-controls.spec.ts:102-125`). The fallback test rejects call two without persisting it (`config-runtime-controls.spec.ts:184-204`). Add post-mutation rejection tests that sample recovery in both directions. The CLI pair passed the ordering check. Its tests exercise post-write failures but assert only the recovered state (`agent-rpc.handlers.set-config.spec.ts:310-343`).

## S1 — Defect 2. Containment and identity can describe different files

`contained-read.ts:93-96,103-121`. A parent directory can change between the in-root realpath check and the path-based stat. Both stat and the later open can then resolve to the same outside file. The descriptor check runs before reading, but the identity it compares against already belongs to that outside file. Both discovery services use the new API. The replacement test at `contained-read.spec.ts:138-158` starts after identity capture, missing this interval. Bind containment to the opened object through a trusted root or verified descriptor path, and test a parent change before identity capture.

## S3 — PASS

Spot-checked `session-mcp-status.registry.ts:99,174-184`, `turn-change-set.store.ts:130` and `agent-rpc.handlers.ts:865,1024`. The classifications match. Both assertions in `permission-write-sites.spec.ts:859-870` require specific unmapped-site diagnostics absent from the old walker.

## S2 — Defect 3. URL userinfo detection misidentifies authority boundaries

`secret-shape.ts:8,13-15`. In a focused Node check, the URL parser recognized credentials in `https://user:two words@example.test/` while the pattern missed them. Conversely, the pattern flagged `https://example.test?contact=a@b.test` and `https://example.test#@team`, both credential-free. Parse URL candidates for userinfo and cover these cases through the scanner and provider projection. Field-name normalization passed.

## A3-1 — Defect 3 also affects provider displays

`remote-redactions.ts:31-33,55`. The shared rule forwards the credential-bearing example above unchanged and hides both harmless examples. No separate defect found in the transform or handling of static masked labels.

## M2 — PASS

`remote-response-secrets.spec.ts:107-114,208-213` pins the complete authentication-status failure envelope message for the missing-provider fixture. An unrelated generic failure no longer satisfies it.

Review used current source, test inspection and an isolated Node URL check. No project suites were run.
