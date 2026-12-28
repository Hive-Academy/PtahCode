# Desktop control review 3

**REVISE**

Reviewed only `e1161f5b2a..ae69f0f35c` for decision 18. Reviewed-Run `7bffdbca-bc3b-4db0-8ff6-478e0149036a`.

| Round 2 finding | Status | Regression check |
|---|---|---|
| Last-pixel rejection | Fixed | At scale 1.25 and origin (−1536, −864), reverting the end comparisons rejects both independent final-pixel captures. The tests also reject two-pixel spans from the last pixel and starts at the right and bottom edges. Both start checks remain strict. |
| Missing unsupported reason | Fixed | Reverting service preflight loses the exact Electron and prerequisite reasons. Reverting MCP normalization loses the dispatcher reason. MCP regenerates text from closed categories and platforms or an exact host-message match. The rogue-port sentinel test catches raw text forwarding. Both captures retain the delivery reason. |
| Wrong operation in errors | Fixed | Reverting the catch or discovery mapping makes the rejecting click or invalid capabilities request report `listMonitors`. The ten tool mappings, fallback envelopes and dispatch branches agree. The dispatcher checks all nine operation names and the handler checks `getCapabilities`. |
| Dropped logger promise | Fixed | Returning the warning lets the service consume its rejection. Reverting leaves an unhandled rejection during the test’s `setImmediate` wait. The test also requires one warning and a successful retry. |
| Indistinguishable input calls | Fixed | Both suites compare a single recorded call per input with its method, bound session, parameters and applicable monitors. Routing scroll to click or adding a second input call fails. MCP captures still require zero capture calls. |

## New finding

**Minor — A full physical pixel can fit inside the logical tolerance.** `libs/backend/desktop-control/src/lib/coordinates.ts:17–36,128–138` caps the allowance in DIP. `desktop-control.service.ts:146–166,401–409` accepts any positive finite scale and passes only bounds to the check.

For an exact binary example, take scale `s = 2 ** 20`, origin `x = -(2 ** 27)`, logical width `1920 / s` and physical width 1920. Keep y in bounds. A region starting at `x + 1919 / s` with width `2 / s` ends at pixel 1921. The computed tolerance is exactly `1 / s`, so the new comparison accepts it and forwards the region. The previous comparison rejected it. This requires extreme monitor metadata. At scale 1.25 both one-pixel overhangs were rejected.

Pass the monitor scale into the containment check and cap the allowance at a fraction of a physical pixel, such as `0.25 / s`. Add a regression asserting that the example returns `out-of-bounds` without calling the backend.

Static mutation review and JavaScript arithmetic checks only. No Jest run. No new TypeScript `any` or focus/raise calls.
