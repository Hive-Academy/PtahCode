# Batch B3 report

CLI lane prompts now name the provider’s configured Ptah MCP alias, resolve report and messaging tools by listed suffix, and render reporting guidance once. The lane policy adds the six tool rows, headless decision rule, and focused verification instructions.

## Files changed

- `libs/backend/cli-agent-runtime/src/`
  - `lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts`
  - `lib/cli-agents/cli-adapters/cli-adapter.utils.ts`
  - `lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts`
  - `lib/cli-agents/lane-reporting-contract.spec.ts`
  - `lib/cli-agents/lane-reporting-contract.ts`
  - `lib/cli-agents/ptah-mcp-tool-guidance.constant.ts`
- `libs/shared/src/`
  - `lib/tool-guidance/tool-guidance.render.ts`
  - `lib/tool-guidance/tool-substitutions.spec.ts`
  - `lib/tool-guidance/tool-substitutions.ts`
- `libs/backend/vscode-lm-tools/src/`
  - `lib/code-execution/lane-policy-sync.spec.ts`
  - `lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts`
  - `lib/code-execution/namespace-builders/agent-namespace.builder.ts`
  - `lib/code-execution/tool-guidance-drift.spec.ts`
  - `lib/code-execution/vendor-roster-drift.spec.ts`

## Decisions

- Keep MCP lookup and reporting in the two-way messaging block rather than the completion block. The first can follow existing restored-thread delivery flags, while each task still gets its own completion instructions. Ptah CLI explicitly requests the same messaging block through its standalone completion path. The placement can change independently of the tool and deliverable contracts.
- Pass the ACP profile’s existing Antigravity alias to the prompt renderer and use the default `ptah` for the other lanes. The live audit and the ACP profile agree on `ptah_lane`. This is a reversible prompt change and preserves the profile’s attachment and permission behavior.
- Remove whitespace padding from the lane table so the added guidance fits in argv. Keep the lane-specific verify command text in the substitution row and keep the parent’s Nx wrapper guidance in the core table. Decision 11 and the repository verification rules call for that distinction.
- Keep the interactive session-child prompt on its existing fixed-server contract. The alias-aware rendering applies to CLI lanes. The interactive contract has its own user escalation and parent-reporting behavior.

## Fresh-spawn prompt renderings

These are actual renderer outputs using the same representative task and deliverable for both providers. The renderer was executed from a pre-edit copy and from the final worktree. Codex carries the policy as developer instructions, so its task text below excludes that channel. Its policy text matches the policy at the start of each corresponding Antigravity task prompt.

| UTF-8 bytes | Before | After |
|---|---:|---:|
| Lane policy, cap 3,400 | 3,229 | 2,858 |
| Oversized argv fixture preamble, cap 4,000 | 4,000 | 4,000 |
| Codex task prompt | 2,391 | 1,475 |
| Antigravity task prompt | 5,622 | 4,340 |
| Codex task prompt and separate developer policy | 5,620 | 4,333 |

### Codex before

```text
Update lane guidance.

---

Two-way messaging: your parent session can reach you.
- The host attaches an MCP server named `ptah` with the tools `ptah_agent_report`, `ptah_agent_list`, `ptah_agent_spawn` and `ptah_agent_message`. Call the exact tool identifier your tool list shows for that server. It can be bare, server-prefixed, or reachable only through an MCP search or call tool; in that case use server `ptah` and the identifier the search returns. Do not invent prefixes. If no connected server is named `ptah`, put your report in your final message instead and continue the task.
- Call `ptah_agent_report` only for blockers, partial work, open decisions, questions, or progress the parent must act on. Clean success uses the completion signal and deliverable file. A closing success report, if sent, sets `final: true` and may be held for completion. Do not retry pending reports.
- Parent messages may arrive between turns and override this task.
- Before spawning, read `ptah_agent_list`; names and capabilities vary by run.
- `ptah_agent_message` queues by default. `delivery: now` steers if supported; interrupt-resume needs `allowPartialTurnLoss: true`. Read mode and receipt id; accepted is not settled. Check `ptah_agent_message_status`.

## Before you exit
Write every one of these files before your final message. The session that spawned you checks each path the moment you exit, and a clean exit with a missing or empty file is reported as work NOT done:
- /workspace/report.md
The host attaches an MCP server named `ptah` with the tools `ptah_agent_report`, `ptah_agent_list`, `ptah_agent_spawn` and `ptah_agent_message`. Call the exact tool identifier your tool list shows for that server. It can be bare, server-prefixed, or reachable only through an MCP search or call tool; in that case use server `ptah` and the identifier the search returns. Do not invent prefixes. If no connected server is named `ptah`, put your report in your final message instead and continue the task.
Call `ptah_agent_report` only for blockers, partial work, open decisions, questions, or progress the parent must act on. A clean success needs no report: the completion signal and deliverable file cover it. If a closing success report is sent, set `final: true`; it may be held for completion. Keep the final-message summary.
Never end a turn claiming success for a file you did not write.
```

