# Implementation Plan - TASK_2027_048_92ed

Program plan for GitHub issue #2289. Each phase (P1-P5) is one child task and
one PR. Paths are relative to the worktree root
`.claude-worktrees/pi-codex-unsloth-magnitude/`.

## Inputs and constraints

- Requirements used: GitHub issue #2289 (body, no comments), the user scope in
  `context.md`, root `CLAUDE.md`, the prior Pi package survey
  `.ptah/specs/TASK_2026_2549_3549/research-official-plugins.md:20-40`.
- External facts (docs, not repository evidence): Magnitude docs
  (`docs.magnitude.dev` installation/cli-only, api/endpoints, api/network-access,
  reference/configuration-file, faq) and `pi.dev/packages/pi-codex` (v0.1.1,
  Apache-2.0).
- Corrections applied: none.
- Design handoff used: none. P1 and P5 change renderer settings UI; the child
  task must get a ui-ux-designer pass or follow existing settings patterns, and
  must run the mandatory Electron visual check.
- Missing decision-critical input: no `task-description.md` and no
  `research-report.md`. Resolved by deriving acceptance criteria from the issue
  checklist (see "Architecture-level quality requirements") and recording the
  remaining choices as D-PI1..D-PI6.

## Codebase evidence

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| `PI_MODEL_SOURCES` has two records: `unsloth-local` (`openai-completions`, loopback, `root:'/v1'`, bearer) and `anthropic` (fixed origin, `x-api-key`) | `libs/backend/auth-providers/src/lib/auth/pi-model-source.ts:12-52` | A new Pi source is a new record here. |
| `piSourceOrigin` accepts loopback only if `apiRoot` literally matches `http(s)://127.0.0.1\|[::1](:port)/v1/?` and the connection is Unsloth or a custom id | `pi-model-source.ts:73-112` | Magnitude's `/inference/v1` root does not pass today; a new record needs its own `root`. |
| Pi source id union hard-coded in Electron zod | `apps/ptah-electron/src/di/pi/pi-connection.ts:45`, `pi-history.ts:343` | Every union site must change together (list in P4). |
| Shared and contract unions | `libs/shared/src/lib/types/rpc/rpc-providers.types.ts:578`, `libs/backend/provider-session-contracts/src/lib/provider-session.types.ts:163`, `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts:162-171` | Cross-lib contract change; P4 touches shared, contracts, rpc-handlers and Electron. |
| Billing: `unsloth-local` is `'local'`, everything else `'api-key'` | `apps/ptah-electron/src/di/pi/pi-billing.ts:22-26` | Magnitude Pi source must be added as `'local'`, or it is mis-billed. |
| Custom OpenAI entries are mapped to `unsloth-local` | `pi-connection.ts:926-940` | `unsloth-local` already means "any loopback OpenAI server"; do not rename it (stored selection, consent and history reference it). |
| Pi worker loads no extensions, packages, skills; `PI_OFFLINE=1`; fake relay provider | `apps/ptah-electron/src/di/pi/pi-worker.ts:525-592`, `pi-protocol.ts:115-154`, `pi-worker.ts:52-54` | The npm `pi-codex` extension cannot run without dismantling Pi isolation. |
| Pi slash commands are host-expanded; built-ins refused; `parsePiCommand` accepts `:` in names | `apps/ptah-electron/src/di/pi/pi-command.ts:8-50` | `/codex:*` can be resolved host-side before discovery. |
| Pi can start CLI lanes through `previewLane` -> `AgentProcessManager.previewPiLane`, owner = Pi session | `apps/ptah-electron/src/di/pi/pi-tools.ts:385-398`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:528-556` | Codex-in-Pi reuses the lane path; ownership check (`parentSessionId !== owner`) already exists. |
| `AgentProcessManager` exposes `spawn`, `getStatus`, `listTrackedAgents`, `readOutput`, `stop` | `agent-process-manager.service.ts:1050, 3379, 3572, 3686, 4583` | `/codex:status/result/cancel` map onto these. |
| Codex lane adapter resolves binary, account, quota and `codexUsageRef` per launch | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:588-735` | Attribution and "no second login" come free when Codex runs as a lane. |
| Lane usage becomes `accountRef` only when `info.cli === 'codex'` | `libs/backend/cli-agent-runtime/.../lane-completion-outcome.ts:315-318, 415-427` (report citation; implementer to re-open) | Codex-in-Pi must spawn with `cli: 'codex'`, not a custom runner. |
| Pi turn-end hook event exists | `apps/ptah-electron/src/di/pi/pi-hooks.ts:37, 113` | Seam for `/codex:gate` (stop-time review). |
| Unsloth built-in entry: `unsloth-studio`, `http://127.0.0.1:8888`, Anthropic Messages, key required, `modelsEndpoint` | `libs/shared/src/lib/providers/entries/unsloth-provider-entry.ts:14-28` | Unsloth already reaches main chat, lanes and bots as a Claude-SDK provider. |
| Unsloth in every background cell | `libs/shared/src/lib/providers/background-role-matrix.ts:81` | `SDK_CELLS` `satisfies Record<SdkProviderId, MatrixCell>` (line 88): a new built-in id must be added or typecheck fails. |
| Registry array and runtime routing | `libs/shared/src/lib/providers/provider-registry.ts:255-262, 302-310, 732-746` | A new entry without `providerSession` routes to `claude-sdk` and is lane-eligible through `getPtahCliLaneProvider`. |
| `supportsOptionalApiKey` field exists | `provider-registry.ts:159-168` | Magnitude can accept no key on localhost and a key otherwise. |
| Unsloth-specific branches: env fallback refusal, address-bound key, moved base URL | `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts:635`, `libs/backend/vscode-core/src/services/auth-secrets.service.ts:19`, `libs/backend/auth-providers/src/lib/provider-models.service.ts:858` | Magnitude must get the same treatment (key bound to address, no shell-env fallback). |
| Loopback model catalog with 8 s timeout, 1 MiB cap, no redirects, failure kinds `missing-key/refused/unavailable/stale/empty` | `libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.ts:92-126`, exported `libs/backend/auth-providers/src/index.ts:165` | Basis of the shared local health probe (P1); today it is Pi-only. |
| Provider keys in SecretStorage under `PROVIDER_KEY_SECRET_PREFIX = 'ptah.auth.provider.'` | `libs/backend/platform-core/src/provider-key-slots.ts:24` | Magnitude key stored the same way. |
| Connection check skips `isLocal` and non-apiKey providers | `libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts:77-92` | Health must be its own check, not the key check. |
| `provider:` is an allowlisted RPC prefix | `libs/backend/rpc-handlers/src/lib/rpc-allowlist.spec.ts:320-323` | New methods use `provider:` names. |
| CLI wrapper precedent: `execFile`, `shell:false`, timeout, `maxBuffer`, failure kinds `timeout/overflow/exec`, install discovery | `libs/backend/remote-access/src/lib/tailscale/tailscale-cli.ts:95-122, 147-204` | Template for `magnitude ... --json`. |
| Long-running child precedent with forced-kill ceiling | `libs/backend/codex-runtime/src/lib/codex-app-server-process.ts:153, 831-917`; `killProcessTree` `libs/backend/platform-core/src/utils/process-tree-reaper.ts:94` | Template for supervising `magnitude serve`. |
| Lib tags: `remote-access` is `scope:electron`, `codex-runtime` is `scope:extension` | `libs/backend/remote-access/project.json:6`, `libs/backend/codex-runtime/project.json:6` | A Magnitude manager used only by Electron is `scope:electron`, `type:feature`. |
| Renderer provider settings live under one folder; Pi settings component checks `'anthropic'` | `libs/frontend/chat/src/lib/settings/providers/` (`provider-setup-wizard.component.ts:333-355`, `pi-settings.component.ts:57, 277`) | P1/P5 UI extends these; no new settings page. |

