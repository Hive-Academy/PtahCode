## Changes

The namespace reads the resolver context for the matching route, phase and lane. It forwards host facts on both spawn paths and combines the resolver alternative with the process manager's effective facts. Its resume lookup reads the newest matching native session record, optionally filtered by CLI.

The process manager records the resolved model and effort before launch and echoes the facts from the lane record. The outcome writer forwards route ID, phase ID and calibration and gives the host source precedence.

## Result paths

| Entry point (original line) | Result |
| --- | --- |
| `spawn` (764) | Admits the request and forwards the execution result. |
| `executeSpawn` (816) | Forwards the launch result. Admission and launch errors reject. |
| `doSpawn` (867) | Delegates the system CLI launch. |
| `doSpawnSdk` (1376) | Uses the resolved system model and effort for routed facts. |
| `spawnFromSdkHandle` (1768) | Uses the handle metadata for routed facts. |
| Shared handle registration (1903), running result (2229) | Adds routing only when the lane record has host facts. Refusals and failures produce no successful result. |

## Tests

`agent-namespace.builder.spec.ts` covers resume delegation, known and unknown sessions, source and calibration, preserving the effective model returned by the manager and the resolver's alternative, hostless routing and refusal. The antigravity namespace case mocks the process manager's resolved saved model.

`lane-completion-outcome.spec.ts` exercises host source precedence and checks route ID, phase ID and calibration with explicit null fields.

## Verification

Both Jest commands ran with `NODE_OPTIONS=--max-old-space-size=6144`, `--runInBand`, and `--coverage=false`.

```text
vscode-lm-tools (agent-namespace.builder.spec.ts, spawn-route-resolver.spec.ts)
Test Suites: 2 passed, 2 total
Tests:       149 passed, 149 total
Snapshots:   0 total
Time:        49.685 s

cli-agent-runtime (lane-completion-outcome.spec.ts, agent-process-manager.spawn-effort.spec.ts)
Test Suites: 1 failed, 1 passed, 2 total
Tests:       1 failed, 15 passed, 16 total
Snapshots:   0 total
Time:        107.206 s
```

TypeScript and ESLint tails:

```text
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
(no diagnostics)
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
(no diagnostics)
npx eslint [five changed TypeScript files]
5 problems (0 errors, 5 warnings)
```

Encoding check output for every edited source and spec:

```text
libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts head non-ascii lines 6 missing now 0 new non-ascii lines 0
libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts head non-ascii lines 29 missing now 0 new non-ascii lines 0
libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts head non-ascii lines 51 missing now 0 new non-ascii lines 0
libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts head non-ascii lines 3 missing now 0 new non-ascii lines 0
libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Decisions

Kept the resolver alternative at the namespace boundary since the process manager already owns model and effort resolution. Kept the existing route-reader fallback for direct namespace callers.

Ptah tools and skill discovery were unavailable. Used native targeted searches and reads, the patch tool and the requested verification commands. No skill was assigned.

## Not done

The outcome store drops `routeId`, `phaseId` and `calibration` after the completion writer hands them to the recorder. The round-trip test reproduces this and remains red. The shared outcome record and `libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts` are outside the five-file write set. The coordinator needs to extend the outcome contract and persistence schema, then rerun this test. The decision-matrix target remains unverified.
