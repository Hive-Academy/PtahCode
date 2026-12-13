# Code logic and security review, round 4 (re-review of dbee55fd6b)

Verdict: PASS

Scope: `libs/backend/rpc-handlers/src/lib/remote-access/permission-fields.ts` (whole file),
`permission-transition-guard.ts`, `handlers/agent-config/cli-lane-defaults-config.ts`, the callers in
`settings-rpc.handlers.ts` (set and import), `agent-rpc.handlers.ts` (setConfig),
`config-rpc.handlers.ts`, `remote-rpc-gate.ts`, and the runtime reader
`chat/codex-host/codex-chat-host-ports.ts:590-597`.
Evidence run: `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false
--runTestsByPath permission-fields.spec.ts remote-yolo-matrix.spec.ts permission-transition-guard.spec.ts`
gave 3 suites, 94 tests, all passed. I did not run lint, typecheck or the wider suite.

## 1. R3-1 closed

- The main chat is now its own field. `laneFields` sets `codex:sandbox` from the raw legacy value, with
  `DEFAULT_CODEX_SANDBOX_MODE` as fallback (`permission-fields.ts:158-164`). That matches the runtime
  read at `codex-chat-host-ports.ts:590-597`. A Codex row can no longer mask a legacy change.
- The row has its own field, `codex:rowSandbox` (`permission-fields.ts:165`), and `lane:codex` still
  covers lane spawns.
- `settings:set` of the legacy key to `danger-full-access`, with a saved row and a lowered legacy
  value: `codex:sandbox` goes auto-edit to yolo, so the call is refused with `REMOTE_YOLO_FORBIDDEN`
  (`settingTransition`, `permission-fields.ts:213-218`). A matrix test covers it (`remote-yolo-matrix.spec.ts`,
  the `raises a lowered chat sandbox with a saved Codex row` case, both methods, both callers).
- `agent:setConfig` uses the values that will be written (`write.nextLegacy`, `write.merged`;
  `permission-fields.ts:190-198`). A row change to yolo writes legacy `danger-full-access`
  (`cli-lane-defaults-config.ts`, `nextLegacy`), and the guard sees the same value.
- Replacement of the whole defaults key via `settings:set` (`permission-fields.ts:220-222`): legacy is
  carried unchanged to the after state. Row changes are caught through `lane:codex` and
  `codex:rowSandbox`. Removing a Codex row while legacy is lowered falls back to the lowered legacy, so
  it is not yolo. Removing it while legacy is absent resolves to the runtime default
  (`danger-full-access`), and the guard sees yolo only if the before state was lower. That is the same
  result as the runtime.
- Clearing the legacy key:
  - `settings:set` with a missing or null value reaches `codexSandboxModeSchema.parse(value)`, which
    throws. The guard maps any throw to `REMOTE_FORBIDDEN` (`permission-transition-guard.ts:62-65`).
    Failing closed is correct, because a cleared key resolves to the runtime default, which is
    `danger-full-access` (`advanced-settings.types.ts:25`).
  - `agent:setConfig { cliLaneDefaults: { codex: null } }` writes legacy `undefined`. The guard resolves
    that to the default (`yolo`), so it is refused when the before state was lowered (matrix case at
    `remote-yolo-matrix.spec.ts:345-348`) and allowed when chat was already yolo (`:402-405`).

## 2. No regression of earlier fixes

- Cleared defaults not yolo, network-only Codex row not yolo, and desktop callers allowed: covered by
  the passing matrix and field specs (`remote-yolo-matrix.spec.ts:390` and `:402`,
  `permission-fields.spec.ts:76`, `:90`, `:106`). `check()` returns before any compute for non-remote
  sources (`permission-transition-guard.ts:58`), so the desktop path is untouched.
- Persisted `null` defaults and invalid legacy values still fail closed (`permission-fields.ts:134-137`).

## 3. Other paths to effective yolo

No blocking path found.

- `settings:import` writes arbitrary config keys without a guard check (`settings-rpc.handlers.ts:496-535`),
  but it is in `REMOTE_HOST_ONLY_METHODS` (`remote-rpc-gate.ts:15`), so a remote caller cannot reach it.
- `agent:setConfig` `codexAutoApprove` and `settings:set agentOrchestration.codexAutoApprove` are refused
  by the gate (`remote-rpc-gate.ts:74-88`).
- `config:set` and the autopilot toggle go through `savedTransition` and `toggleTransition`
  (`config-rpc.handlers.ts:343-347`, `:410-426`), unchanged in this commit.
- No other handler writes `agentOrchestration.codexSandboxMode` or `cliLaneDefaults`. The
  state-storage migration list does not include them (`agent-rpc.handlers.ts:1978-1988`).

## Findings

### F1 (Minor) Remote no-op clear of an absent legacy key is refused

- File: `permission-fields.ts:216` (`codexSandboxModeSchema.parse(value)`).
- Reproduction: remote `settings:set { key: 'agentOrchestration.codexSandboxMode' }` with no value while
  the key is already absent. Result: `REMOTE_FORBIDDEN`, although nothing would change.
- Impact: a harmless extra refusal. It is fail-closed and the remote UI has no such action. No change
  needed.

### F2 (Minor, test gap) No direct test for remote `settings:set` clearing the legacy key

- File: `remote-yolo-matrix.spec.ts`.
- Reproduction: add a matrix row `settings:set { key: legacy, value: undefined }` with legacy lowered,
  and expect `REMOTE_FORBIDDEN` with the data unchanged. The behaviour is correct by reading
  (`permission-fields.ts:216` plus `permission-transition-guard.ts:62-65`), but a regression to
  `.optional().parse` would pass the suite and resolve to yolo.
- Impact: none today.

## Residual uncertainty

I did not execute probes beyond the existing specs, and I did not review the renderer or the Codex
lane spawn code beyond confirming that the guard fields match the two runtime readers (main chat reads
legacy only; lanes read the row, with legacy as fallback).
