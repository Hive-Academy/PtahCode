# PR #1551 CI fixes

| CI failure | Class | Root cause and fix | Changed file | Check |
| --- | --- | --- | --- | --- |
| HELP_DOCS roster pin | Spec | The expected roster skipped `kimi`. Added it before `claude` and updated the test title for eight system CLIs plus the native Claude SDK lane. Both HELP_DOCS lists already interpolate the shared tuple. | `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/system-namespace.builders.spec.ts` | Focused Jest run |
| Agent spawn CLI selector | Spec | The expected roster skipped `kimi`. Added it in tuple order and included Kimi in the existing HTTP and stdio named-account rejection matrix. The spawn tool advertises the shared tuple in its CLI enum, and its description refers callers to the enum and agent list. | `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-accounts.spec.ts` | Focused Jest run |
| Effective tool list, no phase | Spec | Adding Kimi to the spawn CLI enum changed the `ptah_agent_spawn` input-schema hash from `d8d9493e9e8db858` to `9f74d319309e5dfe`. Updated the one differing entry from the CI log. | `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/__snapshots__/effective-tool-list.spec.ts.snap` | Focused Jest run |
| Effective tool list, phase with denials | Spec | Same spawn schema change. Updated the single differing hash. | Same snapshot file | Focused Jest run |
| Effective tool list, denied Ptah tool hides execute_code | Spec | Same spawn schema change. Updated the single differing hash. | Same snapshot file | Focused Jest run |
| Provider confirmation, VS Code and Electron | Spec | The shared scenario looked up `Z.AI (GLM) · OAuth`. The fixture seeds connected `z-ai` with an API key. `main-agent-options.ts` formats `apiKey` as `API key` and the popover passes that label through to its select. Changed the lookup to `Z.AI (GLM) · API key`. | `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-providers.e2e.spec.ts` | Verified by tracing fixture and component code. No harness fixture unit spec was found. Playwright was excluded by task scope. |

`git grep` found no further stale tuple pins or retired-provider fixtures requiring changes. The shared account-binding spec already includes `kimi`. The other test references to `kimi-code` cover retired IDs and the official CLI's on-disk paths.

Native skill discovery was unavailable in this session. Used Ptah source reads and native Git for tracked searches and diff checks.

Focused `vscode-lm-tools` Jest passed all 3 suites, 104 tests, and 4 snapshots. `git diff --check` passed.

The `vscode-lm-tools/tsconfig.spec.json` typecheck and ESLint on the three edited TypeScript files passed. The `webview-e2e-harness/tsconfig.spec.json` typecheck exited 2 with six diagnostics in untouched files. Five are TS1343 (`import.meta` under the configured module mode) in the fixture server, marketplace and plan-limits visual specs, onboarding capture, and settings capture. One is TS2345 (`RegExp` passed as an option label) in `preferences.e2e.spec.ts:46`. The edited provider scenario had no diagnostic.
