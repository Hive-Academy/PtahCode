# L2 runtime and provider merge

## Changes

Changed these files in `libs/backend/codex-runtime/src/`

- `lib/codex-app-server-process.ts` and `lib/codex-app-server-process.spec.ts`
- `lib/codex-runtime.ts` and `lib/codex-runtime.spec.ts`
- `lib/codex-mcp-config.ts` and `lib/codex-mcp-config.spec.ts`
- `lib/codex-lane-thread-config.ts` and `lib/codex-lane-thread-config.spec.ts`
- `lib/codex-background-thread-config.ts` and `lib/codex-background-thread-config.spec.ts`
- `index.ts`

The runtime checks primary and advertised fallback before accessing the credential option, then checks the actual fallback on switch. Both open retry and first-turn bundle retry preserve the separate credential handle. Provider and transport mismatches fail before selection. API history reads use a guarded keyless process. The API runtime skips subscription usage hooks and RateLimitsObserver. API open errors discard raw cause chains and rejected config keys, logging only a fixed code. The process scrubs split stderr before truncation, refuses frames containing the active literal, and injects the key into a fresh child env only after wrapping. A wrapper cannot redirect a credential to another command or alter the API guard arguments. ChatGPT keeps the existing allowlist and app-server argv.

## L3 handoff

- Add `readonly apiCredential?: CodexApiLaunchCredentialPort` and `readonly modelProvider?: 'ptah-api'` to `CodexContextProcessOptions` in `codex-context.ts`. Runtime already supplies both in the first RuntimeContext argument for API only. No change to its constructor arity. The fifth argument is the merged config record. The current context does not yet consume the two fields and API opens fail closed until L3 connects them.
- Call `new CodexAppServerProcess(spawner, options.executable, profile, handlers, options.logger, undefined, undefined, options.apiCredential)`. Arguments six and seven remain the optional spawn wrapper and orphan cleanup options. Argument eight accepts `CodexApiLaunchCredentialPort | 'history' | undefined`. The history marker is reserved for the keyless runtime history reader. Never call materializeEnv in the context.
- Include `...(options.modelProvider ? { modelProvider: options.modelProvider } : {})` in the existing thread/start params schema parse, using `this.options` inside open. Reuse those params for resume. Keep the existing config field and drop it after use. Do not merge again. Verify the response provider before persistence, emit apiTransport env-key only for API, and pass providerId for fingerprint updates. Admission and per-dispatch revalidation remain with L3 and the host. L3 can throw `new CodexApiOpenError('codexApiKeyUnavailable')` or `new CodexApiOpenError('codexApiProviderUnsupported')` from the internal process module. The runtime preserves those fixed codes.
- `mergeCodexApiProviderConfig(consumerConfig: Readonly<Record<string, CodexJsonValue>>, apiProvider: CodexApiProvider | undefined): CodexApiThreadConfig` returns `{ modelProvider: 'ptah-api', config: Record<string, CodexJsonValue> }`. Missing or contradictory metadata and malformed or conflicting provider tables fail closed. Consumer feature and MCP objects survive unchanged.

## Host contract

The concrete `CodexRuntime.open(profile, resume?, secrets?, selection?, options?: CodexOpenOptions): Promise<CodexContext>` accepts `{ apiCredential?: CodexApiLaunchCredentialPort, signal?: AbortSignal, preserveTurnSettings?: boolean }`. The narrower three-argument CodexRuntimePort in codex-runtime.types.ts is outside L2. Hosts should use the concrete method and call `await assertCodexApiExecutableSupported(selection.selected, selection.bundledFallback)` **before** reading the host key store. Runtime can only gate its own credential access. The barrel exports that assertion, CODEX_API_MIN_SUPPORTED_VERSION, CodexApiLaunchCredentialPort, CodexApiProvider, CodexOpenOptions, mergeCodexApiProviderConfig and CodexApiThreadConfig.

## Verification

- Focused Jest with the codex-runtime config, runInBand, coverage disabled and runTestsByPath on all five specs above passed **299 tests in 5 suites**. Node printed a TypeScript Jest config module warning. Tests use fake handles and children, exercise installed and bundled guards, wrapper ordering, abort, failure cleanup, host env exclusion, stderr, error chains, serialized thread/start, thread/resume and turn/start frames, config conflicts and MCP isolation. Runtime retry tests mock the L3 open boundary.
- `npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json` passed. No L3 or other errors. Ptah diagnostics reported zero errors.
- Focused `npx eslint` on the 11 files exited 0 with one max-lines warning in codex-app-server-process.ts. The Nx boundary rule skipped because no cached graph was available.
- Loaded ddd-architecture. The additional plan skill typescript-advanced-types was absent from the workspace inventory.
- Unverified here are real Codex execution, actual host key acquisition, remote launch, Windows, disk and shell or stdio MCP inheritance, and L3's end-to-end admission, resume and provider verification matrix. No edits to codex-context.ts or other lane sources.