## Architecture decision

- Chosen approach:
  1. **Codex in Pi as host-resolved Pi commands over existing Codex lanes**
     (not the npm `pi-codex` extension). `/codex:*` is a reserved Pi command
     namespace handled in the host before workspace command discovery; review
     and rescue start a `cli: 'codex'` lane owned by the Pi session through the
     existing `previewPiLane` gate; status/result/cancel read and stop only
     lanes that this Pi session owns.
  2. **Unsloth first class = setup, health and errors** on top of the existing
     built-in entry. One shared local-provider health contract (reachable, key
     accepted, model loaded, model list) generalised from the Pi loopback
     catalog, exposed by one RPC and reused by Magnitude.
  3. **Magnitude as a built-in Claude-SDK provider entry** (Anthropic endpoint
     `/inference/anthropic`) for main chat, lanes, bots and background roles,
     plus a new Pi source `magnitude-local` on the OpenAI endpoint
     `/inference/v1`, plus an Electron-only Magnitude manager for install
     detection, serve supervision and `--json` model commands.
- Rationale: Pi isolation is deliberate (no extensions, offline, fake relay); the
  lane path already supplies binary resolution, Ptah-managed login, quota checks,
  cancel and account attribution. The prior survey reached the same verdict
  ("No. Use existing lane"). Unsloth already reaches all surfaces, so only the
  setup gap is real. Magnitude's Anthropic endpoint lets it reuse the
  Claude-SDK path with no proxy, exactly like Unsloth.
