# Plan anchor re-check - TASK_2026_2479_bef6

Read-only check. Base: `a4f6b7e7bd`. Current: `HEAD 14e35572ed` (451 commits later, `a4f6b7e7bd` is an ancestor).
Worktree status at start: clean, except `decisions.md` (D27 added, uncommitted).
Method: `git log a4f6b7e7bd..HEAD -- <file>` for every cited file; `git diff -U0` for each changed file;
the first line of each cited range read at HEAD (about 100 ranges). Docs in the task folder
(`design-spec.md`, `task-description.md`, comparison) are unchanged since commit `914c72602b`.

## Verdict

Of 71 cited source files, 57 have 0 commits since the base. Their anchors are exact. Of the 14
changed files, 9 hold an anchor; only 6 of them shifted, and every shifted anchor still holds. No
Codex-home, activation, admission, or account-store file changed. No plan assumption is broken by
code churn. All five Gate 2 blockers keep their old status. Four facts need adding to the plan
(section 4).

## 1. Anchor table

Legend: SAME = file has 0 commits since base, line is the same, first line of the range matches the
plan's claim. SHIFT = line moved, content verified at the new line. Plan anchors are `P:`; review
anchors are `R:`.

### 1.1 Changed files (anchors that moved)

| Anchor as cited | Current | Note |
| --- | --- | --- |
| `plan-limit-owner-discovery.service.ts:717-721` (P) | 718-722 | SHIFT +1. `codexApiEntry` still builds one ambient entry. Holds. |
| `plan-limit-owner-discovery.service.ts:633-645` (R) | 634-646 | SHIFT +1. Holds. |
| `plan-limit-owner-discovery.service.ts:881-884` (R) | 918-921 | SHIFT +37 (new `recheckKeylessCloud`, 833-867). Holds. |
| `plan-limits-snapshot.service.ts:509-517` (R F6) | 520-528 | SHIFT +11. Session match still starts null. Holds. |
| `plan-limits-snapshot.service.ts:560-576` (R F6) | 571-587 | SHIFT +11. `codexApiSessionOwnerKey` unchanged. Holds. |
| `rpc.types.ts:1570-1577` (R F10) | 1585-1592 | SHIFT +15. Method map entry `auth:activateSavedCodexKey`. Holds. |
| `rpc.types.ts:3971-3972` (R F10) | 3999-4000 | SHIFT +28. Name registry. Holds. |
| `rpc-auth.types.ts:748-767` (R) | 752-771 | SHIFT +4. `AuthSetApiKeyParams`. Holds. |
| `rpc-auth.types.ts:138-156`, `:101-156`, `:313-314` (P, R) | same | SAME (new lines are at 645). |
| `auth-state.service.ts:192-205` (R F12) | 193-206 | SHIFT +1. `recordCodexCommandOutcome`. Holds. |
| `auth-state.service.ts:1321-1325` (R F12) | 1322-1326 | SHIFT +1. Revision compare. Holds. |
| `codex-lane-composition.ts:131-140, 151-169, 178-183` (P) | same | SAME (first change at 185, a comment). |
| `codex-lane-composition.ts:238-258` (P step 8) | 240-260 | SHIFT +2. `openCatalog`. Holds. |
| `codex-lane-composition.ts:326-333` | 328-335 | SHIFT +2. Admission hook. Holds. |
| `codex-lane-composition.ts:402-407` | 404-409 | SHIFT +2. Credential check. Holds. |
| `codex-lane-composition.ts:423` | 425 | SHIFT +2. Adapter `home` port. Holds. |
| `codex-lane-runtime-composition.ts:140-155, 165-193, 195-203` (P) | same | SAME (first change at 212, a comment). `home()` still reads `CODEX_HOME` or `~/.codex`. |
| `phase-2-libraries.ts:526-527` (P D21-3) | 528-529 | SHIFT +2. `resolvePtahDbPath()` at 528. Holds. |
| `manifest.ts:618-626` (P) | 619-627 | SHIFT +1. `providerAccounts` block. Holds. |
| `manifest.ts:216-220` (R F10) | 217-221 | SHIFT +1. `auth` block, `AuthRpcHandlers.METHODS`. Holds. |
| `capabilities.ts:87-92` (P) | same | SAME. New capability `remoteAccess` added at 106. |
| `agent-lane-resume.service.ts:33-34` (P) | 34-35 | SHIFT +1 (new import). Gemini-only check holds. |
| `session-query-executor.service.ts:1057` (R) | 1059 | SHIFT +2. `admitClaudeRoute` call. Holds. |
| `agent-process-manager.service.ts:1599-1601` (R F9) | 1601-1603 | SHIFT +2. Holds. |
| `agent-process-manager.service.ts:1669-1672` (R) | 1671-1674 | SHIFT +2. "Adapter did not confirm the native connection." Holds. |
| `agent-process-manager.service.ts:2037-2041` (R) | 2039-2043 | SHIFT +2. Holds. |
| `workspace-provider-profile-resolver.ts:328, 324-381, 344-381, 362-380` (P, R) | same | SAME. All changes are at 428 and below. `this.codexHome.path` is still at 328. |

