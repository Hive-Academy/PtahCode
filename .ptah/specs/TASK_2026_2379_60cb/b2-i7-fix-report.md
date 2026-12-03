# TASK_2026_2379_60cb B2 part 2 review fixes

| Finding | Change and test evidence |
| --- | --- |
| 1 | The 15-minute fallback applies only to pool providers. Legacy marks without a parsed reset retain their existing clearing behavior. Classifier tests: `keeps a %s owner mark without an unreported reset` (OpenCode, Grok free usage, Ollama, Codex) and `classifies Grok HTTP 402 balance exhaustion as owner evidence`. |
| 2 | Legacy window metadata receives only the reset parsed from the error. Pool reset candidates must match the kind when the error supplies one. Classifier tests: `leaves an unparsed legacy window reset and its exhaustion reset absent` and `requires the named kind and a future reset in the failed pool`. |
| 3 | Eligible pool readings rank by used percentage, then by latest reset. The classifier test `ranks same-pool five-hour (%s%%) and weekly (%s%%) resets by usage then reset time` covers both usage orderings, tied usage, and missing usage. |
| 4 | A throwing snapshot read during exit metadata collection is logged and exit handling proceeds. The evidence-recording path also contains a throwing snapshot read. Process-manager test: `contains a throwing ledger snapshot read during a pool failure`. |
| 5 | A supplied or resolved shared Copilot placeholder uses an empty synthetic snapshot. The lookup test `uses empty synthetic evidence for the shared unknown Copilot owner` verifies neither form reads the ledger. The existing account and per-run isolation test still exercises exact-key lookup. |

The B3 rank-for-spawn assertion remains deferred. No matching CLI skill was found in the workspace skill search.

## Focused checks

1. `npx.cmd --no-install jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts`  
   Passed, 3 suites and 456 tests. Node emitted a Jest configuration module-format warning.

2. `npx.cmd --no-install tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`  
   Passed, exit code 0.

3. `npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json`  
   Passed, exit code 0.

4. `npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json`  
   Passed, exit code 0.

5. `npx.cmd --no-install eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts`  
   Passed with zero errors and five existing warnings. The module-boundaries rule was skipped because no cached project graph was available.
