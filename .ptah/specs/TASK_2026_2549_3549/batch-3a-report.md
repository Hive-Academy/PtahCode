# Batch 3A · Electron main Pi connections

The Electron main host is implemented and tested with injected storage and native-dialog ports. Pi owns the random slot revisions. The existing ElectronSecretStorage API is sufficient. Batch 2D still needs to wire the factory and owning window into the live runtime.

## New files

- `apps/ptah-electron/src/di/pi/pi-connection.ts` owns admission state, saved choices, native consent, leases and the private send host.
- `apps/ptah-electron/src/di/pi/pi-connection.spec.ts` exercises the host with real temporary grant and chat files, real ReactiveSettingsStore and CustomProviderStore over an in-memory settings backend, fake key slots and scripted transport.
- `.ptah/specs/TASK_2026_2549_3549/batch-3a-report.md` records integration and verification.

No other files edited. No git operations, install, user configuration, credential files or live provider calls.

## Contract

The sole export is `createPiConnection(ports: Ports)` at pi-connection.ts:201. Use `Parameters<typeof createPiConnection>[0]` for its structural ports (lines 84–108). Its return type is inferred. The following is the public surface, with local type names expanded where useful.

```ts
type Input = Parameters<PiChatRuntimePort['selection']>[0];
type Request = Pick<PiProviderSessionOpenRequest, 'runId' | 'model' | 'source' | 'attach'> & { policy: { cwd: string } };
interface Connection {
  generation(): number | undefined;
  unsupportedReason(): string | undefined;
  selection: PiChatRuntimePort['selection'];
  authorize(request: Request, signal?: AbortSignal): Promise<boolean>;
  describe(request: Request): {
    binding: PiModelBinding;
    toolProfile: 'coding' | 'apps' | 'disabled';
    promptProfile: 'small' | 'full';
  };
  grants: PiGrantStore;
  send(request: Request, payload: unknown, onChunk: (chunk: string) => void | Promise<void>, signal: AbortSignal): Promise<PiTokenCounts | undefined>;
  remember(runId: string, nativeSessionId: string): boolean;
  close(runId: string): void;
  forget(nativeSessionId: string): boolean;
  withdraw(connectionId: string): boolean;
  dispose(): void;
}
```

The synchronous selection returns a proposal. Only `authorize` can activate a chat. `grants.current` requires that active chat and the unchanged persisted tuple. A shared connection has one native prompt, with a separate abort signal per live chat. Changing the picker leaves existing chats pinned. Selecting a different connection on resume is refused. Grant files are versioned and atomically replaced by one main-process writer under `userData/pi/consent.json`. Each grant contains source, connection, canonical origin and endpoint, an endpoint revision incorporating the connection creation time, an opaque slot revision and a random consent revision. A separate `source-<hash of native id>.json` holds only the validated choice and an owner digest of the run and workspace. This sidecar preserves the full model limits and profiles missing from the journal identity. No extra key store.

## Batch 2D wiring

Paths below use D = `apps/ptah-electron/src/di`, B = `libs/backend`. Create one instance for the Electron main process at D/provider-session-composition.ts:582–587 and share it across chats and windows. Keep the owning object as receiver for service methods.

