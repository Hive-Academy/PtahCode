# Batch 1E · Pinned Pi worker

The Electron worker now runs the installed Pi 1.10.0 SDK. The scripted-host tests exercised both model traffic and all four tool proxies through the production protocol. Packaging remains unverified.

## Files and integration

| File under apps/ptah-electron | Change |
| --- | --- |
| src/di/pi/pi-worker.ts | Utility-process entry. Initializes private directories and a clean environment before dynamic Pi imports. Uses in-memory session state, an explicit model, an inert marker and a relay-backed fetch. Built-in tool definitions retain their argument schemas and delegate execution to the host. |
| src/di/pi/pi-worker.spec.ts | Runs the real SDK in a Node child using an Electron-shaped parent port and a scripted host. |
| tsconfig.pi-worker.json | Strict worker type-check configuration. |
| project.json | Adds the ESM worker target, its external packages and build/watch wiring. |
| package.json | Pins the three directly imported Pi packages in Electron’s runtime manifest. |
| electron-builder.yml | Adds the worker and its production dependency closure to the unpack rules and includes SDK resources. |
| scripts/validate-deps.js | Checks the emitted worker imports, manifest and lockfile pins during dependency validation. |
| src/config/pi-worker-packaging.spec.ts | Checks externalization, installed versions and unpack coverage of the installed dependency tree. |
| src/config/esm-bundle-gate.spec.ts | Registers the ESM entry in the existing bundle gates. |

The worker exports no TypeScript API. The runtime launches `pi-worker.mjs` and communicates over Electron’s parent port using 1D’s `PiChannel`. The first logical message is `open`. Ready echoes the native ID. Prompt, compact and steer have explicit admission responses. Inference and tool requests carry a turn ID and distinct request IDs. Each inference reply index, including the terminal index, receives a credit. Ping echoes the request ID. Cancellation releases relay and tool waiters before interrupted settlement.

## Coordinator actions

The root manifest and lockfile belong to the dependency PR. The requested root dependency lines are

```json
"@earendil-works/pi-ai": "1.10.0",
"@earendil-works/pi-coding-agent": "1.10.0",
"@earendil-works/pi-mcp": "1.10.0",
"cross-spawn": "7.0.6"
```

The lockfile must also resolve transitive `@earendil-works/pi-agent-core` to `1.10.0`. No root file was edited.

The host must pass the relay request body to 1C’s inference adapter with exactly one JSON serialization. Tests validate worker payloads with the adapter’s request preparation. 1D also needs to reconcile host revocation with frames already in flight when an interrupt crosses settlement. The worker ignores a cancel for its most recently settled turn. The scripted test checks that the next ping succeeds. The full host-runtime race remains an integration check. Both points were reported to the parent.

## Verification

Commands ran from the worktree root.

- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.pi-worker.json` passed.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-worker.spec.ts apps/ptah-electron/src/config/pi-worker-packaging.spec.ts apps/ptah-electron/src/config/esm-bundle-gate.spec.ts -t 'pinned Pi worker|Pi production worker configuration|ESM bundle discovery|worker wiring|worker-shaped target coverage'` passed. All 3 suites passed, with 38 tests passed and 50 outside the name filter skipped.
- `npx eslint apps/ptah-electron/src/di/pi/pi-worker{,.spec}.ts apps/ptah-electron/src/config/{esm-bundle-gate,pi-worker-packaging}.spec.ts apps/ptah-electron/scripts/validate-deps.js` passed with no warnings.
- `node --check apps/ptah-electron/scripts/validate-deps.js` passed. Executing the full validator can trigger a build and was outside this lane.
- Two attempts at Ptah changed-file diagnostics returned a compiler timeout. A focused Node invocation of TypeScript’s compiler API with the Electron spec configuration returned zero semantic diagnostics in the three changed specs.

The child tests cover streamed text, invalid arguments, host refusal, four parallel proxies, steering, interruption of a stream and pending tool, forced summary through the relay, and close with private-directory cleanup. Poisoned home, project and ancestor fixtures exercise discovery and extension isolation. The SDK saw private empty directories at its first import. Tests use a synthetic provider and no real key.

## Scope and remaining evidence

The child runs the TypeScript worker under Node with an IPC adapter. The static packaging tests inspect project configuration and the installed Linux package closure. No build or package command ran. Emitted ESM contents, packaged SDK resources, installed size, native optional dependencies on other platforms and launch through a packaged Electron utilityProcess remain unverified. The private directories and disabled discovery are application-level isolation. No OS sandbox was verified. Catalog and history integration belong to later phases.
