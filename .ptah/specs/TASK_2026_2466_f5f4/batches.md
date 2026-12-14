# Batches - TASK_2026_2466_f5f4

Total tasks: 51 (plus conditional Batch 25) | Batches: 25 (Batch 25 conditional) | Complete: 16/25

`W` = `/home/dev/projects/PtahCode/.claude-worktrees/feat-remote-access-p2-capabilities-939c5ef6d097`.
Every path below is `W/...`; the orchestrator expands `W` to the absolute path in each prompt.
`PLAN` = `W/.ptah/specs/TASK_2026_2466_f5f4/implementation-plan.md`; `DEC` = `decisions.md` beside it.
Contract excerpts are cited as `PLAN:<lines>`. Paste those lines into the executor prompt verbatim.

## Lane policy (copy verbatim into every executor prompt)

- L1: Bind 127.0.0.1 only, never `tailscale funnel`, a remote client can never select yolo.
- L2: Scoped verify only, never workspace-wide, never `build`/`serve`/`dev`/`e2e` unless asked.
- L3: CLI lanes never run `nx`/`verify` and never commit; they run only
  `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`.
- L4: No TODO/PLACEHOLDER/STUB markers, empty bodies, mock data, or logging in place of real logic.
- L5: Do not edit `batches.md` or `task.md`. Report each file you changed by its absolute path, the
  evidence for each task, and the result of each named Assumption check.
- L6: Do not re-open DEC P2-D1..D28. If code contradicts the plan, stop and report it with `file:line`.

Coordinator verify per batch (CLAUDE.md two-level check): `npm run verify -- --related -p <P>`
then `npm run verify -- -t lint,typecheck -p <P>`. After a template change, also run
`npm run verify -- -t typecheck-templates -p ptah-extension-webview`. Write the output to
`W/.ptah/tmp/<batch>.log`, then filter that file.

Executor default: a CLI lane with a capable code model (Gate 0.1 roster). Fallback order: another
family with the same capability, then the same family with another provider or model, then a
`backend-developer` or `frontend-developer` subagent. Review family: the phase code-logic review uses a
different family from the implementer and records both families.

## Plan validation

Status: PASSED WITH RISKS. No BLOCKER was found.

Checked on disk:

- Gate exports `REMOTE_HOST_ONLY_METHODS` (:221), `REMOTE_ALLOWED_METHODS` (:623), `GateVerdict`
  (:689), `isSafeRemoteId` (:698), `isRemoteFireAndForget` (:701), `checkRemoteRpc` (:709) and
  `classifyRemoteRpc` (:718). The plan cites :700-750; the actual lines drift by about 2. OK.
- The deleted lists are imported only by `remote-rpc-gate.spec.ts`. The barrel exports only
  `isSafeRemoteId` and `dispatchRemoteRpc`. `apps/ptah-electron/src/ipc/renderer-message-dispatcher.ts:3`
  imports `isSafeRemoteId`. `ws/frames.spec.ts:7` imports `isRemoteFireAndForget`. OK, with R2.
- The dispatch seam is at `remote-rpc-dispatch.ts:50-126`, with `checkRemoteRpc` at :85 and
  `dispatchFireAndForget` at :74. OK.
- Guard `check(tx, compute)` is public at `permission-transition-guard.ts:58-79`. Its call sites:
  `config-rpc.handlers.ts:347` (`registerModelSet`), `:424` (`applyAutopilotToggle`),
  `settings-rpc.handlers.ts:309` (`registerSet`) and `agent-rpc.handlers.ts:870` (`applySetConfig`).
  No spec calls `guard.check`. OK.
- `agent-rpc.handlers.ts`: the guard call (:870) and the writes (:1074 `saveCliLaneDefaults`,
  :1122-1132 `mcp.externalCallerAccess` plus the runtime update) are in the same member,
  `applySetConfig` (:855). `setAgentCfg` is at :1935-1941. This resolves the plan assumption at
  PLAN:320-324. OK.
- `ChatQueuedListResult`, the broadcaster `publish` closure and the `RemoteInfo` shape were
  self-checked by the orchestrator at Gate 2 closure (DEC:55-61). Batches 9 and 20 re-open them as
  named tasks. ASSUMPTION.

Assumptions (each one is a named task in the listed batch):

- A1, PLAN:353-355: `remote-yolo-matrix.spec.ts` and `permission-lock-order.spec.ts` do not call
  `guard.check`. Verified: there is no call. Batch 6 re-greps after `check` becomes private.
- A2, PLAN:408-410: the `auth:getApiKeyStatus` result lists its entries under `providers`. Batch 9, Task 9.1.
- A3, PLAN:490-492: locate the queued-message chip and confirm it builds a `data:` URL. Batch 24, Task 24.3.
- A4, PLAN:591-593: the `mask-key-hint.ts` export name and the secret-storage token name. Batch 11, Task 11.1.
- A5, PLAN:606-609: `ptah-electron` `tsconfig.app.json` excludes `*.fixtures.ts`. Batch 11, Task 11.1.
- A6, PLAN:656-659: a skill junction that points outside the workspace is replaced by the reconciler. Batch 8, Task 8.2.
- A7, PLAN:804-805: list every `file:save-dialog` caller. Batch 16, Task 16.1. Callers outside the write
  set become an extra batch inserted before Batch 24.
- A8, PLAN:810-812: the voice recorder uses `getUserMedia` in the renderer. This is a read-only check in Batch 16, Task 16.1.
- A9, PLAN:857: the path field names of `agent:sendMessage` at `agent-message-rpc.handlers.ts:44-65,122-123`. Batch 21, Task 21.1.
- A10, PLAN:911-914: Codex-native and provider-session turns publish `turn_state` through the same
  `publish` closure. Batch 20, Task 20.1.
- A11, PLAN:923-925, 974-975: the gateway container resolves the broadcaster, `TOKENS.AGENT_ADAPTER`,
  `SDK_TOKENS.SDK_ADAPTER_EVENTS` and the follow-up queue singleton (`receipt` is public). Batch 22, Task 22.1.
- A12, PLAN:960-962: a lane turn-end signal exists for `agent:sendMessage` refs. Batch 22, Task 22.1.
- A13, PLAN:1036-1037: how `http-host.ts` routes `{ kind: 'api' }` targets, and how the service exposes the
  device-token check. Batch 18, Task 18.1.

| Risk | Severity | Mitigation |
| --- | --- | --- |
| R1: `config:autopilot-toggle` and `agent:setConfig` evaluate inside the `apply*` members, not inside the `registerMethod` callback. Census rule (5) must bind owners by enclosing class member | MEDIUM | Task 7.1 keys owner sites by the enclosing member (`applyAutopilotToggle`, `applySetConfig`) and pastes the map |
| R2: the gate rewrite could drop `isRemoteFireAndForget` or `isSafeRemoteId`, which `frames.spec.ts` and the Electron dispatcher import | MEDIUM | Task 5.1 keeps both exports in `remote-rpc-gate.ts` |
| R3: registry spec case (3) (one row removed means `HOST_ONLY`) needs the rewritten `classifyRemoteRpc(…, policies)`, which does not exist in Batch 1 | LOW | The case moves to `remote-rpc-gate.spec.ts` (Task 5.2). Decision D-TL1 |
| R4: the four redacted rows need redaction functions that do not exist until Batch 9 | LOW | Batch 1 keeps the P1 classes for those rows (`auth:getAuthStatus` and `auth:getApiKeyStatus` stay host-only; `git:remotes` and `chat:queued-list` stay shared). Batch 10 flips them. This matches the architect's B4 write set |
| R5: making `check` private in one step breaks four call sites | LOW | Batch 2 adds `evaluate` and keeps `check` public. Batch 6 migrates the call sites and makes `check` private |
| R6: the sweep fixture table is exhaustive over every remote-reachable method (several hundred rows) in one file | HIGH (size) | Batch 11 holds that file alone, run with high effort, and depends only on Batches 10 and 6 |
| R7: the plan does not say how `ElectronRemoteGateway` reaches the `RemoteUploadStore` | MEDIUM | Task 19.2 exposes the store through the service and barrel. If wiring it needs a port-contract change, Batch 21 stops and reports, and the team-leader escalates to the architect |
| R8: jsdom cannot run scripts inside a sandboxed iframe (artifact test, PLAN:813-816) | LOW | Split into a structural assertion (sandbox is exactly `allow-scripts`, Task 4.2) and an `Origin: null` refusal on RT-04 (Task 18.2) |
| R9: `remote-access`, `rpc-handlers`, `bridge.js` and the barrel `index.ts` are written by several advisory batches | MEDIUM | Each is owned by one sequential chain (see the dependency graph). No two lanes write the same project at the same time |
| R10: Phase-1 parity. The verdict for every method stays unchanged except the named P2 deltas (R-P2-02) | HIGH | Task 5.3 pastes the old-versus-new verdict diff over all `RPC_METHOD_NAMES` |

Edge cases: an unknown method is checked first and its name is never echoed (Task 5.1). A throwing
param rule or redaction refuses the call (Tasks 5.1 and 5.3). The D31 rewrite never mutates the
caller's object (Task 1.2). A failed `realpath` on the project root yields no project scan (Task 3.2).
An upload that is in flight when the device is revoked is never published (Task 17.1). Overlapping
claims succeed for exactly one caller (Task 17.1).

## Decisions

- D-TL1: registry spec case (3) lives in `remote-rpc-gate.spec.ts` instead of the registry spec.
  Options were to move the case or to add a fifth file to Batch 1. Evidence: the case needs the
  rewritten gate (R3). Reversible.
- D-TL2: Batches 1, 2 and 3 start in parallel (three lanes, the cap). Batch 4 starts when a slot
  frees. Evidence: the projects are disjoint, and the architect marks B1 ‖ B2 ‖ B3. Reversible.
