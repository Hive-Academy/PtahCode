# Full-Diff Independent Review (Round 2) — TASK_2026_2479_bef6 (Codex API Lane via `env_key`)

**Verdict: APPROVE**

Reviewed scope: Full uncommitted working-tree diff (`git diff` vs `HEAD`, 150 modified code/spec files excluding `.ptah/` docs) plus untracked `libs/backend/codex-runtime/src/lib/codex-env-key.runtime.spec.ts` and `libs/frontend/core/src/lib/services/providers-lane-default-operations.spec.ts`.
Fix reports reviewed: `lane-reports/L12a-report.md`, `L12b-report.md`, `L13a-report.md`, `L13a2-report.md`, `L13b-report.md`, `L14b-report.md`, `L14c-report.md`, plus the three coordinator edits (`codex-chat-host-ports.ts`, `mcp-response-formatter.ts`, `cli-lane-default-cell.component.ts`).

---

## Executive Summary

All 12 findings from Round 1 (2 Blocking, 5 Major, 4 Minor, 1 Nit) are verified **closed** in the current working tree (with one justified partial dispute on Nit F12's optional legacy `CodexApiCardInput` fields). Audit of all newly added fix code and coordinator edits found **0 Blocking, 0 Major, and 0 Minor** regressions (2 optional Nits noted below).

Key security and architectural invariants verified in Round 2:
- **Secret handling & D43 MCP isolation:** `buildCodexThreadConfig` enforces `disabledUserMcpServers` and no-`stdio` on both `chat` and `gateway` `codex-api` consumers and rejects other non-lane/non-background `codex-api` consumers; both chat (`codex-chat-host-ports.ts`) and lane (`codex-app-server-lane.adapter.ts`) fail closed before key access on incomplete discovery, inherited `ptah`, or HTTP override collisions; `CodexAppServerLaneAdapter.detect()` and `CliDetectionService` emit only fixed reason tokens without key hints, error strings, or API binary paths.
- **Guard-probe & detection caching:** `acceptsApiGuards` deduplicates in-flight probes, caches verified `true` results only, evicts `false`/rejected results without clobbering newer probes, and forwards only safe OS startup path variables (`SYSTEMROOT`, `WINDIR`, `TMP`, `TEMP`, `TMPDIR`) alongside isolated `HOME`/`USERPROFILE`/`CODEX_HOME` and network blocks. `CliDetectionService` subscribes to `NativeApiKeyAccess.onRevisionChange`, evicting `codex-api` detection and model caches on committed `codex` slot mutations with generation-guarded writes while preserving `codex` subscription cache reuse.
- **No dynamic workspace `import()`:** Zero runtime dynamic `import()` expressions remain anywhere in `git diff` or the untracked spec files; the coordinator's static import of `readCodexUserMcpServerNames` from `@ptah-extension/cli-agent-runtime` in `codex-chat-host-ports.ts:32` is acyclic and type-checks cleanly.
- **D19 Claude protection:** Zero S1–S4 files modified; zero Claude behavior changes.

---

## Round 1 Findings Verification (F1–F12)

| ID | R1 Severity | Status | Working-Tree Verification (`file:line`) |
| --- | --- | --- | --- |
| F1 | **Blocking** | **Closed** | `libs/backend/codex-runtime/src/lib/codex-mcp-config.ts:203-228` — `buildCodexThreadConfig` now applies `disabledUserMcpServers` and the `stdio` refusal to both `consumer === 'chat'` and `consumer === 'gateway'` on `codex-api`, throws `'codexApiConfigRejected'` for any other non-lane/non-background `codex-api` consumer (e.g. `'usage'`), and keeps `openai-codex` unchanged. Verified live with `codex-mcp-config.spec.ts` and `codex-chat-host-ports.spec.ts`. |
| F2 | **Blocking** | **Closed** | `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-accounts.spec.ts:166, 264` — asserts `[...NON_CLAUDE_SYSTEM_CLIS, 'claude', 'codex-api']` and exercises named-account pre-spawn refusal on `'codex-api'` over both HTTP and stdio. Verified live with Jest (passed). |
| F3 | **Major** | **Closed** | Chat/gateway: `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts:310-314, 321` fails closed before key access on `!discovery.complete \|\| discovery.names.some(name => name === 'ptah' \|\| overrides.has(name))` and forwards a frozen copy of all discovered names. Lane: `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:653-654` fails closed before binary resolution (`:655`) and key acquisition (`:664`) on `isApi && (userServers.warnings.length \|\| userMcpServerNames.includes('ptah'))`; confirmed `codex-user-mcp-servers.ts:222-226` sets `warnings` non-empty iff `!complete` when `includePtah: true`. Verified live via Jest. |
| F4 | **Major** | **Closed** | `libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts:654-658` — adds `case 'codex-api':` alongside `case 'codex':`. Verified live with `assemble-gate.spec.ts` (13/13 passed). |
| F5 | **Major** | **Closed** | `libs/backend/agent-sdk/src/lib/session-metadata-store.ts:1216` — `failClosedLanePolicy` checks `cli === 'codex' \|\| cli === 'codex-api'` to restore `{ permission: 'plan', network: 'deny' }`. Verified live with `session-metadata-store.spec.ts`. |
| F6 | **Major** | **Closed** | `libs/backend/codex-runtime/src/lib/select-codex-executable.ts:72-79, 89, 127-141` — `guardProbePaths()` forwards only `SYSTEMROOT`, `WINDIR`, `TMP`, `TEMP`, `TMPDIR` (with `win32` case normalization, never caller credentials); `acceptsApiGuards` shares pending probes and evicts `!supported` / rejected entries in `finally` only if that promise still owns the map entry. Verified live with `select-codex-executable.spec.ts`. |
| F7 | **Major** | **Closed** | `libs/frontend/chat/src/lib/utils/lane-stats.adapters.ts:132`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-resume-gate.ts:153`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-session-binding.ts:22` — all three include `'codex-api'` alongside `'codex'`. Verified live across all three specs. |
| F8 | **Minor** | **Closed** | `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts:48, 100-101` — prefers non-empty `modelMap['codex-api']` for `'codex-api'` with `codex` fallback, and falls back to `models['codex-api']` in `listForClassification()` when `models.codex` is empty. Verified live with `cli-model-list.service.spec.ts`. |
| F9 | **Minor** | **Closed** | `apps/ptah-electron/src/di/codex-lane-composition.ts:165-189` — removed the early `prior.providerId !== providerId` throw so `CodexAppServerLaneAdapter.resumeIdentity()` raises `CodexLaneResumeIdentityError` with the fixed refusal message uniformly on both hosts. Verified live with `codex-lane-composition.spec.ts` (28/28 passed). |
| F10 | **Minor** | **Closed** | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts:89, 99, 140-142, 175, 185` handles both Codex CLIs via `isCodexLane(input.cli)`; `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts:218-222` passes `cli: adapter.name` and raw `saved` directly without aliasing. Verified live across both specs. |
| F11 | **Minor** | **Closed** | `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:204` counts missing usage reasons for `'codex-api'`; `libs/backend/rpc-handlers/src/lib/handlers/agent-config/cli-lane-defaults-config.ts:123` and `libs/frontend/core/src/lib/services/providers-lane-default-operations.ts:42` prune empty `{}` rows for `'codex-api'` symmetrically. Verified live across all three specs. |
| F12 | **Nit** | **Closed (justified partial dispute)** | `forCodexActivation` removed from `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts` (0 remaining matches across `libs/` and `apps/`). Disabled-storage UX fixed in `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts:38-39, 120` via `key()?.nativeUnavailable`. Dispute to retain optional `codexHome`/`command` on `CodexApiCardInput` (`provider-connection-card.state.ts:821-823`) is justified: verified `connection-detail-drawer.component.ts:290-295` still passes both fields. |

---

## New Code & Coordinator Edits Audit

| Area | Files Reviewed | Assessment |
| --- | --- | --- |
| Detection cache invalidation (L13a) | `cli-detection.service.ts:218-225, 434-436, 464-480, 547-552, 606-638`; `native-api-key-access.ts:74-77, 184-209`; `codex-app-server-lane.adapter.ts:342-394` | Clean. Committed `codex` slot mutations schedule listeners before `mutate()` resolves, call `dropDetection('codex-api')`, clear `modelCache`/`modelInFlight`, and increment `generation`. In-flight `doDetectAll`, `probe`, and `loadModelsForAll` all guard cache writes by `generation` and probe identity, preventing stale repopulation while reusing `codex` subscription results. Fixed warning reason enum leaks no secrets, errors, or paths. |
| Guard-probe cache & Windows env (L13a2) | `select-codex-executable.ts:67-163` | Clean. Concurrent calls share the pending promise; `false` or rejected outcomes delete the cache entry only if the same promise still owns `guardChecks.get(path)`. `guardProbePaths()` forwards only OS startup vars (`SYSTEMROOT`, `WINDIR`, `TMP`, `TEMP`, `TMPDIR`) while isolating `HOME`, `USERPROFILE`, `CODEX_HOME`, and network access. |
| Renderer & CLI matrix (L13b) | `codex-api-key-block.component.ts:1-198`; `cli-matrix-rows.ts:387-396`; `cli-orchestration-matrix.component.ts:67-70, 344-346, 470-482`; `lanes-table-detail.component.html:145-178`; `lanes-table-detail.component.ts:166-175`; `providers-settings-state.service.ts:777-814, 1195-1225` | Clean. `Needs API key` + `Credentials` applies strictly when `cli === 'codex-api' && !installed && detected.codexReason === 'needs-key'`. Detail popover mounts `<ptah-codex-api-key-block>` and focuses `[data-testid="codex-api-key-input"]`. Key visibility toggle, field hint/placeholder, removal confirmation copy/classes, and post-save `redetectClis()` refresh are properly guarded (`DestroyRef` on `afterNextRender`, `OrchestrationSettingsComponent.ngOnInit` calls `state.open()`). |
| Coordinator edits | `codex-chat-host-ports.ts:32`; `mcp-response-formatter.ts:1998`; `cli-lane-default-cell.component.ts:590` (and `:368` unchanged) | Clean. Static import of `readCodexUserMcpServerNames` from `@ptah-extension/cli-agent-runtime` fixes the Electron load-order bug, matches 105 existing imports in `rpc-handlers` (0 reverse imports in `cli-agent-runtime`), and passes `tsc --noEmit`. Formatter and full-access modal warning properly include `'codex-api'` while keeping `:368` subscription-specific. |
| Dynamic `import()` scan | Full `git diff HEAD -- ':!.ptah/'` + both untracked spec files | **Pass (0 runtime dynamic imports).** Sole `import(` token is a TypeScript type-only `typeof import(...)` inside `jest.requireActual` in a spec file. |

---

## New Findings (Round 2)

No Blocking, Major, or Minor defects found. Two optional Nits are recorded for completeness:

| ID | Severity | Area | Evidence (`file:line`) | Observation | Optional Follow-up |
| --- | --- | --- | --- | --- | --- |
| R2-N1 | **Nit** | D43 defense-in-depth | `libs/backend/codex-runtime/src/lib/codex-mcp-config.ts:214-218` | `buildCodexThreadConfig` rejects `name === 'ptah'` in `disabledUserMcpServers` and relies on `codex-chat-host-ports.ts:312` to reject non-`ptah` HTTP override collisions before reaching `Object.fromEntries([...disabled, ...mcpServerEntries])` (`:222-226`). All current production callers go through `codex-chat-host-ports.ts`, so no bypass exists. | Add `profile.mcpServers.some(server => server.name === name)` to the guard at `:215-217` if desired as standalone defense-in-depth. |
| R2-N2 | **Nit** | Spec fidelity | `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts:508-520` | The test sets `nativeUnavailable: true` on the drawer's `[connection]` input while leaving the mocked `ProvidersSettingsStateService.connections` signal at `{ status: 'ready' }` (`data: undefined`), so `:518` asserts `'Could not read the key status.'` rather than `'Secure storage is unavailable on this host.'` (the latter is already directly tested in `codex-api-key-block.component.spec.ts`). | Populate `connections.set({ status: 'ready', data: [conn] })` in that test and assert the secure-storage-unavailable alert text. |

---

## D19 Claude-Path Audit

Checked full `git status --porcelain` (150 modified + 2 untracked code/spec files, excluding `.ptah/`).
- **Changed S1–S4 / Claude-serving files:** **None.**
- **Claude behavior changes:** **None.** (Existing Claude specs remain untouched and green.)

---

## Verification Executed

Ran serially (one check at a time, no `nx`, no `verify`, no builds, no credential/home reads):
- `npx jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (`codex-mcp-config.spec.ts`, `select-codex-executable.spec.ts`, `codex-env-key.runtime.spec.ts`) — **3 suites, 52/52 passed**
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (`agent-spawn-accounts.spec.ts`, `mcp-response-formatter.spec.ts`) — **2 suites, 237/237 passed**
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (`codex-chat-host-ports.spec.ts`, `cli-model-list.service.spec.ts`, `cli-lane-defaults-config.spec.ts`) — **3 suites, 139/139 passed**
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (`cli-detection.service.spec.ts`, `codex-app-server-lane.adapter.spec.ts`, `cli-lane-policy-resolver.spec.ts`, `agent-spawn-environment.service.spec.ts`, `lane-resume-gate.spec.ts`, `lane-session-binding.spec.ts`, `lane-completion-outcome.spec.ts`) — **7 suites, 369/369 passed**
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-lane-composition.spec.ts` — **1 suite, 28/28 passed**
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (`codex-api-key-block.component.spec.ts`, `connection-detail-drawer.component.spec.ts`, `cli-matrix-rows.spec.ts`, `cli-orchestration-matrix.component.spec.ts`, `lane-stats.adapters.spec.ts`, `cli-lane-default-cell.component.spec.ts`) — **6 suites, 249/249 passed**
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.spec.ts` — **1 suite, 21/21 passed**
- `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/pipeline/assemble-gate.spec.ts` — **1 suite, 13/13 passed**
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts libs/backend/auth-providers/src/lib/providers/register-providers.spec.ts` — **2 suites, 31/31 passed**
- `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-lane-default-operations.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts` — **2 suites, 168/168 passed**
- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-lifecycle.spec.ts` — **2 suites, 271/271 passed**
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — **exited 0 (0 errors)**

**Total verified live:** 30 focused Jest suites, **1,578/1,578 tests passed**.

---

## What Was Not Checked

- Live Codex CLI binary execution, native Windows execution of `guardProbePaths()`, and Electron packaging/visual rendering (owned by coordinator / visual-reviewer under D6/D42).
- Full workspace-wide build, lint, or `tsconfig` sweeps (disallowed by lane policy; pre-existing frontend spec `tsc` errors outside the diff are documented in `L12b-report.md` and `L14c-report.md`).
