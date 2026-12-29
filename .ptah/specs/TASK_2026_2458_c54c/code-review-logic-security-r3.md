Verdict: CHANGES REQUESTED

# Logic and security re-review, round 3 (commit 343bdfbcb9)

Scope: `git show 343bdfbcb9`, the full `permission-fields.ts`, `cli-lane-defaults-config.ts`,
`permission-transition-guard.ts`, the `agent:setConfig` and `settings:set` guard call sites, the
runtime readers of the Codex settings (`cli-lane-policy-resolver.ts`,
`codex-chat-host-ports.ts`, `codex-runtime-composition.ts`, `codex-execution-profile.ts`),
`CliDetectionService` adapter registration, and the round 2 matrix cases. Read-only review. I
ran no tests, no `npm run verify` and no `nx`.

## R2-1: resolved

R2-1 is resolved for every reader that the fix models.

- The constant fallback `effectiveLevel` is removed. `introducesYolo` now compares stored
  resolved values only (`permission-fields.ts:46-56`).
- Each lane row is resolved through its manifest on both sides with the same manifest
  (`permission-fields.ts:135-145`, `152-169`). `ptah-cli` uses
  `PTAH_CLI_PERMISSION_CAPABILITIES` (`permission-fields.ts:160-161`). This is the same rule as
  the runtime `resolveCliLanePolicy` (`cli-lane-policy-resolver.ts:180-192`).
- The round 2 repro `{ codex: { network: 'deny' } }` resolves to `auto-edit` / `deny` with the
  Codex manifest (`codex-app-server-lane.adapter.ts:263-272`, yolo only with `allow`). A remote
  `{ permission: 'yolo', network: 'allow' }` gives `lane:codex auto-edit -> yolo`, so it is
  refused. The matrix covers it (`remote-yolo-matrix.spec.ts:253-258`), plus the network-only
  escalation (`:265-270`) and the settings replacement (`:288-293`).
- The absent Codex row with no legacy key projects `DEFAULT_CODEX_SANDBOX_MODE =
  'danger-full-access'` (`advanced-settings.types.ts:25`, `permission-fields.ts:126-133`) to
  `yolo` / `allow`. The runtime gives the same value: no configured row, so the built-in order
  picks `yolo` / `allow` (`cli-lane-policy-resolver.ts:181-192`). D8 parity holds.
- The Codex row is always present after `laneRows`, so `lane:codex` and `codex:sandbox` are
  always compared. A CLI that is absent on both sides has no field, and its effective value
  cannot change.
- `agent:setConfig` passes the same capability lookup to the write and to the comparison
  (`agent-rpc.handlers.ts:870-882`). `settings:set` passes it too
  (`settings-rpc.handlers.ts:309-316`).

## Open gap

### R3-1 (blocking) Remote `settings:set agentOrchestration.codexSandboxMode` can give the main Codex chat `danger-full-access` when a Codex row exists

- Cause: the new `codex:sandbox` field models the main chat as "row wins over legacy key"
  (`permission-fields.ts:146-148`, through `withLegacy`, `cli-lane-defaults-config.ts:83-89`).
  The main Codex chat does not read the row. It reads the legacy key directly, with
  `DEFAULT_CODEX_SANDBOX_MODE` as the fallback (`codex-chat-host-ports.ts:590-597`). The round 2
  report and the round 2 fix table assumed `codexMode(row)` for the chat. That assumption is
  false.
- Effect at runtime: with consumer `chat`, a level of `ask`, `auto-edit` or `yolo` allows
  writes, and `danger-full-access` gives `{ mode: 'danger-full-access', networkAccess: true }`
  (`codex-execution-profile.ts:219-231`).
- Reachable start state: any saved Codex row, for example `{ codex: { permission: 'auto-edit',
  network: 'allow' } }` with legacy `workspace-write-network`. `agent:setConfig` writes this
  pair (`cli-lane-defaults-config.ts:197-211`). It is the normal state after any desktop Codex
  edit.
- Remote path: remote `settings:set { key: 'agentOrchestration.codexSandboxMode', value:
  'danger-full-access' }`. The key is writable, and the gate does not block it (the matrix
  case '7 legacy' writes it from desktop, `remote-yolo-matrix.spec.ts:280`).
  `settingTransition` computes `before = laneRows(defaults, legacy)` and `after =
  laneRows(defaults, 'danger-full-access')` (`permission-fields.ts:190-198`). The Codex row
  wins on both sides, so `lane:codex` and `codex:sandbox` do not change, and `introducesYolo`
  returns `[]`. `apply()` writes the legacy key (`settings-rpc.handlers.ts:276-280`). The next
  main Codex chat profile uses `danger-full-access`.
- History: the round 1 code also used `normalizeCliLaneDefaults` with "row wins", so this gap
  is older than 343bdfbcb9. The round 2 review did not find it. The commit claims to compare
  the main chat sandbox, so it is in scope now.
- Codex lanes are not affected. `resolveCliLanePolicy` and `codexLaneSandboxMode` use the row
  first (`cli-lane-policy-resolver.ts:19-30`, `181-182`). The usage profile reads the legacy key
  too (`codex-runtime-composition.ts:502-511`), but it uses consumer `usage` with level `ask`,
  which resolves to read-only.