| Port                 | Lookup and evidence                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| settings             | `container.resolve<ISettingsStore>(SETTINGS_TOKENS.SETTINGS_STORE)` from `@ptah-extension/settings-core`. B/platform-electron/src/settings/electron-settings-registration.ts:75–84 installs ReactiveSettingsStore. B/settings-core/src/reactive/reactive-settings-store.ts:77–81,110–115,137–144 publish committed changes.                                                                                                               |
| connections          | `container.resolve<CustomProviderStore>(SETTINGS_TOKENS.CUSTOM_PROVIDER_STORE)`, same package. B/platform-electron/src/settings/electron-settings-registration.ts:135–140 and B/settings-core/src/repositories/custom-provider-store.ts:101–103,146–149. Only a saved openai lane and the binder's literal loopback root qualify for local use.                                                                                           |
| keys                 | `container.resolve<AuthSecretsService>(TOKENS.AUTH_SECRETS_SERVICE)` from `@ptah-extension/vscode-core`. B/vscode-core/src/di/register-platform-agnostic.ts:149–152 and B/vscode-core/src/services/auth-secrets.service.ts:135,172–181,263–279. Direct uses `getCredential('apiKey')`, local uses `getProviderKey(savedId)`. B/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:151–152,169–170,1126–1128 uses these same services. |
| secrets              | `container.resolve<ISecretStorage>(PLATFORM_TOKENS.SECRET_STORAGE)` from `@ptah-extension/platform-core`, registered at B/platform-electron/src/registration.ts:179–184. See B/platform-core/src/interfaces/secret-storage.interface.ts:16–18,53 and B/platform-electron/src/implementations/electron-secret-storage.ts:72–97 for `getValueProtection` and `onDidChange`. Pass the same singleton used by the credential service.         |
| logger               | `container.resolve<Logger>(TOKENS.LOGGER)` as in D/provider-session-composition.ts:587. Warnings contain only fixed messages.                                                                                                                                                                                                                                                                                                             |
| userData, now, fetch | `app.getPath('userData')` as in D/phase-2-libraries.ts:500, `Date.now`, and main's `globalThis.fetch`. Omit optional `support` to run D/pi/pi-operations.ts:75–91.                                                                                                                                                                                                                                                                        |
| dialog               | `dialog(input: Input)` returns undefined or `{signal, showMessageBox: options => dialog.showMessageBox(ownerWindow, options)}`. Use Electron directly, following apps/ptah-electron/src/activation/bootstrap.ts:371–377 only for the bound overload. No fallback window. Resolve the top-level initiating frame and run/workspace owner on main, abort on window loss, navigation, tab switch or supersession. No general grant RPC.      |
| onDisable            | Synchronously block Pi admission and initiate Pi-only cancellation and retirement. D/pi/pi-runtime.ts:888–893 permanently disposes a runtime. Replace that instance on re-enable and await outstanding shutdown before acknowledging the settings action. The connection itself immediately invalidates generation, pending dialogs and all leases.                                                                                       |

**Key changes and restart.** The factory subscribes before loading the ledger or checking presence. The version 2 ledger stores each tracked slot's source, connection, random positive safe integer revision and presence flag beside the grants. The revision is independent of the secret. Electron reports ordinary encrypted entries as `unknown` and absent slots as `missing`. Without the metadata method no selection can activate. A changed or missing slot on startup invalidates consent before the factory returns. Every send rechecks source, connection, origin, presence and grant.

A set or delete rotates the tracked slot revision, cancels pending consent, aborts live leases and synchronously persists the invalidation before admitting more work. An unknown slot or bulk change invalidates all grants. Electron publishes prefix deletions as individual events after deleting all matches (electron-secret-storage.ts:183–198). The host detects other tracked presence changes on the first event. A prefix deletion of a single known slot is indistinguishable from an individual delete. A failed commit logs `PI_CONSENT_PERSIST_FAILED` without data and closes Pi for the rest of the run.

**Accepted crash limit.** A crash between saving a replacement key and persisting its invalidation can leave prior consent valid for the new key on the same source, connection and origin. Presence alone also cannot detect a present-to-present replacement while the app is closed. No key, hint or value derived from a key is persisted. No change to ElectronSecretStorage or additional revision port is needed.

**Open and lifecycle**

1. Pass generation and selection directly to PiRuntimePorts. In the main-only open wrapper await `connection.authorize(request, signal)` before calling PiChatRuntime.open (D/pi/pi-runtime.ts:823–850). Refuse false, cancellation, owner loss or changed generation. Only an admitted interactive chat may initiate a prompt. Recheck the stored tool profile against host policy, preserving more restrictive policy, and build the worker descriptor and prompt with `describe(request)`. Do not expose the full binding to the worker.
2. Wrap journal.create (D/pi/pi-runtime.ts:852–856, D/pi/pi-history.ts:827). Call `remember(request.runId, nativeId)` with the host-generated ID. If it fails, close and roll back the fresh journal and reject the open request. On resume pass the native ID to selection and keep the independent PiHistory.restore identity checks (:898). Include the stored model configuration and endpoint revision in the history model revision. Call `close(runId)` on open failure or retirement, `forget(nativeId)` on journal deletion including rollback, and `dispose()` on final shutdown.
3. After operation ownership and budget checks call `connection.send(op.request, JSON.stringify(body), onChunk, op.signal)` for every inference purpose (D/pi/pi-runtime.ts:69–73, D/pi/pi-consent.ts:294–355). Preserve the runtime chunk size and credit rules and return usage. The private PiSendHost keeps credential access inside sendWithConsent. Route withdrawal only from the validated owner action and surface false as a persistence failure. A failed commit blocks the instance. A failed withdrawal cannot guarantee removal across restart.