- Rejected alternatives:
  - Vendor or `pi install` the `pi-codex` npm package into the worker: needs
    enabling Pi extensions, network and the real HOME in the worker, runs an
    unreviewed third-party companion script, bypasses lane attribution and
    quota, and duplicates Codex process management. Loses on security and on
    the attribution requirement.
  - Rename `unsloth-local` to a generic `loopback-openai` source and route
    Magnitude through it: breaks stored `provider.ptah-pi.selection`,
    `consent.json` grants and saved history that reference the id. Adding one
    record is smaller and reversible.
  - Magnitude through `requiresProxy: true` (OpenAI proxy) for main chat: adds
    a translation hop when the server speaks Anthropic natively.
  - A platform-core port for Magnitude: only Electron needs to manage the
    process; a port with a single adapter is a speculative abstraction. If the
    CLI benchmark later needs it, extract the port then.
- Assumptions (each to be resolved by the owning child task):
  - A1 (P3): Claude SDK with `ANTHROPIC_BASE_URL=http://127.0.0.1:10100/inference/anthropic`
    posts to `/inference/anthropic/v1/messages`. Docs list only the full path.
    Check against a running `magnitude serve` before merging P3.
  - A2 (P3/P5): `magnitude models list --json` and `status` output shapes are
    not published. P5 must capture real samples into spec fixtures and parse
    with zod, tolerating unknown fields; `status` may not support `--json`
    (fall back to `GET /health`).
  - A3 (P3): localhost requests need no key (docs: key guards network access;
    `network.requireApiKey` default true applies to other devices). Verify; if a
    key is required on loopback, keep the key field required.
  - A4 (P2): the Pi CLI lane (`cli: 'pi'`) can itself start a nested `codex`
    lane. Check `AgentSpawnEnvironment.checkPiRegistryTarget` and lane nesting
    policy in `agent-process-manager.service.ts` before enabling `/codex:*` in
    Pi lanes.
  - A5 (P2): a lane started from Pi already renders as a lane card in the Pi
    chat transcript. Verify in `pi-composition.ts` lane-event projection; if
    not, P2 adds the projection.
- Effect on existing code: no source is replaced. `unsloth-local`, the Unsloth
  entry and the Codex lane adapter stay. `createStoredLoopbackCatalog` is
  generalised (origin validator injected) and keeps its Pi caller. No DB or
  migration change in any phase.

## Component specifications

### 1. Local provider health contract (P1)

- Purpose: one answer to "is this local provider ready" for Unsloth, later
  Magnitude.
- Responsibilities: probe reachability, key acceptance, model list and "a model
  is loaded"; map failures to a closed set of user-readable kinds.
- Verified contracts and entry points: `createStoredLoopbackCatalog`
  (`stored-loopback-catalog.ts:92-126`) and its failure kinds; provider lookup
  `getAnthropicProvider` (`provider-registry.ts:657`); key read through
  `IAuthSecretsService.getProviderKey` (`auth-secrets.service.ts:104-137`, report
  citation).
