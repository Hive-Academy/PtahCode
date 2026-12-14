# Elevation Plan — PtahCode

Derived from `01-project-profile.md`, `02-architecture-assessment.md` and `03-quality-audit.md`. Counts are the regex-based figures from those phases. Items marked *(verify)* rest on inference in Phase 3 and need confirmation before work starts.

Verification rule for every item (CLAUDE.md): use the inner loop `npm run verify -- --related -p <projects>` and `npm run verify -- -t lint,typecheck -p <projects>`. Do not run workspace-wide checks. Start each item in its own worktree. CI is the full gate.

---

## Priority Tier 1: Quick Wins (< 1 hour each)

### 1.1 Ban `shell: true` and interpolated `exec(` via ESLint
- **Why:** Phase 3 security #4. The child-process surface is large (`cli-agent-runtime`, `agent-sdk`, `rpc-handlers/utils/skills-sh-cli.ts`). Safe `spawn` with argv arrays is only a convention today.
- **Files:** `eslint.config.mjs`
- **Before:** no rule. A contributor can write `exec(\`git ${arg}\`)`.
- **After:**
```js
{
  files: ['libs/**/*.ts', 'apps/**/*.ts'],
  ignores: ['**/*.spec.ts', 'apps/ptah-electron-e2e/**'],
  rules: {
    'no-restricted-syntax': ['error',
      { selector: "Property[key.name='shell'][value.value=true]", message: 'shell:true is forbidden; use spawn with an argv array.' },
      { selector: "CallExpression[callee.name=/^(exec|execSync)$/] > TemplateLiteral", message: 'No interpolated shell strings.' },
    ],
  },
},
```
- **Impact:** Turns a documented convention into a gate. First run may list existing sites; allowlist those with a reason comment.