- D-TL3: The sweep (Batch 11) stays one batch. The architect's design makes the exhaustive table one
  typed file; a spread across family files would reintroduce the silent-override problem of P2-D1.
- D-TL4: The census (Batch 7) is split from the call-site migration (Batch 6). The census asserts the
  final tree, including the `evaluate(…, '<owner>')` calls, so it must run last.
- Phases: Phase A = Batches 1-11 (security core). Phase B = Batches 12-16 (snapshot and renderer).
  Phase C = Batches 17-24 (upload). Batch 4 (badge) belongs to Phase B. Each phase gets one
  code-logic review of its combined diff. Phase B and Phase C also get a style review, because they
  add a new public API (`isAvailableRemotely` and the bridge `upload`), and a visual review.
- Gate 2 closed without an independent recheck of the direct fixes for findings 1 (`git:remotes`),
  5 (`chat:queued-list`) and 6 (upload retention) — see `decisions.md` "Gate 2 closure". The code
  review must cover what the architecture review could not recheck. The Phase A code-logic review
  brief must name `git:remotes` (Batch 9) and `chat:queued-list` (Batches 9 and 11) explicitly, not
  rely on a generic "review the diff" instruction, and confirm the Batch 9 acceptance criteria
  below were actually run. The Phase C code-logic review brief must name upload retention
  (Batch 17's state machine and Batch 22's event wiring) explicitly and confirm message-scoped
  release (not session-scoped) actually fires for each of the test orderings in Batch 17's
  acceptance (PLAN:986-1007 cases (1)-(11), release T1-T6).

Dependency graph:
1→5→9→10→{11,12}. 2→6→7→20. 2→10. 6→11. 3→8. 12→{13,14}→15 (15 also needs 4). 14→16.
12→17→18→19→21. 20→22. 21→22. 13→23. 18→23. {23,16,14}→24. 25 follows the visual check.

---

## Batch 1: Registry and param rules (component 1, part of 2) — COMPLETE

Commit: `98157e0334`. Lane: codex. Verified: jest 40/40 pass; `npm run verify -- --related -p
@ptah-extension/remote-access` exit 0; `npm run verify -- -t lint,typecheck -p
@ptah-extension/remote-access` exit 0 (2 tasks succeeded). Registry spot-checked: admin rows match
`REMOTE_ACCESS_RPC_METHOD_NAMES`, the 5 browser-fallback deltas present, `git:remotes`/
`chat:queued-list`/`auth:getAuthStatus`/`auth:getApiKeyStatus` correctly kept at their current P1
classification (redaction comes in Batch 10).

- Shape: contract | Weight: not measured | Actual weight: pending
- Projects: `@ptah-extension/remote-access`
- Write set: CREATE `W/libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts`,
  `.../policy/remote-capability-registry.spec.ts`, `.../policy/remote-param-rules.ts`,
  `.../policy/remote-param-rules.spec.ts`
- Read set: `W/libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts:1-750` (category arrays
  :16-232, allowlist :241-621, agent-config fields :626-688); `W/libs/shared/src/lib/types/rpc.types.ts:4471`;
  `W/libs/shared/src/lib/types/rpc/rpc-remote-access.types.ts:1-10`;
  `W/libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.ts:22-48`;
  `W/libs/backend/remote-access/src/lib/remote-access.constants.ts` (`SAFE_ID_PATTERN`)
- Contract excerpts: PLAN:91-149 (registry shape, migration content), PLAN:165-176 (param rules);
  DEC P2-D1, D4, D8, D9, D11
- Depends on: none | Phase: A | Parallel-safe: yes (only lane in remote-access)
- Executor: CLI lane, capable backend model, high effort. Subagent reason: N/A
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/remote-access` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/remote-access`
- Acceptance: `tsc` fails on a missing or extra row. The spec proves: key set = `RPC_METHOD_NAMES`;
  the `desktop-admin` rows = `REMOTE_ACCESS_RPC_METHOD_NAMES`, each with the prefix; the five
  browser-fallback deltas are asserted by name. The D31 rewrite covers both forms without mutating
  its input. Bad `requestId` returns "Invalid request.". The four redacted-later rows keep their P1
  class (R4).

### Task 1.1: Create `remote-capability-registry.ts` and its spec — IMPLEMENTED
- Build one row per method from today's lists: allowlist → `shared`, `agent:setConfig` →
  `shared` with `agentSetConfigRule`, `agent:permissionResponse` → `shared` with
  `permissionResponseRule`, admin names → `desktop-admin`, everything else → `host-only`. Apply the
  browser deltas. `remotePolicyOf` uses `Object.hasOwn` on a frozen literal and defaults to
  host-only. Export `RemoteReachableMethod` and `REMOTE_PERMISSION_CEILING`.
### Task 1.2: Create `remote-param-rules.ts` and its spec — IMPLEMENTED
- Move `REMOTE_AGENT_CONFIG_FIELDS`/`isRemoteAgentConfig` verbatim (gate :640-688). Add
  `permissionResponseRule` (returns a shallow copy, `always_allow`→`allow`) and
  `normalizeRemotePromptAnswer(type, frame)` (copy-on-rewrite for `SDK_PERMISSION_RESPONSE`).

## Batch 2: Permission evaluators and `guard.evaluate` (component 3, part 1) — COMPLETE

Commit: `a9e081112d`. Verified independently by the orchestrator (not only the lane's own report):
`npm run verify -- --related -p @ptah-extension/rpc-handlers` (1 task, 1 succeeded, exit 0) and
`npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers,@ptah-extension/remote-access`
(4 tasks, exit 0). The lane's own related-test run (never completed by the lane itself; the
orchestrator ran it after adopting the handoff) first surfaced 2 real test failures in the lane's
new `permission-evaluators.spec.ts`: both wrongly expected `codex:sandbox` to track
`rows.codex.permission`, when it actually tracks only the raw `agentOrchestration.codexSandboxMode`
flag (`DEFAULT_CODEX_SANDBOX_MODE` is itself `'danger-full-access'`, i.e. already yolo, so a fixture
with no stored legacy value can never show it being newly introduced). Fixed by pinning an explicit
`defaults.codex` row plus a non-yolo stored legacy value in the "legacy sandbox key" test (so only
`codex:sandbox` changes), and by correcting the "exact prepared lane write" test's expectation to
drop `codex:sandbox` (that write never touches the legacy flag). Re-run after the fix: 0 failures,
30/30 passing across both spec files. The lane itself was stopped by the orchestrator mid-run: it
had written all 5 contract files correctly, but was stuck in a loop of timed-out Bash permission
requests (unattended session, nobody to approve them) instead of finishing its own verification.

- Shape: contract | Weight: not measured | Actual weight: pending
- Projects: `@ptah-extension/rpc-handlers`
- Write set: CREATE `W/libs/backend/rpc-handlers/src/lib/remote-access/permission-evaluators.ts`,
  `.../permission-evaluators.spec.ts`; MODIFY `.../remote-access/permission-transition-guard.ts`,
  `.../permission-transition-guard.spec.ts`, `.../remote-access/index.ts`
- Read set: `.../remote-access/permission-fields.ts:16-221`; `.../permission-transition-guard.ts:1-80`;
  `W/libs/backend/rpc-handlers/src/lib/handlers/agent-config/cli-lane-defaults-config.ts:215-237`;
  `.../handlers/config-rpc.handlers.ts:314-357,405-450`; `.../handlers/settings-rpc.handlers.ts:246-320,496`;
  `.../handlers/agent-rpc.handlers.ts:855-883`
- Contract excerpts: PLAN:200-244 (evaluators, `evaluate` signature, method-mismatch throw), PLAN:354; DEC P2-D3, D11, D13
- Depends on: none | Phase: A | Parallel-safe: yes (only lane in rpc-handlers)
- Executor: CLI lane, capable backend model, high effort. Subagent reason: N/A
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/rpc-handlers` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers,@ptah-extension/remote-access`
- Acceptance: the evaluator keys equal `PERMISSION_BEARING_METHODS`. Each evaluator refuses
  malformed remote input. `evaluate` throws on a method mismatch. The guard spec uses `evaluate`
  with unchanged assertions. `check` stays public for now (R5). The barrel exports
  `PERMISSION_BEARING_METHODS` and `PermissionBearingMethod` only.

### Task 2.1: Create `permission-evaluators.ts` and its spec — IMPLEMENTED
### Task 2.2: Add `evaluate` to the guard, convert the guard spec, add the method-mismatch case, update the barrel — IMPLEMENTED

## Batch 3: Contained read and agent discovery (component 7, part 1) — COMPLETE