- Dependencies: auth-providers (probe) -> shared (entry data). The probe keeps
  the origin check injectable so Pi keeps `piSourceOrigin('unsloth-local', ...)`
  and the provider path validates against the entry's base URL.
- Integration points: new RPC `provider:localHealth` { providerId } ->
  { state: 'ready' | 'no-model' | 'missing-key' | 'bad-key' | 'unreachable' |
  'unavailable', models?: {id, contextWindow?}[], checkedAt }. Types in a new
  domain file `libs/shared/src/lib/types/rpc/rpc-local-providers.types.ts`
  (do not grow `rpc-providers.types.ts`, 626 lines). Handler under
  `libs/backend/rpc-handlers/src/lib/handlers/`, registered in
  `register-shared-rpc-handlers.ts`.
- Failure behaviour: never throws to the renderer for an unhealthy server;
  returns the state. Key never appears in the result or logs (the catalog
  already drops model ids containing the key, `stored-loopback-catalog.ts:72`).
  Timeout 8 s, no redirects, 1 MiB cap (inherited).
- Quality requirements: loopback only for built-in local entries; no retry loop
  (user presses "Check again").
- Verification seam: unit spec of the probe with a fake fetch per state;
  handler spec; `rpc-allowlist.spec.ts` and `apps/ptah-electron/src/di/rpc-surface.spec.ts`.
- Files: MODIFY `libs/backend/auth-providers/src/lib/auth/stored-loopback-catalog.ts`,
  `libs/backend/auth-providers/src/index.ts`; CREATE
  `libs/shared/src/lib/types/rpc/rpc-local-providers.types.ts`,
  `libs/backend/rpc-handlers/src/lib/handlers/local-provider-health-rpc.handlers.ts`
  (+ spec); MODIFY `libs/shared/src/lib/types/rpc.types.ts` (method map),
  `libs/backend/rpc-handlers/src/lib/register-shared-rpc-handlers.ts`,
  `apps/ptah-electron/src/di/rpc-surface.spec.ts` if it lists methods.

### 2. Unsloth guided setup and surface coverage (P1)

- Purpose: make Unsloth usable without guesswork on every surface.
- Responsibilities: setup steps in the provider wizard (start Studio, copy key,
  confirm address), health badge and "Check again", live model picker from the
  health result, clear error copy per state; regression specs proving Unsloth is
  selectable for main chat, Ptah CLI lanes and bots.
- Verified contracts and entry points: `ProviderSetupWizardComponent` local
  branches (`provider-setup-wizard.component.ts:333-355`),
  `ProvidersSettingsStateService` (`libs/frontend/core/src/lib/services/providers-settings-state.service.ts:242, 762`),
  lane gate `resolveLaneProvider` (`libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts:135-140`),
  bot gate (`libs/backend/bots/src/lib/bot-run-config.ts:166-181`) - report
  citations, re-open before editing.
- Dependencies: renderer -> RPC `provider:localHealth` only.
- Failure behaviour: each health state has one sentence and one action; no
  silent fallback to another provider.
- Quality requirements: keyboard and screen-reader labels on the health badge;
  both themes.
- Verification seam: component specs; mandatory Electron visual check of the
  wizard and connection drawer, both themes.
- Files: MODIFY `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts`
  (+ template/spec), `connection-detail-drawer.component.ts`,
  `libs/frontend/core/src/lib/services/providers-settings-state.service.ts`;
  CREATE a small `local-provider-health.component.ts` in the same folder
  (shared with P5); add specs in `ptah-cli-registry` and `bot-run-config` specs.

### 3. Pi Codex command router (P2)

- Purpose: run Codex review and rescue from a Pi session, pi-codex style.
- Responsibilities: reserve the `codex:` namespace in Pi; map
  `review`, `adversarial-review`, `rescue <task>` to a lane spawn request
  (`cli: 'codex'`, workspace cwd, read-only permission for reviews, the user's
  lane permission for rescue) with a fixed prompt template; map
  `status`, `result <id>`, `cancel <id>` to `listTrackedAgents` / `readOutput` /
  `stop` filtered by `parentSessionId === piOwner`; `setup` reports Codex
  readiness (binary found, version, signed-in account) without starting a login.