### Codex after

```text
Update lane guidance.

---

Two-way messaging: your parent session can reach you.
- The host attaches the Ptah MCP server as `ptah`. Match any Ptah tool by the suffix of its listed name (such as `ptah_agent_report`, `ptah_agent_list`, `ptah_agent_spawn` or `ptah_agent_message`), regardless of prefix. Call the exact listed name; search that server for deferred tools. If no tool ending in `ptah_agent_report` is listed, put your report in your final message instead.
- Call `ptah_agent_report` only for blockers, partial work, open decisions, or progress the parent must act on. Clean success uses the completion signal and deliverable file. A closing success report, if sent, sets `final: true` and may be held for completion. Do not retry pending reports.
- Parent messages may arrive between turns and override this task.
- Before spawning, read `ptah_agent_list`; names and capabilities vary by run.
- `ptah_agent_message` queues by default. `delivery: now` steers if supported; interrupt-resume needs `allowPartialTurnLoss: true`. Read mode and receipt id; accepted is not settled. Check `ptah_agent_message_status`.

## Before you exit
Write every one of these files before your final message. The session that spawned you checks each path the moment you exit, and a clean exit with a missing or empty file is reported as work NOT done:
- /workspace/report.md
Summarize the outcome in your final message.
Never end a turn claiming success for a file you did not write.
```

### Antigravity before

```text
Lane policy id: ptah-lane-policy-v1

Ptah coding lane. Follow task scope and deliverable. Load matching CLI skills before covered work; UI/design needs design/frontend skills (ui-ux-designer, angular-frontend-patterns). Report missing skills; verify availability before claims.

For workspace reads, search and listings, call the matching Ptah tool first. Native read/view-file, search/grep and list/glob tools handle fallback only after that Ptah tool errors or returns zero hits; name the Ptah tool that failed.

Use Ptah tools when present: search your tool list for "ptah_"; call listed names.
Need                                                 | Prefer
Understand workspace                                 | ptah_workspace_analyze
Find files by path                                   | ptah_search_files (native list/glob; shell find)
Find function/class/method                           | ptah_code_search_symbols
Find text/constant/usage                             | ptah_grep (includeIgnored + scoped path for node_modules)
Read function or line range                          | ptah_read_symbol
Inspect source structure before full read            | ptah_ast_analyze
Inspect signatures/API                               | ptah_context_enrich_file
Find symbol usages                                   | ptah_lsp_references after locating file/line/col
Check impact before editing                          | ptah_get_dependents
Check errors / tsc --noEmit                          | ptah_get_diagnostics { files } (changed files)
Recall earlier decisions                             | ptah_memory_search for "last time"/"previously"
Check current external facts                         | ptah_web_search
Check rendered UI                                    | ptah_browser_navigate and ptah_browser_screenshot
Grep ignored logs                                    | ptah_grep { includeIgnored: true, path }
Read log range                                       | ptah_read_symbol { startLine, endLine }
Nx check on 1 project (test/lint/typecheck/build)    | ptah_run_check (Nx targets only, not arbitrary commands)
Batch reads/search and read-only git status/diff/log | ptah_inspect { workspaceRoot?, ops }

Worktree root: pass `workspaceRoot: <absolute root>` to `ptah_read_symbol`, `ptah_grep`, `ptah_inspect` or `ptah_ast_analyze`; do not `cd` + `cat`/`grep`.

Use ptah_inspect for read-only git status, diff --stat and log; native git for state-changing commands. Native tools handle writes, tests and outside paths. Ptah file tools are read-only. For UI, inspect a rendered screenshot; for in-workspace HTML use ptah_browser_navigate and ptah_browser_screenshot. State the design reference checked; source/type checks do not prove visual quality.

Cost: calls resend context. Batch independent reads, keep output targeted, stop when evidence is sufficient. Check only changed projects with nx test/typecheck/lint <project> --parallel=1 or changed Jest specs with --coverage=false --maxWorkers=2; run one heavy check at a time. Never run workspace-wide checks or build, serve, dev, e2e or package targets unless asked. Keep Electron first and shared-host compatibility. Report changes, evidence and unmet requirements.

Update lane guidance.

---

Two-way messaging: your parent session can reach you.
- The host attaches an MCP server named `ptah` with the tools `ptah_agent_report`, `ptah_agent_list`, `ptah_agent_spawn` and `ptah_agent_message`. Call the exact tool identifier your tool list shows for that server. It can be bare, server-prefixed, or reachable only through an MCP search or call tool; in that case use server `ptah` and the identifier the search returns. Do not invent prefixes. If no connected server is named `ptah`, put your report in your final message instead and continue the task.
- Call `ptah_agent_report` only for blockers, partial work, open decisions, questions, or progress the parent must act on. Clean success uses the completion signal and deliverable file. A closing success report, if sent, sets `final: true` and may be held for completion. Do not retry pending reports.
- Parent messages may arrive between turns and override this task.
- Before spawning, read `ptah_agent_list`; names and capabilities vary by run.
- `ptah_agent_message` queues by default. `delivery: now` steers if supported; interrupt-resume needs `allowPartialTurnLoss: true`. Read mode and receipt id; accepted is not settled. Check `ptah_agent_message_status`.

## Before you exit
Write every one of these files before your final message. The session that spawned you checks each path the moment you exit, and a clean exit with a missing or empty file is reported as work NOT done:
- /workspace/report.md
The host attaches an MCP server named `ptah` with the tools `ptah_agent_report`, `ptah_agent_list`, `ptah_agent_spawn` and `ptah_agent_message`. Call the exact tool identifier your tool list shows for that server. It can be bare, server-prefixed, or reachable only through an MCP search or call tool; in that case use server `ptah` and the identifier the search returns. Do not invent prefixes. If no connected server is named `ptah`, put your report in your final message instead and continue the task.
Call `ptah_agent_report` only for blockers, partial work, open decisions, questions, or progress the parent must act on. A clean success needs no report: the completion signal and deliverable file cover it. If a closing success report is sent, set `final: true`; it may be held for completion. Keep the final-message summary.
Never end a turn claiming success for a file you did not write.
```