### 1.2 Unchanged files (0 commits since base; anchors exact)

Auth-providers (`libs/backend/auth-providers/src/lib/...`):

| File | Anchors checked (all SAME) |
| --- | --- |
| `accounts/provider-account-route.ts` | 68-157, 83 (win32 return), 109, 117-121 (`mkdirSync` then `EEXIST`) |
| `accounts/provider-account.service.ts` | 62-66, 123-177, 228-231 (`addCodexAccount`), 239-264, 250-255, 271-274 |
| `accounts/provider-account.store.ts` | 358-389 (R) |
| `providers/codex/codex-home-coordinator.ts` | 35 (`SCHEMA_VERSION = 1`), 84 (`reserve`), 114, 148 (`acquireLease`), 213 (`isCurrent`), 219-225, 330-356, 358-364, 372 (`busy_timeout`) |
| `providers/codex/codex-home-auth.service.ts` | 72 (`HostQueue`), 93-99 (`forHost`), 107 (`new CodexActivationState`), 116-123 (`admit`), 143, 152, 162-172, 178, 208-212, 232, 253-261 |
| `providers/codex/codex-activation-state.ts` | 5-13 (`KEY`, `ActivationData`), 42-43, 57 (`set`), 73-78 (`invalidateSlot`), 80-91 (`load`), 96 (`storage.update`) |
| `providers/codex/codex-home-registry.ts` | 63-79, 147-187, 153-156, 206-208, 324-332 |
| `providers/codex/codex-account-ref.service.ts` | 47-62 |
| `providers/register-providers.ts` | 103-107, 131-139 (coordinator path fixed to `homedir()`), 151-154 |
| `quota/provider-owner.resolver.ts` | 505-515, 617, 655 |
| `di/register.ts` | 336-342 (`ProviderAccountStore` singleton), 379-385 (admission by `SQLITE_CONNECTION`) |
| Specs | `codex-home-auth.service.spec.ts:193, 278-290`; `provider-account.store.spec.ts:1300`; `codex-home-coordinator.spec.ts:404-409`; `codex-activation-state.spec.ts:20`; `api-key-methods.spec.ts:334-351`; `codex-api-key-block.component.spec.ts:398-423` (0 commits each; lines 193, 278, 1300, 404-405 and 20 re-read and match) |

Other libs and apps:

| File | Anchors checked (all SAME) |
| --- | --- |
| `auth-providers-tokens/src/lib/codex-account-admission.port.ts` | 11-46, 25-34 (`CodexAdmittedRoute`), 40-47 |
| `auth-providers-tokens/src/index.ts` | 46-51 |
| `rpc-handlers/.../auth/api-key-methods.ts` | 203-210, 309 (`resolveCodexHome()`), 338-341, 363-374 |
| `rpc-handlers/.../auth/auth-status-cache.ts` | 254-262 |
| `rpc-handlers/.../auth-rpc.schema.ts` | 63-75 |
| `rpc-handlers/.../auth-rpc.handlers.ts` | 80-90 |
| `rpc-handlers/.../provider-account-rpc.handlers.ts` | 175 (`SERVED_PROVIDER = 'claude'`), 376-380 |
| `frontend/chat/.../accounts-tab.component.ts` | 52 (`PROVIDER = 'claude'`) |
| `frontend/chat/.../connection-kind.ts` | 49-78 |
| `frontend/chat/.../codex-api-key-block.component.ts`, `codex-sign-in-block.component.ts` | 174-194, 161-189 |
| `apps/ptah-electron/src/di/codex-login-composition.ts` | 72 |
| `apps/ptah-electron/src/di/codex-runtime-composition.ts` | 853-870, 1122 |
| `apps/ptah-electron/src/di/codex-usage-roots.ts` | 109-171 |
| `apps/ptah-electron/src/di/container.ts` | 34-39 |
| `apps/ptah-electron/src/main.ts` | 83 (`requestSingleInstanceLock`) |
| `apps/ptah-electron/src/windows/main-window.ts`, `create-child-window.ts` | 48, 8 (`new BrowserWindow`, no container) |
| `cli-agent-runtime/.../codex-app-server-lane.adapter.ts` | 309, 333, 400-402, 1402-1406 |
| `cli-agent-runtime/.../codex-background-runner.ts` | 60-63, 163-165, 175-176 |
| `cli-agent-runtime/.../lane-owner.resolver.ts` | 140-148 |
| `shared/.../agent-process.types.ts` | 365, 601, 779, 996 (all `nativeConnectionId?: GeminiConnectionId`) |
| `platform-electron/src/registration.ts` | 146-155 |
| `platform-electron/.../electron-state-storage.ts` | 421-428 (`${filePath}.tmp`), 186-213 (300 ms and 1 s debounced flush) |
| `platform-cli/src/registration.ts` | 103-105 |
| `platform-cli/.../cli-state-storage.ts` | 26-34, 65-71, 74-86 (see section 3) |
| `cli-engine/src/lib/container.ts` | 469-470, 764, 966 |
| `cli-engine/.../register-thoth-libraries.ts` | 110, 131-135 |
| `cli-engine/.../cli-account-database.ts` | 38-58, 64-84 |
| `persistence-sqlite/src/lib/db-path.ts` | 54-65 |
| `agent-sdk/.../internal-query.service.ts` | 126 (`runOneShot`) |
| `agent-sdk/.../session-title.service.ts` | 70 (`rename`) |
| `agent-sdk/.../sdk-model-service.ts` | 674 (`certifiedNamedEnv`) |
| `agent-sdk/.../claude-idle-usage-probe.service.ts` | 69 |

Not re-read line by line (file unchanged, so equal to what the review saw): the remaining R anchors
into `codex-account-probe.ts`, `codex-account-login-client.ts`, `codex-login.service.ts`,
`codex-account-usage.service.ts`, `codex-chat-host-ports.ts`, `session-quota-probe.service.ts`,
`sdk-query-runner.service.ts`, `session-query-executor.service.ts` (other than 1059),
`claude-cli.adapter.ts:558`, `provider-account-host.ts`, `connection-detail-drawer.component.ts`.
All have 0 commits since base.

## 2. The five Gate 2 blockers

