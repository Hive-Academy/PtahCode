# Fix round for TASK_2026_2530_1ca5

All three review findings are fixed. File references are relative to the worktree root.

| Finding | Change | Regression coverage |
| --- | --- | --- |
| 1. Deterministic non-starts | `libs/backend/review-core/src/lib/lanes/review-lane-usage.ts:37` adds an optional failure code and preserves three-argument construction and wrapping. `apps/ptah-electron/src/services/review/review-lane-gateway.ts:109` classifies blocked models, authentication (including the Codex native-runtime requirement), plan refusal, native providers and missing CLIs. The gateway marks unavailable lanes, missing registries and registry status results at lines 242, 287 and 300. `libs/backend/review-core/src/lib/lanes/review-lane.runner.ts:96` uses the supplied code first and applies legacy messages only when a code is absent. Line 222 excludes the lane for the current attempt. | `apps/ptah-electron/src/services/review/review-lane-gateway.spec.ts:117`, lines 121, 138, 166 and 605 cover the gateway mappings. `libs/backend/review-core/src/lib/lanes/review-lane.runner.spec.ts:71` exercises a second selection on the same attempt, including conflicting code and message, transient retry and legacy fallback. |
| 2. Manager saturation | `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:440` defines AgentCapacityError. Both synchronous admission (line 792) and locked reservation (line 3935) throw it with the existing user-facing message. The runtime exports it through `libs/backend/cli-agent-runtime/src/lib/cli-agents/index.ts:13`. The gateway maps it to capacity at line 110 and the runner returns review-capacity at line 232. | `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts:1115` and line 8147 check the type on both paths. Gateway spec line 132 and runner spec line 71 cover the host mapping, stop cause, subsequent lane eligibility and compatibility with the old message. |
| 3. Registration failure after handle creation | `apps/ptah-electron/src/services/review/review-lane-gateway.ts:309` aborts the handle, marks ambiguous registration failures as started and refunds deterministic pre-turn refusals. Line 314 fails the admission. The outer wrapper preserves this decision. | `apps/ptah-electron/src/services/review/review-lane-gateway.spec.ts:138` and line 158 verify both accounting outcomes, handle abort and admission cleanup. Runner spec line 54 checks charging at the exact budget cap. |

## Focused checks

| Check | Result |
| --- | --- |
| Electron gateway Jest spec | 56 passed |
| Review-core runner Jest spec | 53 passed |
| CLI runtime manager Jest spec | 413 passed |
| TypeScript with no emit | Passed for Electron tsconfig.app.json and both libraries' tsconfig.lib.json |
| ESLint on the eight changed TypeScript files | Exit 0, zero errors, five warnings. Three concern an existing explicit any, file length and an empty callback in the manager. Two concern existing runner errors thrown without a cause. |