## Isolated dev setup without a screen

Seed these flat settings in the isolated dev settings store before launch. Replace the example model, port and loaded window with the ones actually configured. Use the existing connection key writer for `studio` in that isolated instance. Do not add a key for `ptah-pi` or seed a grant. These settings alone cannot authorize a send.

```json
{
  "authMethod": "thirdParty",
  "anthropicProviderId": "ptah-pi",
  "provider.ptah-pi.enabled": true,
  "provider.custom.entries": [{ "id": "studio", "name": "Studio", "lane": "openai", "baseUrl": "http://127.0.0.1:8080/v1" }],
  "provider.ptah-pi.selection": {
    "sourceId": "unsloth-local",
    "connectionId": "studio",
    "model": "qwen",
    "contextWindow": 8192,
    "outputLimit": 1024,
    "toolProfile": "coding",
    "promptProfile": "small"
  }
}
```

The first two keys select the chat provider (B/settings-core/src/schema/auth-schema.ts:7–24 and B/auth-providers/src/lib/auth/active-provider-resolver.ts:93–97,135–142). Avoid conflicting app/workspace overrides (B/settings-core/src/scope/workspace-scope-resolver.ts:100–122). Leave `provider.thirdParty.ptah-pi.selectedModel` unset or matching the choice for new chats (B/platform-core/src/settings-auth-key.ts:12–23, B/auth-providers/src/lib/auth/provider-session-execution.ts:128–133). Resume must use the saved chat model. The two Pi-specific keys are new global settings read directly through ISettingsStore, as backed by B/platform-electron/src/settings/file-settings-store.ts:36–45 and B/platform-core/src/file-settings-manager.ts:190–191,233–236. Later settings work should register both in B/settings-core/src/schema/provider-schema.ts and B/platform-core/src/file-settings-keys.ts and publish through the reactive store. Generic settings must never grant consent. Product use still requires 2D wiring, supported Linux and affirmative native confirmation.

## Checks

Commands below ran sequentially with `p=apps/ptah-electron/src/di/pi/pi-connection`.

- `npx prettier --write "$p.ts"`, then `npx prettier --write "$p.spec.ts"`, then `npx prettier --write "$p.ts" "$p.spec.ts"` passed.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath "$p.spec.ts"` passed 22 tests initially and 26 after adding chat close, recreation, storage failure and destination changes. With Pi-owned revisions it passed 30 tests, then 31 after adding per-key prefix deletion coverage. The final rerun passed all 31. Every test scans temporary files, captured warnings and dialog arguments for both fake keys and their suffixes.
- `npx eslint "$p.ts" "$p.spec.ts"` initially gave one preserve-caught-error warning. Removing the internal error wrapper cleared it. After moving slot state into Pi, two runs warned about max-lines (742 and 704 counted lines). The final run passed with no diagnostics after refactoring.
- `ptah_get_diagnostics` scoped to the two files was unavailable because another run timed out on its worker. The fallback `node - "$p.ts" "$p.spec.ts"` used the TypeScript compiler API with getParsedCommandLineOfConfigFile on apps/ptah-electron/tsconfig.spec.json, noEmit, createProgram with these two roots, and syntactic and semantic diagnostics only for those files. All runs including the final revision exited 0 with no diagnostics.
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.spec.ts` passed 59 tests, including lines 234–245 checking no Anthropic lookup or injection. Node warned about loading the Jest config as an ES module.
- `npx prettier --write .ptah/specs/TASK_2026_2549_3549/batch-3a-report.md` and `npx prettier --check "$p.ts" "$p.spec.ts" .ptah/specs/TASK_2026_2549_3549/batch-3a-report.md` both exited 0. All three files matched Prettier style.

## Differences and limits

The dialog uses a full mask because the task permits key reads only during an authorized send. It names the connection by its stable ID. The local model and loaded limits come from the explicit saved Pi record. Direct Anthropic requires the exact Ptah Anthropic pricing catalog entry and a window within getModelContextWindow. This conservative check can exclude valid unpriced or newly released models. Neither source performs discovery. Storage assumes one main writer and trusted private userData. External file edits, multi-process synchronization, crash durability after a failed write, OS isolation, actual Electron window ownership and shutdown, encrypted and plaintext backends, live Unsloth, paid API, full chat admission, ACP and CI were not verified. The focused tests use real random revisions, simulated slot presence and change events, scripted native answers and scripted fetch only.
