Verdict: CHANGES REQUESTED

# Re-review (round 2) of commit 48fe213330 - P1 remote access logic and security fixes

- Scope: `git show 48fe213330` only, read against `code-review-logic-security.md` (findings 1-7)
  and `code-review-logic-security-fixes.md`. For finding 1, I also read the code that the
  guard depends on: `cli-lane-defaults-config.ts`, `cli-lane-defaults.types.ts`,
  `cli-lane-policy-resolver.ts`, the Codex lane manifest and `remote-rpc-gate.ts`.
- Method: code reading only. I ran no tests, no `npm run verify`, no `nx` and no builds.
- Result: findings 2-6 and UI review 1 are resolved. Finding 1 is partial. The fix closes the
  two reported paths, but it introduces a new remote yolo path (gap R2-1). Because finding 1
  is the blocking SEC-12 invariant, the verdict stays CHANGES REQUESTED.

## Disposition

| Item | Disposition | Evidence |
| --- | --- | --- |
| 1 (blocking) remote yolo via cleared default | **Partial** | Closed: `permission-fields.ts:57-63` iterates the union of keys. `:42-50` maps an absent `lane:*` value to `CLI_LANE_BUILT_IN_PERMISSION_ORDER[0]` (`yolo`). `:135-138` maps an absent legacy key to `DEFAULT_CODEX_SANDBOX_MODE`. So `{ codex: null }` from `workspace-write-network`, `{ claude: { permission: null } }` from `ask` and `settings:set cliLaneDefaults {}` are refused (matrix `remote-yolo-matrix.spec.ts` new cases). New open path: see R2-1. |
| 2 root refusal writes | **Resolved** | Startup: `remote-access.service.ts:276` calls `fail({ kind: 'root' }, false, false)`, so `fail` (`:401-426`) skips `admission.revoke` and `settings.update`. `signOutAllDevices` (`:530`) and `disable` (`:546`) return `refuseRootSignOut` (`:520-524`) before any store write. `enable()` goes through the same `preflight`, so `:276` covers it. |
| 3 device ID redacted in refusal logs | **Resolved** | `log.ts:46-53` writes `deviceId` as is only when `DEVICE_ID_PATTERN` matches. That pattern is anchored (`device-tokens.ts:5-7`, `^[alphabet]{idChars}$`), so a longer value that contains a secret still goes through redaction. |
| 4 `localhost` accepted as owned target | **Resolved** | `serve-config.ts:335-349` adds `target.host === parseTarget(record.target)?.host`, and `verdict` passes `proxies[0].target` (`:371-374`). A `localhost` proxy for a `127.0.0.1` record is now `manual`. |
| 5 monitor writes each 60 s | **Resolved** | `exposure-monitor.ts:313-319` writes only when `mode`, `authority` or the manual clear changes. `history` is `settings.current.lastVerifiedAuthority` (`:303`), so a steady state makes no write. A write failure on a real change still fails closed, which is correct. |
| 6 sign-out race reported as save failure | **Resolved** | `device-store.ts:74-78,198` throws the typed `AdmissionClosedError`. `pairing-endpoint.ts:118-123` maps it to `rejectExchange` (400 `rejected`) without `onSaveFailed`. `onExchangeRejected` runs only while the code generation is unchanged (`:110-113`) and ends the view as `consumed` (`remote-access-status.ts:181`). |
| 7 remote `always_allow` (P2) | Recorded, not in scope | Documentation only (`implementation-plan.md`). No P1 code change, as agreed. |
| UI review 1 failed replacement | **Resolved** | `remote-access.service.ts:636-637` cancels the active code as `replaced` synchronously, before the exposure check is queued. The late cancel in `PairingStatus.issue` is removed (`remote-access-status.ts:158-161`). A failed replacement can no longer leave the old code active and hidden. |

## Open gap

### R2-1 (blocking, introduced by this fix) A Codex row with no saved permission is treated as yolo, so a remote request can raise it to explicit yolo

- Cause: `effectiveLevel` (`permission-fields.ts:42-50`) maps every absent lane permission
  to `yolo`. This assumption is true for a CLI with no row and for a Codex row that is
  absent with no legacy key. It is false for a Codex row that has a `network` and no
  `permission`:
  - The main Codex chat reads `codexMode(row)` (`cli-lane-defaults-config.ts:49-58`). A row
    `{ network: 'deny' }` gives `workspace-write-no-network`. A row `{ network: 'allow' }` gives
    `workspace-write-network`. Neither is `danger-full-access`.
  - Codex lanes use `resolveCliLaneDefaultPair` (`cli-lane-defaults.types.ts:48-66`). The Codex
    manifest allows `yolo` only with network `allow`
    (`codex-app-server-lane.adapter.ts:268-272`). So `{ network: 'deny' }` resolves to
    `auto-edit` / `deny`, not yolo.
- Reachable state: the desktop can make this row. For example, desktop `agent:setConfig
  { cliLaneDefaults: { codex: { permission: null } } }` from `{ auto-edit, deny }`. `mergeDefaults`
  keeps a non-empty Codex row (`cli-lane-defaults-config.ts:123`).
