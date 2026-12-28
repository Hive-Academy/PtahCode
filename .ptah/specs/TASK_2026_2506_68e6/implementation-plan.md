# Implementation Plan - TASK_2026_2506 (P1: contracts and Electron host adapter)

Revision 3, after `plan-review-2.md`. Path shorthand: `VLT` = `libs/backend/vscode-lm-tools/src/lib/code-execution`,
`SDK` = `libs/backend/agent-sdk/src/lib`, `EL` = `apps/ptah-electron/src`,
`DC` = `libs/backend/desktop-control`, `DCC` = `libs/backend/desktop-control-contracts`.
Commands below use root-relative paths. Nothing was built or run for this plan.

## Inputs and constraints

- Requirements used: `task-description.md`, `context.md`, `decisions.md` (rows 1-15), `plan-review-1.md`, `plan-review-2.md`, epic `context.md`, `CLAUDE.md`.
- Corrections applied: reviews 1 and 2 (table at the end). Design handoff: none (no UI in P1).
- Missing decision-critical input: none.

### P1 grants the credential flag nowhere (decisions 9 and 10)

I looked for a positive host marker for a main interactive tab. None exists:

- `isChildSession` (`SDK/session-metadata-store.ts:894`) and `knownSessionChild` (`SDK/sdk-agent-adapter.ts:1830,1960`) mark children. Absence proves nothing.
- `sessionRole` marks the Command Center only; "absent means an ordinary session" (`libs/shared/src/lib/types/ai-provider.types.ts:254-258`).
- `ptahUiFence` (same file, 265-266) describes what the client can render, not who started the session.
- A yolo child has no policy (`libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:5188-5196`), and a resume at yolo releases it (same file, 3502-3508).
- A query has one `ptah` server config with one token (`SDK/helpers/sdk-query-options-builder.ts:2997-3035`). No separate binding for subagents exists.

Consequences:

- P1 ships the flag, the gates and the tests. No production code sets `desktopControl: true`.
- **AC 4 is proven through the dispatcher with a test credential.** In a P1 build no real agent sees or can call a desktop tool, even with the setting on. The PR must say this.
- P2 grants the flag together with consent. It must first add a positive main-tab marker and an unflagged binding for subagents, and revoke tokens on restore, successor and permission-level changes.

### Conflicts between the other fixed decisions and the code

| Decision | Fact in the code | Resolution |
|---|---|---|
| 6: off by default | The toggle is a deny list with default `[]` (`libs/backend/platform-core/src/file-settings-keys.ts:187,439`; read in `VLT/mcp-http/http-mcp-server.service.ts:375-380`). A new default does not reach a user who saved a list. | Opt-in boolean `desktopControl.enabled`, default `false`. `desktop` in the deny list also turns it off. |
| 6 | The deny list filters `tools/list` only (`VLT/mcp-core/effective-tool-list.ts:160,245`), not `handleToolsCall` (`VLT/mcp-core/protocol-dispatcher.ts:1016-1062`). | One predicate serves listing and calls. |
| 7: no child or subagent | Limited children and lanes hold `privileged` credentials (`sdk-query-options-builder.ts:3009`; `lane-mcp-credentials.ts:70`). The class rule stops only `read-only` and `lane-report` (`VLT/mcp-core/mcp-caller-policy.ts:254-264`). | Positive flag, denied when absent. |
| 5: `desktop` namespace | `execute_code` receives the whole `ptahAPI` (`protocol-dispatcher.ts:5184-5196`). | Replace `desktop` with an unavailable stand-in there. |
| 8: "matches the Electron `screen` model" | Assumption: on Linux, Electron does not guarantee a primary monitor at (0,0). P3 checks it. | Decision 8 stays. `rebaseToPrimary` makes it true. |

## Codebase evidence