- Verified contracts and entry points: `parsePiCommand`/`expandPiCommand`
  (`pi-command.ts:8-50`); `previewPiLane` (`agent-process-manager.service.ts:528`)
  with owner check (`:556`); `getStatus`, `listTrackedAgents`, `readOutput`,
  `stop` (`:3379, 3572, 3686, 4583`); readiness via `CodexReadinessReader`
  exported from auth-providers `providers/codex/index.ts:5-26` (report citation,
  re-open).
- Dependencies: Electron Pi composition -> cli-agent-runtime
  (AgentProcessManager, already resolved lazily in `pi-composition.ts:1740-1790`).
  No new lib, no change to codex-runtime.
- Integration points: spawn goes through the same PiGate approval card as the
  model-initiated lane tool (`pi-gate.ts:318-400`), so the user approves each
  Codex run. Results return as text turns in the Pi chat; progress comes from
  the lane card (A5).
- Failure behaviour: Codex missing or signed out -> `RpcUserError` with
  "Set up Codex in Settings"; quota exhausted -> adapter error surfaced as is
  (`codex-app-server-lane.adapter.ts:700-705`); unknown or foreign job id ->
  "No Codex job with that id in this chat".
- Quality requirements: no new Codex login; no access to lanes of other
  sessions; review prompt is read-only (no edits) and states the git range.
- Verification seam: spec for the router with a fake AgentProcessManager
  (ownership filter, each command, refusal paths); extend `pi-command.spec.ts`.
- Files: CREATE `apps/ptah-electron/src/di/pi/pi-codex-commands.ts` (+ spec);
  MODIFY `apps/ptah-electron/src/di/pi/pi-command.ts`, `pi-composition.ts`
  (wire router into the command path).

### 4. Pi Codex gate (P2, optional per D-PI3)

- Purpose: opt-in stop-time Codex review of the last Pi turn.
- Responsibilities: a per-session toggle set by `/codex:gate on|off`; on turn
  end, if on and the turn changed files, start a read-only review lane.
- Verified contracts: `PiTurnEndHookEvent` and `createPiHooks`
  (`pi-hooks.ts:37, 113`).
- Failure behaviour: gate failure never blocks the turn; it posts a notice.
- Verification seam: hook spec.
- Files: MODIFY `apps/ptah-electron/src/di/pi/pi-hooks.ts`, the router above.

### 5. Magnitude provider entry (P3)

- Purpose: Magnitude selectable in main chat, lanes, bots and background roles.
- Responsibilities: `MAGNITUDE_PROVIDER_ENTRY` (id `magnitude-local`, name
  "Magnitude", `baseUrl: 'http://127.0.0.1:10100/inference/anthropic'`,
  `authEnvVar: 'ANTHROPIC_AUTH_TOKEN'`, `authType: 'apiKey'`,
  `supportsOptionalApiKey: true` (A3), `requiresProxy: false`,
  `modelsEndpoint: 'http://127.0.0.1:10100/inference/v1/models'`,
  `helpUrl: 'https://docs.magnitude.dev/installation/cli-only'`); register it;
  add an `SDK_CELL`; mirror the Unsloth-specific branches (no shell-env key
  fallback, address-bound key, moved base URL); add it to the health contract.
- Verified contracts: `AnthropicProvider` (`provider-registry.ts:70-212`),
  `ANTHROPIC_PROVIDERS` (`:221-271`), `SDK_CELLS` (`background-role-matrix.ts:76-88`),
  Unsloth branches (`api-key.strategy.ts:635`, `auth-secrets.service.ts:19`,
  `provider-models.service.ts:858`).
- Dependencies: shared only for the entry; auth-providers and vscode-core for the
  branches. Adding a `vscode-core` touch is the existing Unsloth precedent, not a
  new dependency edge.
- Failure behaviour: server not running -> health `unreachable` with "Start
  Magnitude" action (P5) or docs link.
