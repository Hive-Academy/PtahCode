# Architecture Assessment — PtahCode

Evidence base: `01-project-profile.md`, `eslint.config.mjs`, `tsconfig.base.json`, `apps/ptah-electron/src/di/*`, grep/size sampling of `libs/backend` and `libs/frontend`. Counts below come from tool output in this session; anything not measured is marked as an inference.

## Folder Structure Assessment

| Framework | Expected convention | Observed | Rating |
|---|---|---|---|
| Nx 24 | `apps/*` thin hosts, `libs/<scope>/<domain>`, one barrel `src/index.ts` per lib, path aliases in `tsconfig.base.json` | 97 projects; `apps/` (6), `libs/backend` (46), `libs/frontend` (31), `libs/shared`, `libs/web`, `libs/worker-protocol`; every lib aliased as `@ptah-extension/<name>` with `src/index.ts` (e.g. `tsconfig.base.json:35`); narrow secondary entry points (`@ptah-extension/chat/inspector`, `canvas/focus`, `acp-runtime/testing`) | Follows conventions |
| Electron | main / preload / renderer split; main process composed in one place | `apps/ptah-electron/src/{main.ts,preload.ts,activation,di,ipc,services,windows,menu}`; worker entries via `tsconfig.*-worker.json` and `worker-host/`; renderer kept in a separate app `apps/ptah-extension-webview` | Follows conventions |
| Angular 22 | feature-folder libs, standalone components, lazy routes, `app.config.ts` + `app.routes.ts` | `apps/ptah-extension-webview/src/app/{app.config.ts,app.routes.ts,*.guard.ts}`; lazy libs via `import('@ptah-extension/<lib>')`; OnPush appears in 859 files vs 716 non-spec `@Component` files (≥ full coverage, some files hold several components or non-component classes) | Follows conventions |
| Astro/Starlight | `src/content`, `astro.config.mjs` | `apps/ptah-docs` | Follows conventions (not deeply inspected) |
| tsyringe DI | tokens in a leaf lib, composition root in the app | Tokens in `platform-core` (`PLATFORM_TOKENS`) and `auth-providers-tokens`; composition root `apps/ptah-electron/src/di/container.ts` with phase files `phase-0…phase-4` | Follows conventions |

Flags / misplacements:
- **Host-flavoured names on shared code.** `libs/backend/vscode-core` is the home of platform-agnostic infrastructure (`src/di/register-platform-agnostic.ts`, `src/messaging`, `src/services/subsystem-bringup.ts`) although the product is Electron-first. `libs/backend/vscode-lm-tools` and `type-dts/` (vscode mocks) have the same legacy naming. Name and role diverge; this is a naming/ownership smell, not a layering break.
- **Composition logic outside the composition root.** `libs/backend/cli-engine/src/lib/container.ts`, `libs/backend/session-organization/src/lib/di/start.ts`, `libs/backend/agent-generation/.../template-storage.service.ts` and `libs/backend/workspace-intelligence/.../ignore-pattern-resolver.service.ts` call `container.resolve(...)` directly (service-locator usage). 19 non-spec/non-testing backend files do this.
- **`apps/ptah-electron/src/di/` carries ~25 `*-composition.ts` files** (codex, provider-session, bots, task-end-hook, routing-bypass …). That is acceptable as the composition root but it is large and holds some domain adapters (`task-hygiene-git.adapter.ts`, `provider-session-pid-ledger-store.ts`, `claude-project-discovery.ts`) that look like domain/infrastructure code rather than wiring.
- **Mega-files.** `libs/frontend/chat-streaming/src/lib/agent-monitor.store.ts` (3,730 lines), `libs/frontend/chat-state/src/lib/tab-manager.service.ts` (3,573), `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts` (2,905), `libs/backend/memory-curator/src/lib/code-symbol.store.ts` (1,785).

Overall folder adherence: **follows conventions**, with naming drift (vscode-*) and several oversized files.

## Detected Patterns

