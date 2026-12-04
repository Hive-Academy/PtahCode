## Unguarded caller search

Searched all of `libs/backend/lane-routing/src` for `SystemOneClient`, `/v1/systemone`, and `decide(`. The classifier was the only independent production model caller. Its failure state does not satisfy either routing state schema in `system-one.schema.ts`, so it now admits and settles its own transport through the container guard.

`decision-caller.ts` constructs the production `SystemOneClient` inside its guarded send callbacks. Both `pipeline/model-call.ts` and `route-decide.service.ts` invoke those callbacks. The config/prober capability check sends an empty JSON object to the endpoint and a control path. It names no model. The remaining production references describe URLs, diagnostics, types, schemas or client options. Specs exercise routing services, client transports, fixtures and the unrelated ranking helper. The opt-in live spec was excluded from execution.

All matching lines below are relative to `libs/backend/lane-routing/src`.

- `lib/decision-model/decision-caller.spec.ts` (17, 29, 84, 165, 216, 228, 230, 238, 299, 347, 367, 397, 431, 452, 465, 483, 515, 529, 530, 559)
- `lib/decision-model/decision-caller.ts` (25, 28, 39, 142, 143, 204, 232)
- `lib/decision-model/decision-endpoint.url.spec.ts` (190, 191, 194, 195, 199, 200, 213, 214)
- `lib/decision-model/decision-endpoint.url.ts` (8)
- `lib/decision-model/decision-guard.spec.ts` (147)
- `lib/decision-model/decision-guard.ts` (5)
- `lib/decision-model/decision-model.config.endpoint.spec.ts` (412)
- `lib/decision-model/decision-model.config.spec.ts` (226, 283, 563, 1037)
- `lib/decision-model/decision-model.config.ts` (119, 661)
- `lib/decision-model/decision-model.probe.ts` (141)
- `lib/decision-model/decision-model.prober.spec.ts` (52, 121, 188)
- `lib/decision-model/decision-model.prober.ts` (6, 131)
- `lib/decision-model/decision-model.types.spec.ts` (180, 222)
- `lib/decision-model/decision-model.types.ts` (26, 184, 192)
- `lib/decision-model/decision-payload.spec.ts` (7, 138)
- `lib/decision-model/system-one.client.spec.ts` (8, 120, 122, 129, 134, 141, 161, 166, 175, 180, 182, 187, 192, 194, 199, 208, 211, 221, 226, 240, 245, 271, 276, 286, 290, 295, 296, 305, 309, 314, 315, 330, 335, 346, 351, 363, 368, 380, 385, 393, 398, 408, 413, 421, 438, 448, 453, 477, 486, 505, 513, 530, 535, 555, 567, 577, 588, 609, 620, 633, 644, 652, 663)
- `lib/decision-model/system-one.client.ts` (18, 93, 123, 141, 147, 153, 154, 167)
- `lib/decision-model/system-one.live.spec.ts` (26, 80, 81, 127, 205, 261, 270, 281)
- `lib/decision-model/system-one.residency.ts` (2)
- `lib/decision-model/system-one.schema.ts` (4, 88, 113)
- `lib/failure-class/decision-model-failure-classifier.ts` (112)
- `lib/pipeline/model-call.spec.ts` (14, 17, 320, 397, 398, 615)
- `lib/pipeline/model-call.ts` (207)
- `lib/pipeline/model-refine.spec.ts` (10, 519, 547)
- `lib/pipeline/model-refine.ts` (38, 59, 142, 160)
- `lib/pipeline/route-off-golden.spec.ts` (545)
- `lib/ranking/spread.spec.ts` (49, 86, 95, 104, 114, 123, 129, 140, 159, 174, 191, 192, 228, 229, 230, 231, 233, 241, 243, 250, 263, 274, 291, 303, 314, 325, 337, 343, 353, 362, 370, 385, 401, 413, 421, 431, 435, 439, 445, 447, 454, 465, 484, 487, 553, 579, 602, 610)
- `lib/route-decide.gate.spec.ts` (33, 234, 317, 320, 331, 345, 372, 378, 384, 401, 415, 429, 444, 469, 493, 513, 535, 557, 579, 593, 600, 616, 661, 696, 718, 734, 756, 786, 806, 813, 821, 829, 837, 847, 858, 871, 879, 880, 886, 893, 902, 912, 919, 936, 957, 960, 977, 993, 1006, 1032, 1073, 1085, 1100, 1114, 1133, 1152, 1153, 1154, 1155, 1178, 1188, 1209, 1227, 1248, 1270, 1288, 1303, 1314, 1337, 1354, 1368, 1402, 1424, 1438, 1453, 1469, 1516, 1538, 1557, 1579, 1605, 1624, 1632, 1655, 1732, 1769, 1798, 1822, 1841, 1859, 2036, 2085, 2130, 2170, 2263, 2269)
- `lib/route-decide.preflight.spec.ts` (29, 87, 157, 167, 179, 192, 204, 217, 255, 271, 284, 317, 359, 372, 390, 408, 440, 465, 489)
- `lib/route-decide.service.ts` (33, 114, 166, 594)
- `lib/scope/scope-check.service.spec.ts` (14, 67)
- `lib/scoring/lane-routing.metrics.spec.ts` (11, 121, 130, 136)
- `lib/task-kind/decision-model-task-kind-classifier.spec.ts` (13, 50)

## Changes

- Injected the required shared guard into the classifier. A skip returns null. Each send uses the admitted budget and settles its ticket in a finally block after response validation or transport failure.
- Both gate and spawn calibration now read recorded task-type and depth proposal confidences. They select the minimum available confidence or null for an empty set.

## Tests

- Cold local and remote Ollama fixtures use a short saved timeout and assert zero classification POSTs. A resident model receives one POST. Success, exception and abort cases check settlement.
- Registration checks guard identity across the classifier and each decision caller.
- Session pre-flight cases cover both orders of two confidences, each single proposal, and no proposal.

## Verification

- Jest passed all 125 tests in the three changed specs (run in band, coverage disabled).
- TypeScript exited 0 for both lane-routing projects (lib and spec, no emit).
- ESLint exited 0 on all six changed TypeScript files. It reported one max-lines warning for route-decide.service.ts (745 counted lines, limit 700).
- Encoding checker output follows.

```text
libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/di/register.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/di/register.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/route-decide.service.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
.ptah/specs/TASK_2026_2354_d7a8/fix-G1-report.md head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Not done

Other lanes own reminder calibration and session-key translation. No builds, live endpoint checks, or full test suites were run. Ptah tools and skill discovery were unavailable. Used native file search and patching.
