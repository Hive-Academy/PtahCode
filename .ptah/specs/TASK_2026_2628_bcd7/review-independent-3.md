# Independent review of 57241d3645

**Changes requested.** The picker blocks full access, but the requested reduction-only behavior is incomplete. A real refresh failure can also lose its warning. I found no successful remote transition to full access.

Line numbers refer to the committed snapshot. Frontend files are under `libs/frontend/chat/src/lib/settings`, `libs/frontend/core/src/lib/services` and `libs/frontend/ui/src/lib/native`. Backend references are under `libs/backend/rpc-handlers/src/lib` and `libs/backend/remote-access/src/lib/policy`.

## Findings

### High — The newly reachable Codex picker permits increases below full access

`providers/connection-detail-drawer.component.ts:303-305` correctly mounts the picker for `openai-codex`. In `advanced/codex-sandbox-setting.component.ts:60-74,200-206,388-402,434-440,452-460`, only full access is blocked remotely. From read-only, a user can select workspace write with network. From workspace write without network, they can enable network. Undo can also restore a higher non-full mode. The host checks for newly introduced yolo permissions at `remote-access/permission-transition-guard.ts:89-92` and `remote-access/permission-fields.ts:48-54,151-164`. These lower-mode increases do not cross that boundary.

**Fix** — For reduction-only behavior, compare the requested permissions with the effective mode for remote selections and Undo. Disable increases and enforce the same rule at the host against current state. Keep desktop confirmation unchanged. Extend `connection-detail-drawer.component.spec.ts:317-378` with read-only and network-disabled starting states and Undo after a reduction. The current mounted test proves the full-access boundary only.

### Medium — A failed refresh of loaded model tiers can still report success

`providers-settings-state.service.ts:415,1255-1271,1414-1434` refreshes tiers when a request exists but never checks their status. Opening Models and tiers sets that request at `providers/connection-drawer/models-tiers-tab.component.ts:146-155`. Let the write and its verification succeed, then fail the separate tier read during the page refresh. With all other remote sections ready, `providers-commit.service.ts:616-647` publishes `refreshFailed: false` and no warning despite the tier error. The omission predates this change, but the four unloaded sections previously forced a warning remotely.

**Fix** — Include tiers in remote readiness when the refresh actually requested them. Extend `providers-settings-state.service.spec.ts:346-379` to load tiers first, succeed on verification and fail only the subsequent refresh. Assert that the write stays saved and the warning appears. Retain the no-request success case.

### Low — Stale Reset or Undo can still send a full-access request that the host refuses

`providers-lane-default-operations.ts:58-84` compares only the resolved lane permission. Consider a previously explicit yolo row replaced before dispatch by a Codex row containing only `network: 'allow'`. With the manifest in `providers-lane-default-operations.spec.ts:20-50`, the resolver prefers yolo for both that row and an empty default (`cli-lane-defaults.types.ts:45-63`). The guard therefore permits Reset or explicit yolo Undo. The host separately maps the network-only row to workspace write and treats an absent explicit row permission as auto-edit. Reset clears the legacy setting, restoring its full-access default, and explicit yolo Undo sets it directly (`handlers/agent-config/cli-lane-defaults-config.ts:49-58,198-206`, `remote-access/permission-fields.ts:136-164`). The host refuses the transition. The consequence is an avoidable failed save.

**Fix** — Check the fresh Codex sandbox and explicit row permission alongside the resolved lane permission before dispatch. Add network-only cases to `providers-lane-default-operations.spec.ts:52-77` and assert zero writes. The existing tests meaningfully cover explicit lowering to plan, including the scope refresh race in `providers-settings-state.service.spec.ts:2412-2467`. Desktop bypasses the guard and retains its merge, write and read-back behavior.

## Other checks

- **Used by passes.** `providers/providers-settings.component.ts:1359-1392,1508-1523` and `providers/connection-usage.ts:155-158,196-214` omit unavailable Enhancement remotely without inventing a consumer. Desktop still requires it. Cards and Overview label partial counts and empty results at `provider-connection-card.component.ts:288-293,741-745` and `overview-tab.component.ts:434-448,493-500,631-634`. The component spec at lines 4563-4608 exercises both surfaces.
- **Readiness otherwise matches the skipped reads.** The four remote returns at `providers-settings-state.service.ts:1049,1072,1078,1123` match the exclusions. Route, setup and the other previously checked live sections still require ready status.
- **Dropdown desktop behavior passes by inspection.** `dropdown/native-dropdown.component.ts:173-177,377-400` retains trigger left and bottom at every width of 1024 px or more. The spec at lines 530-632 exercises ordinary fallback and both compact failure paths with mocked geometry. An explicit 1024 × 390 edge case would protect the breakpoint.
- **RPC surface passes.** No new host-only call or refused preference key appeared. `remote-capability-registry.ts:318,339-342,628-631` and `remote-param-rules.ts:44-45,87-96` permit the config methods and fields involved and restrict preference reads to `canvas.maxRunningSessions`. The remote preference test at `providers-settings-state.service.spec.ts:303-325` checks the calls.

Reviewed the commit diff, pinned source and specs with Git. No Jest run or rendered UI check was performed. The coordinator's exclusions in `fix-report-2.md:40-47` remain outside this review.
