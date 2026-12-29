# Batch 1F · Launch order

Pi chat start, continue and activated resume skip the Claude account gate, MCP listener check, port lookup, subagent registration and caller MCP override preparation. A fresh start reads the same workspace active-provider resolver used by execution admission. A resumed chat reads the persisted binding and uses admission’s native identity projection, including its original billing evidence. This adds one early metadata read on native-capable hosts. Admission still runs at its original point and must agree with the early provider and Pi profile before dispatch. Fresh launches also recheck the current workspace selection after admission resolves.

## Files and integration

- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` carries the early provider through launch and shared resume preparation. The existing account and MCP timing stages, readiness warning, slash routing and handler-entry deadline stay on the other-provider paths.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session-provider-profile.spec.ts` covers Pi, Claude, Codex and Antigravity ACP through the public RPC service methods. It records call order, exercises Pi with the listener up and down, changes the workspace selection independently of stored session identity, and tests races in both directions. A further case switches the workspace while a fresh admission is completing with an older snapshot.
- Exported signatures and coordinator ports have no changes. No additional implementation file was needed.

The brief identifies the service’s override builder as user-server resolution. In this checkout it passes through caller overrides. The service tests spy on that method. The downstream user-server option access is covered by the existing provider-host start-options suite.

## Verification

The following commands ran in the worktree, one at a time, under `node scripts/verify.mjs --exec --task <name> --`. Paths below use shell brace expansion.

```bash
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-session-provider-profile.spec.ts
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/{chat-session-provider-profile,chat-continue-slash-before-resume,chat-session-resume-activate,chat-admission-timing,chat-continue-codex-resume-once,chat-carry-over.provider-session}.spec.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-start-options.spec.ts
npx eslint libs/backend/rpc-handlers/src/lib/chat/session/{chat-session.service,chat-session-provider-profile.spec}.ts
```

The first Jest run passed 46 tests. The seven-suite run passed 190 tests and the final run passed all 191, including the history-only read of a legacy binding that needs repair. Both ESLint runs exited 0 with one existing service file-length warning. Jest used scripted providers and mocked adapters. Live Electron and real model sessions were outside this batch.

The initial two-file Ptah compiler diagnostic was clean. Later requests returned a pending compiler check after the tool timeout. The fallback `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` ran under the same verification lock and exited 0 on the final service and spec.

## Coordinator change

The provider agreement check now applies only when the early or the admitted provider is Pi. The lane version also refused changes between other providers, which changed their behavior. A regression test covers this.