| Pattern | Evidence | Confidence |
|---|---|---|
| Nx modular monolith with tag-based layering | `eslint.config.mjs:232-440` (`@nx/enforce-module-boundaries`, `depConstraints` on `scope:*` and `type:*`) | High |
| Composition root / phased DI (tsyringe) | `apps/ptah-electron/src/di/container.ts` (`registerPhase0Platform … registerPhase4Handlers`, child container, `PLATFORM_TOKENS.DI_CONTAINER`) | High |
| Ports & adapters (hexagonal-style platform abstraction) | `libs/backend/platform-core` (tokens/ports) with `libs/backend/platform-electron` and `platform-cli` adapters; `apps/ptah-electron/src/di/electron-adapters.ts` | High |
| Contracts-first / shared kernel | `libs/shared` (zod schemas, `mcp-apps-contracts`), `memory-contracts`, `provider-session-contracts`, `review-contracts`, `voice-contracts`, `auth-providers-tokens`, `libs/worker-protocol` | High |
| Multi-process worker architecture | `libs/worker-protocol`, `libs/backend/worker-host`, `worker-runtime`, `apps/ptah-electron/tsconfig.*-worker.json` | High |
| RPC handler layer (command/RPC dispatch) | `libs/backend/rpc-handlers/src/lib/register-shared-rpc-handlers.ts`, `rpc-allowlist.spec.ts`, `handlers/` | High |
| Component-based Angular with signal stores | `libs/frontend/chat-state/src/lib/*.store.ts|*.service.ts` (`signal(...)`, `inject(...)`) | High |
| Lazy-loaded feature libs with eager "services" subpaths | `eslint.config.mjs:258-287` (`checkDynamicDependenciesExceptions`: `tasks-ui/services`, `marketplace/services`, …) | High |
| Bundle-split via narrow entry points | `chat/inspector`, `canvas/focus`, `marketplace/harness`, `git-ui/open-in` | Medium-High |
| Guard-based surface gating | `apps/ptah-extension-webview/src/app/electron-only-surface.guard.ts`, `review-only-surface.guard.ts` | Medium |
| Architectural lint tooling (DI lint, degradation audit, ratchets) | `tools/di-lint`, `tools/degradation-audit`, pre-push gate (CLAUDE.md) | High |
| DDD (bounded contexts / aggregates) | Domain-named libs (`task-specs`, `memory-curator`, `lane-routing`, `session-organization`) exist, but no aggregate/entity structure was verified | Low |

## Stack Summary

```stack-summary
{"items":[
{"kind":"pattern","name":"Nx tag-based module boundary enforcement","evidence":"eslint.config.mjs (@nx/enforce-module-boundaries with scope:* and type:* depConstraints)","sourcePhase":"architecture-assessment"},
{"kind":"pattern","name":"Phased tsyringe composition root","evidence":"apps/ptah-electron/src/di/container.ts","sourcePhase":"architecture-assessment"},
{"kind":"pattern","name":"Ports and adapters platform abstraction","evidence":"libs/backend/platform-core, libs/backend/platform-electron, apps/ptah-electron/src/di/electron-adapters.ts","sourcePhase":"architecture-assessment"},
{"kind":"pattern","name":"Contracts-first shared kernel","evidence":"libs/shared/src/index.ts, libs/backend/memory-contracts, libs/backend/provider-session-contracts","sourcePhase":"architecture-assessment"},
{"kind":"pattern","name":"Multi-process worker architecture","evidence":"libs/worker-protocol, libs/backend/worker-host, apps/ptah-electron/tsconfig.worker-host.json","sourcePhase":"architecture-assessment"},
{"kind":"pattern","name":"RPC handler registry","evidence":"libs/backend/rpc-handlers/src/lib/register-shared-rpc-handlers.ts","sourcePhase":"architecture-assessment"},
{"kind":"pattern","name":"Signal-based injectable stores (Angular)","evidence":"libs/frontend/chat-state/src/lib/confirmation-dialog.service.ts","sourcePhase":"architecture-assessment"},
{"kind":"pattern","name":"Lazy feature libs with eager /services subpaths","evidence":"eslint.config.mjs checkDynamicDependenciesExceptions","sourcePhase":"architecture-assessment"},
{"kind":"pattern","name":"Route guards for surface gating","evidence":"apps/ptah-extension-webview/src/app/electron-only-surface.guard.ts","sourcePhase":"architecture-assessment"},
{"kind":"pattern","name":"DI and degradation lint tooling","evidence":"tools/di-lint, tools/degradation-audit","sourcePhase":"architecture-assessment"}
]}
```