### Antigravity after

```text
Lane policy id: ptah-lane-policy-v1

Ptah coding lane. Follow task scope and deliverable. Load matching CLI skills. UI/design needs ui-ux-designer and angular-frontend-patterns. Verify availability and report missing skills.
You run headless: do not ask the user; decide from evidence, and report a blocker with ptah_agent_report only when a decision is genuinely reserved.

For workspace reads, search and listings, call the matching Ptah tool first. Use native read/view-file, search/grep and list/glob only after that Ptah tool errors or returns zero hits; name the Ptah tool that failed.
Use only tools your list shows: search your tool list for "ptah_".
Need | Prefer
Understand workspace | ptah_workspace_analyze
Find files by path | ptah_search_files (native list/glob; shell find)
Find function/class/method | ptah_code_search_symbols
Find text/constant/usage | ptah_grep (includeIgnored + scoped path for node_modules)
Read function or line range | ptah_read_symbol
Inspect source structure before full read | ptah_ast_analyze
Inspect signatures/API | ptah_context_enrich_file
Find symbol usages | ptah_lsp_references after locating file/line/col
Check impact before editing | ptah_get_dependents
Check errors / tsc --noEmit | ptah_get_diagnostics { files } (changed files)
Recall earlier decisions | ptah_memory_search for "last time"/"previously"
Check current external facts | ptah_web_search
Check rendered UI | ptah_browser_navigate and ptah_browser_screenshot
Grep ignored logs | ptah_grep { includeIgnored: true, path }
Read log range | ptah_read_symbol { startLine, endLine }
Verify changed files | Use only npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>, npx tsc --noEmit --project <tsconfig>, or npx eslint <files>. Do not use npm run verify, nx or ptah_run_check.
Batch reads/search and read-only git status/diff/log | ptah_inspect { workspaceRoot?, ops }
Definitions | ptah_lsp_definitions
Symbol index | ptah_get_symbol_index
Dirty buffers | ptah_get_dirty_files
Rank files | ptah_relevance_rank_files
Detect monorepo | ptah_project_detect_monorepo
Count tokens | ptah_count_tokens

Worktree root: pass `workspaceRoot: <absolute root>` to `ptah_read_symbol`, `ptah_grep`, `ptah_inspect` or `ptah_ast_analyze`; do not `cd` + `cat`/`grep`.
Use ptah_inspect for read-only git status, diff --stat and log; native git for state-changing commands. Use native tools for writes and outside paths. Inspect a rendered screenshot for UI, including in-workspace HTML. State the design reference checked.
Lane rules here outrank conflicting project guidance about verification. Run one heavy check at a time. Never build, serve, dev, e2e or package.
Batch independent reads and keep output targeted. Keep Electron first and shared-host compatibility. Report changes, evidence and unmet requirements.

Update lane guidance.

---

Two-way messaging: your parent session can reach you.
- The host attaches the Ptah MCP server as `ptah_lane`. Match any Ptah tool by the suffix of its listed name (such as `ptah_agent_report`, `ptah_agent_list`, `ptah_agent_spawn` or `ptah_agent_message`), regardless of prefix. Call the exact listed name; search that server for deferred tools. If no tool ending in `ptah_agent_report` is listed, put your report in your final message instead.
- Call `ptah_agent_report` only for blockers, partial work, open decisions, or progress the parent must act on. Clean success uses the completion signal and deliverable file. A closing success report, if sent, sets `final: true` and may be held for completion. Do not retry pending reports.
- Parent messages may arrive between turns and override this task.
- Before spawning, read `ptah_agent_list`; names and capabilities vary by run.
- `ptah_agent_message` queues by default. `delivery: now` steers if supported; interrupt-resume needs `allowPartialTurnLoss: true`. Read mode and receipt id; accepted is not settled. Check `ptah_agent_message_status`.

## Before you exit
Write every one of these files before your final message. The session that spawned you checks each path the moment you exit, and a clean exit with a missing or empty file is reported as work NOT done:
- /workspace/report.md
Summarize the outcome in your final message.
Never end a turn claiming success for a file you did not write.
```