- Quality requirements: id must not collide with custom entries; a user custom
  entry with id `magnitude-local` would be rejected after upgrade
  (`provider-registry.ts:374-379`) - check the collision path and show a clear
  message rather than dropping the entry.
- Verification seam: registry spec, background-matrix type check, api-key
  strategy spec, health spec case.
- Files: CREATE `libs/shared/src/lib/providers/entries/magnitude-provider-entry.ts`;
  MODIFY `libs/shared/src/lib/providers/provider-registry.ts`,
  `libs/shared/src/lib/providers/index.ts`,
  `libs/shared/src/lib/providers/background-role-matrix.ts`,
  `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts`,
  `libs/backend/vscode-core/src/services/auth-secrets.service.ts`,
  `libs/backend/auth-providers/src/lib/provider-models.service.ts`, the P1
  health handler.

### 6. Magnitude Pi source (P4)

- Purpose: Magnitude as a Pi model source.
- Responsibilities: add `PI_MODEL_SOURCES['magnitude-local']` (`openai-completions`,
  loopback, `root: '/inference/v1'`, `route: '/chat/completions'`, bearer,
  `pricing: 'local'`, timeouts copied from Unsloth); extend `piSourceOrigin` so a
  loopback record checks its own `root`; widen every source union; billing
  `'local'`; settings source listing; model catalog for the new source.
- Verified contracts (every union site): `pi-model-source.ts:12-52, 73-112`;
  `pi-connection.ts:45, 50, 131-135, 437-452, 483, 911-944, 985`;
  `rpc-providers.types.ts:578`; `provider-session.types.ts:163`;
  `provider-session-open-request.ts:162-171`; `pi-history.ts:343, 807-810`;
  `pi-billing.ts:25`; `pi-settings.ts:197-199, 313, 333`;
  `pi-capabilities.ts:25, 29`; `pi-consent.ts:403`;
  `stored-loopback-catalog.ts:104`; `pi-worker.test-support.ts:298-299`;
  `libs/frontend/chat/src/lib/settings/providers/pi-settings.component.ts:57, 277`.
- Dependencies: unchanged direction (shared <- contracts <- rpc-handlers <- Electron).
- Failure behaviour: a stored selection with an unknown source id still fails
  closed as today; existing `unsloth-local` selections unaffected.
- Verification seam: `pi-connection.spec.ts`, `pi-settings.spec.ts`,
  `pi-history.spec.ts`, a billing spec case, open-request spec.
- Files: MODIFY all files listed above (about 14).

### 7. Magnitude manager (P5)

- Purpose: Ptah manages a local Magnitude install.
- Responsibilities: detect install (`~/.magnitude/cli`, PATH; Windows path);
  run `magnitude <cmd> --json` with timeout, `shell:false`, argument arrays,
  minimal env, `maxBuffer`; supervise one Ptah-owned `magnitude serve` child
  (start, stop with process-tree kill and ceiling, exit reporting; only stop
  what Ptah started); `models list/pull/load/recommend`; read `network.apiKey`
  from `~/.magnitude/config.json` only on an explicit "Import key" action and
  store it through `setProviderKey`; install only after a native confirmation
  dialog that shows the exact command, otherwise link to docs.
- Verified contracts: CLI pattern `tailscale-cli.ts:95-122, 147-204`; child
  supervision `codex-app-server-process.ts:831-917`, `killProcessTree`
  (`process-tree-reaper.ts:94`); PID helpers `apps/ptah-electron/src/di/safe-pid.ts:14-49`
  (report citation).
- Dependencies: new lib `libs/backend/magnitude-runtime` tagged
  `scope:electron`, `type:feature` (precedent `remote-access/project.json:6`),
  wired in an Electron composition file under `apps/ptah-electron/src/di/`,
  registered in `expected-resolvable.ts`. RPC `provider:magnitudeStatus`,
  `provider:magnitudeServe` {action:'start'|'stop'}, `provider:magnitudeModels`
  {action:'list'|'recommend'|'pull'|'load', model?}, `provider:magnitudeInstall`,
  `provider:magnitudeImportKey`; types in the P1 domain file.