| Evidence | Location | Implication |
|---|---|---|
| Contract lib templates | `libs/backend/memory-contracts/project.json`, `libs/backend/voice-contracts/project.json` | `voice-contracts` has no jest config; copy it for the types-only lib. |
| Dependency constraints; `enforceBuildableLibDependency` | `eslint.config.mjs:235,294-440` | All planned edges are allowed. Both libs need a `build` target. |
| Lint and jest targets come from two include lists | `nx.json:194-289`, `nx.json:296-388` | Add the libs, or they get no target. |
| Electron build has its own path map | `apps/ptah-electron/tsconfig.build.json:90-104` | Add both aliases there and in `tsconfig.base.json:192-197`. |
| Tool family in one module with one dispatcher branch | `VLT/mcp-core/space-tools.ts:1-39`, `protocol-dispatcher.ts:1207-1217` | Pattern for the ten tools. |
| Opt-in credential gate | `mcp-caller-policy.ts:209-214`, `effective-tool-list.ts:121-133`, `protocol-dispatcher.ts:1044-1051` | Copy for desktop. |
| Two host-name registries, both from the default tool list | `VLT/mcp-core/gateway-tool-bridge.ts:79-84`, `http-mcp-server.service.ts:418-422` | Default-off tools are missing from both. Fix with one shared set. |
| An unregistered name counts as third-party | `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.ts:229-237` | The same fix. |
| An escaped exception is logged and returned with its stack | `protocol-dispatcher.ts:578-590` | The desktop branch must never throw. |
| Agent replay stringifies the whole result array, images included | `SDK/helpers/history/session-replay.service.ts:1013-1034` | No image leaves the host in P1 (decision 13). |
| Optional collaborator resolved from the container | `VLT/ptah-api-builder.service.ts:1092-1099` | No constructor change. |
| `ptah.help()` must name each namespace | `VLT/ptah-api-builder.service.spec.ts:1076-1120` | Add an overview line and a topic. |
| Pi lists only names with a `nativeToolKind` | `mcp-caller-policy.ts:280-306`, `effective-tool-list.ts:290-303` | Desktop tools are absent from Pi with no change. |
| Token census | `EL/di/expected-resolvable.ts:105`, `EL/di/container.smoke.spec.ts:302-317` | One entry, one test. |

## Architecture decision

```
desktop-control-contracts  (no import)
        ^
desktop-control            (contracts only)
        ^            ^
vscode-lm-tools      apps/ptah-electron (also imports vscode-lm-tools for the token)
```

- Neither new lib imports another workspace lib, so no cycle is possible.
- Rejected: a port in `platform-core` (decisions 3-5 fix the location).
- Rejected: a `sessionHandle` tool parameter. A caller could forge it, so the host derives it from the credential.
- Rejected: a flag from "no child policy" or from `browserApproval`. Both are true for a yolo child.
- Rejected: writing the image response now. It would be dead code behind the decision 13 constant.
- Effect on existing code: additive. The default `tools/list` output and its snapshot do not change.

## Component specifications

### 1. `desktop-control-contracts` (types only)

`DCC/src/lib/desktop-control.types.ts`, exported from `src/index.ts` with `export type`:

```ts
/**
 * Coordinate space: global logical (DIP) pixels. Origin = top-left of the primary monitor,
 * x grows right, y grows down. A monitor left of or above the primary has negative
 * coordinates. Bounds are half-open: [x, x + width) and [y, y + height).
 */
export interface LogicalPoint { readonly x: number; readonly y: number }
export interface LogicalRect extends LogicalPoint { readonly width: number; readonly height: number }
export interface PhysicalSize { readonly width: number; readonly height: number }
/** Physical pixels, relative to the top-left of one monitor. */
export interface PhysicalRect extends PhysicalSize { readonly x: number; readonly y: number }

export interface MonitorInfo {
  /** Issued by the host: `m0`, `m1`, ... by position in the current monitor list. Never a platform id. */
  readonly id: string;
  readonly isPrimary: boolean;
  readonly bounds: LogicalRect;
  readonly physicalSize: PhysicalSize;
  /** Physical pixels per logical pixel; greater than 0. */
  readonly scaleFactor: number;
}

export type DesktopOperation =
  | 'listMonitors' | 'captureScreen' | 'captureRegion' | 'movePointer' | 'click'
  | 'scroll' | 'drag' | 'pressKeys' | 'typeText';
export type UnsupportedCategory =
  | 'no-backend' | 'not-implemented' | 'prerequisite-missing' | 'backend-unavailable'
  | 'delivery-not-verified';
export type DesktopPlatform = 'linux' | 'win32' | 'darwin' | 'other';
/** `reason` is fixed host text for the category, never text from a backend. */
export type OperationCapability =
  | { readonly supported: true }
  | { readonly supported: false; readonly category: UnsupportedCategory; readonly reason: string };
export interface DesktopCapabilities {
  readonly platform: DesktopPlatform;
  readonly operations: Readonly<Record<DesktopOperation, OperationCapability>>;
}

/** Opaque identifier, never proof of consent. P2 binds it to consent and ownership. */
export type SessionHandle = string & { readonly __desktopSession: 'DesktopSessionHandle' };

export type DesktopErrorCode =
  | 'unsupported' | 'invalid-argument' | 'monitor-not-found' | 'out-of-bounds'
  | 'consent-required' | 'session-invalid' | 'backend-failure';
/** `message` is fixed host text. It never holds input, capture data or platform text. */
export interface DesktopControlError {
  readonly code: DesktopErrorCode;
  readonly operation: DesktopOperation;
  readonly message: string;
}
export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DesktopControlError };

/**
 * RETENTION RULE: a capture goes to the caller only. The host never logs it, never puts it in
 * an error or a transcript, never caches it, and never writes it to disk.
 * Pixel to contract space: logical = monitorOrigin + (raster.xy + pixel) / scaleFactor.
 */
export interface CaptureResult {
  readonly monitorId: string;
  readonly monitorOrigin: LogicalPoint;
  /** The pixels really captured. Rounding can start before the requested region. */
  readonly raster: PhysicalRect;
  readonly scaleFactor: number;
  readonly mimeType: 'image/png' | 'image/jpeg';
  readonly data: Uint8Array;
}

export type PointerButton = 'left' | 'middle' | 'right';
export interface CaptureScreenParams { readonly monitorId: string }
export interface CaptureRegionParams { readonly monitorId: string; readonly region: LogicalRect }
export interface MovePointerParams { readonly point: LogicalPoint }
/** Acts at the current pointer position. */
export interface ClickParams { readonly button: PointerButton; readonly clickCount: number }
/** Logical pixels. Positive deltaX scrolls right, positive deltaY scrolls down. */
export interface ScrollParams { readonly deltaX: number; readonly deltaY: number }
export interface DragParams { readonly button: PointerButton; readonly path: readonly LogicalPoint[] }
/** W3C `KeyboardEvent.key` values, pressed in order and released in reverse. */
export interface PressKeysParams { readonly keys: readonly string[] }
export interface TypeTextParams { readonly text: string }

/** What tools and hosts call. No method throws or rejects. */
export interface DesktopControlPort {
  /** Sessionless discovery: the one exception to the session-handle rule (decision 14). */
  getCapabilities(): Promise<DesktopCapabilities>;
  listMonitors(session: SessionHandle): Promise<Result<readonly MonitorInfo[]>>;
  captureScreen(session: SessionHandle, params: CaptureScreenParams): Promise<Result<CaptureResult>>;
  captureRegion(session: SessionHandle, params: CaptureRegionParams): Promise<Result<CaptureResult>>;
  movePointer(session: SessionHandle, params: MovePointerParams): Promise<Result<void>>;
  click(session: SessionHandle, params: ClickParams): Promise<Result<void>>;
  scroll(session: SessionHandle, params: ScrollParams): Promise<Result<void>>;
  drag(session: SessionHandle, params: DragParams): Promise<Result<void>>;
  pressKeys(session: SessionHandle, params: PressKeysParams): Promise<Result<void>>;
  typeText(session: SessionHandle, params: TypeTextParams): Promise<Result<void>>;
}

/** A backend reports categories only. It has no field for free text. */
export type BackendResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: Exclude<DesktopErrorCode, 'invalid-argument' | 'out-of-bounds'> };
export type BackendCapability = true | Exclude<UnsupportedCategory, 'prerequisite-missing' | 'delivery-not-verified'>;
/** `nativeId` stays between the service and the backend. It never reaches a caller, log or observer. */
export interface BackendMonitor extends Omit<MonitorInfo, 'id'> { readonly nativeId: string }
export type BackendCapture = Pick<CaptureResult, 'raster' | 'mimeType' | 'data'>;

/**
 * One platform implementation. It gets checked arguments in the contract space and converts them
 * to the native space. It owns the timeout of its native calls. It may throw; the service
 * normalizes that. It MUST NOT request window focus or window raise.
 */
export interface DesktopBackend {
  getCapabilities(): Promise<Readonly<Record<DesktopOperation, BackendCapability>>>;
  listMonitors(session: SessionHandle): Promise<BackendResult<readonly BackendMonitor[]>>;
  captureScreen(session: SessionHandle, monitor: BackendMonitor): Promise<BackendResult<BackendCapture>>;
  captureRegion(session: SessionHandle, monitor: BackendMonitor, region: LogicalRect): Promise<BackendResult<BackendCapture>>;
  movePointer(session: SessionHandle, params: MovePointerParams, monitors: readonly BackendMonitor[]): Promise<BackendResult<void>>;
  click(session: SessionHandle, params: ClickParams): Promise<BackendResult<void>>;
  scroll(session: SessionHandle, params: ScrollParams): Promise<BackendResult<void>>;
  drag(session: SessionHandle, params: DragParams, monitors: readonly BackendMonitor[]): Promise<BackendResult<void>>;
  pressKeys(session: SessionHandle, params: PressKeysParams): Promise<BackendResult<void>>;
  typeText(session: SessionHandle, params: TypeTextParams): Promise<BackendResult<void>>;
}
```

- Failure behaviour: none, there is no runtime code. Verification: `tsc`, and the source walk in component 2.
- Files: CREATE `DCC/{package.json,project.json,README.md,tsconfig.json,tsconfig.lib.json}`, `DCC/src/index.ts`, `DCC/src/lib/desktop-control.types.ts`.

### 2. `desktop-control` (runtime, host-neutral)

