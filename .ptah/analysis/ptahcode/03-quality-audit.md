# Quality Audit — PtahCode

Evidence: `01-project-profile.md`, `02-architecture-assessment.md`, plus `git grep` counts and file reads in this session. Counts are regex-based approximations (string matches, may include comments/docs). Anything not measured is marked as inference.

## Overall Quality Score

**Score: 78 / 100**

Key factors:
- (+) Very large, disciplined engineering process: 4,144 spec files for ~5,496 non-spec TS files (roughly 0.75 specs per source file), strict Nx boundary enforcement (`error` severity), DI lint, degradation-audit tooling, semgrep, pre-push gates, commit conventions.
- (+) Electron hardening is explicit and documented (contextIsolation, sandbox, webSecurity, fail-closed navigation allowlist).
- (+) Angular code is modern: standalone + OnPush (813 non-spec files with OnPush), signal stores, `takeUntilDestroyed`, only 15 `NgModule` mentions, 12 `*ngIf/*ngFor` uses.
- (−) `strict: false` in `tsconfig.base.json:324` (only some projects opt in: `ptah-electron`, `libs/shared`); 289 `as unknown as` casts and 85 `any` usages in non-spec code.
- (−) Mega-files (up to 5,082 lines) concentrate responsibilities; service-locator usage; ~1,578 `catch {` blocks and 5,538 catch-openers, relying on a custom "degradation-audit" marker convention to justify silent catches.
- (−) 214 `console.log` in non-spec code; 89 `eslint-disable`, 17 `@ts-ignore/@ts-expect-error/@ts-nocheck`.

## File-Level Findings

