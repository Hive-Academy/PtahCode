# Code Style Review — `TASK_2026_2398_52a5`

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 8/10 |
| Assessment | APPROVED |
| Blocking issues | 0 |
| Serious issues | 0 |
| Minor issues | 0 |
| Files reviewed | 12 source units and matching tests across the scoped re-reviews |

This is a scoped re-review of the four findings in the prior style review, the Ptah home resolver fix, and the final Codex skill-catalog and canonical projection changes. The previously inspected integration paths retain that review's boundary assessment; this pass checked their changed seams and nearby conventions. It sits in the sound 7–8 band because the concrete maintenance defects are fixed, while the opt-in live probe and large existing host and view units still make the scope narrower than an exemplary full reread.

## Five style questions

### 1. What breaks in six months?

The opt-in live test now reads its fixture from `PTAH_E2E_PARITY_FIXTURE` and verifies an absolute root with both marker files before launch (`apps/ptah-electron-e2e/src/specs/chat/provider-parity-live.spec.ts:20-47`). It can move to another worktree without a source edit. Its evidence remains under the checkout-local `.ptah/tmp` path at line 23.

### 2. What would a new team member misread?

The permission service now describes the verified target map as feeding active-tab and per-pane fallback projections (`libs/frontend/chat-streaming/src/lib/permission-handler.service.ts:47-60`). The separate pane selector reads the target map and that pane's tool tree (`:341-364`), matching the ChatView call site (`libs/frontend/chat/src/lib/components/templates/chat-view.component.ts:1479-1484`).

### 3. What does this cost to maintain?

The Codex host port now imports the exported observer key and evidence types through the library alias (`libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts:23,62-70`; `libs/backend/vscode-lm-tools/src/index.ts:17-21`). The consumer checks the typed `catalogServedAt` field (`codex-chat-host-ports.ts:529-546`), so a future observer contract change reaches the caller at compile time. This matches the existing typed CLI attachment probe (`libs/backend/cli-agent-runtime/src/lib/cli-agents/mcp-attachment-probe.port.ts:22-39`).

The optional Codex skill resolver now carries typed `forceReload` and `timeoutMs` options through `CodexContext`, `RuntimeContext`, and the owned CLI wrapper (`libs/backend/codex-runtime/src/lib/codex-runtime.types.ts:445-449`; `codex-context.ts:1001-1035`; `owned-codex-context.ts:13-15`). The wrapper's earlier omission was found in this review and fixed with a forwarding regression (`owned-codex-context.spec.ts:32-43`).

### 4. Where is this inconsistent with the rest of the repository?

No new inconsistency remains in the four reviewed seams. The type-only import uses an existing `rpc-handlers` dependency on `vscode-lm-tools` (`libs/backend/rpc-handlers/package.json:23`), and Electron binds the concrete observer at its composition root (`apps/ptah-electron/src/di/codex-runtime-composition.ts:855-860`). The test's explicit fixture input serves a different use than the sibling live test's checkout-relative output (`apps/ptah-electron-e2e/src/specs/chat/live-follow-up-queue.spec.ts:11-14`).

The Codex `skills/list` parameter schema follows the checked-in protocol's optional `forceReload` field (`libs/backend/codex-runtime/src/lib/codex-protocol-methods.ts:240-255`; `protocol/codex-app-server-protocol.schema.json:20935-20948`). The UI authoring check calls the exported harness transformer with the same manifest options as the copy engine (`libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:417-429`; `libs/backend/harness-sync/src/lib/targets/copy-engine.ts:163-170`).

### 5. What would you have done differently?