- Fix (recommended, guard side, no runtime change):
  1. In `laneFields`, model the chat field as the chat reads it. Pass the raw legacy value
     (after `codexSandboxModeSchema` validation) and set
     `codex:sandbox = (legacy ?? DEFAULT_CODEX_SANDBOX_MODE) === 'danger-full-access' ? 'yolo'
     : 'auto-edit'`. To keep the row view as well, add it as a second key (for example
     `codex:rowSandbox`), so a yolo on either view is compared.
  2. Callers: `laneWriteTransition` uses `write.previousLegacy` / `write.nextLegacy`.
     `settingTransition` uses `legacy` for `before`, and for `after` uses the parsed value
     (legacy key) or the unchanged `legacy` (`defaultsKey` replacement, which does not write the
     legacy key).
  3. Add matrix cases for remote and desktop:
     - From `{ [defaults]: { codex: { permission: 'auto-edit', network: 'allow' } }, [legacy]:
       'workspace-write-network' }`: `settings:set { key: legacy, value: 'danger-full-access' }`.
       Remote is refused. Desktop is accepted.
     - The same start state with `agent:setConfig { cliLaneDefaults: { codex: { permission:
       'yolo' } } }`. Remote is refused (both keys).
  - Alternative (runtime side): make `codex-chat-host-ports.ts:590-597` read
    `readCodexSandboxMode(workspace)` (row first). This changes the desktop behaviour of a
    stale legacy key, so it needs its own decision. I recommend the guard-side fix.

## Other remote paths checked (no further gap found)

- Codex lanes: `lane:codex` matches `resolveCliLanePolicy` for a saved row, a legacy-only
  state and an empty state. A remote clear of `permission` from `{ yolo, allow }` keeps
  `lane:codex = yolo` (built-in) and lowers `codex:sandbox`. It is accepted, correctly.
- Other CLI lanes: no legacy input; the row and the manifest are the full runtime input
  (`cli-lane-policy-resolver.ts:180-192`). Clearing a row or a field resolves the built-in pair
  through the same manifest. A clear that gives a built-in yolo from a lower saved value is
  refused.
- `ptah-cli`: the same built-in capabilities on both sides; `deny` is unsupported, so a
  network-only row cannot hide a yolo.
- Network-only rows: the matrix covers both escalation directions (lines 253-270, 288-293).
- Mixed patches: each key is compared on its own. A clear on one CLI cannot hide behind a
  lowered value on another CLI.
- `settings:set agentOrchestration.cliLaneDefaults` replacement: `{}` with a legacy
  `danger-full-access` reveals the legacy value and is refused (matrix '7 deletion reveals
  legacy'). An unsupported pair throws in `laneFields` and is refused as `REMOTE_FORBIDDEN`.
- Persisted `null` for the defaults key: `laneRows` throws, so it is refused
  (`permission-fields.ts:128`).
- SDK autopilot level: `savedTransition` and `toggleTransition` are not changed by this
  commit (`permission-fields.ts:58-121`). Round 2 verified them.
- Runtime parent raise (`resolveParentCeiling`, `cli-lane-policy-resolver.ts:69-81`): it
  raises an `auto-edit` lane to yolo only under a yolo parent. That parent level is the guarded
  autopilot level.

## Fail-closed branch (missing manifest or unsupported pair)

- Desktop writes cannot be blocked. `PermissionTransitionGuard.check` returns for a non-remote
  source before it calls `compute()` (`permission-transition-guard.ts:65`). So no manifest
  lookup runs for desktop. `prepared` stays `undefined`, and `saveCliLaneDefaults` recomputes the
  write (`agent-rpc.handlers.ts:1074-1080`, `cli-lane-defaults-config.ts:224-226`). That path
  validates only the merged rows, as before this commit.
- Ordinary remote no-op in production: not blocked. `laneRows` always projects a Codex row,
  so every remote lane write needs the Codex manifest. `CliDetectionService` always sets a
  `codex` adapter (`cli-detection.service.ts:166-184`), independent of install state.
  Electron registers the factory (`apps/ptah-electron/src/di/codex-lane-composition.ts:382`),
  and the native manifest is static (`codex-app-server-lane.adapter.ts:250-276`). The other
  adapters are registered unconditionally (`cli-detection.service.ts:185-225`). `claude` is
  registered in DI (`cli-agent-runtime/src/lib/di/register.ts:205`).
- Degraded cases that refuse a remote no-op (minor, safe, not blocking):
  - The Codex factory `create()` throws. `unavailableCodexAdapter` marks every permission
    mode unsupported (`cli-detection.service.ts:38-68`), so `laneFields` throws for the
    projected Codex row. Every remote lane write, also a Claude-only write, is refused with
    `REMOTE_FORBIDDEN`. Desktop still works.
  - A saved row that the current manifest no longer supports (for example after an adapter
    upgrade) refuses every remote lane write.
  - `SettingsRpcHandlers.cliDetection` is optional (`settings-rpc.handlers.ts:134-135`). If DI
    does not supply it, every remote lane `settings:set` is refused.
  - Optional follow-up: when the Codex adapter is unavailable, return a specific refusal
    message so that the remote user can see the cause.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| R3-1 is blocking | Blocking; follow-up | Remote path to `danger-full-access` for the main Codex chat with a normal start state (`codex-chat-host-ports.ts:590-597`, `permission-fields.ts:190-198`) | Yes |
| Recommend the guard-side fix | Guard models the legacy key; runtime reads the row | Guard fix keeps desktop behaviour unchanged and closes the path | Yes |
| Fail-closed degradations are not blocking | Block; note | They refuse, never accept, and desktop is not affected (`permission-transition-guard.ts:65`) | Yes |