## Pattern Consistency

Applied correctly:
- **Boundary enforcement is real and strict**: rule severity is `'error'` (`eslint.config.mjs:233`), comments record that rpc-handlers was retagged `type:feature` to clear the last violations, and the dynamic-import exceptions are narrow subpaths only (bare barrels still fail), which is a deliberate guard against bundle regressions.
- **Frontend never reaches backend libs**: grep for `@ptah-extension/(agent-sdk|vscode-core|rpc-handlers|persistence-sqlite)` in `libs/frontend` returned 0 files; `scope:webview` may only depend on `scope:shared`/`scope:webview`.
- **No direct `electron` imports in backend libs** outside the Electron adapter: grep of `from 'electron'` in `libs/` (non-spec) returned no matches in this scan; Electron access goes through `platform-electron`.
- **Single composition root**: `ElectronDIContainer.setup` orders phases 0–4 and the lane-outcomes start only after all phases.

Breakdowns:
- **Service-locator usage**: `container.resolve(` in 19 non-test backend files (e.g. `libs/backend/cli-engine/src/lib/container.ts`, `session-organization/src/lib/di/start.ts`, `agent-generation/src/lib/services/template-storage.service.ts`, `workspace-intelligence/src/file-indexing/ignore-pattern-resolver.service.ts`). The latter two are services resolving from the container instead of constructor injection.
- **Lazy/eager tension**: the exception list in `eslint.config.mjs` has grown to 8 entries, and includes the whole `@ptah-extension/shared`, which turns off the dynamic-import check for the most widely used lib. This is a documented trade-off but weakens the guard.
- **Inconsistent store style on the frontend**: 68 files declare `class …Store`, but `BehaviorSubject/Subject` also appear in a few files (3 non-spec), so signals are dominant with isolated RxJS holdovers.
- **Strictness gap**: `strict: false` in `tsconfig.base.json` weakens the contract guarantees that the contracts-first design relies on.

## Dependency Flow

Intended direction (from `depConstraints`):
`apps (type:app) → feature → data-access/ui/core → util`; `scope:shared` depends only on itself; `scope:webview` and `scope:extension` meet only at `scope:shared`; `scope:electron`/`scope:cli` may use `scope:extension`.

Observations:
- Webview ↔ backend isolation is clean (0 frontend imports of backend libs).
- Fan-in to `vscode-core` is heavy: files in `rpc-handlers` (345), `agent-sdk` (283), `cli-agent-runtime` (153), `auth-providers` (105), `memory-curator` (86) import it (counts of source files containing the string, not distinct imports). It acts as a de-facto core layer and a gravity well; its name still says "vscode".
- `rpc-handlers` is tagged `type:feature` yet imports `agent-sdk` in 213 files, making it an aggregation hub: any domain change touches it.
- `vscode-core/src/messaging/index.ts` references `@ptah-extension/rpc-handlers` and `agent-sdk` strings (grep hit) — verify whether this is an import; if so, a core → feature edge exists that `type:core` constraints (`core` may only depend on `core`/`util`) would normally forbid. Not confirmed in this pass.
- `thoth-runtime`, `cli-engine`, `register-bots-composition.ts` import `rpc-handlers` — runtime/composition libs depending on the handler layer, acceptable for composition but they are libs rather than apps.
- Layer boundary verdict: **good at the scope level, weak inside the backend** where tags are coarse (most backend libs are all `type:feature`), so lib-to-lib cycles and hub dependencies are not prevented by tags.

## Coupling Analysis

