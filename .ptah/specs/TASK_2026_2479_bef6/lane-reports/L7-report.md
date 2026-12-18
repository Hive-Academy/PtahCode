# L7 CLI adapter

## Changes

Used the local ddd-architecture and typescript-advanced-types skills. Changed these files under `libs/backend/cli-agent-runtime/src/lib/cli-agents/`

- `cli-adapters/codex/codex-app-server-lane.adapter.ts`
- `cli-adapters/codex/codex-app-server-lane-profile.ts`
- `cli-adapters/codex/codex-app-server-lane-rejection.ts`
- `cli-adapters/codex/codex-app-server-lane.adapter.spec.ts`
- `cli-adapters/codex/codex-config-rejection.spec.ts`
- `cli-adapters/codex/codex-model-rejection.spec.ts`
- `limits/plan-limit-owner-discovery.service.ts`
- `limits/plan-limit-owner-discovery.service.spec.ts`

The subscription lane requires ChatGPT and retains its account and quota checks. API detection requires a supported primary and advertised fallback plus a saved slot. API dispatch runs the gate before acquiring the opaque handle, skips account and usage-ref probes, and passes a frozen profile with a home- and provider-bound admission callback. The shared turn mapper supplies one turn total. API-only installation discovers the existing home spend key without subscription discovery.

Both adapters expose `readCodexResumeIdentity(threadId: string): Promise<CodexThreadIdentity | undefined>`. This lookup only delegates to the durable store. The adapter validates the full identity, provider, transport and fingerprint before selecting or probing a binary. The identity contains apiTransport only for API. Pinned provider metadata stays on the execution profile.

For API the adapter refuses incomplete MCP discovery, unknown rejection keys and security-setting rejections. Only specifically identified budget overrides permit a reduced config retry. L2 normally suppresses rejected keys, so production API config errors fail closed. API model advice gives fixed guidance without quoting any diagnostic or model. The adapter never materializes the key.

## L9 host contract

```ts
export interface CodexApiCredentialSource {
  status(): Promise<'saved' | 'missing' | 'unreadable' | 'disabled'>;
  revision(): number | undefined;
  launch(expectedRevision: number): Promise<CodexApiLaunchCredentialPort | undefined>;
  isCurrent(cred: CodexApiLaunchCredentialPort): Promise<boolean>;
}

constructor(
    private readonly runtime: CodexLaneRuntimeProvider,
    private readonly profiles: CodexLaneProfileResolver,
    private readonly identities: CodexLaneIdentityStore,
    private readonly logger: Logger,
    private readonly binary: CodexLaneBinaryProbe = new NativeCodexLaneBinaryProbe(),
    private readonly credentials?: CodexLaneCredentialProbe,
    private readonly home: () => Promise<string | undefined> = async () =>
      undefined,
    private readonly writers: Map<
      string,
      LiveLaneWriter
    > = CodexAppServerLaneAdapter.createWriterRegistry(),
    private readonly writeDacPreflight: Pick<
      CodexLaneWriteDacPreflight,
      'check'
    > = new CodexLaneWriteDacPreflight(logger),
    private readonly providerId: 'openai-codex' | 'codex-api' = 'openai-codex',
    private readonly apiCredentials?: CodexApiCredentialSource,
  )
```

- Use `create()` with argument 10 `'openai-codex'` and no source. Use `createApi()` with argument 10 `'codex-api'` and the source in argument 11. Pass undefined for defaulted positions. The provider default preserves existing subscription callers. Bind the profile resolver to that same explicit provider and shared home. It must not probe an account, resolve a binary or read a key. Persist apiTransport through restart.
- The adapter module exports the interface. The project barrel is outside L7. Use `NonNullable<ConstructorParameters<typeof CodexAppServerLaneAdapter>[10]>` in hosts. Return only `(await nativeKeys.status('codex-api')).status`, `nativeKeys.revision('codex-api')`, and `nativeKeys.forCodexApiLaunch(expectedRevision)`. A WeakMap from port handle to the concrete credential returned by launch allows isCurrent to call `nativeKeys.isLaunchCredentialCurrent` without casts. Deny unknown handles and missing stores.
- Forward the new trailing `options?: CodexOpenOptions` after secrets in CodexLaneRuntimeProvider.open (7th) and openFallback (8th) to concrete `CodexRuntime.open(profile, resume, secrets, selection, options)`. Keep the original profile including admitChatDispatch and the original credential on fallback. Gate any newly selected fallback. Leave MCP secrets separate. The subscription call arities are unchanged.
- openCatalog(binaryPath, home?, selection?) keeps its signature. Bind it per factory. API catalogs need their own gated credential acquisition, admission callback and user MCP isolation in L9. D43 also applies to chat and other API consumers.

## Verification

- Focused Jest with cli-agent-runtime/jest.config.ts, runInBand, coverage disabled and runTestsByPath on the four specs above passed 231 tests in 4 suites. Node warned while loading the TypeScript Jest config. The suite ran successfully. Coverage includes both gate arguments, saved-key detection, legacy subscription refusal, raw resume both ways, revocation before continuation, unchanged subscription flows, isolated MCP config rebuild, sentinel errors and turn totals. The former legacy API success case moved to the explicit API contract.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` passed. Ptah diagnostics reported zero errors in the eight files and siblings.
- `npx eslint` on the eight changed TypeScript files exited 0. Two max-lines warnings remain in the adapter and owner discovery service. Nx module boundaries were skipped because the project graph was uncached.
- L7 used test doubles for executable gates, key storage, API MCP discovery and the runtime. No live credentials or real child processes were used for API tests. Live host composition, restart persistence, actual fallback spawning, cross-process rotation, ledger writes, Windows and D43 isolation are unverified here. L9 must wire and verify the two hosts. No workspace-wide checks ran.
