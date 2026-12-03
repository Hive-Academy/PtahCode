# Code logic review — TASK_2026_2354_c0a1, batches A, B and D

## Summary

| Metric | Result |
| --- | --- |
| Score | 4/10 |
| Assessment | NEEDS_REVISION |
| Blockers | 1 |
| Major | 4 |
| Minor | 1 |

The ACP transport, host admission, native chat usage sink and basic lane usage path are in place. The score reflects a false signed-in state on a normal setup path, production gaps in both limit-reporting paths, and a permission race. The transport and existing persistence paths give the implementation a sound foundation for targeted fixes.

## Findings

### Blocker — An installed, signed-out Copilot looks signed in

- **Evidence** `apps/ptah-electron/src/di/provider-session-composition.ts:293` returns `true` for every detected Copilot binary. `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-auth-status.ts:54` publishes that result as authenticated. `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts:278` turns it into “Sign-in detected”. The Electron spec at `apps/ptah-electron/src/di/provider-session-composition.spec.ts:152` enshrines this result using a mock rather than exercising an ACP authentication failure.
- **Impact** A user can install Copilot, skip terminal login, and get a successful setup check and the signed-in drawer state. The first catalog or chat operation can then fail with an auth error. An installed build without usable ACP can also look ready.
- **Fix** Drive readiness from a bounded, zero-model-turn ACP check that can distinguish installation, protocol readiness, and authentication. If the available handshake cannot establish auth, represent it as unverified and update readiness from typed ACP open outcomes. Render installation and terminal login guidance from the corresponding status. Test an installed, signed-out binary through the Electron status and renderer Check again path. Assert zero prompt calls.

### Major — Main-chat structured 429 and quota evidence stops at the ACP runtime boundary

- **Evidence** `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1002` delivers the structured error through an optional observer. `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts:162` omits the observer. `apps/ptah-electron/src/di/provider-session-composition.ts:324` has no limit evidence route for the runtime. The existing token sink is separately configured at `libs/backend/agent-sdk/src/lib/di/register.ts:1269`.
- **Impact** Sending a Copilot main-chat prompt that returns a structured 429 with a reset can surface an error while losing its structured classification and reset before plan-limit accounting.
- **Fix** Carry a typed, bounded and turn-scoped failure through the provider-session bridge. Reuse the lane classifier from a shared host-neutral boundary. At the Electron host, record attributed quota evidence or transient cooldowns when supported. Preserve unattributed errors as session-local evidence. Add an Electron composition test that goes from a synthetic prompt error to the accounting boundary and distinguishes auth, cancellation and ordinary output.

### Major — Real lanes cannot reach the Copilot ledger write exercised by the tests

- **Evidence** `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts:57` always supplies an unknown owner. `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4554` re-resolves through the same provider, then exits at `:4573`. `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts:4466` and `:4496` inject an account identity the production resolver cannot supply.
- **Impact** Production lanes get a stop reason and possibly a reset on their run status. The reactive ledger write never happens on the ordinary Copilot lane path, including when the error supplies a reset.
- **Fix** Persist transfer-safe evidence against the actual run/turn when there is no verified owner. Keep unknown evidence out of account-wide blocks and only promote it on verified attribution. If the supported CLI supplies a credential-store identity without reading credentials, feed that same scope to the lane and owner discovery. Exercise the real unknown-owner resolver in a regression and assert both the session-scoped evidence and absence of a shared cooldown.

### Major — Late standard usage updates lose context and optional metadata

- **Evidence** `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1780` snapshots standard usage before checking whether to drain. At `:1785`, the presence of standard counters alone skips the drain. At `:695`, only metadata-bearing updates resolve a pending drain. At `:1806`, standard counters win wholesale over update metadata. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts:172` always delivers the context notification before the response.
- **Impact** If a response with counters arrives before a plain ACP context update, the accounting record can omit used/size and the subsequent notification has no active turn to enrich. Optional update fields can also be discarded when standard usage is present.
- **Fix** Make the bounded drain cover missing context for Copilot even when standard counters exist. Wake it for relevant plain updates, then merge validated fields with explicit precedence before one terminal accounting event. Keep missing counters absent, and ensure an update observed during teardown cannot be attached to a follow-up turn. Test response-before-update, missing update, and two consecutive turns.

### Major — Headless ACP permissions can still be granted after cancellation begins

- **Evidence** `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:800` sends cancel and allows a bounded grace period. `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:710` checks generation and session identity but still dispatches same-session requests. The headless branch at `:579` applies policy before any abort or retired-state check. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.ts:166` makes this capable of approving any offered one-off permission under explicit yolo, including during that grace period.
- **Impact** An agent can receive a fresh tool approval after the user stops a running lane. There is no dependency on an interactive approval UI in the headless branch, so a normal refusal itself settles promptly.
- **Fix** Return the cancelled response at the common permission boundary when the lifetime is aborted, the generation is retired or closed, or the active turn has been cancelled. Exercise a same-session request arriving after cancel and before process exit, for scoped edit and yolo.

### Minor — Reset parsing accepts expired or unit-mismatched numeric timestamps