Tight-coupling hotspots:
1. `libs/backend/rpc-handlers` (213 files import `agent-sdk`, 345 import `vscode-core`) — central hub.
2. `libs/backend/agent-sdk` (283 files on `vscode-core`; 85 `cli-agent-runtime` files on `agent-sdk`) — `sdk-agent-adapter.ts` at 2,905 lines concentrates responsibilities.
3. `libs/frontend/chat-state/tab-manager.service.ts` (3,573 lines) and `chat-streaming/agent-monitor.store.ts` (3,730 lines): god-services in the UI state layer.
4. `apps/ptah-electron/src/di/phase-2-libraries.ts` / `phase-4-handlers.ts`: knowledge of nearly every lib by construction.
5. Service-locator call sites (19 files) bypass declared constructor dependencies and hide coupling.

Loose-coupling examples:
- `*-contracts` and `*-tokens` libs (`auth-providers-tokens`, `memory-contracts`, `provider-session-contracts`, `voice-contracts`, `review-contracts`) split interface from implementation.
- `platform-core` ports with `platform-electron`/`platform-cli` adapters allow the same backend libs to run under CLI (`cli-engine`, `platform-cli`).
- Worker processes communicate over `libs/worker-protocol` instead of sharing modules.
- Frontend feature libs (`tasks-ui`, `machines-ui`, `marketplace`) are lazy and expose narrow `/services` entries.

## State Management

- **Frontend**: Angular signals inside `@Injectable` services/stores (`chat-state`: `TabManagerService`, `ConfirmationDialogService`, `QueuedFollowUpStore`, `SessionLivenessRegistry`, `ConversationRegistry`), `inject()` for DI, OnPush widely used. RxJS appears sparingly (3 non-spec files with `Subject/BehaviorSubject`). State is split across `chat-state`, `chat-streaming`, `chat-routing`, `chat-execution-tree` libs, which is good decomposition, but the two largest stores have outgrown a single responsibility.
- **Backend**: state in singleton tsyringe services plus SQLite (`persistence-sqlite`, better-sqlite3 + sqlite-vec), `state-storage` worker, workspace-aware storage (`phase-1-infra`, `phase-3-storage`); WAL checkpoint worker exists.
- **Cross-process**: renderer ↔ main via preload/IPC and RPC handlers; push messages through `MESSAGE_HANDLERS` services that must be eager (invariant I-3 noted in `eslint.config.mjs`).
- **Consistency**: signals-first on the frontend is consistent; no global store framework (NgRx) is used, which is fine given the signal-store pattern, but session/tab state lacks a single documented source of truth.

## Pattern Comparison

| Area | Project uses | Recommended for stack | Gap |
|---|---|---|---|
| Angular state | Signals + injectable stores | Signals/signal-based stores (Angular 22) | Aligned; split mega-stores |
| Angular components | Standalone, OnPush, lazy libs | Same | Aligned |
| DI (backend) | tsyringe, phased root | Constructor injection, tokens at leaf, no locator | Replace 19 `container.resolve` sites |
| Layering | Nx tags (`scope`, `type`) | Add finer tags (`layer:domain/application/infra`, platform tags) | Backend libs coarsely tagged; hub libs unconstrained |
| Type safety | `strict: false` | `strict: true` (incremental per project) | Notable gap |
| Module resolution | `node16` base with esbuild bundling | Fine; keep per-app overrides | Low |
| Electron security/process model | Main/preload/renderer + utility workers | Same; contextIsolation via preload | Aligned (not audited here) |
| Naming | `vscode-core`, `vscode-lm-tools` | Host-neutral names | Rename/aliases when Electron-first |
| Contract validation | zod in shared | Same | Aligned |
| Cycle detection | Not evidenced beyond Nx rule | Add `nx graph` cycle check / `madge` in CI | Gap (not verified) |

Priority recommendations:
1. Break up `tab-manager.service.ts`, `agent-monitor.store.ts`, `sdk-agent-adapter.ts` into focused collaborators.
2. Eliminate service-locator `container.resolve` in libs; keep resolution in the composition root.
3. Add finer-grained tags to backend libs and constrain `rpc-handlers`/`vscode-core` fan-in/out.
4. Plan incremental `strict: true` per project, starting with `libs/shared` and contract libs.
5. Rename or alias `vscode-core` to a host-neutral name and confirm the `messaging/index.ts` reference to `rpc-handlers`/`agent-sdk`.