| File | Why examined | Findings | Severity |
|---|---|---|---|
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts` (5,082 lines) | Largest non-spec file | God-service: spawn, lifecycle, output buffering, process control in one class; hard to review/test in isolation. | high |
| `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts` (5,066) | 2nd largest | Monolithic dispatcher; likely large switch/handler table. Split per namespace/tool group. | high |
| `libs/backend/cli-agent-runtime/.../session-spawner.service.ts` (4,495) | Large | Same concern as above. | medium |
| `libs/shared/src/lib/types/rpc.types.ts` (4,456) | Central contract | Single monolithic type file for every RPC method; any change recompiles the world; hard to navigate. Split per domain with a barrel. | medium |
| `libs/backend/rpc-handlers/.../chat-session.service.ts` (4,260) | RPC hub | Large service in the hub lib. | medium |
| `libs/frontend/tasks-ui/.../tasks-store.service.ts` (4,218) | Frontend store | Oversized signal store. | medium |
| `libs/backend/vscode-core/src/services/git-info.service.ts` (3,899) | Core service | Large service, naming misaligned with Electron-first. | medium |
| `libs/frontend/chat-streaming/.../agent-monitor.store.ts` (3,730), `chat-state/.../tab-manager.service.ts` (3,573), `agent-sdk/.../sdk-agent-adapter.ts` (2,905) | From Phase 2 | God-stores/adapters; confirmed sizes. | high |
| `apps/ptah-electron/src/windows/navigation-policy.ts` | Security-critical | Pure, fail-closed, well documented allowlist; exemplary. | — (strength) |
| `apps/ptah-electron/src/preload.ts` | IPC surface | Uses `contextBridge`; exposes a generic `postMessage` → `ipcRenderer.send('rpc', message)` pipe plus `sendSync('get-state')`/`get-startup-config`. Sync IPC blocks the renderer; generic pipe means security rests entirely on main-side RPC validation/allowlist (`rpc-allowlist.spec.ts` exists). | medium |
| `libs/frontend/chat-ui/.../artifact-viewer.component.ts`, `display-file-viewer.component.ts` | `bypassSecurityTrust*` use | `bypassSecurityTrustResourceUrl` on URLs; comment says URL validated first. Needs confirmation the validator is scheme/origin-strict (inference). | medium |
| `apps/ptah-electron-e2e/src/support/{rpc-bridge,ui-driver}.ts` | `new Function` | Test-only, annotated NOSONAR. Acceptable. | low |

## Anti-Pattern Inventory

| Anti-pattern | Location | Severity | Suggested fix |
|---|---|---|---|
| God classes / mega-files (>2,500 lines; at least 11 non-spec files > 3,500) | `agent-process-manager.service.ts`, `protocol-dispatcher.ts`, `session-spawner.service.ts`, `rpc.types.ts`, `chat-session.service.ts`, `tasks-store.service.ts`, `git-info.service.ts`, `agent-monitor.store.ts`, `tab-manager.service.ts`, `sdk-agent-adapter.ts` | high | Extract collaborators by responsibility; add per-file line-count ratchet in lint. |
| Service locator (`container.resolve`) | 19 backend files, e.g. `cli-engine/src/lib/container.ts`, `agent-generation/.../template-storage.service.ts`, `workspace-intelligence/.../ignore-pattern-resolver.service.ts` | medium | Constructor-inject tokens; keep resolution in composition roots. |
| Double-cast escape hatch `as unknown as` | 289 non-spec sites across `libs/`/`apps/` | medium | Introduce proper adapter types/type guards; ratchet count. |
| Lint/TS suppression | 89 `eslint-disable`, 17 `@ts-ignore/expect-error/nocheck` in non-spec TS | medium | Require reason comments; prefer `@ts-expect-error` with description; audit quarterly. |
| Fire-and-forget promises | 459 `void foo(...)` + 582 `.then(` without `.catch` on the same line (backend, approximate) | medium | Route through a `safeBackground()` helper that logs; enable `@typescript-eslint/no-floating-promises` at error. |
| Mass silent catches justified by comment markers | ~1,578 `catch {` blocks; `// degradation-audit:` markers (e.g. `navigation-policy.ts:parse`) | medium | The audit tool mitigates risk; continue ratchet and emit debug-level logs for non-trivial ones. |
| `console.log` in production code | 214 sites in non-spec `libs/`/`apps/` | low | Replace with the project logger; ESLint `no-console`. |
| Naming/ownership drift | `vscode-core`, `vscode-lm-tools`, `type-dts/` | low | Rename/alias to host-neutral names. |
| Giant barrel contract file | `libs/shared/src/lib/types/rpc.types.ts` | medium | Split per feature domain. |
| Residual TODO/FIXME | 8 in non-spec TS | low | Fine; track in issues. |

## Framework Best Practices Compliance

### Angular 22 (renderer, `apps/ptah-extension-webview`, `libs/frontend/*`)
- **Followed:** OnPush (813 files), signal-based stores with `inject()`, standalone components (only 15 `NgModule` string hits, likely docs/legacy), lazy feature libs and route guards (`electron-only-surface.guard.ts`).
- **Followed:** `takeUntilDestroyed` (29 uses) against 23 `.subscribe(` in frontend libs — subscriptions are mostly managed.
- **Outdated pattern (still works):** 19 `@Input()/@Output()` decorators remain versus `input()/output()` signal APIs; 12 occurrences of `*ngIf/*ngFor/*ngSwitch` versus built-in control flow `@if/@for`.
- **Violated / risk:** mega stores (`tab-manager.service.ts`, `agent-monitor.store.ts`, `tasks-store.service.ts`) violate single-responsibility and state colocation.
- Templates are not covered by `typecheck` (CLAUDE.md notes `typecheck-templates` is separate and not in default targets) — risk of template errors reaching CI only.

### Electron 44
- **Followed:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true` in `windows/main-window.ts:58-61` and `services/electron-browser-capabilities.ts:515-518`; `setWindowOpenHandler(() => ({action:'deny'}))`; `will-navigate` guards; pure navigation policy with scheme allowlist for `openExternal`.
- **Watch:** `ipcRenderer.sendSync` (`get-state`, `get-startup-config`) in `preload.ts` blocks the renderer; generic `rpc` channel needs main-side sender validation (not verified here).

### Node/tsyringe backend
- **Followed:** phased composition root, ports/adapters, tokens in leaf libs.
- **Violated:** service-locator use in libs; `strict: false` base config.

### Nx 24
- **Followed:** `@nx/enforce-module-boundaries` at error severity, narrow secondary entry points, shared cache.
- **Gap:** backend libs coarsely tagged (all `type:feature`), `@ptah-extension/shared` excluded from dynamic-import check.

### Testing/tooling (Jest 30, Playwright)
- Followed: memory-capped workers, Playwright e2e for Electron and landing; axe-core accessibility tooling present.

## Type Safety Assessment

- **Compiler strictness:** `tsconfig.base.json:324` `"strict": false`. Projects opt in: `apps/ptah-electron` (`strict`, `noImplicitOverride`, `noImplicitReturns`), `libs/shared`. Others unstrict by default (inference: any project without its own `strict: true`). This is the single largest type-safety gap.
- **`any`:** 85 explicit `: any / as any / <any>` occurrences in non-spec TS (low for a 5.5k-file codebase, ~1.5 per 100 files); 260 in specs (acceptable in mocks).
- **Unsafe casts:** 289 `as unknown as` in non-spec code — the main escape hatch; concentrates where SDK/third-party types or RPC payloads are bridged.
- **Non-null assertions:** regex for `x!.` found 0 hits (probably well-controlled; the regex may miss `x!` without trailing member access).
- **Suppressions:** 17 `@ts-ignore/@ts-expect-error/@ts-nocheck`; 89 `eslint-disable`.
- **Generics / contracts:** zod 4 schemas in `libs/shared` plus `*-contracts` libs give runtime validation at boundaries — good quality; but `rpc.types.ts` as a 4,456-line single file is hard to maintain.

## Error Handling Evaluation

- **Truly empty catch blocks (single-line `catch {}`):** only 6 matches in non-spec code, and most are strings/docs: `libs/backend/agent-sdk/src/lib/peer-sessions/process-start-time.probe.ts:184` (inside a template string), `tools/mcp-bench/src/transport/open-handle-probe.ts:153` (`} catch { }`), plus fixtures/docs in `tools/degradation-audit/__fixtures__` and `workspace-intelligence/.../error-handling-rules.ts`. So genuine empty catches are rare.
- **Silent/swallowing catches:** `catch {` (optional binding) appears ~1,578 times; the project mandates a `// degradation-audit:` justification (example: `navigation-policy.ts:parse` fails closed with `undefined`). The `degradation-audit` tool, and commits "mark reported catch sites for the audit", show this is policed. Residual risk: justification comments can mask real failures.
- **Promises:** 459 `void fn()` fire-and-forget calls and ~582 `.then(` without a same-line `.catch` in backend libs — potential unhandled rejections (approximate; multi-line chains may have catches).
- **Error boundaries (Angular):** not verified; recommend confirming a global `ErrorHandler` in `app.config.ts` (inference — not read).
- **Fail-closed design:** present in security-sensitive code (navigation policy).

## Security Concerns

| # | Concern | Severity | Location | Mitigation |
|---|---|---|---|---|
| 1 | Generic RPC bridge from renderer (`ipcRenderer.send('rpc', message)`) — security depends on main-side method allowlist and sender validation | medium | `apps/ptah-electron/src/preload.ts:22`; `libs/backend/rpc-handlers` (`rpc-allowlist.spec.ts` covers the allowlist) | Verify `event.senderFrame`/URL checks in the `rpc` handler; keep allowlist test mandatory. |
| 2 | Synchronous IPC (`sendSync`) for state/startup config | low | `preload.ts:18,25` | Move to `invoke` where feasible; availability, not confidentiality, concern. |
| 3 | `bypassSecurityTrustResourceUrl` on dynamic URLs | medium | `chat-ui/.../artifact-viewer.component.ts:245`, `display-file-viewer.component.ts:369,382` | Ensure URL validation restricts scheme/origin; sandbox iframes (`sandbox` attr, no `allow-same-origin` with scripts). |
| 4 | Large child-process surface (534 `exec/execSync/shell:true` string hits, mostly docs stating `shell: true` is NOT used) | medium | `cli-agent-runtime`, `agent-sdk`, `rpc-handlers/utils/skills-sh-cli.ts` | Code consistently uses `spawn` with argv arrays and `cross-spawn`; keep a lint rule banning `shell: true` and `exec(` with interpolated strings. |
| 5 | `new Function` | low | e2e support only (`ptah-electron-e2e/src/support/*.ts`); `webview/src/main.ts` only mentions zod's probe | Test-only; acceptable. |
| 6 | Secrets | low | grep for `sk-…`, `ghp_…`, `AKIA…`, private key headers in non-md/non-test files: 0 hits; `safeStorage` used in `activation/bootstrap.ts:361` for credential encryption | Good practice; keep. |
| 7 | `strict: false` weakens null-safety in security-adjacent code | low-medium | `tsconfig.base.json:324` | Incremental strict. |
| 8 | Dependency overrides and native modules (`onnxruntime-node`, `tar`, `@hono/node-server`) | low | `package.json` overrides | CI has semgrep; add `npm audit` / dependency review gate (no `npm audit` found in workflows via grep — inference). |
| 9 | Third-party bot/gateway tokens (Slack, Discord, Telegram) | medium (inference) | `libs/backend/bots`, `messaging-gateway` | Confirm tokens go through `safeStorage`, never logged (214 console.log sites worth reviewing). |

## Test Coverage Analysis

- **Volume:** 4,144 `*.spec.ts` vs ~5,496 non-spec TS files (≈75%). Per project spec/source file counts: `agent-sdk` 280/318, `rpc-handlers` 292/324, `apps/ptah-electron` 135/136, `persistence-sqlite` 107/151, `workspace-intelligence` 82/138, `shared` 189/336, `tasks-ui` 36/53, `chat-state` 37/29.
- **What is tested:** RPC allowlist, agent SDK adapter paths, Electron main/DI wiring, persistence, task specs; Playwright e2e for Electron and landing page; axe accessibility; nightly coverage workflow; MCP bench; connector and model-list probes.
- **Weaker areas:** `workspace-intelligence` (~59% by file ratio) and `persistence-sqlite` (~71%) relative to peers; `libs/shared` contracts (~56%, plausible since many are type-only). The mega-files named above are hard to test thoroughly; ratio of specs does not equal coverage of branches (not measured; no coverage numbers were read).
- **Quality:** Jest memory caps, shared Nx cache, related-test runs (`--related`) indicate mature practice. 260 `any` in specs suggests loose mocks. No `coverageThreshold` found in `jest.config.ts`/`jest.preset.js` (grep returned none) — coverage floors are not enforced locally (nightly coverage workflow exists).
- **Critical untested (inference, unverified):** renderer-to-main RPC sender validation; Angular template type errors (template typecheck is outside default CI gate locally).

## Strengths

- Strict, error-level architectural boundary enforcement and DI lint/degradation-audit ratchets — rare maturity for a 97-project monorepo.
- Electron security baseline correctly configured; navigation policy is a model of fail-closed, documented design with unit-testable pure predicates.
- Contracts-first design with zod 4 and dedicated `*-contracts` / `*-tokens` libs; ports/adapters for platform abstraction enabling CLI and Electron hosts.
- Very high test volume and a thoughtful verification system (memory-capped Jest, FIFO lock, shared cache, scoped related-tests, CI as full gate).
- Modern Angular practices: standalone, OnPush, signals, destroy-aware subscriptions, lazy loading with bundle-split entry points.
- Safe process spawning conventions (argv arrays, no `shell: true`, `cross-spawn`) are documented in code.
- No hard-coded secrets found; encryption via `safeStorage`.
- Comments explain *why* (hole closed, measurements recorded), aiding maintainability.