- **Evidence** `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.ts:47` accepts every positive finite number as epoch milliseconds and `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4299` uses it as the stop reset. The cooldown write at `:4581` rejects values earlier than observation, while the displayed reset and quota-evidence branch can still retain them.
- **Impact** An expired absolute date can be displayed as a reset. If a real envelope uses epoch seconds, the current parser would treat it as a date near 1970 and skip the cooldown. The actual Copilot wire unit is unverified.
- **Fix** Define the accepted reset format against redacted captures, normalize at the error boundary, and use one validated reset for presentation and ledger writes. Cover past timestamps, supported numeric units and malformed strings. Leave unknown formats absent.

## Five logic questions

1. **How does it fail silently?** Install without signing in. The backend publishes authenticated and Check again confirms it. See `apps/ptah-electron/src/di/provider-session-composition.ts:293` and `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts:278`.
2. **What user action produces unexpected behavior?** Stop a running headless Copilot lane with a tool request in flight. A request dispatched during cancel grace can still be approved. See `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:579` and `:800`.
3. **What input produces a wrong answer?** A valid standard response followed by a context update leaves a partial total. A positive numeric reset can report an expired time. See `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1780` and `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.ts:47`.
4. **What happens when a dependency fails or times out?** ACP cancellation has a write timeout and process-kill backstop at `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:881`. Prompt errors are observed on lanes, but the main-chat bridge drops the structured path and real lanes cannot attribute an account ledger write. See `libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts:162` and `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4573`.
5. **What requirement was implicit?** Readiness needs an unverified state if a model-free check cannot establish login. Likewise, recording a real quota failure without an owner requires a run- or session-scoped record so it cannot block another account. See `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-auth-status.ts:57` and `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts:57`.

## Data flow and requirements

| Path | Result |
| --- | --- |
| Electron provider selection to native ACP | Profile is admitted at `apps/ptah-electron/src/di/provider-session-composition.ts:81` and launches `--acp` at `libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.ts:9`. The setup readiness result is misleading. |
| CLI model discovery | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.ts:131` starts ACP, reads advertised controls and aborts the discovery process without sending a model prompt. The plan omits a pre-session quota query. |
| Prompt usage to persistence | ACP totals reach the registered native chat sink and lane completion sink at `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4704`. Late updates are covered in the findings. |
| Structured errors to persistence | Lanes classify structured failures, with production attribution missing. The main-chat wrapper lacks the observer. |
| Renderer migration | The notice at `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts:362` uses the retained effective driver ID. The resolver preserves that ID even when the registry row is absent at `libs/backend/auth-providers/src/lib/auth/effective-route.ts:122` and `:138`. The migration test at `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts:1260` covers display. |
| Lane permissions | Plan and auto-edit grant one-off permissions by reported read/edit kind. Unsupported ask fails before launch. Synthetic tests at `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-cli.adapter.spec.ts:134` exercise edit acceptance and execute refusal. Post-cancellation requests remain uncovered. |

## Batch C integration checklist

Batch C is pending and excluded from the finding count.

- Guard the inherited and explicit same-as-active retired selection before the early returns at `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts:169` and `:172`. Test both with stale credentials seeded, assert the typed migration error and zero key, proxy and fallback calls, and preserve the separate native-runtime refusal for `copilot-cli`. Preserve the retired driver ID in effective-route status until reselection so the renderer notice stays reachable.
- Remove the CLI engine credential-file consumer at `libs/backend/cli-engine/src/lib/platform/cli-platform-auth.ts:27` and `:48`, its benchmark-facing composition at `libs/backend/cli-engine/src/lib/container.ts:945`, and matching exports and fixtures. Audit all call sites of `getGitHubUsername` and the Copilot file auth helpers. Preserve independent GitHub connector auth and the editor-local LM contract.
- Remove stale HostWiring field consumers such as `libs/backend/cli-engine/src/lib/rpc/cli-host-profile.ts:43` and old exported settings/defaults at `libs/backend/agent-sdk/src/lib/types/settings-export.types.ts:85` and `libs/backend/platform-core/src/file-settings-keys.ts:118` and `:376`. Fold in the remaining removed-export/RPC consumers listed in `batch-a-report.md:66` and `:70`. Check that upgraded settings containing the retired toggle still load and preserve other settings.

## Decisions

| Decision | Options and evidence | Reversible |
| --- | --- | --- |
| Judge readiness using the configured/authenticated contract | Binary availability is useful for install guidance, but the current renderer gives an explicit signed-in result from that row. | Yes |
| Keep unknown quota evidence local to a run or session | Dropping evidence fails the reactive record requirement. Filing it as shared evidence creates blocks against unverified owners. | Yes |
| Treat exact Copilot envelopes as unverified | The supplied ACP fixture and classifier tests are synthetic. The current tests demonstrate field handling only for the shapes they emit. | Yes |

## Verification and verdict

Reviewed the task context, implementation plan, A/B/D reports, root repository guidance, working-tree diff and new ACP files. Traced the relevant runtime, host, lane ledger and renderer call paths and inspected the cited specs. `git diff --check` reported line-ending warnings and no whitespace errors. Used native Git for diff inspection and native text reads where Ptah file search missed the task folder or could not access the full role file outside the worktree. Host skill discovery/loading was unavailable. No fresh compiler, Jest, Electron visual or live Copilot check was run. Batch reports supply scoped synthetic evidence, with combined Electron/renderer verification and live wire captures still outstanding.

**Recommendation: REVISE.** High confidence in the authentication, wiring and ownership findings. Moderate confidence about the production frequency of the usage and cancellation races because the local review did not run a live Copilot process.

