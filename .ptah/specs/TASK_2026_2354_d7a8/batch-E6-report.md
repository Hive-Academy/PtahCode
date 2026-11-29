# Batch E6 routing-status badge

## Changes

The view parser accepts legacy responses and validates the kind, target and remaining backoff of enriched responses. The host-routing component exposes `routingBadge` and `routingBadgeLabel` as computed signals and emits `routingBadgeChange` after a status read or a setting write’s read-back. A selected model on an older host still enables the switch.

## Badge states

| State | Label | When |
| --- | --- | --- |
| off | Off | Routing is disabled or the selection is confirmed unset. |
| loaded | Loaded | The host reports the Ollama model is resident. |
| cold | Cold — not loaded | A local or remote Ollama daemon reports a cold model. |
| cannot-load | Cannot load | The host reports the model cannot be loaded. |
| reachable | Reachable | The cloud or non-Ollama endpoint responds. |
| unreachable | Unreachable | The host reports the target is unreachable. |
| configured | Configured | A structured or Jev provider is ready. |
| unavailable | Unavailable | A structured or Jev provider is unavailable. |
| unknown | Unknown | Status is unknown, absent for a selected model, malformed or unreadable. |

## Tests

Parameterized cases cover every backend kind and its label, missing status, invalid fields, invalid backoff and an inconsistent non-Ollama cold status. Component tests exercise the computed label and emitted state across retry and a switch write.

## Verification

All four requested checks exited 0.

**Jest tail**

```text
Test Suites: 2 passed, 2 total
Tests:       89 passed, 89 total
Snapshots:   0 total
Time:        30.03 s
Ran all test suites within paths "libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.spec.ts", "libs/frontend/chat/src/lib/settings/ptah-ai/host-routing-setting.component.spec.ts".
```

**TypeScript** completed without output for `libs/frontend/chat/tsconfig.lib.json`.

**ESLint** completed without output for the four implementation and spec files.

**Encoding** output below is as captured. The replacement character in the terminal output corresponds to the intentional non-ASCII em dash in the cold label and its expectations.

```text
libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.ts head non-ascii lines 4 missing now 0 new non-ascii lines 1
  NEW: cold: 'Cold � not loaded',
libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.spec.ts head non-ascii lines 9 missing now 0 new non-ascii lines 1
  NEW: ['cold', 'ollama-daemon', 'Cold � not loaded'],
libs/frontend/chat/src/lib/settings/ptah-ai/host-routing-setting.component.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
libs/frontend/chat/src/lib/settings/ptah-ai/host-routing-setting.component.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 1
  NEW: expect(fixture.componentInstance.routingBadgeLabel()).toBe('Cold � not loaded');
```

## Decisions

- Retained the model configuration check separately from the routing badge. The existing switch needs to distinguish an unset model from a configured model with missing probe data. This is a reversible renderer decision.
- A cold result requires the Ollama daemon target, including for remote custom endpoints. An inconsistent non-Ollama cold response follows the malformed-status path per R28.
- Ptah tools and host skill discovery were unavailable. Used native file discovery and read the repository’s `angular-frontend-patterns` skill directly.

## Not done

E6b owns the decision-matrix output binding and rendered badge. E6 changed no templates and performed no rendered review.

## Fix round

Restored `modelConfiguredChange = output<boolean | null>()` for the decision-matrix binding `(modelConfiguredChange)="routingModelConfigured.set($event)"`. It emits once per reload immediately after the component stores the model read, including on a failed read. Toggle and undo still update only the routing badge output.

Kept `modelConfigured` computed. Its initial value is null. A selected model yields true, a confirmed unset selection yields false, and an unreadable model row or an unset selection with unreachable state yields null. The stored routing flag does not affect those values. The component can recover the original row fields when only routing diagnostics are malformed. The regression cases exercise all three output values and verify that toggling does not emit another configuration event.

**Jest tail**

```text
Test Suites: 3 passed, 3 total
Tests:       98 passed, 98 total
Snapshots:   0 total
Time:        9.833 s
Ran all test suites within paths "libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.spec.ts", "libs/frontend/chat/src/lib/settings/ptah-ai/host-routing-setting.component.spec.ts", "libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts".
```

**TypeScript and ESLint** each exited 0 with no output. The coordinator owns Angular template compilation.

**Encoding** checks exited 0 for all four E6 files. The cold label uses an intentional em dash. Terminal output follows as captured.

```text
libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.ts head non-ascii lines 4 missing now 0 new non-ascii lines 1
  NEW: cold: 'Cold � not loaded',
libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.spec.ts head non-ascii lines 9 missing now 0 new non-ascii lines 1
  NEW: ['cold', 'ollama-daemon', 'Cold � not loaded'],
libs/frontend/chat/src/lib/settings/ptah-ai/host-routing-setting.component.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
libs/frontend/chat/src/lib/settings/ptah-ai/host-routing-setting.component.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 1
  NEW: expect(fixture.componentInstance.routingBadgeLabel()).toBe('Cold � not loaded');
```
