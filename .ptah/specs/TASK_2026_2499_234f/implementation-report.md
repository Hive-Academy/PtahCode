# Lane effort by model tier

## Changes

- Model IDs with a complete Astra, Opus or Fable segment receive medium for high and high for xhigh. Other efforts and IDs retain their policy. Pins and explicit rule efforts stay fixed.
- Ranking uses each model's policy for its baseline, floor, tie order, prior-only promotion and exploration. Stronger evidence can still win. The brief uses the chosen model's floor for warnings and explanations.
- All ten Codex seed targets now apply across efforts. Benchmark effort remains in the source metadata. Gemini retains its high target. Updated catalog tests and three golden unmatched-seed messages.

## Findings and plan adjustments

- The phase planner previously omitted choice input when performance routing was off. Subagent scoring also omitted it. The planner now passes policy independently of optional evidence. Legacy scoring remains in use without evidence, including for tier-based subagents. An unchanged legacy alternative retains its lane-default fallback.
- Primary and alternate decision options take their effort from the score. Model refinement reads the option effort and gate assembly prefers the selected score. A regression test follows an Astra alternate through selection and assembly. No additional effort override was needed in either module.
- The route registry preserves roster effort, but the spawn runtime separately consumes routedEffort. Scoring now supplies that field for a model's own seed when its native list supports the selected effort. The existing service and registry carry it through. Tests cover both performance settings, including a seed without pair evidence.
- The initial focused run caught changes to two unrelated held-pin alternatives. Narrowing legacy effort output restored their defaults.

## Verification

- Library TypeScript check passed with npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json.
- ESLint exited successfully for all 17 changed TypeScript files. The module-boundary rule skipped because there was no cached Nx project graph.
- The single full lane-routing Jest run found stale off-mode golden diagnostics and a catalog mismatch test that assumed the first packaged profile was effort-specific. Updated the diagnostics and gave the mismatch test an explicit effort-specific fixture. Added a low-only catalog case for the packaged model-wide profile.
- Final Jest rerun with --runTestsByPath passed 420 tests across 15 suites, including both affected suites. The full library was run only once as requested.

## Limits

Tier recognition is name-based. Unknown or unsupported native efforts retain existing spawn fallback behavior. Verification covered stored spawn facts, not live CLI execution. Cost scoring, exploration cadence and configured-model marking are unchanged. No matching backend CLI skill was available in the local catalog.