Commit: `23e3fe49db`. Verified independently by the orchestrator (not only the lane's own report):
`npm run verify -- --related -p @ptah-extension/workspace-intelligence` (1 task, 1 succeeded, exit
0) and `npm run verify -- -t lint,typecheck -p @ptah-extension/workspace-intelligence,@ptah-extension/rpc-handlers`
(4 tasks, exit 0). The lane's own run of the related-test command had first surfaced a real
regression: three pre-existing specs (`autocomplete-workspace-scoping.spec.ts`,
`autocomplete-folder-watchers.spec.ts`, `discovery-scan-logging.spec.ts`) mock `fs/promises` with
only `readdir`/`readFile`, so the new `realpath`/`open` calls in `contained-read.ts` hit
`undefined`, containment silently failed closed to the built-in agent list, and 11 tests failed.
Fixed by widening those three specs' mock to add `realpath` (identity passthrough) and `open`
(delegates to the existing `readFile` mock), consistent with the lane's own flagged risk. Re-run
after the fix: 0 failures.



- Shape: logic | Weight: not measured | Actual weight: pending
- Projects: `@ptah-extension/workspace-intelligence`
- Write set: CREATE `W/libs/backend/workspace-intelligence/src/autocomplete/contained-read.ts`,
  `.../contained-read.spec.ts`, `.../agent-discovery-containment.spec.ts`; MODIFY `.../agent-discovery.service.ts`
- Read set: `.../agent-discovery.service.ts:121,200-217,358-416`;
  `W/apps/ptah-electron/src/remote-access/remote-workspace-admission.ts:29-34,132-154` and its spec
  `:182-228` (reference only, do not import)
- Contract excerpts: PLAN:613-649, 660-686; DEC P2-D7, D22
- Depends on: none | Phase: A | Parallel-safe: yes
- Executor: CLI lane, capable backend model. Subagent reason: N/A
- Rules: L1-L6 verbatim. Skip `symlinkSync` cases with a logged reason on EPERM.
- Verify: `npm run verify -- --related -p @ptah-extension/workspace-intelligence` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/workspace-intelligence,@ptah-extension/rpc-handlers`
- Acceptance: the r5 reproduction marker is absent on both a cold and a warm cache. An inside link
  is kept. A linked `.claude/agents` directory that points outside yields no project agents. A
  failed root `realpath` yields no project entries while the user scan still runs. Win32 fake-disk
  case: a case-distinct `WS` path is outside. `filePath` in results stays lexical.

### Task 3.1: Create `contained-read.ts` (branded `ContainedRoot`, `comparable`/`isInside` copied from admission, `O_NOFOLLOW` read) and its spec — IMPLEMENTED
### Task 3.2: Split `scanProjectAgentDirectory`/`scanUserAgentDirectory`; contained reads; containment spec — IMPLEMENTED

## Batch 4: Preview badge glyph and artifact opacity test (component 8, P2-D14) — COMPLETE

Commit: `b52be33c94`. Verified independently by the orchestrator: `npm run verify -- --related -p
@ptah-extension/chat,@ptah-extension/chat-ui` (2 tasks succeeded), `-t lint,typecheck` on the same
projects (4 tasks succeeded), and `-t typecheck-templates -p ptah-extension-webview` (1 task
succeeded) — all exit 0. The lane's own raw `npx tsc --noEmit` against `tsconfig.spec.json`
reported hundreds of pre-existing errors unrelated to either touched file; the project's real nx
`typecheck` target (which is what PR CI and this repo's verify gate actually run) is clean, so
that lane-side signal was a lane-environment artifact, not a regression. No `remote-access-preview-badge`
lookup exists in any spec today (only the separate `remote-access-status-badge` is asserted), so
the glyph-only change could not have broken an existing assertion. Mandatory Electron visual check
(before/after, light/dark) is deferred to PR B assembly, since this batch belongs to Phase B, not
Phase A — commit stays staged here in the integration branch.


- Shape: mechanical | Projects: `@ptah-extension/chat`, `@ptah-extension/chat-ui`
- Write set: MODIFY `W/libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-section.component.css`,
  `.../remote-access-section.component.html`; MODIFY the `artifact-viewer.component.spec.ts` beside
  `W/libs/frontend/chat-ui/.../artifacts/artifact-viewer.component.ts`
- Read set: section `.css:33-51`, `.html:12`; `W/libs/frontend/ui/src/lib/tokens/ptah-tokens.css:66-68`;
  `artifact-viewer.component.ts:87,179`
- Contract excerpts: PLAN:693-738 (exact CSS and markup); PLAN:813-816; R8
- Depends on: none (start when a lane slot frees) | Phase: B | Parallel-safe: yes
- Executor: CLI lane, capable frontend model. The coordinator owns the Electron visual check (lanes do not build)
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/chat,@ptah-extension/chat-ui`, then
  `-t lint,typecheck` on the same projects, then `-t typecheck-templates -p ptah-extension-webview`. Then
  the Electron visual check of Settings → Advanced → Remote access (off and on, light and dark)
  under `node scripts/verify.mjs --exec --task p2-badge -- <cmd>`.
- Acceptance: the glyph is a ring with a dot and a stem in both themes. The existing spec still
  finds `remote-access-preview-badge`. The artifact spec asserts `sandbox` is exactly
  `allow-scripts`.

### Task 4.1: Make the glyph change exactly as in PLAN:700-728 — IMPLEMENTED
### Task 4.2: Add the artifact sandbox assertion — IMPLEMENTED

## Batch 5: Gate rewrite and dispatch hook (components 2, 4) — COMPLETE

Commit: `a2feb671d4`. Verified independently by the orchestrator (read both rewritten files and the
spec diffs in full before running anything): `npm run verify -- --related -p @ptah-extension/remote-access,ptah-electron`
(13 tasks succeeded, including the unmodified `remote-dispatch.integration.spec.ts`) and
`-t lint,typecheck` on the same projects (4 tasks succeeded). Confirmed by direct code read: the old
`REMOTE_HOST_ONLY_METHODS` list, admin-prefix check and `codexAutoApprove` special case are gone
with no shim; `isSafeRemoteId`/`isRemoteFireAndForget` still exported; the registry's exhaustive
`Record<RpcMethodName, ...>` typing makes "known RPC method missing from the registry" a compile
error, so the fail-closed guarantee holds structurally, not just by test; the mutation-safety spec
freezes the caller's input object and asserts both the rewritten copy and the untouched original
(`remote-rpc-gate.spec.ts:397-414`); dispatch applies `redact` only when `response.success`, forces
`data: undefined` on a redacted method's failure envelope, and returns the generic failure plus
`rpc-redaction-failed` (method only) on a throwing redaction (`remote-rpc-dispatch.ts:133-149`).


- Shape: contract | Projects: `@ptah-extension/remote-access` (tests also cover `ptah-electron`)
- Write set: REWRITE `W/libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts`, `.../remote-rpc-gate.spec.ts`;
  MODIFY `W/libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.ts`, `.../ws/remote-rpc-dispatch.spec.ts`
- Read set: Batch 1 outputs; the old gate `:689-750` and spec `:1-368` (P1 cases :250-317, :349-368);
  `remote-rpc-dispatch.ts:50-126`; `W/libs/backend/remote-access/src/lib/ports.ts:29-38,60-65`;
  `W/libs/backend/remote-access/src/lib/ws/frames.spec.ts:7`;
  `W/apps/ptah-electron/src/remote-access/remote-dispatch.integration.spec.ts:37-60,202,226`
- Contract excerpts: PLAN:151-198, 371-388; DEC P2-D4, D8, D9
- Depends on: Batch 1 | Phase: A | Parallel-safe: no (remote-access chain)
- Executor: CLI lane, capable backend model, high effort
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/remote-access,ptah-electron` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/remote-access,ptah-electron`
- Acceptance: the lists, the prefix branch and the inline param branches are deleted with no shim.
  `isSafeRemoteId` and `isRemoteFireAndForget` are still exported (R2). Every P1 case passes by
  behavior. The registry fail-closed case (D-TL1) passes. Dispatch sends `gate.params`, applies
  `redact` only on success, sends the generic failure when a redaction throws, and downgrades
  `always_allow` frames. The Electron integration spec passes unchanged.

### Task 5.1: Rewrite the gate (`GateVerdict` allow branch `{ allow, method, params, redact? }`, a throwing rule means `REMOTE_FORBIDDEN`) — IMPLEMENTED
### Task 5.2: Rewrite the gate spec: P1 parity, D31, browser-fallback `HOST_ONLY`, row-removed `HOST_ONLY` — IMPLEMENTED
### Task 5.3: Dispatch hook and spec. The batch report pastes the old-versus-new verdict diff over all `RPC_METHOD_NAMES` (R10) — IMPLEMENTED

## Batch 6: Evaluator call-site migration (component 3, part 2) — COMPLETE

Commit: `3462c9624d`. Verified independently by the orchestrator (not only the lane's own report):
read the full diff of all 4 files, traced the trickiest change (`agent-rpc.handlers.ts` —
`evaluate` now runs unconditionally, computing `prepared` only when a lane change is present) and
confirmed it is behavior-preserving for desktop callers because `saveCliLaneDefaults`
(`cli-lane-defaults-config.ts:225`) already falls back to recomputing the write itself when
`prepared` is `undefined` (`prepared ?? nextCliLaneDefaultsWrite(...)`), which is also why the
pre-existing `check`/`evaluate` short-circuit for non-remote sources was already safe before this
batch. `npm run verify -- --related -p @ptah-extension/rpc-handlers` (1 task succeeded) and
`-t lint,typecheck -p @ptah-extension/rpc-handlers,@ptah-extension/remote-access,ptah-electron`
(6 tasks succeeded), both exit 0. Also ran the acceptance-named
`apps/ptah-electron/src/remote-access/remote-dispatch.integration.spec.ts` directly (not covered
by the `--related` filter since no `ptah-electron` files changed): 7/7 passing. A `grep` for any
remaining `.check(` call on the guard outside itself found exactly one, inside `evaluate`'s own
body. No files outside the declared write set were touched. ESLint reported 2 pre-existing
`max-lines` warnings (not errors) on files this batch only added a few lines to.

- Shape: logic | Projects: `@ptah-extension/rpc-handlers`
- Write set: MODIFY `W/libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.ts`,
  `.../handlers/settings-rpc.handlers.ts`, `.../handlers/agent-rpc.handlers.ts`,
  `.../remote-access/permission-transition-guard.ts` (make `check` private)
- Read set: `config-rpc.handlers.ts:314-357,405-450`; `settings-rpc.handlers.ts:246-320,380,496`;
  `agent-rpc.handlers.ts:836-883,1070-1133`; `remote-yolo-matrix.spec.ts`; `permission-lock-order.spec.ts`
- Contract excerpts: PLAN:232-244, 348-358; DEC P2-D3, D11, D13
- Depends on: Batch 2 | Phase: A | Parallel-safe: no (rpc-handlers chain)
- Executor: CLI lane, capable backend model, high effort
- Rules: L1-L6 verbatim. Keep the lock order: `setConfigQueue` → guard → native controls → persistence.
- Verify: `npm run verify -- --related -p @ptah-extension/rpc-handlers` then
  `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers,@ptah-extension/remote-access,ptah-electron`
- Acceptance: all five methods call `evaluate`. `settings:import` evaluates before its first
  write. `agent:setConfig` now evaluates when `codexAutoApprove` or `mcpExternalCallerAccess` is
  present. The `checkedTarget` reuse is kept. `remote-yolo-matrix`, `permission-lock-order` and
  `remote-dispatch.integration` pass unchanged. The report pastes a grep showing no `.check(` call
  outside the guard (A1).

### Task 6.1: Migrate config (model-set, autopilot-toggle) — IMPLEMENTED
### Task 6.2: Migrate settings (set, import) — IMPLEMENTED
### Task 6.3: Migrate agent:setConfig (P2-D11 trigger), then make `check` private — IMPLEMENTED

## Batch 7: Permission write-site census (component 3, part 3) — COMPLETE

Commit: `fa29f072df`. Verified independently by the orchestrator. The lane's full-tree census
first surfaced two real plan/code mismatches, resolved as P2-D30: (1) `llm:setProviderBaseUrl`/
`llm:clearProviderBaseUrl` write a dynamic key (`provider.${params.provider}.baseUrl`) with no
owner/helper/nonRpcCaller bucket available; (2) fixture a2 assumed the wrong literal sink
(`autopilot.enabled` instead of the real `mcp.externalCallerAccess` at
`agent-rpc.handlers.ts:1121-1125`). Both resolved by adding a `reviewedSafe` review kind that
pins a cited prefix/suffix or closed-enumeration proof to the exact receiver, so a later edit
that widens the key invalidates the review and fails the test. A third mismatch
(`agent:setClaudeBuiltin`'s writer-helper binds its key with a two-branch conditional, not a
literal) was resolved as P2-D31 by extending `reviewedSafe` to writer-helper call sites under an
exhaustive-enumeration bar. A fourth round of ~14 sites lexically inside unrelated
`registerMethod` callbacks (blocked for `nonRpcCaller` by rule 8, which the plan text restricts
to that category only) was resolved as P2-D32, clarifying `reviewedSafe` accepts either an
exhaustive enumeration or a structural-invariant proof (fixed prefix/suffix, or a receiver
identity such as an unrelated in-memory `Map`/cache) and is not subject to rule 8.

Independent verification: read the collector (`collect`/`walk`/`receiverProof`/`record`,
lines 1-220), the `safeInputs`/`nonSettingCalls`/`reviewed` map (lines 220-343+; spot-checked
all three D30/D31 sites by grep — `setProviderBaseUrl`, `mcp.externalCallerAccess`, the
`enabledClaudeBuiltinTools`/`Skills` conditional — confirmed each carries a cited proof and a
matching fixture-mutation test), and the `audit` function plus negative fixtures a/a2/b/c/d/e and
the robustness tests (lines 685-922: "rejects replacing a reviewed Map with a settings receiver
under the same name," "rejects opening a reviewed conditional to arbitrary input at the same
count," etc. — each ties a `reviewedSafe`/`nonRpcCaller` entry to the exact code shape so a
future edit invalidates it). Ran the lane's self-check myself: `npx jest --runTestsByPath
permission-write-sites.spec.ts` (18/18 passed), `npx tsc --noEmit --project
libs/backend/rpc-handlers/tsconfig.lib.json` (exit 0), `npx eslint
permission-write-sites.spec.ts` (exit 0). Then ran the documented Nx verify:
`npm run verify -- --related -p @ptah-extension/rpc-handlers` (1 task succeeded) and
`-t lint,typecheck -p @ptah-extension/rpc-handlers` (2 tasks succeeded), both exit 0.

- Shape: test | Projects: `@ptah-extension/rpc-handlers`
- Write set: CREATE `W/libs/backend/rpc-handlers/src/lib/remote-access/permission-write-sites.spec.ts`
- Read set: every non-spec `.ts` file under `W/libs/backend/rpc-handlers/src/lib/**` (read by the
  collector); `cli-lane-defaults-config.ts:224-237`; `agent-rpc.handlers.ts:1074-1133,1935-1941`;
  `W/libs/backend/platform-core/src/file-settings-keys.ts:101-183`; `W/libs/backend/platform-core/src/index.ts:462-465`;
  `.../chat/codex-host/native-session-controls.ts:147-148,250`; `.../chat/codex-host/codex-chat-host-ports.ts:598`;
  `.../handlers/config-runtime-controls.ts:32`
- Contract excerpts: PLAN:245-347 (all eight failure rules, four site kinds, fixtures a-e); DEC P2-D18, D25
- Depends on: Batch 6 | Phase: A | Parallel-safe: no
- Executor: CLI lane, capable backend model, high effort
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/rpc-handlers` then `-t lint,typecheck -p @ptah-extension/rpc-handlers`
- Acceptance: the positive control equals the reviewed map, which the report pastes with an
  owner, helper or non-RPC caller per key. Each negative fixture (a, a2, b, c, d, e) fails with its
  named reason. Each of the six stored keys is asserted to be in `FILE_BASED_SETTINGS_KEYS`.

### Task 7.1: Collector plus reviewed map, keying owners by enclosing member (R1) — IMPLEMENTED
### Task 7.2: Negative fixtures and the stored-key assertion — IMPLEMENTED

## Batch 8: Command and skill discovery containment (component 7, part 2) — COMPLETE

Commit: `c71073dd5b`. Verified independently by the orchestrator: read the full diff before running
anything (containment mirrors Batch 3's pattern exactly: `resolveProjectRoot`/`realpathWithin`/
`readContainedText` from `contained-read.ts`; a null root skips both project commands and
workspace skills with no fallback to the lexical path; `filePath` in results stays lexical; a
linked skill directory is kept only when its `SKILL.md` resolves inside the root). The lane found
and fixed the same pre-existing-mock gap as Batch 3 in two more specs
(`command-discovery-frontmatter.spec.ts`, `command-discovery.service.spec.ts`) using the identical
`realpath`/`open` widening, and reported it. `npm run verify -- --related -p @ptah-extension/workspace-intelligence`
(1 task succeeded) and `-t lint,typecheck -p @ptah-extension/workspace-intelligence,@ptah-extension/rpc-handlers`
(4 tasks succeeded), both exit 0.


- Shape: logic | Projects: `@ptah-extension/workspace-intelligence`
- Write set: MODIFY `W/libs/backend/workspace-intelligence/src/autocomplete/command-discovery.service.ts`;
  CREATE `.../autocomplete/command-discovery-containment.spec.ts`
- Read set: `command-discovery.service.ts:248-270,446-457,480,553-566`; Batch 3 `contained-read.ts`
- Contract excerpts: PLAN:637-662, 681-686; DEC P2-D7, D22
- Depends on: Batch 3 | Phase: A | Parallel-safe: no (same project)
- Executor: CLI lane, capable backend model
- Rules: L1-L6 verbatim
- Verify: as Batch 3
- Acceptance: a null root skips both project commands and workspace skills. A linked skill
  directory is kept only when its `SKILL.md` resolves inside the root. The win32 cases pass.

### Task 8.1: Project and user command split, contained reads, spec — IMPLEMENTED
### Task 8.2: Assumption A6. Grep for symlink and junction reconciliation and record the result in the report — IMPLEMENTED

## Batch 9: Secret vocabulary and redactions (component 5) — COMPLETE

Commit: `ad21b95431`. Verified independently by the orchestrator, with special attention to the
user-mandated acceptance criteria from "Gate 2 closure": read `remote-redactions.ts` and
`remote-redactions.spec.ts` in full, traced each of the 5 required `git:remotes` cases through
`redactGitRemotes`/`projectUrl`/`hasHelperPrefix` by hand (userinfo strip, query-param strip,
remote-helper form, scp shorthand unchanged, clean URL unchanged), and confirmed the spec asserts
`JSON.stringify(result)` excludes the secret fixture value for every secret case and exact-string
equality for the two unchanged cases (`remote-redactions.spec.ts:89-114`). Confirmed the
`chat:queued-list` test drives the real `ChatRpcHandlers` class (not a hand-built fixture) through
`registerMethod`/`invoke` with a stub follow-up queue, and asserts the exact literal response shape
for all four required cases plus a fifth direct-fixture case (`:184-287`), with 8 fail-closed cases
at the end. `npm run verify -- --related -p @ptah-extension/remote-access` (1 task succeeded) and
`-t lint,typecheck -p @ptah-extension/remote-access` (2 tasks succeeded, including the cross-project
import of `ChatRpcHandlers` from `@ptah-extension/rpc-handlers` in the spec, which the boundary
lint allows per P2-D2). No files outside the declared write set were touched.


- Shape: logic | Projects: `@ptah-extension/remote-access`
- Write set: CREATE `W/libs/backend/remote-access/src/lib/policy/secret-shape.ts`, `.../secret-shape.spec.ts`,
  `.../policy/remote-redactions.ts`, `.../remote-redactions.spec.ts`
- Read set: `W/libs/shared/src/lib/types/rpc/rpc-auth.types.ts:287-333,755-790`; `.../rpc/rpc-git.types.ts:911-926`;
  `.../rpc/rpc-chat.types.ts:280-297`; `W/libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.ts:571-588`
  (verify the path); `follow-up-queue.types.ts:28-34`; `chat-follow-up-queue.service.ts:238-245,461-467,585-587`;
  `git-info.service.ts:3598-3641`; Batch 5 dispatch
- Contract excerpts: PLAN:390-533 (Pattern B, git projection steps 1-5, queued-list envelope rebuild,
  vocabulary); DEC P2-D5, D19, D21, D26, D27
- Depends on: Batch 5 | Phase: A | Parallel-safe: no (remote-access chain)
- Executor: CLI lane, capable backend model, high effort
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/remote-access` then `-t lint,typecheck -p @ptah-extension/remote-access`
- Acceptance: every case in PLAN:508-526 and PLAN:474-489 passes, including the remote-helper
  cases in both fields, the white-box lookahead case, IPv6 kept, and the queued-list cases (i)-(iv)
  driven through the real `ChatRpcHandlers` and the Batch 5 dispatch. Every redaction throws on a
  wrong shape. In addition (user-required, recorded in `decisions.md` "Gate 2 closure" — Gate 2
  closed without an independent recheck of this fix, so these exact cases are mandatory, not
  illustrative):
  - `git:remotes` redaction must have one test per case, each asserting the secret substring is
    absent from the full JSON-serialized response (`JSON.stringify(result)`, not just a typed
    field check): `https://user:token@host/x` (userinfo), `https://host/x?access_token=abc`
    (query parameter), `helper::token=short` (remote-helper form), the scp shorthand
    `user@host:path` (must pass through unchanged — assert the exact unchanged string, not just
    "no secret found"), and one clean URL with no credential that must also stay unchanged.
  - `chat:queued-list` redaction must have a test that asserts the exact real response shape — the
    full `ChatQueuedListResult` object (`items`, `receipt`, `receiptErrorCode`,
    `receiptCommitted`) via `toEqual` or `toMatchObject` against the literal expected object, not a
    partial or type-only check — so a future shape regression in the handler fails this test
    instead of passing silently.

### Task 9.1: Re-open `ChatQueuedListResult` (`:289-297`) and the handler's return paths. Check Assumption A2 — IMPLEMENTED
### Task 9.2: Create `secret-shape.ts` and its spec — IMPLEMENTED
### Task 9.3: Create `remote-redactions.ts` and its spec — IMPLEMENTED

## Batch 10: Redacted rows, permission cross-check, barrel exports — COMPLETE

Commit: `b22621356c`. Verified independently by the orchestrator: read the full diff of all 4 files
(the 4 registry rows → `redacted(redactXxx)`; the stale "keeps the existing policies" test replaced
with an `it.each` over the 4 real redactors plus a new cross-check that intersects
`PERMISSION_BEARING_METHODS` with the reachable (`shared`/redacted) methods and asserts it is
exactly `['agent:setConfig', 'config:autopilot-toggle', 'config:model-set']`; the gate spec's
regression test replaced with a real (unmocked) `checkRemoteRpc` assertion per redacted method, and
its catalog-totals test updated `379/157` → `381/155`, which is exactly the 2 auth methods moving
host-only → allowed, since `git:remotes`/`chat:queued-list` were already `shared`/allowed before).
`npm run verify -- --related -p @ptah-extension/remote-access,ptah-electron` (13 tasks succeeded)
and `-t lint,typecheck` on the same 2 projects (4 tasks succeeded), both exit 0. No files outside
the declared write set were touched.

- Shape: contract | Projects: `@ptah-extension/remote-access`
- Write set: MODIFY `.../policy/remote-capability-registry.ts` (four rows → `redacted(...)`),
  `.../remote-capability-registry.spec.ts`, `.../policy/remote-rpc-gate.spec.ts` (redacted
  methods return `redact`), `W/libs/backend/remote-access/src/index.ts`
- Read set: Batch 9 outputs; `W/libs/backend/rpc-handlers/src/lib/remote-access/index.ts` (Batch 2)
- Contract excerpts: PLAN:123-130, 342-347, 529-532
- Depends on: Batches 9 and 2 | Phase: A | Parallel-safe: no. This batch is the sole owner of `index.ts` in Phase A
- Executor: CLI lane, capable backend model
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/remote-access,ptah-electron` then `-t lint,typecheck` on the same projects
- Acceptance: the four deltas are asserted by name. The reachable permission-bearing methods are
  exactly `config:model-set`, `config:autopilot-toggle` and `agent:setConfig`, and the rest are
  host-only. The barrel exports `findSecretShapes`, `REMOTE_METHOD_POLICIES`,
  `RemoteReachableMethod` and `remotePolicyOf`.

### Task 10.1: Change the rows and the registry spec cross-check — IMPLEMENTED
### Task 10.2: Add the gate spec redact case and the barrel exports — IMPLEMENTED

## Batch 11: Secret-leak sweep (component 6) — COMPLETE

Commit: `ca67370424`. Verified independently by the orchestrator. Read the `SweepHarness` class
and the per-family `drive` helpers (`fixtures.ts:1-816`): canary secrets are seeded with a
`CANARY_` marker plus a distinguishing trailing slice so a leak of the raw value or a truncated
copy both fail; `authSecrets.setProviderKey`/`deleteProviderKey` assert-fail on any unexpected
write. Confirmed `REMOTE_LEAK_FIXTURES` (`fixtures.ts:819-` through end) is typed
`Record<RemoteReachableMethod, LeakFixture>` and that the spec's
`'covers exactly the remotely reachable policies'` test (`spec.ts:194-199`) asserts its keys equal
every `shared`/`redacted` method in `REMOTE_METHOD_POLICIES` programmatically, so a future
reachable method with no fixture fails the suite rather than being silently skipped. Spot-checked
the two Gate-2-mandated rows by name: `git:remotes` (`fixtures.ts:876-878`, drives the real
`git` family handler, asserts the clean `fetchUrl`/`pushUrl` shape) and `chat:queued-list`
(`fixtures.ts:879-880`, drives the real queued-list handler, asserts `files`/`images` are
redacted). Confirmed `sweep()` (`spec.ts:87-121`) runs drive, then the branch `expect`, then
`checkLeaks`, in that order, and that both required negative controls are present in that order:
`'detects the saved Gemini hint only at the leak step before 4287b84e28'` (`spec.ts:203-206`,
expects the failure at the leak-check step, not earlier) and
`'rejects an unseeded provider status dependency'` (`spec.ts:208-211`, expects a drive-step
failure). Also confirmed the `tripwire` AST scan over `noHostSecret` producers and its
pass-through guard test (`spec.ts:222-227`), and the storage-error/canary-in-error-message test
(`spec.ts:213-220`). Ran the lane's self-check myself: `npx jest --runTestsByPath
remote-response-secrets.spec.ts` (386/386 passed), `npx tsc --noEmit --project
apps/ptah-electron/tsconfig.spec.json` (exit 0), `npx eslint remote-response-secrets.fixtures.ts
remote-response-secrets.spec.ts` (0 errors, 1 expected `max-lines` warning on the 1206-line
fixture table). Then ran the documented Nx verify: `npm run verify -- --related -p ptah-electron`
(12 tasks succeeded) and `-t lint,typecheck -p ptah-electron` (2 tasks succeeded), both exit 0.

- Shape: test | Projects: `ptah-electron`
- Write set: CREATE `W/apps/ptah-electron/src/remote-access/remote-response-secrets.fixtures.ts`,
  `.../remote-response-secrets.spec.ts`; MODIFY `W/apps/ptah-electron/tsconfig.app.json` only if A5 needs it
- Read set: `effective-route-method.ts:69-80,130-155,227-237` and spec `:90-102`;
  `remote-dispatch.integration.spec.ts:61-105` (harness); `W/libs/backend/rpc-handlers/src/index.ts:28-277`;
  `W/libs/backend/platform-core/src/di/tokens.ts`; `mask-key-hint.ts`; `session-stream-pump.service.ts:620-626`;
  the handler classes of the driven families
- Contract excerpts: PLAN:534-609; DEC P2-D6, D20
- Depends on: Batches 10 and 6 | Phase: A | Parallel-safe: yes against Batches 12-16 (different files and
  project). Batch 13 also writes to `ptah-electron`, so do not run them at the same time
- Executor: CLI lane, capable model, max effort (R6). senior-tester subagent as fallback
- Rules: L1-L6 verbatim. No network and no real CLI.
- Verify: `npm run verify -- --related -p ptah-electron` then `-t lint,typecheck -p ptah-electron`
- Acceptance: the table is typed `Record<RemoteReachableMethod, LeakFixture>`. Each `drive` row
  asserts success, then `expect`, then the leak checks. Tripwires apply to the `noHostSecret`
  producers, including the pass-through rule. The pre-`4287b84e28` negative control fails only
  at step 3. The unseeded-dependency control reports "driven call did not succeed".

### Task 11.1: Check A4 and A5. Build the harness and the canary seeding — IMPLEMENTED
### Task 11.2: Create the fixture table (drive families PLAN:585-588, noHostSecret rows with producers) — IMPLEMENTED
### Task 11.3: Create the sweep spec and both negative controls — IMPLEMENTED

## Phase A code-logic review and fix round — COMPLETE

Two independent code-logic reviews of Batches 1-11 (a cross-family codex lane, then an in-process
subagent scoped to 6 security-critical areas) found B3 (non-atomic autopilot write), S1 (TOCTOU in
`contained-read.ts`), S3 (census misses `write`/`writeGlobal` sinks), S2 (two secret-shape detector
blind spots), A3-1 (`maskedKeyDisplay` not scrubbed), and M2 (an imprecise test assertion); confirmed
B1/B2 (unredacted file content, git remote names, chat text) as deliberately-scoped residual risk
under already-closed decisions (not re-litigated); and recorded M1 (a cosmetic URL port-normalization
quirk) and S4 (a weak census proof, confirmed inert today) as deferred, not fixed. All six real,
in-scope gaps were fixed and independently verified (tests, lint, typecheck green across every
touched project). A first codex recheck of just those fixes (`phase-a-fix-recheck.md`) returned
`VERDICT: REVISE (3 defects)`: S3 and M2 passed unchanged, but B3's rollback path, S1's residual
race window, and S2/A3-1's URL-userinfo boundary each had a real gap beyond the first round. All
three were fixed (`decisions.md` P2-D42/D43/D44) and independently verified the same way. A second
recheck scoped to just those three fixes (`phase-a-fix-recheck-round2.md`) returned
`VERDICT: REVISE (1 defect)`: B3 and S1 passed; S2/A3-1's fix regressed on a comma-joined
multi-URL string the first recheck round never tried. Fixed (`decisions.md` P2-D45) and
independently verified the same way; this round's recheck is clean. Full narrative: `decisions.md`
P2-D33 through P2-D45.

**PR A opened**: https://github.com/Hive-Academy/PtahCode/pull/1810 (branch
`feat/remote-access-p2-phase-a`, base `feat/remote-browser-access`), carrying Batches 1-11
(excluding Batch 4) plus every fix-round commit.

**First CI push**: 3 gates failed (`checks`' home-paths privacy guard, `test (shard 2/4)`'s
`contract.guard.spec.ts` literal-allowlist check, and the downstream `main` gate), and the
automated `PtahCode Review` returned 1 Major + 5 Minor (2 duplicate reports of one root cause).
All 9 items fixed and independently verified (`decisions.md` P2-D46 through P2-D51); one more
item (credential-bearing custom-provider `baseUrl` exposed unredacted) was found by direct code
reading while fixing the Major finding and fixed alongside it (P2-D48). The parent coordinator
also reviewed the same CI failures directly and rejected the task-specs fix's allowlist
approach, requiring the fixture to reference the real doc-file constant instead (P2-D46
revised). Cherry-picked onto `feat/remote-access-p2-phase-a`; re-pushed.

**Second CI push**: the `checks` job's `degradation-audit` ratchet step ran for the first time
(blocked on the first push by the then-failing home-paths check in the same job) and found 5
pre-existing false positives; fixed and independently verified (`decisions.md` P2-D52). All
jobs green, including `checks` and the downstream `main` gate.

**PR A merged** into `feat/remote-browser-access` at `d192eacbae`. A late `PtahCode Review` run
posted 6 more comments after the push; triaged and confirmed stale reposts of already-fixed
content, no new defect, no follow-up needed (`decisions.md` P2-D53).

**Phase B branch** `feat/remote-access-p2-phase-b` created from the updated
`feat/remote-browser-access`; Batch 4's commit (already complete, held back from PR A)
cherry-picked onto it and re-verified (`decisions.md` P2-D54). Continuing with Batches 12-16.
## Batch 12: Capability snapshot on `auth:ok` (component 9, backend) — COMPLETE

- Shape: contract | Projects: `@ptah-extension/shared`, `@ptah-extension/remote-access`
- Write set: MODIFY `W/libs/shared/src/lib/types/rpc/rpc-remote-access.types.ts`; CREATE
  `W/libs/backend/remote-access/src/lib/policy/remote-capability-snapshot.ts`, `.spec.ts`; MODIFY
  `.../ws/frames.ts`, `.../ws/ws-host.ts`, `.../ws/ws-host.spec.ts`
- Read set: `frames.ts:29-35`; `ws-host.ts:101-140`; the Batch 10 registry
- Contract excerpts: PLAN:740-768, 776-781; DEC P2-D10
- Depends on: Batch 10 | Phase: B | Parallel-safe: no (remote-access chain)
- Executor: CLI lane, capable backend model
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/remote-access` then `-t lint,typecheck` on the same projects
- Acceptance: each non-reachable method appears once with the right reason. The snapshot is
  frozen and built once per process. `auth:ok` carries `capabilities`, and frame `v` stays 1.

### Task 12.1: Add the shared type and the snapshot builder with its spec — IMPLEMENTED
### Task 12.2: Add the frame field and the ws-host change with its spec — IMPLEMENTED

Implemented on a codex lane (agent `2a8d0bb0`), commit `3d76fb4621` on
`feat/remote-access-p2-phase-b`. `remote-capability-snapshot.ts` builds the frozen snapshot
once at module load from `REMOTE_METHOD_POLICIES`, reusing `REMOTE_PERMISSION_CEILING` rather
than a duplicated literal; `host-only`/`desktop-admin` map to their own reason, `remote-fallback`
with `via: 'browser'` maps to `browser-fallback` + `fallback`, `shared` and `via: 'redacted'` are
excluded. `AuthOkFrame.capabilities` carries it; `ws-host.ts` sets it in the `auth:ok` object
without touching the frame's own `v: 1`. Independently re-verified by this session (not just the
lane's self-report): read the full diff and both new files, confirmed against all 6 acceptance
criteria, then re-ran `npx jest --runTestsByPath remote-capability-snapshot.spec.ts
ws-host.spec.ts` (17/17 passing) and `npm run verify -- --related -p
@ptah-extension/shared,@ptah-extension/remote-access` then `-t lint,typecheck` on the same
projects — both exit 0.

## Batch 13: Bridge snapshot validation — COMPLETE

- Shape: logic | Projects: `ptah-electron`
- Write set: MODIFY `W/apps/ptah-electron/src/assets/remote-access/bridge.js`, `W/apps/ptah-electron/src/remote-access/browser/bridge.spec.ts`
- Read set: `bridge.js:416,432-467`; the Batch 12 type
- Contract excerpts: PLAN:760-766
- Depends on: Batch 12 | Phase: B | Parallel-safe: yes against Batch 14 (different project)
- Executor: CLI lane, capable model
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p ptah-electron` then `-t lint,typecheck -p ptah-electron`
- Acceptance: a valid snapshot is copied to `window.ptahConfig.remoteCapabilities`. A missing or
  invalid snapshot produces `{ incomplete: true, permissionCeiling: 'auto-edit', alwaysAllow: false }`.

### Task 13.1: Add bridge validation and spec cases (valid, invalid, missing) — IMPLEMENTED

Implemented on a codex lane, commit `b42917c381` on `feat/remote-access-p2-phase-b`.
`validateCapabilities()` in `bridge.js` checks object shape, `v===1`, `permissionCeiling`,
`alwaysAllow===false`, and that every `unavailable` entry has a string `method`; any failure
(including a missing field) falls back to `{ incomplete: true, permissionCeiling: 'auto-edit',
alwaysAllow: false }`, never an empty `unavailable` list. `buildConfig` gained a second
`capabilities` parameter; `onAuthOk` passes `frame.capabilities` through. Independently
re-verified: read the full diff (both files), confirmed all 5 acceptance criteria against 14 new
test cases (1 valid round-trip, 1 minimal-shape-only-needs-`method`, 12 fallback cases covering
every rejection reason), then re-ran `npx jest --runTestsByPath bridge.spec.ts` (56/56) and
`npm run verify -- --related -p ptah-electron` then `-t lint,typecheck -p ptah-electron` — both
exit 0.

## Batch 14: Renderer capability service and folder fallback — COMPLETE

- Shape: contract | Projects: `@ptah-extension/core`
- Write set: MODIFY `W/libs/frontend/core/src/lib/services/vscode.service.ts` (+ spec),
  `W/libs/frontend/core/src/lib/services/electron-layout.service.ts` (+ spec)
- Read set: `vscode.service.ts:37,199-200`; `electron-layout.service.ts:330-350`
- Contract excerpts: PLAN:767-768, 806-807 (with `incomplete`, `isAvailableRemotely` is false for
  the five browser-fallback methods)
- Depends on: Batch 12 | Phase: B | Parallel-safe: yes against Batch 13
- Executor: CLI lane, capable frontend model
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/core` then `-t lint,typecheck -p @ptah-extension/core`
- Acceptance: on desktop, `isAvailableRemotely` is always true. On remote, the add-folder path
  uses `workspace:listRecent` and `workspace:switch` and never calls `workspace:addFolder`.

### Task 14.1: `remoteCapabilities` and `isAvailableRemotely` with spec — IMPLEMENTED
### Task 14.2: Known-workspaces fallback in electron-layout with spec — IMPLEMENTED

Implemented on a codex lane, commit `b0c182cb11` on `feat/remote-access-p2-phase-b`, per a
design this session decided (not left to the lane): `isAvailableRemotely(method)` is always
`true` on desktop; on remote with a valid snapshot, `false` iff `method` is in `unavailable`
(any reason); on remote with a missing/`incomplete` snapshot, `false` only for the 5 literal
browser-fallback method names (`file:save-dialog`, `workspace:addFolder`, `file:pick`,
`file:pick-images`, `artifacts:openLink`). `addFolder()` checks this before ever calling
`workspace:addFolder`; when unavailable, `addFolderFromRecent()` calls `workspace:listRecent`,
picks the first recent entry not already open, pushes it and calls the existing
`switchWorkspace(index)` (which already triggers `workspace:switch` internally) — desktop
behavior is untouched. Independently re-verified: read the full diff (both service files),
confirmed against all 6 acceptance criteria, then re-ran `npx jest --runTestsByPath
vscode.service.spec.ts electron-layout.service.spec.ts` (182/182) and `npm run verify --
--related -p @ptah-extension/core` then `-t lint,typecheck -p @ptah-extension/core` — both
exit 0.

## Batch 15: chat-ui consumers (yolo row, Always allow) — COMPLETE

- Shape: logic | Projects: `@ptah-extension/chat-ui`
- Write set: MODIFY `W/libs/frontend/chat-ui/src/lib/molecules/chat-input/autopilot-popover.component.ts`,
  `.../molecules/permissions/permission-request-card.component.ts`,
  `.../molecules/compact-session/compact-session-callout.component.ts`, and the spec of each
- Read set: `autopilot-popover.component.ts:36,90,201,269`; `permission-request-card.component.ts:146,430`;
  `compact-session-callout.component.ts:150`
- Contract excerpts: PLAN:769-775; DEC P2-D4
- Depends on: Batches 14 and 4 (sequential chat-ui writes) | Phase: B | Parallel-safe: yes against Batch 16
- Executor: CLI lane, capable frontend model. The coordinator runs the Electron visual check of the picker in both themes
- Rules: L1-L6 verbatim
- Verify: `--related` and `lint,typecheck` with `-p @ptah-extension/chat-ui`, then `typecheck-templates -p ptah-extension-webview`
- Acceptance: on remote, the yolo row is disabled with "Not available from a remote browser" and
  "Always allow" is hidden. Desktop behavior is unchanged (spec cases cover both).

### Task 15.1: Popover — IMPLEMENTED
### Task 15.2: Permission card and compact callout — IMPLEMENTED

Implemented on a codex lane, commit `20db84397d` on `feat/remote-access-p2-phase-b`, per a
design this session decided: `autopilot-popover.component.ts` disables the `yolo` row with
`[disabled]="level.id === 'yolo' && isRemoteClient()"` and renders "Not available from a remote
browser" right after the level list (unconditional on `selectedLevel`, since the row is always
disabled when remote). `permission-request-card.component.ts` gates the Always-allow button on a
new `alwaysAllowAvailable` computed (`!vscode.isRemoteClient`); `compact-session-callout.component.ts`
adds the same condition directly to its `actions` array builder. Independently re-verified: read
the full diff (all 3 components), confirmed against all 3 acceptance criteria, then re-ran `npx
jest --runTestsByPath` on all 3 specs (24/24) and `npm run verify -- --related -p
@ptah-extension/chat-ui` then `-t lint,typecheck -p @ptah-extension/chat-ui` — both exit 0.
`typecheck-templates -p ptah-extension-webview` and the Electron visual check of the popover
(both themes) are coordinator steps, run once after Batch 16 also lands (same renderer surface).

## Batch 16: chat and command-center consumers — COMPLETE

- Shape: logic | Projects: `@ptah-extension/chat`, `@ptah-extension/command-center`
- Write set: MODIFY `W/libs/frontend/chat/src/lib/services/chat-attention-source.service.ts`,
  `W/libs/frontend/chat/src/lib/components/templates/display-window/display-window.component.ts`,
  `W/libs/frontend/command-center/src/lib/components/command-rail-display.component.ts`, and the spec of each
- Read set: `chat-attention-source.service.ts:201`; `display-window.component.ts:215`; `command-rail-display.component.ts:508`
- Contract excerpts: PLAN:797-812
- Depends on: Batch 14 | Phase: B | Parallel-safe: yes against Batch 15
- Executor: CLI lane, capable frontend model
- Rules: L1-L6 verbatim
- Verify: `--related` and `lint,typecheck` with `-p @ptah-extension/chat,@ptah-extension/command-center`, then `typecheck-templates -p ptah-extension-webview`
- Acceptance: "Always allow" is omitted for remote. Remote links open with
  `window.open(url,'_blank','noopener,noreferrer')`. The report lists the A7 and A8 results.

### Task 16.1: Assumptions A7 (`file:save-dialog` callers) and A8 (voice recorder). Report the results only — DONE

- **A7**: no `file:save-dialog` caller exists in `libs/frontend` yet (`grep -rn "'file:save-dialog'"
  libs/frontend` finds only the `BROWSER_FALLBACK_METHODS` literal in `vscode.service.ts` and its
  own spec, neither a real caller) — the browser-download save/export fallback has no current
  call site to change; nothing to do in this batch.
- **A8**: voice recording already uses the browser's own `getUserMedia` directly in the renderer
  (`command-voice-loop.ts`, `pcm-capture.ts`, `voice-input.service.ts`, plus their specs), not a
  host capture RPC — no change needed for remote voice capture.

### Task 16.2: Attention source, display window, command rail, with specs — IMPLEMENTED

Implemented on a codex lane, commit `bb0aa122e3` on `feat/remote-access-p2-phase-b`.
`chat-attention-source.service.ts` adds `&& !this.vscode.isRemoteClient` to the existing
always-allow condition (reusing its already-injected `VSCodeService`). `display-window.component.ts`
and `command-rail-display.component.ts`'s `openExternal` each call `window.open(url, '_blank',
'noopener,noreferrer')` instead of the `artifacts:openLink` RPC when
`isRemoteClient && !isAvailableRemotely('artifacts:openLink')`, otherwise unchanged; the command
rail reused its existing `VSCodeService` injection rather than adding a second one. Independently
re-verified: read the full diff (all 3 files), confirmed against both acceptance criteria, then
re-ran `npx jest --runTestsByPath` across all 3 specs (70/70: 51 in `@ptah-extension/chat`, 19 in
`@ptah-extension/command-center`) and `npm run verify -- --related -p
@ptah-extension/chat,@ptah-extension/command-center` then `-t lint,typecheck` on the same
projects — both exit 0.

## Phase B review round (visual, code-logic, code-style) — COMPLETE

Phase B (Batch 4 + Batches 12-16) is now fully implemented on this branch. Three independent
reviews ran against the combined diff before PR B assembly:

- **Visual check** (Electron, desktop): APPROVED, 9/10, 0 defects. Screenshotted the Batch 4
  badge glyph and the Batch 15/16 autopilot popover in both themes; explicitly could not
  simulate a remote client (no e2e flag exists to fake `isRemoteClient`), so the 3 new
  remote-only branches (disabled yolo, hidden Always allow, `window.open` fallback) are verified
  by their existing rendered-DOM component tests instead of a screenshot — disclosed, not
  skipped. Full report: `phase-b-visual-review.md`.
- **Code-logic review**: REVISE (2 serious, 1 moderate, 3 failure modes) — `phase-b-code-logic-review.md`.
- **Code-style review**: REVISE (3 serious, 2 minor) — `phase-b-code-style-review.md`.

Both REVISE reviews converged on the same root defect from different angles: the 5-method
browser-fallback list (`file:save-dialog`, `workspace:addFolder`, `file:pick`,
`file:pick-images`, `artifacts:openLink`) was hand-duplicated across the backend registry, the
frontend fallback set, and 2 test files, with nothing to catch drift — the style review called
this a maintainability smell, the logic review called it a fail-open risk if a 6th method is
added without updating every copy. Fixed in one round (see `decisions.md` P2-D55 through D58,
no new `codex` lane spawned — done directly, since every defect already had exact file/line
evidence from the reviews):

- **P2-D55**: `BROWSER_FALLBACK_METHOD_NAMES` now lives once in `@ptah-extension/shared`
  (`rpc-remote-access.types.ts`); `vscode.service.ts` and its spec import it instead of
  re-listing it, and `remote-capability-registry.spec.ts`'s existing test now also asserts the
  registry's actual `browser()` entries equal the shared constant. Did NOT narrow
  `isAvailableRemotely`'s parameter type (the logic review's other suggested fix): its own
  valid-snapshot tests legitimately call it with host-only/desktop-admin method names, so that
  would have broken real behavior.
- **P2-D56**: added `VSCodeService.openExternalLinkFallback(url)` (checks availability, applies
  an `http(s)` allowlist as a local backstop, performs the `window.open` call, returns whether it
  handled the open); `display-window.component.ts` and `command-rail-display.component.ts` both
  call it instead of repeating the guard-and-fallback block.
- **P2-D57**: `compact-session-callout.component.ts` and `chat-attention-source.service.ts` now
  expose a named `alwaysAllowAvailable` computed/getter instead of an inline
  `!this.vscode.isRemoteClient`, matching `permission-request-card.component.ts`'s existing
  pattern. `autopilot-popover.component.ts`'s `isRemoteClient` computed was left as-is: it gates a
  different rule (disabling the "yolo" level), not "Always allow" visibility.
- **P2-D58**: `bridge.js`'s `validateCapabilities` now deep-freezes the `unavailable` array and
  its entries (and the returned object), matching the backend's own deep-frozen snapshot, closing
  the "a later in-page script could mutate `unavailable` to unblock a method" gap.

Re-verified after all four fixes: `npm run verify -- --related -p
@ptah-extension/shared,@ptah-extension/remote-access,@ptah-extension/core,@ptah-extension/chat,@ptah-extension/command-center,@ptah-extension/chat-ui,ptah-electron`
(18 tasks succeeded), `-t lint,typecheck` on the same 7 projects (14 tasks succeeded),
`degradation-audit` (0 unsuppressed sites), `check-home-paths.mjs --all` (0 hits).

**Parent-directed strengthening** (see `decisions.md` P2-D59 through P2-D62): the parent
reviewed P2-D55/D57 and asked for 2 of the 4 fixes to go further. `REMOTE_METHOD_POLICIES`'s
browser-fallback rows are now compiler-derived from a `Record<BrowserFallbackMethodName,
RemoteMethodPolicy>` keyed by the shared type (P2-D59), `isAvailableRemotely` fails closed for
every method (not just the curated five) when the snapshot is degraded (P2-D60), the http(s)
URL check is a named, reused `isSafeExternalUrl` helper in `@ptah-extension/shared` that the
host's own `ArtifactOpenLinkMessageSchema` now also uses (P2-D61), and `VSCodeService.alwaysAllowAvailable`
is the single definition of the "Always allow" rule, consumed by all 3 of its call sites
(P2-D62). Fixing P2-D60 surfaced 2 frontend spec mocks missing the new getter; both updated.
Re-verified again: `--related` on the same 7 projects (18 tasks succeeded), `-t lint,typecheck`
on the same 7 (14 tasks succeeded), `degradation-audit` (0 unsuppressed sites, after adding one
`optional-capability` suppression comment to the new helper's fail-closed catch),
`check-home-paths.mjs --all` (0 hits).

## Batch 17: Upload store, quota, claim and retention state machine (component 11) — PENDING

- Shape: logic | Projects: `@ptah-extension/remote-access`
- Write set: CREATE `W/libs/backend/remote-access/src/lib/store/remote-upload-store.ts`, `.../store/remote-upload-store.spec.ts`
- Read set: `W/libs/shared/src/lib/utils/image-media-type.ts:26`; `stream-background.ts:283-350`;
  `follow-up-queue.types.ts:13-26`; `rpc-chat.types.ts:247-268`
- Contract excerpts: PLAN:833-847, 868-979, 983-1007; DEC P2-D15, D23, D28. The file name must match
  the Batch 9 projection: `uploads/<deviceRef>/<uuid>[.<ext>]`.
- Depends on: Batch 12 (remote-access chain) | Phase: C | Parallel-safe: no
- Executor: CLI lane, capable backend model, max effort
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/remote-access` then `-t lint,typecheck -p @ptah-extension/remote-access`
- Acceptance: the cases in PLAN:986-1007 pass, (1)-(11) included, each releasing exactly once. The
  quota is reserved before the first byte. The revoke generation blocks publish. The claim is
  atomic. The 1-hour backstop only acts under the stated conditions.

### Task 17.1: Reservation, publish, revoke generation, atomic `claimMessage` — PENDING
### Task 17.2: Message-bound release T1-T6, phase bookkeeping, backstop, startup wipe — PENDING

## Batch 18: RT-06 route and upload endpoint — PENDING

- Shape: logic | Projects: `@ptah-extension/remote-access`
- Write set: MODIFY `W/libs/backend/remote-access/src/lib/http/route-table.ts`, `.../http/route-table.spec.ts`,
  `.../http/http-host.ts`; CREATE `.../http/upload-endpoint.ts`, `.../http/upload-endpoint.spec.ts`
- Read set: `route-table.ts:4-44,70-136`; `session-endpoint.ts:1-40`; `http-host.ts` (the api dispatch)
- Contract excerpts: PLAN:826-848, 980-986
- Depends on: Batch 17 | Phase: C | Parallel-safe: no
- Executor: CLI lane, capable backend model, high effort
- Rules: L1-L6 verbatim. Bind 127.0.0.1 only.
- Verify: as Batch 17
- Acceptance: auth returns 401 before reading the body. The exact-Origin check applies. Limits
  return 413 and 429 with the reservation before the first byte. A sniff mismatch returns 415. Two
  concurrent uploads over quota produce one 429. Partial files are cleaned up. A revoke during
  streaming means the file is never published. RT-04 refuses `Origin: null` (R8).

### Task 18.1: Assumption A13 (api routing, device-token check) — PENDING
### Task 18.2: RT-06 row, `Origin: null` case, endpoint, http-host dispatch, specs — PENDING

## Batch 19: Service store lifecycle and exports — PENDING

- Shape: contract | Projects: `@ptah-extension/remote-access`
- Write set: MODIFY `W/libs/backend/remote-access/src/lib/service/remote-access.service.ts`,
  `.../service/remote-access.service.spec.ts`, `W/libs/backend/remote-access/src/index.ts`
- Contract excerpts: PLAN:976-979 (startup wipe, revoke-all deletes the device directory after the generation bump, sweep cleared on stop)
- Depends on: Batch 18 | Phase: C | Parallel-safe: no
- Executor: CLI lane, capable backend model
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/remote-access,ptah-electron` then `-t lint,typecheck` on the same projects
- Acceptance: the lifecycle cases pass, and the store and ref types are reachable by `ptah-electron` (R7).

### Task 19.1: Store lifecycle in the service with its spec — PENDING
### Task 19.2: Barrel exports for the gateway — PENDING

## Batch 20: Broadcaster `onTurnState` listener — PENDING

- Shape: logic | Projects: `@ptah-extension/rpc-handlers`
- Write set: MODIFY `W/libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts` (+ spec)
- Read set: `chat-stream-broadcaster.service.ts:100-110,237-253,287,349`; `chat-stream-delivery-coordinator.service.ts:177-197`
- Contract excerpts: PLAN:903-914; DEC P2-D28
- Depends on: Batch 7 (rpc-handlers chain) | Phase: C | Parallel-safe: yes against Batches 17-19
- Executor: CLI lane, capable backend model
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p @ptah-extension/rpc-handlers` then `-t lint,typecheck -p @ptah-extension/rpc-handlers`
- Acceptance: the listener sees terminal and `retirementOnly` events of hidden tabs. A throwing
  listener is caught and logged. The disposer removes the listener.

### Task 20.1: Re-open the `publish` closure and check A10 — PENDING
### Task 20.2: Listener set and spec — PENDING

## Batch 21: Attachment ref rewrite in the gateway — PENDING

- Shape: logic | Projects: `ptah-electron`
- Write set: CREATE `W/apps/ptah-electron/src/remote-access/remote-attachment-refs.ts` (+ spec); MODIFY
  `.../electron-remote-gateway.ts` (+ spec)
- Read set: `electron-remote-gateway.ts:28-67`; `rpc-chat.types.ts:109-115,180-203`; `chat-rpc.schema.ts:68-81,110-142`;
  `agent-message-rpc.handlers.ts:44-65,122-123`; `lane-delivery.controller.ts:126-134`; `ws-host.ts:101-108`
- Contract excerpts: PLAN:849-877, 926-932; DEC P2-D21, D23
- Depends on: Batch 19 | Phase: C | Parallel-safe: no (ptah-electron chain)
- Executor: CLI lane, capable backend model, high effort
- Rules: L1-L6 verbatim
- Verify: `npm run verify -- --related -p ptah-electron` then `-t lint,typecheck -p ptah-electron`
- Acceptance: the real wire frames for all three methods pass. A wrong location, a raw path, inline
  `data`, a wrong kind, a duplicate, or `chat:continue` without `clientMessageId` are each refused
  before dispatch with nothing claimed. Desktop frames are untouched.

### Task 21.1: Assumption A9 — PENDING
### Task 21.2: `rewriteRemoteAttachments` plus gateway wiring, with specs — PENDING

## Batch 22: Retention wiring — PENDING

- Shape: logic | Projects: `ptah-electron`
- Write set: CREATE `W/apps/ptah-electron/src/remote-access/remote-upload-retention.ts` (+ spec); MODIFY `.../register-remote-access.ts`
- Read set: `session-lifecycle-notifier.ts:53-70,143-159`; `follow-up-queue.types.ts:53-57`; `chat-follow-up-queue.service.ts:408-417`
- Contract excerpts: PLAN:915-925, 960-962
- Depends on: Batches 20 and 21 | Phase: C | Parallel-safe: no
- Executor: CLI lane, capable backend model
- Rules: L1-L6 verbatim
- Verify: as Batch 21
- Acceptance: each of the three sources forwards to the store. An adapter without
  `onQueuedFollowUpState` is tolerated. Dispose detaches all three subscriptions.

### Task 22.1: Assumptions A11 and A12 — PENDING
### Task 22.2: Retention wiring and registration, with spec — PENDING

## Batch 23: Bridge upload helper — PENDING

- Shape: logic | Projects: `ptah-electron`
- Write set: MODIFY `W/apps/ptah-electron/src/assets/remote-access/bridge.js`, `.../browser/bridge.spec.ts`
- Contract excerpts: PLAN:1034-1035 (`upload(file, kind)`; the bearer token never leaves the bridge), PLAN:826-848
- Depends on: Batches 13 and 18, after Batch 22 (ptah-electron chain) | Phase: C | Parallel-safe: no
- Executor: CLI lane, capable model
- Rules: L1-L6 verbatim
- Verify: as Batch 21
- Acceptance: the helper sends the kind and extension headers and returns
  `{ uploadId, kind, size, mediaType? }`. The token is not exposed on `window`.

### Task 23.1: Upload helper with spec — PENDING

## Batch 24: Renderer attachment fallback and queued chip — PENDING

- Shape: logic | Projects: `@ptah-extension/chat`
- Write set: MODIFY `W/libs/frontend/chat/src/lib/services/composer-attachments.service.ts` (+ spec),
  `W/libs/frontend/chat/src/lib/components/molecules/lane-composer/lane-delivery.controller.ts` (+ spec), the queued chip (+ spec)
- Read set: `composer-attachments.service.ts:85-118,146,180`; `lane-delivery.controller.ts:126-134`
- Contract excerpts: PLAN:817-820, 473, 1030-1033
- Depends on: Batches 23, 16 and 14 | Phase: C | Parallel-safe: no
- Executor: CLI lane, capable frontend model. The coordinator runs the Electron visual check of the attach flow in both themes
- Rules: L1-L6 verbatim
- Verify: `--related` and `lint,typecheck` with `-p @ptah-extension/chat`, then `typecheck-templates -p ptah-extension-webview`
- Acceptance: a remote client uses a hidden file input and drag-and-drop with uploads, and never
  reads `File.path`. Lane turns send `turn.images` as refs. The chip shows a placeholder for
  empty `data`. Desktop behavior is unchanged.

### Task 24.1: Composer — PENDING
### Task 24.2: Lane delivery — PENDING
### Task 24.3: Assumption A3, then the chip placeholder — PENDING

## Batch 25: Phone-width fixes (component 12, conditional) — PENDING

- Runs only if the coordinator's 390 px Electron check (both themes) after Batches 15 and 24 finds
  overflow on the composer, message list, permission card or question card. The write set is
  limited to the flagged components. Verify as Batch 15 or 16 for the touched projects. If no
  defect is found, record "not needed" with the screenshots and mark the batch COMPLETE without a commit.
