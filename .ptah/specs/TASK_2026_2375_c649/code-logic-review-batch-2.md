# Code logic review for batch 2

Scope covers the requested uncommitted changes for #1586 and #1587. Source and Git state were left untouched.

## Defects

1. **Moderate — A saved unsupported provider is exposed as enabled.** `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts:566`. Open the Setup or Memory curator editor with a saved `kimi-cli` assignment. The picker gives the selected option the unsupported suffix but explicitly clears its disabled flag. The rich select then exposes it as enabled and allows it into keyboard navigation and type-ahead. Its selected-label computation already resolves disabled options by value, so the saved provider can remain visible while disabled. Mark unsupported options disabled independently of selection, including the synthesized saved option when applicable. Replace the enabled expectation at `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.spec.ts:872` with coverage for a selected, disabled option.
2. **Moderate — A programmatic native change can emit a disabled provider.** `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts:814`. Assign an excluded option's ID to the native select's `value` and dispatch `change`. The event reaches `selectProvider`, which updates the provider, clears the model, and emits the pair. The native disabled attribute blocks browser navigation, while the handler accepts the synthetic change. The current role editor uses the rich path and has additional save validation, so this demonstrates a picker contract failure rather than a persisted invalid assignment. Guard the shared handler against excluded IDs, restore the native value after rejection, and cover the event in the picker spec. Keep the input path available for displaying pre-existing assignments.
3. **Moderate — The retired-ID explanation is confined to Setup.** `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts:500`. With `memory.curatorProvider = 'kimi-code'` and no matching route entry, the curator editor falls through to “Set up kimi-code when you are ready,” with `kimi-code` as its setup target. Enhancement can take the same readiness path. The retirement message currently runs only for Setup's `provider-unknown` state at line 434 and in the two onboarding pages. Resolve the retired ID in role readiness, identify Kimi Code as its replacement, explain the current role's restriction, and avoid offering setup for the retired ID.

## No defect

- Nonselected excluded options receive the reason as part of their visible and accessible name. The native option uses the disabled attribute at `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts:234`. The rich option exposes `aria-disabled` and its movement, type-ahead, hover and selection handlers skip disabled entries. The assignments component is the only production caller passing `excludedProviders` (`libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts:279`). Other picker callers keep enabled choices.
- The display lookup at `libs/shared/src/lib/providers/retired-provider-ids.ts:15` matches the canonical case-sensitive ID. Empty, null, undefined, unknown, live and prototype names return null, and Setup keeps the generic “no longer offered” wording for other unknown IDs. The backend resolver still checks provider-session refusal and known IDs before its early returns at `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts:156`. The helper has only frontend display callers.
- The provider-session predicate matches the reserved registered IDs for Kimi Code, GitHub Copilot and Antigravity. Claude CLI keeps its existing wording. Supported custom endpoints use the custom drawer branch and retain tier mapping. The wizard's name interpolation is reached only when the same computed entry has a provider session (`libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts:1204`, `:1630`). A missing entry cannot render an undefined name in that branch.
- Kimi's model mapping stays off in the drawer and wizard. Both still gate mapping on CLI auth (`libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.ts:25`, `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts:1787`). Kimi's profile lacks model session configuration at `libs/backend/acp-runtime/src/lib/profiles/kimi-acp-profile.ts:17`.
- Frontend imports go through the `@ptah-extension/shared` public entry. The focused specs exercise the shared lookup, Setup copy, role naming, native option properties, rich option input, and the rendered Kimi drawer and tier note. They do not exercise the synthetic change or the Kimi wizard note. Seven focused Jest suites passed, 242 tests total. No Nx commands or Electron runtime checks were run.

## Five logic questions

1. **Silent failure.** The native handler emits an excluded provider as an ordinary selection and silently clears its model.
2. **Unexpected user action.** Opening a saved unsupported choice exposes it as enabled to keyboard and assistive technology users.
3. **Input that gives the wrong answer.** A saved `kimi-code` assignment in curator or Enhancement readiness produces a setup prompt for a retired ID.
4. **Dependency failure.** The display lookup and CLI labels perform synchronous registry reads. A missing wizard entry bypasses the provider-session note, and a missing connections payload supplies an empty option list. The backend auth guard still rejects the retired ID.
5. **Missing coverage.** The picker specs need an assertion at the selection boundary, and the wizard has no rendered Kimi-note assertion.

## Decisions

- Treat “stays shown as the saved value” as a display requirement and “unsupported options are disabled” as an activation requirement. Keeping the saved option enabled was the implementer's alternative. The rich select's selected-label lookup supports a disabled value, so the disabled state is a reversible UI change.
- Apply the retired-ID requirement to the named background roles. Limiting it to Setup would leave the curator's stored ID unexplained. The change can stay in display readiness and is reversible.

## Verdict

**REVISE**