- Failure behaviour: non-zero exit or parse failure -> typed error state with
  stderr excerpt redacted (`redactSecrets`); serve crash -> status `stopped`
  with last error, no auto-restart loop; app quit stops the Ptah-owned child;
  pull is long-running: progress events, cancellable, one at a time.
- Quality requirements: no string-built commands; install command shown
  verbatim and run only after confirmation (remote script); key never sent to
  the renderer (only "key stored: yes/no"); remote RPC callers refused for
  install, serve and import (same stance as `pi-settings.ts:148-153`).
- Verification seam: lib unit specs with a fake exec (each failure kind, JSON
  fixtures from A2), supervisor spec with a fake child, RPC handler specs,
  `container.smoke.spec.ts`; Electron visual check of the Magnitude panel.
- Files: CREATE `libs/backend/magnitude-runtime/` (project.json, src/index.ts,
  `magnitude-cli.ts`, `magnitude-serve-supervisor.ts`, `magnitude-config.ts`,
  specs), `apps/ptah-electron/src/di/magnitude-composition.ts`,
  `libs/backend/rpc-handlers/src/lib/handlers/magnitude-rpc.handlers.ts` (+ spec),
  `libs/frontend/chat/src/lib/settings/providers/magnitude-manager.component.ts`;
  MODIFY `tsconfig.base.json` (path alias), `apps/ptah-electron/src/di/expected-resolvable.ts`,
  the matching `phase-*.ts`, `register-shared-rpc-handlers.ts` or the Electron
  handler registration (decide by whether `rpc-handlers` may import an
  `scope:electron` lib; if not, register from the Electron app),
  `libs/shared/src/lib/types/rpc/rpc-local-providers.types.ts`, `rpc.types.ts`.

## Integration architecture

- Data flow:
  - Codex in Pi: user types `/codex:review` -> Pi host command path ->
    `pi-codex-commands` -> `previewPiLane` (PiGate card) -> `AgentProcessManager.spawn`
    (`cli: 'codex'`) -> `CodexAppServerLaneAdapter` (binary, account, quota,
    `codexUsageRef`) -> lane output -> Pi chat; completion -> `recordLaneUsageOutcome`
    with `accountRef`.
  - Local health: renderer -> `provider:localHealth` -> probe -> loopback
    `/v1/models` (Unsloth) or `/inference/v1/models` (Magnitude) -> state.
  - Magnitude chat: Claude SDK -> `http://127.0.0.1:10100/inference/anthropic/v1/messages`.
  - Magnitude Pi: Pi worker relay -> host `pi-consent` send ->
    `http://127.0.0.1:10100/inference/v1/chat/completions`.
- State or persistence: settings keys only - existing `provider.<id>.baseUrl`
  and `provider.ptah-pi.selection` (new source id value), new
  `provider.magnitude-local.manage` { autoStartServe: boolean } (default false),
  and in-memory per-Pi-session gate flag (D-PI3). Keys in SecretStorage under
  `ptah.auth.provider.magnitude-local`. No database change.
- External boundaries: loopback HTTP (validated origin, no redirects, size cap,
  timeout); `magnitude` CLI (argument arrays, zod-parsed JSON); remote install
  script (explicit confirmation only); `~/.magnitude/config.json` (size-capped,
  zod-parsed, read on demand).
- Failure and rollback: each phase is additive; reverting a PR removes a
  capability without data migration. A stored Pi selection naming
  `magnitude-local` after a revert fails closed as an unknown source.
- Observability: logger warnings with stable codes (`LOCAL_HEALTH_*`,
  `MAGNITUDE_CLI_*`, `PI_CODEX_*`), never including keys or prompts.

## Architecture-level quality requirements

- Functional:
  - `/codex:review`, `/codex:adversarial-review`, `/codex:rescue`,
    `/codex:status`, `/codex:result`, `/codex:cancel`, `/codex:setup` work in an
    Electron Pi chat with the Codex login Ptah manages; usage rows carry the
    Codex `accountRef`.
  - Unsloth: health shows the six states correctly; model picker lists loaded
    models; Unsloth selectable in main chat, lanes, bots, background roles, Pi.
  - Magnitude: same surfaces as Unsloth plus Pi; settings start/stop serve,
    list/pull/load models, show recommendations; install only after consent.