- `coordinates.ts`, pure: `monitorAt` (half-open), `isRectInside`, `toMonitorPhysical` (floor, clamped to the last pixel), `rectToMonitorPhysical` (floor the start, ceil the end, clamp), `capturePixelToLogical(capture, pixel)`, `rebaseToPrimary(monitors)`.
- `operations.ts`: `DESKTOP_OPERATIONS`, built from a `Record<DesktopOperation, true>`, and `MONITOR_ID_PATTERN` (`^m[0-9]{1,2}$`).
- `messages.ts`: one fixed text per error code and per `UnsupportedCategory`. The only variable part is the `DesktopPlatform` value.
- `session-handle.ts`: `toSessionHandle(value)`, the only cast.
- `null-desktop-backend.ts`: every capability is `no-backend`; every operation returns `unsupported`.
- `desktop-control.service.ts`: `DesktopControlService implements DesktopControlPort`, constructor
  `(backend: DesktopBackend, platform: DesktopPlatform, onBackendFailure?: (operation: DesktopOperation) => void)`. The callback gets no error object, name or text, and its own throw is caught.
  - **Effective capabilities**: `captureScreen`, `captureRegion`, `movePointer` and `drag` need `listMonitors`. If the backend does not support it, they become `prerequisite-missing`. A throw or a malformed answer makes all nine `backend-unavailable`.
  - Order for each operation: effective capability -> session handle not blank (`session-invalid`) -> arguments (`invalid-argument`) -> monitors and bounds -> backend. An unsupported operation makes no operation call to the backend.
  - Monitor ids are host-issued (decision 15): position in the backend list gives `m0`..`m15`. The service keeps the first 16 monitors and has no field for a name. It reads the list again on each call that needs a monitor, resolves the id by position, and passes the backend its own `BackendMonitor`. An id past the end of the current list gives `monitor-not-found`. `CaptureResult.monitorId` is the host id.
  - Backend output is checked and copied field by field. Monitors: finite numbers of at most 1,000,000 in size, scale > 0, non-blank unique `nativeId`, exactly one primary (checked before the cut to 16). A raster must be whole numbers inside the monitor. Anything else is `backend-failure`.
  - `captureRegion` must be inside the named monitor; `movePointer` and each `drag` point must be on a monitor; otherwise `out-of-bounds`.
  - Argument limits: finite numbers; region size > 0; `clickCount` integer 1-3; scroll within +/-10,000 and not both 0; drag path 2-256 points; 1-8 unique keys of 1-32 characters; text 1-10,000 characters with no NUL.
  - A thrown value is never read, not even its `name`. It becomes `backend-failure` with the fixed text.
- Files: CREATE `DC/{package.json,project.json,README.md,tsconfig.json,tsconfig.lib.json,tsconfig.spec.json,jest.config.ts}` (copy `memory-contracts`, tag `type:feature`), `DC/src/index.ts`, the six modules in `DC/src/lib/`, and specs `coordinates`, `null-desktop-backend`, `desktop-control.service`, `contract-source`.

### 3. Caller flag, setting and hook (`platform-core`, `agent-sdk`)

- `libs/backend/platform-core/src/interfaces/mcp-caller-credentials.interface.ts` (after line 78): `readonly desktopControl?: boolean`. Doc: absent means denied; no host sets it before P2; P2 may set it only with a positive main-tab marker, an isolated subagent binding and user consent.
- `libs/backend/platform-core/src/file-settings-keys.ts:216,464`: key `desktopControl.enabled`, default `false`. `ElectronWorkspaceProvider` sends registered keys to the file settings manager (`libs/backend/platform-electron/src/implementations/electron-workspace-provider.ts:99-101`).
- CREATE `SDK/permission/desktop-subagent-gate.ts`: a `PreToolUse` matcher `mcp__ptah__ptah_desktop_.*` that denies a call with a non-empty `agent_id`. **Defense in depth only**: it runs on the SDK side before dispatch, it cannot hide a listed tool, and a missing `agent_id` passes. The credential is the control.
- `SDK/helpers/sdk-query-options-builder.ts:1934`: add the matcher before the gateway gate. The credential code at 2997-3025 does not change.

### 4. MCP surface (`vscode-lm-tools`)

- CREATE `VLT/namespace-builders/desktop-namespace.builder.ts`: `export type IDesktopCapabilities = DesktopControlPort` (the name of decision 5, with no second contract). `buildDesktopNamespace({ capabilities? })` returns an object literal that delegates to the port, or to `DesktopControlService` with `NullDesktopBackend` when the port is absent.
- `VLT/types.ts:95`: `desktop: DesktopNamespace` (alias of `DesktopControlPort`).
- `VLT/ptah-api-builder.service.ts`: `DESKTOP_CAPABILITIES_TOKEN = Symbol.for('DesktopCapabilities')` after line 422; build `desktop` after line 1101 with `this.container?.isRegistered(...)`.
- CREATE `VLT/mcp-core/desktop-tools.ts`: `DESKTOP_TOOL_NAMES`, `isDesktopTool`, `isDesktopGroupEnabled(deps)`, strict zod schemas with `z.toJSONSchema` as in `space-tools.ts:16-22`, and the builders. `isDesktopGroupEnabled` is `desktopControlEnabled === true` and no `desktop` in the deny list. Only this predicate decides, for listing and for calls.