| Blocker | Review judgment | Code changed it? | Now |
| --- | --- | --- | --- |
| A. RK-11 one-way separation survives an unknown probe | Fails | No. `reconcile` still clears the marker on `unknown` (`codex-home-auth.service.ts:253-261`, write at 259). Activation record still holds only `slotGeneration` and `homes` (`codex-activation-state.ts:10-13`). | Same. Needs rework (C1/C2 visibility, P1 recovery, occupied-home retry: R F1-F3). Item 2 below shows the two hosts keep separate activation files, so a durable `separated_at` in the shared SQLite file is still the only cross-host store. |
| B. RK-12 fixed request ID, leftover leaf | Partial | No. `provider-account.service.ts:250-255` (conflict on label), `provider-account-route.ts:117-121` (`EEXIST`) and `:62-66` are unchanged. `addCodexAccount` still has no caller. | Same. |
| C. RK-14 concurrent writers of one record | Partial | No new writer. The eight calls are still at 162, 164, 167, 172, 178, 208, 212, 259. `CodexActivationState` is used only by `CodexHomeAuthService` (grep over libs and apps). | Harder than the plan states. P:732-734 says a headless host has no cross-process writer. That is wrong: `CliStateStorage` is per process, loads once and writes the whole map (item 1). The WeakMap lock does not help. |
| D. D21 three items | Answers confirmed, fallback fails | No. D21-1 holds (`main.ts:83`, one `STATE_STORAGE` `useValue` at `platform-electron/registration.ts:146-155`). D21-2 holds. D21-3 holds (item 4). | Same. R F5 (unsupported versus failed) is open. |
| E. Verified-resume attribution | Fails | Files unchanged, but commit `8e93fa38dc` touches the same owner roster (section 4, item N3). | Same, with one new interaction to check. |

## 3. Facts checked

### 3.1 `cli-state-storage.ts`

All four hold at HEAD. File has 0 commits since base.

| Question | Answer | Evidence |
| --- | --- | --- |
| Loads once, in the constructor? | Yes. `loadSync()` runs in the constructor; no other read. | `cli-state-storage.ts:26-30`, `:65-72` |
| Writes the whole map from a stale copy? | Yes. `persist()` snapshots `this.data` (in-memory copy loaded at start) and writes all of it. A key changed by another process is overwritten. | `:78-79`; `get`/`keys` read only `this.data` (`:32-35`, `:61-63`) |
| One shared temp path? | Yes. `this.filePath + '.tmp'`, the same for every instance and process. | `:77`, rename at `:85` |
| Read error becomes an empty record? | Yes. Any throw (missing file, bad JSON, bad permissions) sets `this.data = {}`. The next `update` then writes a file that holds only that key. | `:65-72` |
| Anything new? | `keyGenerations` and `persistedData` roll back one key in memory when a write fails (`:24, :38-55`). They do not re-read the file, so they do not cure the stale copy. | `:21, :24, :43-55` |

The in-process promise chain (`writePromise`, `:23, :43`) serializes only writes of one instance.
The review (F4) stands.

### 3.2 Activation files and `IStateStorage`

| Host | `STATE_STORAGE` class and file | Evidence |
| --- | --- | --- |
| Electron | `ElectronStateStorage(options.userDataPath, 'global-state.json', ...)`, `useValue`, one per main process | `platform-electron/src/registration.ts:146-155` |
| Headless CLI | `CliStateStorage(userDataPath, 'global-state.json')`, `useValue`; `userDataPath` defaults to `~/.ptah` and can be overridden | `platform-cli/src/registration.ts:63, 103-105`; `cli-engine/src/lib/container.ts:469-470` |
| Coordinator file (both hosts) | Fixed `join(homedir(), '.ptah', 'state', 'codex-home-coordination.sqlite')`. It ignores `userDataPath`. | `register-providers.ts:131-139` |

Yes, still different activation files. `CodexHomeAuthService.forHost` resolves
`PLATFORM_TOKENS.STATE_STORAGE` (`codex-home-auth.service.ts:93-99`) and passes it to
`new CodexActivationState(storage)` (`:107`). So the Codex activation state uses
`ElectronStateStorage` in Electron and `CliStateStorage` in the headless host. A headless host with a
custom `userDataPath` also has a state file that differs from the fixed `~/.ptah` coordinator path.
New detail for the plan (not in R F1 text): this makes the "two DBs, one coordinator, different
activation files" case reachable by option, not only by host type.

### 3.3 Coordinator, `addCodexAccount`, `admitCodexRoute`, `SERVED_PROVIDER`

