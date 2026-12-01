# Batch 2 logic re-review

## Defects

None.

## Fixes verified

1. Saved excluded options, including synthesized pinned options, are disabled at `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts:560`. The native spec verifies that the disabled saved option remains the selected value. The rich select resolves its display label by value regardless of disability at `libs/frontend/ui/src/lib/form-controls/rich-select/rich-select.component.ts:161`.
2. The native handler restores the selection after rejecting an excluded ID at `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts:817`. The synthetic-change spec confirms that the picker emits nothing and restores the previous value. The guard explicitly allows clearing to the empty sentinel. The input effect still writes pinned selections independently at line 787.
3. The retired-ID check precedes provider status at `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts:494`. A saved `kimi-code` produces blocking readiness and names Kimi Code with the current role in the explanation. A null setup target suppresses the setup action.

Both focused Jest suites passed (94 tests). Native selected-value behavior was exercised in Jest. Rich selected-value behavior was verified by source inspection.

## Verdict

**APPROVED**