- Performance: health probe at most 8 s; no polling timer per provider row
  (check on open and on demand); serve supervisor holds one child only.
- Security: no Pi extension loading; no shell strings; key never reaches a model
  prompt, the renderer, or logs; remote RPC refused for install/serve/import.
- Maintainability: `platform-cli` and `cli-engine` must still build and their
  specs pass (`SDK_CELLS` and registry changes affect them through shared).
  No new `vscode-core` imports in host-neutral libs beyond the Unsloth-parallel
  branch in `auth-secrets.service.ts` (already in vscode-core).
- Testability: each phase ships unit specs for its new logic and a regression
  spec per surface gate it claims.

## Open user decisions

- **D-PI1 Codex-in-Pi mechanism.** Options: (a) host-resolved `/codex:*`
  commands over existing Codex lanes (Recommended); (b) bundle and load the npm
  `pi-codex` extension in the Pi worker. (a) keeps Pi isolation and gives
  attribution, quota and cancel for free; (b) matches the package exactly but
  requires enabling Pi extensions and running a third-party script.
- **D-PI2 Codex-in-Pi for Pi lanes.** Options: (a) Pi chat sessions only in P2,
  Pi lanes later after A4 is checked (Recommended); (b) both in P2.
- **D-PI3 `/codex:gate`.** Options: (a) ship in P2 behind the per-session
  toggle, default off (Recommended); (b) defer to a follow-up.
- **D-PI4 Codex/OpenAI as a Pi model source** (issue open question). Options:
  (a) out of scope for this program; file a follow-up (Recommended);
  (b) OpenAI API key as a fixed-origin Pi source; (c) ChatGPT plan login as a
  Pi source. (c) raises provider-terms questions (the survey marked similar
  packages "Hold for terms").
- **D-PI5 Magnitude install.** Options: (a) run the official script only after
  a confirmation dialog showing the exact command (Recommended, issue wording);
  (b) docs link only.
- **D-PI6 Magnitude serve lifetime.** Options: (a) Ptah starts serve only on
  user action, stops it on app quit, optional auto-start setting default off
  (Recommended); (b) leave serve running after Ptah quits; (c) recommend the
  user's own systemd/launchd service and never supervise.

## Team-leader handoff

- Recommended executors: P1 backend-developer (health) + frontend-developer
  (wizard) + ui-ux-designer pass; P2 backend-developer (Electron Pi); P3
  backend-developer; P4 backend-developer (cross-lib union change, one
  executor to keep the union consistent); P5 backend-developer (runtime lib,
  RPC) + frontend-developer (panel) + devops check for the new project.json.
- Complexity: HIGH overall (five PRs, cross-lib contracts, process supervision).
  Per phase: P1 MEDIUM, P2 MEDIUM, P3 LOW-MEDIUM, P4 MEDIUM, P5 HIGH.
- Dependencies and ordering: P1 || P2; P3 after P1; P4 and P5 after P3, parallel
  with each other (file-disjoint except `rpc-local-providers.types.ts`, which
  only P5 touches). P2 and P4 both touch `pi-composition.ts`/`pi-connection.ts`
  areas; merge P2 first if they overlap in time.
- Parallel-safe work: P1 and P2; P4 and P5.
- Files affected: listed per component above (CREATE / MODIFY). No REWRITE.
- Verification points: resolve A1-A5 in the owning phase; honour the Codex lane
  attribution contract (`cli: 'codex'`); keep `rpc-allowlist.spec.ts`,
  `rpc-surface.spec.ts`, `container.smoke.spec.ts` green; inner loop per
  CLAUDE.md (`npm run verify -- --related -p <projects>` then
  `-t lint,typecheck`), `typecheck-templates` for renderer phases, mandatory
  Electron visual check both themes for P1 and P5, `npm run preflight` before
  each push. Affected projects to check include `shared`, `auth-providers`,
  `rpc-handlers`, `provider-session-contracts`, `cli-agent-runtime`,
  `ptah-electron`, `chat` (frontend), and `cli-engine`/`platform-cli` for any
  shared registry change.