| Tool | Input (no other property is allowed) |
|---|---|
| `ptah_desktop_capabilities`, `ptah_desktop_list_monitors` | `{}` |
| `ptah_desktop_capture_screen` | `{ monitorId: string, pattern ^m[0-9]{1,2}$ }` |
| `ptah_desktop_capture_region` | `{ monitorId (same pattern), x, y, width, height: number }` |
| `ptah_desktop_move_pointer` | `{ x: number, y: number }` |
| `ptah_desktop_click` | `{ button?: 'left'\|'middle'\|'right' = 'left', clickCount?: 1..3 = 1 }` |
| `ptah_desktop_scroll` | `{ deltaX?: number = 0, deltaY?: number = 0 }` |
| `ptah_desktop_drag` | `{ path: {x, y}[] (2..256), button? = 'left' }` |
| `ptah_desktop_press_keys` | `{ keys: string[] (1..8) }` |
| `ptah_desktop_type_text` | `{ text: string (1..10000) }` |

  The first four tools have `readOnlyHint: true`, the others `destructiveHint: true`. Coordinate tools state the coordinate space. All stay deferred.
- CREATE `VLT/mcp-core/desktop-tool-handlers.ts`:
  - `export const DESKTOP_CAPTURE_DELIVERY_VERIFIED: boolean = false`, the decision 13 tripwire. While it is false, both capture tools return `unsupported` ("Capture delivery is not verified.") **without a call to the port**, and `ptah_desktop_capabilities` reports both as `delivery-not-verified`. P1 contains no image response code and no image size budget.
  - `handleDesktopToolCall(name, args, session, desktop): Promise<{ text: string; isError: boolean }>` never rejects. Success is `{ "ok": true, "value"?: ... }`; `value` is absent for a void result. An error is `{ "ok": false, "error": { code, operation, message } }`. `ptah_desktop_capabilities` returns the capability map as `value`; if its port throws, it returns a map with all nine entries `backend-unavailable`.
  - A zod failure is `invalid-argument` with fixed text plus the schema path. An unknown key is never echoed.
  - One outer `try` covers parsing, the call, the copy and the serialization. The catch returns a constant string and does not read the thrown value.
  - Text budgets hold by construction: 16 monitors, ids of at most 3 characters, no names, and logical values and scale rounded to 3 decimals in the envelope. The list stays under both default limits, 8,000 characters and 2,000 tokens (`VLT/mcp-core/tool-result-budget.ts:55-58`), so nothing is reduced or spooled.
- `VLT/mcp-core/mcp-caller-policy.ts`: class `'desktop-control'` (lines 35, 225), and `isDesktopControlDenied(name, binding)`: denied unless `kind === 'session'`, `sessionId` is not blank, `capability === 'privileged'` and `desktopControl === true`. `nativeToolKind` does not change.
- `VLT/mcp-core/effective-tool-list.ts`: `desktopControlEnabled?: boolean` (line 108); list the tools when `isDesktopGroupEnabled(deps)` (after line 259); apply `isDesktopControlDenied` in `composeEffectiveToolList` (line 125).
- `VLT/mcp-core/gateway-tool-bridge.ts:79-84`: `hostToolNames()` = default names plus `DESKTOP_TOOL_NAMES`, always. It is the one shared set (decision 11). Visibility stays in the list builder.
- `VLT/mcp-http/http-mcp-server.service.ts`: register `[...hostToolNames()]` at 418-422; pass `desktopControlEnabled: getConfiguration('ptah', 'desktopControl.enabled', false) === true` near 375.
- `VLT/mcp-core/protocol-dispatcher.ts`:
  - The dependency field (line 476) and the group note (line 656).
  - `isDesktopControlDenied` beside the cron gate (line 1044), code `MCP_CALLER_FORBIDDEN_CODE`.
  - A desktop branch after the space branch (line 1217), before the gateway. Toggle off -> "Desktop control is off. Only the user can turn it on." Otherwise call the handler with `toSessionHandle(binding.sessionId)`. Build the response with `createToolSuccessResponse` or `toolErrorResponse`, inside a local `try` that returns `toolErrorResponse` with a constant. `onToolResult` already runs in `runObserver` (line 5135), so a throwing observer is dropped.
  - `execute_code` (after the spread at line 5186): `desktop: buildUnavailableNamespace('desktop') as unknown as DesktopNamespace`.
- `VLT/namespace-builders/system-namespace.builders.ts:68`: an overview line and a `desktop` topic: use the `ptah_desktop_*` tools; `ptah.desktop` does not work in `execute_code`.
- `VLT/namespace-builders/index.ts`, `libs/backend/vscode-lm-tools/src/index.ts`: export the token and `IDesktopCapabilities`. `libs/backend/vscode-lm-tools/package.json`: add both libs.