| Item | State | Evidence |
| --- | --- | --- |
| `CodexHomeCoordinator` production caller of its mutating methods | None. It is built once and handed to `CodexHomeRegistry` as a `CodexCredentialRevisionReader`. Only `currentEpoch` is called (via the registry). | `register-providers.ts:131-139, 151-160`; `codex-home-registry.ts:50, 221, 326`. Grep for `.reserve(`, `acquireLease`, `releaseReservation`, `provisionApiHome`, `currentEpoch` found no other coordinator caller. I did not grep `isCurrent`, `listHolds`, `releaseHold` separately. |
| `addCodexAccount` | No caller outside its own definition and specs. | `provider-account.service.ts:228` only |
| `admitCodexRoute` | No implementation and no caller. Only the port, the token and the re-export exist. | `codex-account-admission.port.ts:40-41`; `tokens.ts:1, 73`; `index.ts:1, 46` |
| `SERVED_PROVIDER = 'claude'` | Yes, still there; used at 363, 374, 378, 418, 448, 478, 508, 547, 575. | `provider-account-rpc.handlers.ts:175` |

### 3.4 `cli-engine` host and Claude background runs

| Question | Answer | Evidence |
| --- | --- | --- |
| Does `cli-engine` register the account store? | Yes. `CliContainer.setup` calls `registerAuthProvidersServices` and then `registerThothLibraries`. `ProviderAccountStore` is a singleton; admission is chosen by `isRegistered(SQLITE_CONNECTION)`. | `cli-engine/.../container.ts:764, 966`; `auth-providers/.../di/register.ts:336-342, 379-385`; `register-thoth-libraries.ts:110, 131-135` (failure only logged) |
| Does `codex-lane-runtime-composition.ts` register or resolve the store? | No direct use. It calls `createCliAccountDatabaseOpener(container)` (`:127`) and awaits it before `refForHome` (`:195-203`). The default tier leaves the account DB closed until then. The opener returns silently when it fails. | `cli-account-database.ts:38-84`; `container.ts:337, 342` |
| Do Claude background runs use named routes? | No. Chat and Claude lanes are the only callers of `admitClaudeRoute`. Background inference goes `InternalQueryService` to `runOneShot` with no account field. Only two non-inference probes use a named env (model catalog, idle usage). | `session-query-executor.service.ts:1059`; `claude-cli.adapter.ts:558`; `internal-query.service.ts:126`; `sdk-model-service.ts:674`; `claude-idle-usage-probe.service.ts:69` |

Plan note: "registered" is not "open". In the default headless tier the account DB is opened only
on first use. The plan's `isRegistered(SQLITE_CONNECTION)` host-support rule (P:743) does not say
whether the DB is open. This was true at the base too (the file is unchanged) and R already cites
`cli-account-database.ts`, but the plan text does not address it.

## 4. New code since base that the plan does not mention

Searched with `git log a4f6b7e7bd..HEAD -- <path>` over the plan's write sets (auth-providers,
auth-providers-tokens, codex-runtime, platform-cli, platform-electron, rpc-handlers auth and
codex-host, cli-agent-runtime codex adapter, background-run and limits, cli-engine, `apps/ptah-electron/src/di`,
shared RPC and agent-process types, chat settings providers, core auth state). No commit touches
`providers/codex/*`, `accounts/*`, `auth-providers-tokens`, `codex-runtime`, `connection-kind.ts`,
`accounts-tab.component.ts`, `agent-process.types.ts`, `codex-usage-roots.ts` or
`provider-account-rpc.handlers.ts`.