- Remote path: remote `agent:setConfig { cliLaneDefaults: { codex: { permission: 'yolo', network:
  'allow' } } }` (or `network: null`). `validateLaneCapabilities` accepts `yolo` / `allow`.
  `laneWriteTransition` gives `before lane:codex = undefined -> yolo` and `after = yolo`, so
  `introducesYolo` returns `[]`. The handler writes the row and the legacy key
  `danger-full-access` (`cli-lane-defaults-config.ts:201-212`). The main Codex chat and new
  Codex lanes then run with `danger-full-access`. Remote `settings:set
  agentOrchestration.cliLaneDefaults { codex: { permission: 'yolo' } }` passes the same way
  (`settingTransition`, `permission-fields.ts:171-173`).
- Regression proof: before this commit, `introducesYolo` compared `before.get(key)`
  (`undefined`) with `'yolo'` and refused this request. The commit also changed the explicit
  escalation matrix cases ('5 codex', '5 other CLI', '6 mixed', '7 row') to start from a saved
  lowered permission (`remote-yolo-matrix.spec.ts:232-261`). So no test covers a start state
  with a row that has no permission.
- Secondary effect (fail closed, minor): for a CLI where yolo is not the resolved built-in
  (for example a Codex row `{ network: 'deny' }`), a remote clear of the permission is refused,
  although the effective value does not become yolo. This is safe but over-strict.
- Fix:
  1. Replace the constant fallback with the runtime projections, computed per row:
     - `lane:<cli>` (all CLIs, including Codex lanes): `resolveCliLaneDefaultPair(manifest, row ??
       {})`. Use the same manifest lookup as `validateLaneCapabilities`
       (`PTAH_CLI_PERMISSION_CAPABILITIES` for `ptah-cli`). For an absent Codex row, use the row
       that `withLegacy` projects from the legacy key or the default. If the manifest is missing
       or the result is `unsupported`, fail closed with a refusal.
     - A second key for the main Codex chat, for example `codex:sandbox`, with the value `yolo`
       when `codexMode(row)` (or the legacy key or `DEFAULT_CODEX_SANDBOX_MODE` for an absent row)
       is `danger-full-access`. Otherwise use the row permission or `auto-edit`.
     Two keys are necessary because one Codex row can be yolo for lanes (`{ network: 'allow' }`
     resolves to `yolo` / `allow`) and not yolo for the main chat (`workspace-write-network`).
  2. Pass the capabilities lookup into `laneWriteTransition` (the handler already has it for
     `nextCliLaneDefaultsWrite`), and into `settingTransition` (it already receives it).
  3. Store resolved values in `laneFields`, so that `introducesYolo` no longer needs the
     `lane:` fallback in `effectiveLevel`.
  4. Add matrix cases for remote and desktop:
     - From `{ codex: { network: 'deny' } }`: `{ codex: { permission: 'yolo', network: 'allow' } }`.
       Remote is refused. Desktop is accepted.
     - From `{ codex: { network: 'allow' } }`: `{ codex: { permission: 'yolo' } }`. Remote is
       refused (main chat key), and desktop is accepted.
     - From `{ codex: { network: 'deny' } }`: `settings:set cliLaneDefaults { codex: { permission:
       'yolo' } }`. Remote is refused.
     - Restore the original '5 codex' and '5 other CLI' start states (`{}`). Absent Codex with
       no legacy and absent Claude are already effective yolo, so both are accepted (D8 parity).

## Other remote paths checked for finding 1 (no new gap found)

- Mixed patch that clears one field and lowers another: the union iteration evaluates each
  key on its own, so a cleared `claude` row from `ask` is refused even when the same patch
  lowers `codex`. A `codexSandboxMode` plus `cliLaneDefaults.codex: null` patch gives
  `nextLegacy = undefined` (`cli-lane-defaults-config.ts:201-205`), which `laneFields` maps to
  the default and refuses unless the start state is already yolo.
- `settings:set agentOrchestration.codexSandboxMode` with `null` or no value:
  `codexSandboxModeSchema.parse` throws before the write (`permission-fields.ts:165-169`).
- `settings:import`: `HOST_ONLY` at dispatch (`remote-rpc-gate.ts:15`). I found no settings
  reset or delete RPC that writes the four permission keys. A grep of `rpc-handlers`,
  `agent-sdk` and `ptah-electron` for writes of `autopilot.*`, `cliLaneDefaults` and
  `codexSandboxMode` shows only the guarded handlers and `native-session-controls.ts:139-151`
  (`savePermission`). The first review verified that path through the guarded
  `config:autopilot-toggle`. This commit does not change it, and I did not re-trace it.
- `codexAutoApprove` stays refused in both forms (`remote-rpc-gate.ts:77-89`).

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Rate R2-1 as blocking | (a) blocking, (b) follow-up | A desktop-created state lets one remote RPC reach `danger-full-access`. The commit removed the previous refusal for this case. SEC-12 is the core invariant. | Yes, the coordinator can downgrade it with a spec note |
| Do not re-trace `native-session-controls` `savePermission` | (a) trace, (b) note | The commit did not change it, and the first review verified its caller | Yes |