## Verification

### jest-cli (exit 0)

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-reporting-contract.spec.ts
```

```text
(node:483649) Warning: Failed to load the ES module: /home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/cli-agent-runtime/jest.config.ts. Make sure to set "type": "module" in the nearest package.json file or use the .mjs extension.
(Use `node --trace-warnings ...` to show where the warning was created)

Test Suites: 2 passed, 2 total
Tests:       132 passed, 132 total
Snapshots:   0 total
Time:        11.529 s, estimated 17 s
Ran all test suites within paths "libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts", "libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-reporting-contract.spec.ts".
```

### jest-vscode (exit 0)

```sh
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/tool-guidance-drift.spec.ts
```

```text
(node:482326) Warning: Failed to load the ES module: /home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/vscode-lm-tools/jest.config.ts. Make sure to set "type": "module" in the nearest package.json file or use the .mjs extension.
(Use `node --trace-warnings ...` to show where the warning was created)

Test Suites: 4 passed, 4 total
Tests:       261 passed, 261 total
Snapshots:   0 total
Time:        31.934 s
Ran all test suites within paths "libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts", "libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts", "libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts", "libs/backend/vscode-lm-tools/src/lib/code-execution/tool-guidance-drift.spec.ts".
```

### jest-shared (exit 0)

```sh
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/tool-guidance/tool-substitutions.spec.ts
```

```text
(node:482609) Warning: Failed to load the ES module: /home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/shared/jest.config.ts. Make sure to set "type": "module" in the nearest package.json file or use the .mjs extension.
(Use `node --trace-warnings ...` to show where the warning was created)
Test Suites: 1 passed, 1 total
Tests:       81 passed, 81 total
Snapshots:   0 total
Time:        3.416 s
Ran all test suites within paths "libs/shared/src/lib/tool-guidance/tool-substitutions.spec.ts".
```

### tsc-cli (exit 0)

```sh
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
```

```text
(no output)
```

### tsc-vscode (exit 0)

```sh
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
```

```text
(no output)
```

### tsc-shared (exit 0)

```sh
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
```

```text
(no output)
```

### eslint (exit 0)

```sh
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-reporting-contract.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/ptah-mcp-tool-guidance.constant.ts libs/shared/src/lib/tool-guidance/tool-guidance.render.ts libs/shared/src/lib/tool-guidance/tool-substitutions.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-reporting-contract.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/vendor-roster-drift.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/tool-guidance-drift.spec.ts libs/shared/src/lib/tool-guidance/tool-substitutions.spec.ts
```

```text
          @nx/enforce-module-boundaries
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries

/home/amun/ptah-extension/.claude-worktrees/lane-mcp-parity/libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts
  923:1  warning  File has too many lines (908). Maximum allowed is 700  max-lines

✖ 1 problem (0 errors, 1 warning)
```

The three Jest runs emitted Node's TypeScript Jest-config module-format warning and completed normally. The changed-file `ptah_get_diagnostics` request and one retry timed out at 45 seconds without returning diagnostics. The focused TypeScript commands above are the compilation checks.

The first ESLint run flagged four unnecessary escapes in two test strings. The final CLI Jest and ESLint entries above are the reruns after that correction. ESLint exited 0 with the existing max-lines warning for `agent-namespace.builder.ts`. It skipped `@nx/enforce-module-boundaries` because the focused run had no cached ProjectGraph. The coordinator’s CI check covers that rule.

## Open risks

- The freshness and resume checks exercise prompt assembly and standalone completion. Live attachment, MCP discovery, and delivery against installed vendor CLIs are integration follow-ups for the parent’s lane re-audit.
- A restored thread whose recorded flags say the messaging block was delivered keeps that historical copy. Cold restore with unknown delivery receives the current contract once.
- The argv measurement covers the existing preamble budget. Task text, deliverable paths, trailing messaging, and launcher arguments still contribute to the platform command-line limit.