### 5. Electron adapter and DI

- CREATE `EL/services/electron-desktop-control.ts`: `createElectronDesktopControl({ platform, logger }): DesktopControlPort`. It maps `process.platform` to `DesktopPlatform`, selects the backend (`NullDesktopBackend` for every platform in P1; P3 adds a branch) and wraps it in `DesktopControlService`. The failure callback logs the operation name at `warn`. It imports nothing from `electron`.
- CREATE `EL/di/desktop-control-composition.ts`: `registerDesktopControl(container, logger)` registers `DESKTOP_CAPABILITIES_TOKEN` with `useValue`.
- `EL/di/phase-3-storage.ts`: call it after line 229. It performs no I/O.
- `EL/di/expected-resolvable.ts:105`: `['DESKTOP_CAPABILITIES', DESKTOP_CAPABILITIES_TOKEN]`. `electron-tokens.ts` does not change, because `vscode-lm-tools` owns the token.
- `EL/di/container.smoke.spec.ts`: a census test in the style of lines 302-317.
- `platform-cli` and `cli-engine`: no change. The absent token gives the unsupported result.

## Integration architecture

- Data flow: SDK `PreToolUse` hook (Claude only) -> HTTP authentication -> credential gate -> toggle -> zod -> capture tripwire -> namespace -> service checks -> backend -> fixed envelope.
- State: none. The handle is derived per call from the authenticated binding.
- Failure: every layer returns a typed error or a constant. P1 has no partial effect to roll back.
- Observability: the existing telemetry line has tool, caller kind, duration, sizes, reducer, truncation and error status (`protocol-dispatcher.ts:1155-1168`), with no content. One `warn` per backend failure.

## Batches

Lane rules: no `npm run verify`, `nx`, build or git command. `RUN` = `node scripts/verify.mjs --exec --task desktop-p1 --`.
`JEST <config> <specs>` = `RUN npx jest --config <config> --runInBand --coverage=false --runTestsByPath <specs>`.
`TSC <p>` = `RUN npx tsc --noEmit --project <p>`, one project per command. ESLint gets only the `.ts` files named, never `.md` or `.json`.

### B1 - Both libraries (no dependency)

- Write: `DCC/**`, `DC/**`, `tsconfig.base.json` (after 197), `apps/ptah-electron/tsconfig.build.json` (after 104), `nx.json` (lint list: both; jest list: `desktop-control`), `.commitlintrc.json` (both scopes, after 65).
- Read: `libs/backend/{memory,voice}-contracts/**`, `eslint.config.mjs:232-440`.
- Verify: `RUN npx jest --config libs/backend/desktop-control/jest.config.ts --runInBand --coverage=false`; `TSC` for `libs/backend/desktop-control-contracts/tsconfig.lib.json`, `libs/backend/desktop-control/tsconfig.lib.json`, `libs/backend/desktop-control/tsconfig.spec.json`; `RUN npx eslint libs/backend/desktop-control-contracts/src libs/backend/desktop-control/src`.
- Accept: specs pass; DCC has no runtime statement; DC imports only DCC.

### B2 - Flag, setting and hook (edits parallel with B1)

- Write: `libs/backend/platform-core/src/interfaces/mcp-caller-credentials.interface.ts`, `libs/backend/platform-core/src/file-settings-keys.ts`, `libs/backend/platform-core/src/file-settings-keys.spec.ts`, `libs/backend/agent-sdk/src/lib/permission/desktop-subagent-gate.ts`, `libs/backend/agent-sdk/src/lib/permission/desktop-subagent-gate.spec.ts`, `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts`, `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.spec.ts`.
- Read: `SDK/permission/cron-approval-gate.ts:87-109`.
- Run its checks after B1 finishes the `tsconfig.base.json` edit.
- Verify: `JEST libs/backend/platform-core/jest.config.ts libs/backend/platform-core/src/file-settings-keys.spec.ts`; `JEST libs/backend/agent-sdk/jest.config.ts` with the two agent-sdk specs above; `TSC` for `tsconfig.lib.json` and `tsconfig.spec.json` of `libs/backend/platform-core` and `libs/backend/agent-sdk`; `RUN npx eslint` with the seven files.
- Accept: issued bindings have no `desktopControl` for a main tab, a gateway tab, a limited child, and a yolo child with no policy, also after a level change. The hook is installed, denies a call with `agent_id`, and a test records that a missing id passes.

### B3 - MCP surface (needs B1 and B2)