No additional structural change is justified by these findings. The Grok guidance reader now narrows an unknown error before reading `code`, continues only for `ENOENT`, and warns for other failures (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts:113-123`). A separate error abstraction would add a layer without another consumer.

The authoring writer now uses `resolvePtahHomeDir()` (`libs/backend/rpc-handlers/src/lib/harness/io/harness-fs.service.ts:96-102`), which matches the existing `ContentDownloadService` plugin root (`libs/backend/platform-core/src/content-download.service.ts:97-102`) handed to `PluginLoaderService.initialize()` (`libs/backend/agent-sdk/src/lib/helpers/plugin-loader.service.ts:600-613`). No new home-path abstraction is needed.

## Blocking issues

None found in the re-reviewed seams.

## Serious issues

None found in the re-reviewed seams. The prior hardcoded fixture and untyped catalog-result findings are resolved at the cited lines above.

## Minor issues

None found in the re-reviewed seams. The prior stale permission comment and unchecked caught-error cast are resolved at the cited lines above.

## File-by-file

### `provider-parity-live.spec.ts`

Score 8/10 — 0 blocking, 0 serious, 0 minor. The paid probe is opt-in and validates its external fixture input before use (`:20-47`); it isolates the Electron profile and retains only boolean startup flags (`:139-193`). The test remains a long scenario file, but the four provider cases and shared launch helpers are colocated for this narrow live matrix.

### `codex-chat-host-ports.ts` and `vscode-lm-tools/src/index.ts`

Score 8/10 — 0 blocking, 0 serious, 0 minor. The exported key and evidence types cross the established library alias as type-only imports (`codex-chat-host-ports.ts:23,62-70`; `index.ts:17-21`). The host waits for the authenticated session catalog and reads its typed readiness field (`codex-chat-host-ports.ts:529-546`).

### `permission-handler.service.ts` and `chat-view.component.ts`

Score 8/10 — 0 blocking, 0 serious, 0 minor. The map comment now states its routing role (`permission-handler.service.ts:47-60`); per-pane lookup uses verified targets and pane-owned tool IDs (`:341-364`), which the view consumes directly (`chat-view.component.ts:1479-1484`).

### `provider-session-lane-handle.ts`

Score 8/10 — 0 blocking, 0 serious, 0 minor. The Grok-only guidance reader stays in the provider-session lane adapter and bounds its first-turn text (`:100-127`); its caught-error code check is narrowed (`:113-123`).

### `harness-fs.service.ts` and `harness-fs.service.spec.ts`

Score 8/10 — 0 blocking, 0 serious, 0 minor. The writer uses the platform-core Ptah home resolver at its existing filesystem boundary (`harness-fs.service.ts:28-37,96-102`), matching ContentDownloadService and PluginLoader's discovery source cited above. Tests cover both the normal and isolated Dev roots (`harness-fs.service.spec.ts:93-132`); the header and mirror comment now describe the active home rather than claiming extraction-only behavior (`harness-fs.service.ts:4-22,55-64`).

### Codex skill protocol, context, and lane adapter

Score 8/10 — 0 blocking, 0 serious, 0 minor. The Zod protocol boundary accepts the documented forced reload parameter (`codex-protocol-methods.ts:240-255`); `RuntimeContext` resolves a native skill through that request (`codex-context.ts:1001-1035`). The lane adapter retries a missing first-turn skill for a bounded interval and sends only a resolved native input (`codex-app-server-lane.adapter.ts:1104-1147,1175-1185`); its unit tests cover refusal, retry, and success (`codex-app-server-lane.adapter.spec.ts:378-452`).

### `owned-codex-context.ts` and its spec

Score 8/10 — 0 blocking, 0 serious, 0 minor. The CLI scope wrapper forwards both new resolver options to the underlying context (`owned-codex-context.ts:13-15`), matching the typed optional contract (`codex-runtime.types.ts:445-449`). The regression checks the exact arguments (`owned-codex-context.spec.ts:32-43`); this closes the temporary option-drop found during the review.

### UI canonical skill projection comparison

Score 8/10 — 0 blocking, 0 serious, 0 minor. The UI authoring assertion uses `transformSkillMarkdown` from `harness-sync` rather than reproducing its rewrite logic (`harness-rpc.handlers.ts:417-429`; `copy-engine.ts:163-170`). Tests accept the canonical Codex name and reject stale body or wrong name (`harness-rpc.handlers.spec.ts:733-791`); the opt-in UI probe stays in the existing live parity spec (`provider-parity-live.spec.ts:688-727`).

## Pattern compliance

| Repository rule or nearby convention | Status | Evidence |
| --- | --- | --- |
| Host binds concrete service; feature lib receives typed port | PASS | `codex-runtime-composition.ts:855-860`; `codex-chat-host-ports.ts:62-70` |
| Library imports use aliases and respect existing dependency direction | PASS | `codex-chat-host-ports.ts:23`; `rpc-handlers/package.json:23` |
| Renderer state and pane projection use signals | PASS | `permission-handler.service.ts:312-364`; `chat-view.component.ts:1479-1484` |
| Live external input is explicit and validated | PASS | `provider-parity-live.spec.ts:20-47` |
| Caught unknown errors are narrowed before property access | PASS | `provider-session-lane-handle.ts:113-123` |
| Authored plugin writer and discovery use the same Ptah home root | PASS | `harness-fs.service.ts:96-102`; `content-download.service.ts:97-102`; `plugin-loader.service.ts:600-613` |
| Codex protocol input is validated and options cross the CLI wrapper | PASS | `codex-protocol-methods.ts:240-255`; `owned-codex-context.ts:13-15`; `owned-codex-context.spec.ts:32-43` |
| Rival skill projection comparison uses the canonical copier transform | PASS | `harness-rpc.handlers.ts:417-429`; `copy-engine.ts:163-170` |
| New project tags required | NOT_APPLICABLE | No new project in this re-review |

`ptah_get_diagnostics` for the initial scoped files, the resolver files, and four final Codex/UI files returned unavailable after their 45-second windows; those files were not counted as passes or failures. The coordinator reported 3/3 focused wrapper tests and 4/4 scoped `codex-runtime`/`cli-engine` lint and typecheck tasks passing. Separate final scoped checks remain the verification gate.

## Maintenance debt

- Introduced: A typed session-evidence dependency through an existing backend library relationship (`codex-chat-host-ports.ts:23,62-70`).
- Retired: The machine-specific live fixture path, untyped readiness result, misleading permission comment, and unchecked error-code cast (`provider-parity-live.spec.ts:20-47`; `codex-chat-host-ports.ts:62-70`; `permission-handler.service.ts:47-60`; `provider-session-lane-handle.ts:113-123`).
- Aligned: The authored plugin writer now shares the resolved Ptah home with its discovery source, including Dev isolation (`harness-fs.service.ts:96-102`; `content-download.service.ts:97-102`).
- Aligned: Forced Codex skill catalog options now pass through the CLI scope wrapper, and the UI compares against the copy engine's canonical output (`owned-codex-context.ts:13-15`; `harness-rpc.handlers.ts:417-429`).
- Net: The changed seams are easier to relocate and type-check without adding a new runtime boundary.

## Verdict

- Recommendation: APPROVE
- Confidence: MEDIUM — this is a targeted re-review of the prior findings, resolver fix, and final skill seams, not a full reread of the large pre-existing host and view files.
- Key concern: None remaining in the reviewed structural seams; the live Grok result and final scoped checks remain empirical gates outside this style verdict.
- What a 10/10 version would do differently: No further abstraction is warranted here. A wider review of every large integration file and completed final verification would raise confidence.