### 1.2 Enable `no-console` in non-test source
- **Why:** 214 `console.log` sites in production code. Bot tokens and gateway payloads (Phase 3 #9) could reach logs.
- **Files:** `eslint.config.mjs` (then fix the sites in `libs/`, `apps/`)
- **Before:** `console.log('slack payload', payload);`
- **After:** `this.logger.debug('slack payload received', { type: payload.type });`
- **Impact:** Removes a log-leak vector. Use `warn` severity first, then raise to `error` once the count is 0. Use the project logger, which `vscode-core` already provides.

### 1.3 Require descriptions on `@ts-expect-error` / `eslint-disable`
- **Why:** 17 TS suppressions and 89 `eslint-disable` sites.
- **Files:** `eslint.config.mjs`
- **After:**
```js
'@typescript-eslint/ban-ts-comment': ['error', {
  'ts-expect-error': 'allow-with-description',
  'ts-ignore': true, 'ts-nocheck': true, minimumDescriptionLength: 10,
}],
'eslint-comments/require-description': 'error', // @eslint-community/eslint-plugin-eslint-comments
```
- **Impact:** Every suppression carries a reason. Prefer `@ts-expect-error` so a stale suppression fails the build.

### 1.4 Add dependency audit to CI
- **Why:** Phase 3 #8 found no `npm audit` in workflows. The repo has native modules and security overrides (`onnxruntime-node`, `tar`, `@hono/node-server`).
- **Files:** `.github/workflows/ci.yml`
- **After:**
```yaml
- name: Dependency audit
  run: npm audit --omit=dev --audit-level=high
```
  Alternatively use `actions/dependency-review-action` on PRs.
- **Impact:** Known-vulnerable production dependencies fail the PR.

### 1.5 Pin a line-count ratchet for mega-files
- **Why:** 11 non-spec files over 3,500 lines. Nothing stops them growing.
- **Files:** new `tools/ci/file-size-ratchet.mjs` plus a baseline JSON; wire into `.husky/pre-push` or a CI step. Model it on `tools/degradation-audit`.
- **After (core logic):**
```js
// fail if a file exceeds its recorded baseline, or exceeds 800 lines when it has no baseline
if (lines > (baseline[file] ?? 800)) fail(file, lines);
```
- **Impact:** Stops further growth of `agent-process-manager.service.ts` (5,082), `protocol-dispatcher.ts` (5,066), `tab-manager.service.ts` (3,573) and the others. Baselines only decrease.

### 1.6 Confirm and test the renderer-to-main RPC sender check *(verify)*
- **Why:** Phase 3 #1. `preload.ts:22` pipes any message to `ipcRenderer.send('rpc', ...)`. Security depends on main-side validation.
- **Files:** `apps/ptah-electron/src/preload.ts`, the main-side `rpc` IPC handler under `apps/ptah-electron/src/ipc/`, plus a new spec beside it.
- **After (pattern):**
```ts
ipcMain.on('rpc', (event, message) => {
  if (!isTrustedSender(event.senderFrame?.url)) return; // same fail-closed style as navigation-policy.ts
  ...
});
```
  Add a spec that a foreign-origin frame is rejected.
- **Impact:** Closes the main security hole the analysis could not confirm. If the check already exists, this adds only the missing test.

---

## Priority Tier 2: Small Improvements (1–4 hours each)

### 2.1 Replace `container.resolve` in two library services with constructor injection
- **Why:** Service locator in libs hides coupling (19 files). The two cleanest cases are services, not composition code.
- **Files:** `libs/backend/agent-generation/src/lib/services/template-storage.service.ts`, `libs/backend/workspace-intelligence/src/file-indexing/ignore-pattern-resolver.service.ts`
- **Before:**
```ts
const settings = container.resolve<ISettings>(TOKENS.SETTINGS);
```
- **After:**
```ts
constructor(@inject(TOKENS.SETTINGS) private readonly settings: ISettings) {}
```
- **Impact:** Dependencies become visible and mockable. Check `tools/di-lint` still passes. Leave `cli-engine/src/lib/container.ts` and `session-organization/.../di/start.ts` alone: they are composition entry points (see 3.3).

### 2.2 `safeBackground()` helper plus `no-floating-promises`
- **Why:** 459 `void fn()` and about 582 `.then(` without `.catch`: unhandled rejections in the main process.
- **Files:** a new helper in `libs/shared` or `vscode-core` (next to the logger); `eslint.config.mjs`. Convert the hottest backend files first (`agent-sdk`, `cli-agent-runtime`).
- **Before:** `void this.flushOutput();`
- **After:**
```ts
export const safeBackground = (p: Promise<unknown>, log: Logger, label: string) =>
  void p.catch((e) => log.error(`background task failed: ${label}`, e));
safeBackground(this.flushOutput(), this.logger, 'flushOutput');
```
  Enable `@typescript-eslint/no-floating-promises` at `warn`, with `ignoreVoid: false`, scoped to the converted projects. It needs type info, so scope it per project.
- **Impact:** Failures in background work become logged, not silent. Do it per project, not in one change.

### 2.3 Audit the three `bypassSecurityTrustResourceUrl` call sites
- **Why:** Phase 3 #3. The validators are not confirmed strict.
- **Files:** `libs/frontend/chat-ui/.../artifact-viewer.component.ts:245`, `display-file-viewer.component.ts:369,382`
- **After:** one shared helper, with the scheme allowlist unit-tested:
```ts
export function toSafeFrameUrl(raw: string, san: DomSanitizer): SafeResourceUrl | null {
  const u = URL.parse(raw);
  if (!u || !['https:', 'blob:'].includes(u.protocol)) return null;
  return san.bypassSecurityTrustResourceUrl(u.href);
}
```
  Confirm the iframes use `sandbox` without `allow-same-origin` plus `allow-scripts`.
- **Impact:** One audited bypass point instead of three.

### 2.4 Migrate remaining `@Input/@Output` and `*ngIf/*ngFor`
- **Why:** 19 decorators and 12 structural directives against the `input()`/`output()` and `@if/@for` APIs already used elsewhere.
- **Files:** find with `ptah_grep` on `@Input\(|\*ngIf|\*ngFor` under `libs/frontend`. Use the `angular-developer` skill. The Angular CLI offers `ng generate @angular/core:control-flow` and `:signal-inputs`.
- **Before/after:**
```html
<div *ngIf="open">…</div>   →   @if (open) { <div>…</div> }
```
```ts
@Input() title = '';        →   readonly title = input('');
```
- **Impact:** Consistent idioms. After the change run `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.

### 2.5 Raise `strict` on the contract libs
- **Why:** `strict: false` at `tsconfig.base.json:324`. `libs/shared` already opts in. The contract libs are the cheapest next step.
- **Files:** `libs/backend/memory-contracts`, `provider-session-contracts`, `review-contracts`, `voice-contracts`, `auth-providers-tokens` (each `tsconfig.json`)
- **After:**
```json
{ "compilerOptions": { "strict": true, "noImplicitOverride": true, "noImplicitReturns": true } }
```
- **Impact:** Null-safety where the contracts-first design needs it. These libs are mostly types, so few errors are expected. This starts the roll-out in 4.1.

### 2.6 Add a cycle check to CI
- **Why:** Phase 2 found no cycle detection beyond the Nx rule, and backend libs are coarsely tagged.
- **Files:** `.github/workflows/ci.yml`, `package.json` script
- **After:** `npx nx graph --file=.ptah/tmp/graph.json`, then a small script (or `madge --circular`) that fails on a lib-level cycle. Record existing cycles in a baseline file so the check ratchets.
- **Impact:** Visible hub and cycle regressions.

### 2.7 Add a global Angular `ErrorHandler` *(verify)*
- **Why:** Phase 3 did not read `app.config.ts`.
- **Files:** `apps/ptah-extension-webview/src/app/app.config.ts`
- **After:**
```ts
{ provide: ErrorHandler, useClass: RendererErrorHandler } // logs via RPC to main, shows a toast
```
  If one exists, skip.
- **Impact:** Renderer errors reach the logs instead of the devtools console only.

### 2.8 Add a coverage floor for the weakest projects
- **Why:** No `coverageThreshold` found; `workspace-intelligence` (82/138 spec ratio) and `persistence-sqlite` (107/151) trail their peers.
- **Files:** `libs/backend/workspace-intelligence/jest.config.ts`, `libs/backend/persistence-sqlite/jest.config.ts`
- **After:** read the nightly coverage number first, then set the floor a few points below it:
```ts
coverageThreshold: { global: { lines: <current-3>, branches: <current-3> } },
```
- **Impact:** Coverage cannot silently fall. Keep thresholds off the inner loop, which runs with `--coverage=false`; enforce them in `nightly-coverage`.

---

## Priority Tier 3: Medium Efforts (1–2 days each)

### 3.1 Split `rpc.types.ts` by domain
- **Why:** 4,456 lines in `libs/shared/src/lib/types/rpc.types.ts`. Any edit invalidates every dependent's cache.
- **Files:** `libs/shared/src/lib/types/rpc.types.ts` and a new `libs/shared/src/lib/types/rpc/` directory
- **Before:**
```ts
// rpc.types.ts — one file, all methods
export interface RpcMethodParamsMap { 'chat:start': …; 'task:list': …; /* 300+ entries */ }
```
- **After:**
```ts
// rpc/chat.rpc.ts, rpc/task.rpc.ts, rpc/memory.rpc.ts …
// rpc/index.ts
export type RpcMethodParamsMap = ChatRpc & TaskRpc & MemoryRpc & …;
// rpc.types.ts becomes a re-export so no importer changes
```
- **Migration steps:**
  1. List method-name prefixes and group them by domain (use `ptah_ast_analyze` on the file).
  2. Create one `<domain>.rpc.ts` per group. Move types without changing them.
  3. Re-export everything from `rpc.types.ts`. The public barrel stays identical.
  4. Run the `rpc-allowlist.spec.ts` suite and typecheck `shared`, `rpc-handlers`, `ptah-electron`, `ptah-extension-webview`.
  5. Later, let new RPC methods go straight into domain files.
- **Impact:** Smaller recompile surface and easier review. Zero behavior change. Use the `humanize-library` skill.

### 3.2 Decompose `tab-manager.service.ts` and `agent-monitor.store.ts`
- **Why:** 3,573 and 3,730 lines of UI state in one injectable each.
- **Files:** `libs/frontend/chat-state/src/lib/tab-manager.service.ts`, `libs/frontend/chat-streaming/src/lib/agent-monitor.store.ts`
- **Before:**
```ts
@Injectable({ providedIn: 'root' })
export class TabManagerService { /* tab CRUD + persistence + streaming + queues + liveness … */ }
```
- **After:**
```ts
@Injectable({ providedIn: 'root' })
export class TabManagerService {            // thin facade, same public API
  private readonly tabs = inject(TabCollectionStore);
  private readonly persistence = inject(TabPersistenceService);
  readonly activeTab = this.tabs.activeTab;
}
```
- **Migration steps:**
  1. Map responsibilities with `ptah_ast_analyze`; group methods and signals by concern.
  2. Write characterization tests for the public API (the specs exist; confirm they cover each group).
  3. Extract one collaborator at a time, leaving the original class as a facade delegating to it.
  4. After each extraction, run `npm run verify -- --related -p chat-state,chat-streaming`.
  5. Move consumers off the facade only after all groups are extracted.
  6. Lower the ratchet baseline (1.5).
- **Impact:** Lower review and regression risk in the hottest UI code. See `angular-developer` skill.

### 3.3 Move service-locator composition behind the composition root
- **Why:** 19 `container.resolve` sites (Phase 2/3).
- **Files:** `libs/backend/cli-engine/src/lib/container.ts`, `libs/backend/session-organization/src/lib/di/start.ts`, remaining non-spec sites found by `ptah_grep "container.resolve("`; `apps/ptah-electron/src/di/*-composition.ts`
- **Before:**
```ts
export function start() { const svc = container.resolve(SessionOrg); svc.init(); }
```
- **After:**
```ts
export function start(deps: { svc: SessionOrg }) { deps.svc.init(); }
// composition file in the app:
start({ svc: container.resolve(SessionOrg) });
```
- **Migration steps:**
  1. Classify each of the 19 sites: composition entry (keep, but move to the app or a `*-composition` file), or service (inject).
  2. Do the service cases first (2.1 covers two).
  3. For entry points, change the signature to take resolved dependencies; update callers in `apps/ptah-electron/src/di/`.
  4. Extend `tools/di-lint` with a rule rejecting `container.resolve` outside `**/di/**`, `**/*composition*.ts`, `*.spec.ts`; baseline the remainder.
  5. Verify with `npm run verify -- -p cli-engine,session-organization,ptah-electron`.
- **Impact:** Dependencies are explicit; `cli-engine` hosts stay testable.

### 3.4 Split `protocol-dispatcher.ts`
- **Why:** 5,066-line monolith in `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`.
- **Files:** that file plus new `handlers/<namespace>.handler.ts`
- **Before:** one `switch (method)` or handler table.
- **After:**
```ts
const handlers: Record<string, ProtocolHandler> = {
  ...fileHandlers, ...memoryHandlers, ...agentHandlers,
};
export const dispatch = (m: string, p: unknown) => handlers[m]?.(p) ?? notFound(m);
```
- **Migration steps:** (1) snapshot the dispatched method list into a test; (2) extract one namespace group per commit; (3) keep `dispatch` signature unchanged; (4) rerun the `mcp-bench` fixtures if they cover this path (do not run the benchmark locally unless asked).
- **Impact:** Per-namespace ownership and tests.

### 3.5 Replace `as unknown as` at SDK and RPC bridges
- **Why:** 289 double casts concentrated where SDK or RPC payloads are bridged.
- **Files:** start with a `ptah_grep "as unknown as"` ranking per lib; expected hotspots `agent-sdk`, `cli-agent-runtime`, `rpc-handlers`.
- **Before:**
```ts
const msg = raw as unknown as SdkAssistantMessage;
```
- **After:**
```ts
const msg = SdkAssistantMessageSchema.parse(raw);        // zod 4, already in shared
// or a type guard:  if (!isSdkAssistantMessage(raw)) return; 
```
- **Migration steps:** (1) add a count ratchet; (2) convert boundaries that take external data (SDK events, IPC payloads) to zod or guards; (3) leave test-double casts; (4) lower the ratchet as sites fall.
- **Impact:** Runtime validation at trust boundaries. Do not parse hot-path streaming events without measuring cost.

---

## Priority Tier 4: Large Initiatives (1+ week each)

### 4.1 Incremental `strict: true` across the workspace
- **Why:** The largest type-safety gap (`tsconfig.base.json:324`).
- **Files:** `tsconfig.base.json` and every project `tsconfig*.json`
- **Before:** `"strict": false` globally; only `ptah-electron` and `libs/shared` opt in.
- **After:** `tsconfig.base.json` sets `"strict": true`, with a per-project `"strict": false` list shrinking to zero.
- **Migration steps (ordered):**
  1. Contract libs (2.5).
  2. Leaf backend libs: `platform-core`, `settings-core`, `persistence-sqlite`, `task-specs`.
  3. Mid-tier libs: `memory-curator`, `lane-routing`, `session-organization`.
  4. Hubs last: `vscode-core`, `agent-sdk`, `rpc-handlers`, `cli-agent-runtime`.
  5. Frontend: `chat-types`, `chat-state`, `core`, then feature libs; the renderer app last (Angular templates need `strictTemplates`, check with `typecheck-templates`).
  6. Flip the base default only once every project has opted in; delete the override list.
  Enable the sub-flags one at a time for large projects (`strictNullChecks` first).
- **Dependencies/prerequisites:** 1.3 (suppression hygiene), 3.5 (fewer casts), per-project baselines so CI stays green. Do it after the mega-file splits where a file is both.
- **Risk:** Medium. Large error counts in the hubs; a long-lived branch would conflict. Mitigate with one-project PRs and an error-count ratchet. Behavior is unchanged, but fixes sometimes expose real null bugs; treat those as findings.

### 4.2 Decompose backend god-services
- **Why:** `agent-process-manager.service.ts` (5,082), `session-spawner.service.ts` (4,495), `chat-session.service.ts` (4,260), `git-info.service.ts` (3,899), `sdk-agent-adapter.ts` (2,905), `tasks-store.service.ts` (4,218, frontend), `code-symbol.store.ts` (1,785).
- **Files:** as listed.
- **Before:** one class owns spawn, lifecycle, buffering and control.
- **After:**
```ts
class AgentProcessManager {            // orchestrator
  constructor(private spawner: ProcessSpawner, private buffers: OutputBuffer,
              private lifecycle: ProcessLifecycle, private control: ProcessControl) {}
}
```
- **Migration steps:** (1) per file, write characterization tests around the public methods first; (2) extract collaborators bottom-up (pure helpers, then stateful pieces); (3) keep the public class API stable; (4) one file per PR; (5) lower ratchet baselines (1.5). Use `humanize-library` for each.
- **Dependencies/prerequisites:** 1.5 ratchet. Tests in the process layer must run without real processes (fakes through `platform-core` ports).
- **Risk:** High for `agent-process-manager` and `session-spawner`. They touch child lifecycle, PID ledgers and Windows job handling (`windows-job-native`); a subtle ordering change can leak processes. Mitigate with lane-outcome and process-sampler tooling in `tools/`, small PRs, and manual smoke runs in Electron before merging.

### 4.3 Finer-grained backend layering and hub reduction
- **Why:** Backend libs are all `type:feature`. `rpc-handlers` is imported-from by 213 `agent-sdk` files; `vscode-core` has heavy fan-in (345/283/153/105/86 files).
- **Files:** `eslint.config.mjs` (`depConstraints`), every backend `project.json` tags, `libs/backend/rpc-handlers`, `libs/backend/vscode-core/src/messaging/index.ts`
- **Before:** `tags: ["scope:extension","type:feature"]` on nearly every backend lib.
- **After:**
```json
"tags": ["scope:extension","type:feature","layer:domain"]   // or layer:application / layer:infra / layer:host
```
```js
{ sourceTag: 'layer:domain', onlyDependOnLibsWithTags: ['layer:domain','type:util','scope:shared'] }
```
- **Migration steps:** (1) first confirm the `vscode-core/src/messaging/index.ts` reference to `rpc-handlers`/`agent-sdk` is real (Phase 2 left it unconfirmed); (2) assign layers to contracts and tokens libs, then domain libs, then infra; (3) add constraints in warn mode with a baseline; (4) fix violations by moving interfaces into `*-contracts` libs; (5) switch to error.
- **Dependencies/prerequisites:** 2.6 cycle check. Use `ddd-architecture` for aggregate and context boundaries.
- **Risk:** Medium. Violations may surface cycles that need contract extraction; scope it so each fix is mechanical.

### 4.4 Rename `vscode-core` / `vscode-lm-tools` to host-neutral names
- **Why:** The product is Electron-first, but these libs carry the legacy name and hold shared infrastructure. `type-dts/` holds vscode mocks.
- **Files:** `libs/backend/vscode-core`, `libs/backend/vscode-lm-tools`, `tsconfig.base.json` path aliases, `nx.json`, every importer (very wide fan-in), `eslint.config.mjs` exceptions, CI paths, docs.
- **Migration steps (ordered):**
  1. Add new aliases (for example `@ptah-extension/core-runtime`) pointing at the same `src/index.ts`; keep old aliases.
  2. Codemod importers by lib, one scoped PR per consumer group (`nx` project move generator for the lib itself).
  3. Update ESLint exception lists, `tools/di-lint` configs and workflow filters.
  4. Remove the old aliases when the count of old-alias imports is 0.
  5. Rename `type-dts/` mocks only if no longer used.
- **Dependencies/prerequisites:** 4.3 first (avoid renaming and re-tagging at once); coordinate with all active branches to avoid conflict storms.
- **Risk:** Low behavior risk, high merge-conflict risk. Do it in a quiet window, via a mechanical codemod, in under a few days of wall time. If the benefit does not justify the churn, keep the alias only and document the name.

---

## Summary Matrix

| # | Item | Tier | Effort | Impact | Files |
|---|------|------|--------|--------|-------|
| 1.1 | Ban `shell: true` / interpolated `exec` | 1 | <1h | High (security) | `eslint.config.mjs` |
| 1.2 | `no-console` in production code | 1 | <1h + fixes | Medium | `eslint.config.mjs`, 214 sites |
| 1.3 | Require reasons on suppressions | 1 | <1h | Medium | `eslint.config.mjs` |
| 1.4 | `npm audit` in CI | 1 | <1h | Medium | `.github/workflows/ci.yml` |
| 1.5 | Mega-file line-count ratchet | 1 | ~1h | High (prevents growth) | `tools/ci/`, `.husky/pre-push` |
| 1.6 | Verify and test RPC sender validation | 1 | ~1h | High (security) | `preload.ts`, `src/ipc/` |
| 2.1 | Inject instead of `container.resolve` (2 services) | 2 | 1–2h | Medium | `template-storage.service.ts`, `ignore-pattern-resolver.service.ts` |
| 2.2 | `safeBackground()` + no-floating-promises | 2 | 3–4h (first slice) | High | `vscode-core`, `agent-sdk`, `cli-agent-runtime` |
| 2.3 | One audited trusted-URL helper | 2 | 2–3h | Medium (security) | `artifact-viewer.component.ts`, `display-file-viewer.component.ts` |
| 2.4 | Signal inputs and `@if/@for` migration | 2 | 2–3h | Low-Medium | `libs/frontend/*` (31 sites) |
| 2.5 | `strict` on contract libs | 2 | 2–4h | Medium | `*-contracts`, `auth-providers-tokens` |
| 2.6 | Cycle check in CI | 2 | 2–3h | Medium | `ci.yml`, `package.json` |
| 2.7 | Global Angular `ErrorHandler` *(verify)* | 2 | 1–2h | Medium | `app.config.ts` |
| 2.8 | Coverage floors for weak projects | 2 | 2h | Medium | `workspace-intelligence`, `persistence-sqlite` jest configs |
| 3.1 | Split `rpc.types.ts` | 3 | 1–2d | Medium-High | `libs/shared/src/lib/types/rpc.types.ts` |
| 3.2 | Decompose tab-manager and agent-monitor stores | 3 | 2d each | High | `chat-state`, `chat-streaming` |
| 3.3 | Remove service locator from libs | 3 | 1–2d | Medium-High | 19 files, `apps/ptah-electron/src/di/`, `tools/di-lint` |
| 3.4 | Split `protocol-dispatcher.ts` | 3 | 1–2d | Medium | `vscode-lm-tools/.../mcp-core/` |
| 3.5 | Replace `as unknown as` with schemas/guards | 3 | 2d (first pass) | High | 289 sites, boundaries first |
| 4.1 | Workspace-wide `strict: true` | 4 | 3–6 weeks | Very High | `tsconfig.base.json`, all project tsconfigs |
| 4.2 | Decompose backend god-services | 4 | 2–4 weeks | High | `agent-process-manager`, `session-spawner`, `chat-session`, `git-info`, `sdk-agent-adapter`, `tasks-store` |
| 4.3 | Layer tags and hub reduction | 4 | 1–2 weeks | High | `eslint.config.mjs`, backend `project.json` files |
| 4.4 | Rename `vscode-*` libs to host-neutral names | 4 | 1 week | Low-Medium | `vscode-core`, `vscode-lm-tools`, `tsconfig.base.json` |

**Suggested order:** 1.5 → 1.1 → 1.6 → 1.3 → 1.4 → 2.5 → 2.1 → 2.2 → 3.1 → 3.3 → 3.2 → 3.5 → 4.3 → 4.1 → 4.2 → 4.4. Ratchets first, so later refactors cannot regress what earlier ones fixed.

**Skills to invoke:** `humanize-library` (splits in 3.1, 3.4, 4.2), `angular-developer` (2.4, 3.2), `ddd-architecture` (4.3), `orchestration` (any Tier 3–4 item), `tribunal` (independent review of 4.2 plans).