- Write, source: `libs/backend/vscode-lm-tools/{package.json,src/index.ts}`; in `VLT`: `types.ts`, `ptah-api-builder.service.ts`, `namespace-builders/{desktop-namespace.builder,index,system-namespace.builders}.ts`, `mcp-core/{desktop-tools,desktop-tool-handlers,mcp-caller-policy,effective-tool-list,gateway-tool-bridge,protocol-dispatcher}.ts`, `mcp-http/http-mcp-server.service.ts`.
- Write, specs in `VLT` (three new, seven changed): `namespace-builders/desktop-namespace.builder`, `mcp-core/desktop-tools`, `mcp-core/desktop-tool-handlers`, `mcp-core/mcp-caller-policy`, `mcp-core/effective-tool-list`, `mcp-core/protocol-dispatcher`, `mcp-core/gateway-tool-bridge`, `mcp-core/limited-child-tool-classification`, `mcp-http/http-mcp-server.service` (lines 890-903), `ptah-api-builder.service`, all `.spec.ts`.
- Read: `space-tools.ts`, `space-tool-handlers.ts`, `unavailable-namespace.ts`.
- Verify: `JEST libs/backend/vscode-lm-tools/jest.config.ts` with the ten specs, plus `mcp-contract.sweep.spec.ts`, `native-tool-bridge.spec.ts` (both in `VLT/mcp-core`) and `VLT/tool-guidance-drift.spec.ts`; `TSC` for `libs/backend/vscode-lm-tools/tsconfig.lib.json` and `tsconfig.spec.json`; `RUN npx eslint` with the `.ts` files above.
- Accept: the default snapshot does not change; each gate has a listing test and a call test; the ten names are reserved with the toggle on and off.

### B4 - Electron adapter and DI (needs B3)

- Write: `apps/ptah-electron/src/services/electron-desktop-control.ts` and `.spec.ts`; `apps/ptah-electron/src/di/desktop-control-composition.ts` and `.spec.ts`; `apps/ptah-electron/src/di/{phase-3-storage,expected-resolvable,container.smoke.spec}.ts`. The coordinator updates the epic and task phase tables.
- Read: `EL/di/browser-profile-composition.ts`.
- Verify: `JEST apps/ptah-electron/jest.config.ts` with the two new specs and `apps/ptah-electron/src/di/container.smoke.spec.ts`; `TSC` for `apps/ptah-electron/tsconfig.app.json`, `tsconfig.build.json` and `tsconfig.spec.json`; `RUN npx eslint` with the seven files.
- Accept: the token resolves; each platform gives nine reasons; the source scan passes.

Order: B1 and B2 -> B3 -> B4. Write sets are disjoint. **Before the push**: the coordinator runs `npm run verify -- --related -p <projects>`, then `npm run verify -- -t lint,typecheck -p <projects>`; the pre-push hook runs `validate-deps`. **After the push**: read the PR checks (`build`, `validate-deps`).

## Test plan by acceptance criterion

| AC | Test |
|---|---|
| 1 | `tsc` and boundary lint per lib, which check the graph. The hook and CI check the bundles with `validate-deps`. P1 adds no external package. |
| 2 | Service spec: a fake backend proves the success of each operation, void results included. Electron spec: loop over `DESKTOP_OPERATIONS`, plus `getCapabilities` as a separate case. |
| 3 | Null and Electron specs: linux, win32, darwin and an unknown platform have nine entries and no blank reason. Partial backend: supported capture and move without `listMonitors` become `prerequisite-missing`. A throwing capability call gives nine `backend-unavailable` entries. |
| 4 | `protocol-dispatcher.spec.ts` with a **test credential** and the toggle on: list the ten tools, then call each one under the same identity. Assert exact envelopes. Both captures return `unsupported` and the port spy has zero calls. |
| 5 | The same loop with no token: nine `unsupported` results and a successful capability map. After a throwing backend, the next healthy call succeeds. |
| 6 | `desktop-control-composition.spec.ts`: a TypeScript walk over call expressions finds no `focus`, `moveTop`, `show`, `showInactive`, `restore`, `setAlwaysOnTop`, `focusOnWebView`, `activateWindow`, `raiseWindow` or `setForegroundWindow`. It checks DCC, DC, the three new VLT source files and the two new Electron files, and each root must be non-empty. The reviewer checks the wiring lines in changed files. |
| 7 | `coordinates.spec.ts`: scale 1, 1.25, 1.5 and 2; negative and mixed monitors; half-open edges; `rebaseToPrimary`; a fractional region start at scale 1.5 and x = 1; a clipped last pixel. The last two use `capturePixelToLogical`. |
| 8 | `contract-source.spec.ts` in DC: walk every DCC and DC source file for `SyntaxKind.AnyKeyword`, so unions, aliases and generics count too. Each root must be non-empty. A fixture with `string \| any` proves the walker. |

Further required tests:

- Runtime alias: B3 and B4 specs use the real `NullDesktopBackend` and `DesktopControlService` with no mock. A type import alone proves nothing.
- Sentinels, raw and base64, in a thrown error's `name`, `message` and stack, in a thrown non-error, in extra result fields, in `nativeId`, in capture bytes, in typed text and in unknown argument keys. None may appear in logger calls, RPC errors, `onToolResult` or a spool file. Also a throwing `onToolResult`, a throwing failure callback and a throwing `name` getter.
- Monitor ids: a **successful** list from a backend with `nativeId` `SECRET42` and its base64 form returns only `m0` and `m1`. Neither sentinel reaches the response or `onToolResult`. A capture at the service resolves `m1` to the right `nativeId`; after the list shrinks, `m1` gives `monitor-not-found`.
- Budget: a 17-monitor backend with long fractional values returns 16 monitors. The dispatcher response parses as intact JSON, is under both limits, and no spool file exists.
- Gate, for list and call: `read-only`, `lane-report`, a privileged lane, `internal-query`, no binding, no flag, a blank `sessionId`, Pi.
- Toggle: a saved `['git']` list keeps it off; `'true'` and `1` are off; `['desktop']` wins over opt-in; a call after the setting is turned off is refused.
- Classification: for each `DESKTOP_TOOL_NAMES` entry, `toolClass` is `desktop-control`, `limitedChildPtahToolClass` is `undefined` (never `free`), and a limited child binding is denied.
- Gateway: a third-party tool with a desktop name is dropped and never routed, with the toggle on and off.
- `execute_code`: `ptah.desktop.click(...)` fails and the port spy has zero calls.
- `handleMCPRequest` is not a public export, so no single test runs from the Electron composition to the dispatcher. B3 (dispatcher with the real null service) and B4 (composition to port) meet at the `DesktopControlPort` type.

## Architecture-level quality requirements

- Functional: AC 1-8; AC 4 has the stated limit.
- Performance: no timer, listener, poll or cache. One monitor read per coordinate call.
- Security: no production credential has the flag. The setting, the tripwire and the null backend are further barriers.
- Maintainability: contracts import nothing; a backend has no free-text channel.
- Testability: every branch is reachable with a fake `DesktopBackend` and no display.

## Risks and follow-ups

- Risk: an agent with file access can turn on the user setting. In P1 that has no effect without the flag. P2 consent must not depend on this setting.
- Assumption: the operation set fits Windows (`SendInput`) and macOS (`CGEvent`). This comes from API knowledge, not this repository. Check it before P3 freezes the contract.
- P2: main-tab marker, subagent binding, token revocation, consent and ownership checks in the host service, the approval card, a stop control, a settings switch.
- Before `DESKTOP_CAPTURE_DELIVERY_VERIFIED` becomes true: prove live delivery, SDK JSONL persistence and both replay paths with an image fixture, and add the image response and its size limit.
- Risk: ids follow list position, so a reordered list can point `m1` at another monitor with no error. Nothing is captured in P1. P3 must keep a stable backend order, and an agent must list monitors again after a display change.
- P3: call `rebaseToPrimary`, set timeouts, release held input after a failure, validate key names.
- Pi parity: not in P1; it needs a `nativeToolKind`, an effect gate and image handling (`EL/di/pi/pi-tools.ts:424`).
- Docs: `apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md`, when an agent can use the tools.

## Team-leader handoff

- Executors: `backend-developer` for B1-B4. `code-logic-reviewer` for B2 and B3, which hold the security gates.
- Complexity: MEDIUM. Parallel-safe edits: B1 and B2.

## Review resolutions

| Finding | Change |
|---|---|
| Blocking 1, attendance | No positive marker exists (evidence cited). The flag is granted nowhere in P1. B2 tests that a yolo child and a level change give no flag. AC 4 limit stated. |
| Blocking 2, subagents | No separate binding exists, so the flag stays withheld. The hook is documented as defense in depth, and its gap is tested. |
| Serious 3, host names | `hostToolNames()` always holds the ten names and serves both registries. The bridge, the HTTP service and their specs are in B3. |
| Serious 4, error text | Category-only backend interface, fixed texts, host-issued ids, copied fields, a handler that cannot throw, sentinel tests. Monitor `name` removed. |
| Serious 5, image delivery | Tripwire constant is false. No image block and no port call in P1. Exit conditions listed. |
| Moderate 6, raster origin | `CaptureResult` has `monitorOrigin` and `raster`; the inverse is defined and tested. |
| Moderate 7, prerequisites | Effective capabilities, partial-backend tests, zero side effects, sessionless discovery stated. |
| Moderate 8, proofs | Real runtime imports, classification over enabled names, `AnyKeyword` walk with a check per root. |
| Minor 9, commands | Explicit lint paths, one `tsc` project per command, root-relative specs, push gate separate from PR checks. |
| Citation notes | Corrected the hook, settings, help, telemetry and range citations. The binding assertions no longer change. |
| Review 2, Serious: backend ids reach `onToolResult` | The service issues `m0`..`m15` (decision 15). `nativeId` exists only between service and backend. Tested with a valid sentinel id in a successful list. |
| Review 2, Moderate: token limit | Both budgets hold by construction. Tested with 17 monitors: intact JSON and no spool. |