| ID | Commit and file | What it changes | Effect on the plan |
| --- | --- | --- | --- |
| N1 | `5d285210f2`, `3bd137d7ec` (remote-access): `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts:72-658` | `REMOTE_METHOD_POLICIES` is `satisfies Record<RpcMethodName, RemoteMethodPolicy>`. Every Codex key RPC has an entry (`:112-118`, `HOST_ONLY`). | **Not in the plan.** The new method `auth:signOutSharedCodexHome` fails typecheck until it is added here. Add to the write set. Also check `host-source-registry.baseline.ts:17-31` (Gate 2 exception text in its header). |
| N2 | `libs/backend/remote-access/src/lib/policy/remote-redactions.ts:70` (`authStatus` projection, `auth:getAuthStatus` at `remote-capability-registry.ts:109`) | A zod allowlist lists `codexHome` fields one by one. A new `codexApiHome` field is not in it. | **Not in the plan.** Plan row 1 adds `codexApiHome` to `AuthGetAuthStatusResponse`. The remote redaction must list it, or remote clients never get it (and `satisfies AuthGetAuthStatusResponse` at `:99` needs the shape to match). |
| N3 | `8e93fa38dc`: `plan-limit-owner-discovery.service.ts` (+`recheckKeylessCloud` at 833-867), `plan-limits-snapshot.service.ts` (+ `configured: false` for owners found only by `owner-key` or `active-evidence`) | Ledger-only owners are now marked `configured: false` and hidden from the rail. No Codex code changed. | Touches the same roster as blocker E and R F6 (a verified ambient resume that comes from a ledger entry). The plan does not mention it. Check that a verified ambient `codex-api` owner stays visible when its only evidence is the ledger. |
| N4 | `24e14b1e9e`, `6346faa103`, `88d7162893`: `workspace-provider-profile-resolver.ts` (hunks at 428 and 966-993) | New `provider-mismatch` error kind. The resume mismatch message now offers "start a new session on X" unless a Codex connection lacks native capability (`hasNativeCodexCapability`). `auth-state.service.ts` (1154-1167) and `AuthRequiredBanner` (124) consume the kind. | The plan's resume anchors (328, 344-381) are before the change and still hold. Resume mismatch text for a stored `codex-api` session is now owned by this code; AC-4.5 "resume never moves" is unaffected. Plan should name it if the home change adds a new mismatch case. |
| N5 | `5d285210f2`: `capabilities.ts:106`, `manifest.ts:648-652` | New capability `remoteAccess` and manifest row `host.remoteAccess`. | Shifts `manifest.ts` anchors by +1 (done above). No other effect. |
| N6 | `c7bc1a39c0`, `a186305377`: `providers-settings.component.ts` | `isRemoteClient` (from `VSCodeService`) gates embedding-key cards. | Renderer rows 2.5: the accounts tab and Codex blocks have no `isRemoteClient` gate today (not checked in the accounts files). A new host-only control must follow the `HOST_ONLY` policy (N1). |
| N7 | `3f1a586509`, `1709f16305`: Codex lane budgets and the two lane compositions | Comment-only change in the two compositions (+2 lines each at 185 and 212); a new `CODEX_AUTO_COMPACT_SAFE_CEILING` in `codex-lane-budgets.ts`. | No effect on home selection. Anchor shifts recorded in 1.1. |
| N8 | `fe99cc6680`, `f3834513c2`, `99e09b0040`, `bfd883c8a2`, `075c8bd18d` | Routed effort, cold-resume attachment check, MCP token, rollback order, retention. | No effect on Codex home, activation, usage roots or lane connection fields. |

## 5. Unknowns

- `isCurrent`, `listHolds`, `releaseHold` and `recordLeaseChild` callers: not grepped separately.
  Smallest check: `ptah_grep` for those names outside the coordinator file and its specs.
- Whether `host-source-registry.baseline.ts` is enforced by a test that a new RPC name must
  update. Its header says "Gate 2 exception in TASK_2026_610". Smallest check: read
  `remote-capability-registry.spec.ts` and the generator `scripts/generate-host-source-registry-baseline.ts`.
- Whether the accounts tab or the Codex blocks need an `isRemoteClient` gate (N6). Smallest check:
  grep `isRemoteClient` in `libs/frontend/chat/src/lib/settings/providers/accounts` and
  `connection-drawer`.
- Effect of N3 on a verified ambient resume. Smallest check: read the `owner-key` and
  `active-evidence` branches of `PlanLimitsSnapshotService` against `codexApiEntry` (718-722).
