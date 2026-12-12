# B4a implementation report

## Files changed

- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts` resolves ambient and named homes, verifies stored directory identity, checks launch aliases and credential kinds, and exposes discovery by physical fingerprint.
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.spec.ts` uses real temporary directories to cover both routes, refusal codes and label-only errors, alias discovery, provider filtering, and credential revisions. The two symlink tests skip on Windows.
- `libs/backend/auth-providers-tokens/src/lib/codex-account-admission.port.ts` defines the backend contract, including `CodexAdmittedRoute.usageRef: string` and the canonical path field `codexHome`.
- `libs/backend/auth-providers-tokens/src/lib/tokens.ts` declares `AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY` and `CODEX_ACCOUNT_ADMISSION`. The latter is also available on `AUTH_PROVIDERS_TOKENS`.
- `libs/backend/auth-providers-tokens/src/index.ts` exposes the port types and admission token.

## Exported contracts

`@ptah-extension/auth-providers-tokens` exports `CodexAccountAdmissionRequest`, `CodexAdmittedRoute`, `CodexAccountAdmissionOutcome`, `CodexAccountAdmissionPort`, `CodexRunEvidence`, and `CodexHomeRef`. The port provides `admitCodexRoute(request)`, `recordRunEvidence(route, evidence)`, `previewCodexRoute(request)`, `recordLeaseChild(leaseId, childPid)`, and `releaseCodexRoute(leaseId, reason)` with the plan's Promise return types.

The registry module exports `CodexHomeRegistry`, `CodexBoundHome`, `CodexHomeRef`, and `CodexCredentialRevisionReader`.

```ts
// CodexHomeRegistry
constructor(
  ambientResolver: CodexHomeResolver,
  store?: Pick<ProviderAccountStore, 'find' | 'list' | 'getAmbientRoute'>,
  revisionReader?: CodexCredentialRevisionReader,
);
resolve(ref: CodexHomeRef): CodexBoundHome;
list(provider?: CodexAccountProvider): readonly CodexBoundHome[];
distinctRoots(): readonly CodexBoundHome[];
currentEpoch(routeFingerprint: string): number;
checkKind(home: CodexBoundHome, reportedKind: CodexCredentialKind): void;

// CodexCredentialRevisionReader
currentEpoch(routeFingerprint: string): number;
```

## Verification

| Check | Result |
| --- | --- |
| Focused Jest for `codex-home-registry.spec.ts` | 1 suite passed, 16 tests passed, 0 failed, 0 skipped on Linux. Node printed an ES module loader warning for the Jest config and the command exited 0. |
| `tsc --noEmit` for auth-providers lib | Passed, 0 errors. |
| `tsc --noEmit` for auth-providers spec | Passed, 0 errors. |
| `tsc --noEmit` for auth-providers-tokens lib | Passed, 0 errors. |
| ESLint on all five changed TypeScript files | Passed, 0 errors and 0 warnings. |
| `ptah_get_diagnostics` on those five files | Unavailable after two 45-second timeouts. The three explicit TypeScript checks above completed successfully. |

## Decisions

- Define `CodexHomeRef` in the types-only port and re-export it from the registry. Moving it in the other direction would introduce a dependency cycle because the registry consumes the tokens package. This is a type-only choice and can be revisited if the package boundaries change.
- Read revisions through `CodexCredentialRevisionReader.currentEpoch(fingerprint)`, the interface B4b can supply from the coordination record. A missing reader, a failed read, or an invalid revision yields `unavailable-storage`. The account-store epoch refers to different state and cannot substitute for the R1-A revision. Hosts can supply the reader at composition time.
- Use the persisted ambient provider and label when the current fingerprint has a registration. Use `openai-codex` and `CODEX_AMBIENT_DEFAULT_LABEL` for an unregistered home, consistent with the R1-B registration default. Registration can update both values.
- Omit a missing ambient directory from discovery and refuse direct binding with `unsupported-store`. A missing directory has no physical fingerprint for R1-A revision lookup. The selected path can be bound once the directory exists.
- Enumerate physically readable registered homes in `list`, including references with the same fingerprint. A named path whose persisted identity has changed is omitted. `distinctRoots` collapses the references and prefers ambient when it shares a fingerprint. `resolve` independently refuses a named alias before launch. This keeps AC-22 root deduplication separate from AC-24 launch refusal.

## Handoff

- B4b owns coordinator implementation and DI composition in `libs/backend/auth-providers/src/lib/providers/register-providers.ts:101`. Supply the coordinator as the revision reader and keep the existing ambient resolver available to legacy callers.
- B7a owns the admission implementation and its launch-time use of `resolve`. The new port is a type contract.
- The spec imports the registry directly. Compiling it requires no edits outside the assigned files.

## Fix round 1

| Defect | Change | Regression coverage |
| --- | --- | --- |
| D1 | `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts:345` applies the registry's `openai-codex` default when the current fingerprint has no ambient registration. | `libs/backend/auth-providers/src/lib/accounts/provider-account.service.spec.ts:264`, “matches registry visibility for the ambient last pick before and after registration.” The service and registry use the same directory, fingerprint, and store. |
| D2 | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts:21` adds `registered` to bound homes. `checkKind` at line 107 returns a `CodexAccountProvider` for the reported kind. An unregistered ambient home can use the result for its first registration. Named and registered ambient homes still refuse a mismatch. | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.spec.ts:226`, “uses the reported kind to choose a provider for an unregistered ambient home.” |
| D3 | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts:171` omits missing and non-directory ambient paths from discovery and alias checks. Access denial still refuses the operation with `unsupported-store` because a physical alias cannot be ruled out. | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.spec.ts:175`, “lists and resolves named homes when the ambient path is a file or beneath a file,” and line 185, “refuses discovery and named resolution when access to the ambient path is denied.” |
| D4 | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts:31` adds `CodexHomeListEntry.aliasOf`. `list()` at line 68 marks duplicate named entries using the same alias check as `resolve()`. The registry header describes how pickers show them. | `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.spec.ts:114`, “refuses a named home that aliases another registered profile,” and line 142, “enumerates one root per physical fingerprint and prefers the ambient reference for its alias.” |
| D7 | `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts:345` ignores malformed fingerprints for Codex ambient picks. `registerAmbient()` at line 321 compares the provided canonical path and fingerprint with the resolved directory before writing. | `libs/backend/auth-providers/src/lib/accounts/provider-account.service.spec.ts:311`, “ignores a malformed ambient last-pick fingerprint,” line 316, “refuses to register an ambient path with the fingerprint of a different directory,” and line 327, “refuses to register a noncanonical path with the correct ambient fingerprint.” |

D5 remains with B6a. D6 remains with B7a. The first-registration caller can use the provider returned by `checkKind` when `registered` is false.

### Fix round verification

- Focused Jest for the registry, account service, and store passed all 3 suites and all 155 tests, with 0 failures and 0 skips. Node printed the Jest config loader warning and exited 0.
- All three requested `tsc --noEmit` checks passed with 0 errors.
- ESLint on the four changed TypeScript files exited 0 with 0 errors and one existing warning for unused `rollbackError` in `libs/backend/auth-providers/src/lib/accounts/provider-account.service.ts:417` outside the two assigned service methods.
- Ptah diagnostics exceeded its 1024 MB TypeScript memory cap.
