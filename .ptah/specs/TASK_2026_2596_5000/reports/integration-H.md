# Integration H (host): B5b-2 and B5c

Status: DONE. No commit was made. The complete flow did not run in the app.

## Files
- libs/shared: `rpc.types.ts` (18 names, export), `rpc/rpc-github-setup.types.ts` (`GithubSetupRpcMethodRegistry`, merged with `extends`), `rpc/rpc-workspace.types.ts` (AE1: temporary export removed), `messages/{message-constants,payload-map}.ts` (`GITHUB_SETUP_CHANGED`, `GITHUB_SETUP_PREFIX`, `isDesktopOnlyMessageType` replaces `isRemoteAccessMessageType`).
- rpc-handlers: new `handlers/github-setup-rpc.{schema,handlers}.ts`; exports, registration, capability `githubSetup`, manifest entry; `workspace-activation.ts` (Z3: Map) and its row in `permission-write-sites.spec.ts`.
- vscode-core `rpc-handler.ts` (prefix `github:`). remote-access: 18 `HOST_ONLY` rows, hub filter, gate and constants specs.
- cli-engine `expected-absent.ts`, `rpc-surface.spec.ts`; worker-host `docs/worker.md`.
- cli-agent-runtime: `di/tokens.ts` (service and main window tokens), `github-readiness.ts` and `github-setup.service.ts` (AK4 n1).
- Electron: `bootstrap.ts`, `phase-4-handlers.ts` (B5b-2 lines), `github-setup-composition.ts`, `rpc-host-profile.ts`, `replay-recorder.ts`.

## Behavior
- Each method first compares the calling window with the main window port (AK6). This also starts the observation of the window. Another window, a remote source, an internal source or no bound window gets `REMOTE_FORBIDDEN` before parsing.
- Bad params give `INVALID_PARAMS`. If the service cannot be built or throws, the method returns a refusal value. The log has the method and the error class only.
- HOST_ONLY: 180 before, 198 now. Counted by the gate spec.
- The push goes through `IpcBridge.captureWindowSender` directly to the owner document. It does not use the queue, the child windows, the remote hub or the recorder. The hub and the recorder also exclude the `github:` prefix, and the recorder excludes the RPC calls and results.
- `manualSignIn` has only `powershell` on Windows and only `posix` on the other systems.

## Decisions and deviations
- The push is bound in the Electron composition, not in the handler: only the bridge can bind a push to one document. Reversible.
- No runtime projection in the handler. The service already projects its private records. A compile-time check in the handler fails if the state type of the service differs from the shared state type. It covers `getState` and the push state; the other results are only checked for assignability, so an extra field there would not fail.
- The two tokens are in cli-agent-runtime, as section 9 says. The Electron token object points to them.
- `rpc-surface.spec.ts` (Electron) and `manifest.spec.ts` are not changed.

## Checks (through scripts/verify.mjs --exec, except di-lint)
- `tsc --noEmit`, 0 errors: `tsconfig.lib.json` of shared, vscode-core, cli-agent-runtime, rpc-handlers, remote-access, cli-engine, worker-host; `tsconfig.app.json` of ptah-electron.
- `tsc --noEmit`, 0 errors: `tsconfig.spec.json` of remote-access, rpc-handlers, cli-engine, ptah-electron.
- eslint of 30 changed files: 0 errors, 6 warnings. The branch adds one: `bootstrap.ts` has 706 counted lines (limit 700).
- Jest, edited specs only: remote-access 282 passed, rpc-handlers permission-write-sites 19 passed, cli-engine rpc-surface 20 passed.
- di-lint (`tools/di-lint/check-injects.ts`, run directly without the lock): OK, 2497 inject sites resolve.

## Not proven
- No new spec exists (AM4): caller check, params, push target, reload after the first `listRepositories` (AK6 test) and the recorder exclusion of `github:`.
- `workspace-activation.spec.ts` was not run after the Map change (Z3), because the brief allows only edited specs. CI runs it.
- The boot waits for `recoverElectronGithubSetup` before the RPC setup. A slow recovery makes the boot longer.
