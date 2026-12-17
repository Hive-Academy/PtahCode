# MCP Bench and subagent warning · 2026-12-17

**No baseline row qualified for replacement.** Main produced no scores. The available control shows two broken measurements of symbol retrieval, one classifier bug and two potential product regressions. Recording them would hide failures. The classifier and subagent warning are fixed locally.

## CI evidence

I ran `gh run list --workflow "MCP Bench" --branch main --limit 5 --json databaseId,headSha,conclusion,createdAt`. All five runs failed. GitHub's run artifacts API returned zero artifacts for each of 50029393774, 49822986446, 49788398948, 49675344129 and 49377444466.

The newest [Ubuntu full CLI job 154222909339 in run 50029393774](https://github.com/Hive-Academy/PtahCode/actions/runs/50029393774/job/154222909339) ran on main at 36b1bd11bf4f247e1a84c0fb28384809c2fd3675. Both `gh run view 50029393774 --log` and its job-filtered form returned empty output. I retrieved the raw logs with `gh api repos/{owner}/{repo}/actions/jobs/154222909339/logs`. These lines explain why none of the five rows has a current main verdict.

```text
2026-12-17T10:20:28.6684813Z [native] symbols-exact native: 350 questions
2026-12-17T10:21:02.3860077Z [native] symbols-concept native: 200 questions
2026-12-17T10:28:21.1815442Z [native] memory native-comparison: 485 questions
2026-12-17T10:29:48.0666831Z FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory
2026-12-17T10:30:19.2131095Z bench exited 1
2026-12-17T10:30:19.3644985Z ##[warning]No files were found with the provided path: mcp-bench-out/. No artifacts will be uploaded.
2026-12-17T10:30:22.0619733Z [gate] the bench exited 1: a run failure, not a verdict
```

The matrix is in `.github/workflows/mcp-bench.yml` lines 32–68. Path-matching PRs with the bench label run Ubuntu CLI smoke. Schedule and manual dispatch run full CLI on Ubuntu and Windows. There is no push trigger. The bench references in ci.yml install ripgrep for tests.

### Control evidence for each suite

The [Ubuntu smoke job 153470684662 in run 49811845299](https://github.com/Hive-Academy/PtahCode/actions/runs/49811845299/job/153470684662) is the comparison's main control on bench/baseline-main-smoke. GitHub commit c68f51878da4523cddac1a4963ec9137725f9f80 changes only tools/mcp-bench/README.md on parent a6ebde8eb1454d765632ad1142235576fd1ea043. It predates the latest main run. I used the job logs API and [artifact 17011661242](https://github.com/Hive-Academy/PtahCode/actions/runs/49811845299/artifacts/17011661242) scorecard.json for diagnosis only.

```text
2026-12-16T14:37:18.1074470Z [gate] ptah_code_search_symbols / symbols-exact: regression (scored -0.85 when recorded, no score now)
2026-12-16T14:37:18.1075577Z [gate] ptah_code_search_symbols / symbols-concept: regression (scored -0.225 when recorded, no score now)
2026-12-16T14:37:18.1076669Z [gate] ptah_relevance_rank_files / relevance: regression (recall@10 vs native: -0.0313 is below recorded 0.1612 by more than 0.025)
2026-12-16T14:37:18.1077737Z [gate] ptah_memory_search / memory: regression (hit@5 (own metric): 0.675 is below recorded 0.8 by more than 0.025)
2026-12-16T14:37:18.1078794Z [gate] ptah_search_files / file-tools: regression (recall_all vs native: -0.194 is below recorded -0.0444 by more than 0.025)
2026-12-16T14:37:18.1080506Z [gate] lifecycle: ptah_code_search_symbols / large-file-1.5mib: regression (recorded as passing, fails now: libs/mcp-bench-lifecycle/large-mib-20261216135520.ts: not found and not reported as too large; reindex: transport HTTP_403)
```

The two unscored suites in TASK_2026_2498_tok/benchmark-comparison.md lines 120–128 are the only symbol suite keys. The sixth line above belongs to modes.lifecycle and reflects a separate HTTP 403 on the control. It is outside the five suite rows and was preserved.

## Verdicts and history

I checked path-scoped `git log --oneline --since=2026-10-07 -- <paths>` and reviewed the relevant patches. The evidence below compares the 40-question smoke suites with their recorded counterparts.

| Suite | Verdict | Updated |
|---|---|---|
| ptah_code_search_symbols / symbols-exact | Intentional wire format drift caused a harness regression. No valid new hit@5 delta. | No. Keep −0.85. |
| ptah_code_search_symbols / symbols-concept | Same format drift and failed probe. No valid new hit@5 delta. | No. Keep −0.225. |
| ptah_relevance_rank_files / relevance | Real classifier regression. Recall@10 of 0.025 against native 0.0563 includes 29 misclassified calls out of 40. | No. Keep +0.1612 pending a corrected run. |
| ptah_memory_search / memory | Possible real retrieval regression. Own hit@5 fell from 32/40 to 27/40. | No. No evidence justifies losing those hits. |
| ptah_search_files / file-tools | Possible real file discovery regression from a shared exclusion. | No. Investigate separately before accepting lower recall. |

### Symbol suites

7fe18d8fc6 changed protocol-dispatcher.ts to return compact text by default and JSON with includeCoverage. The lifecycle-probe.ts searchSymbol call sends query and maxResults only. Both suites show `parse: result is not JSON (1828 chars; a budget cut leaves it unparseable)` and `the code index did not settle within 1200 s before scoring`. a12f8941ed introduced name-token ranking and 7e8b98332c changed symbol index scope and vector reuse. Neither can be evaluated from a failed settle probe. Request JSON in the harness's symbol probes and retrieval calls before measuring again. Recording a null would make the gate accept an unmeasured suite.

### Relevance and unknown coverage

The gate compares stored scores. Classification happens earlier in src/transport/call-recorder.ts. The rankFiles builder in analysis-namespace.builders.ts returns file, score and human-readable reasons. No post-baseline ranking change surfaced in file-relevance-scorer.service.ts. Commit 8e83b85859 made hasUnknownReason treat a list of at least three reasons ending in an unlisted code as potentially hiding unknown coverage. That applies to coverage codes. Ordinary filename explanations also triggered it. The scorecard excerpt for commit-ecc953410eaf ends mid-explanation because failure samples are clipped.

```text
error: unknown-coverage: [{"file":"libs/shared/src/lib/utils/subagent-prompt-cache-ttl.ts","score":43,"reasons":["Filename contains \"subagent\"","Filename contains \"prompt\"","Filename contains \"cache\"","Filename contains
```

CallRecorder now passes tool identity to classifyToolResult. Only ptah_relevance_rank_files skips the coverage reasons check. Unknown census, explicit tool errors, building, unavailable and truncation handling remain in place. A regression test covers a three-explanation ranked result. There is no corrected live score yet.

### Memory

0277e2c843 propagated a search deadline. 0b3aedd0d2 switched scoped vector selection to prefiltered KNN and added partition and principal handling. These are plausible areas to inspect, with no evidence that ordinary seeded queries should lose matches. The old scorecard already listed the same three worktree misses. The control adds misses such as fact-015-p1, which expected fact-015-new and returned fact-125-old first, with the target absent from all ten results. The 9ce6525ddd vector-space changes postdate the control. Reproduce against identical seeded partitions and inspect candidate selection before attributing causality.

### File discovery needs a separate bug task

cc10ae6bd3 explicitly targeted scratch files in the symbol index but added `**/.ptah/specs/**` to DEFAULT_WORKSPACE_EXCLUDES in workspace-default-excludes.ts. buildSearchNamespace in core-namespace.builders.ts passes this list directly to the file provider, including for explicit spec paths. 7e8b98332c later added broader **index-only** rules separately. The CLI bounded walk uses dot false and explicit excludes. It does not consult gitignore. 43169db6da added an optional symlink guard unused by this call. The dispatcher still requests limit + 1 and slices to the limit, default 50 (9d2637d37e). I found no intervening change to the search limit.

The saved file-tools failures were glob-0008, 0010, 0046 and 0064. All four recur. The six additional abstentions are glob-0032, 0035, 0036, 0038, 0039 and 0040. All have expected paths under .ptah/specs, including `.ptah/specs/TASK_2026_563_2939/harness/branch-audit.ts`. Six zeroes in 40 explain roughly 0.15 of lost recall. Raw recall_all fell from 0.9556 to 0.806 against native 1. The −0.194 figure is the current native gap, a change of −0.1496 from the recorded gap. Verify whether explicit spec globs should remain searchable and isolate index exclusions if so.

## Baseline validation and warning

project.json requires build-bench for record-baseline. gate-command.ts and baseline.spec.ts show whole-scorecard recording with optional --claim mode selection. There is no subset patch flag. No build, live bench, paid run or recording command was run. I wrote back the original bytes and verified the SHA-256 stayed identical. Changing recordedAt without a new measurement would misdate the scorecard. I used ts-node with tsconfig-paths to run gateBaselineSchema.parse on the actual JSON before and after writing, including the nested scorecardSchema. Output gives schema version, UTC timestamp, suite and lifecycle mode counts, then SHA-256 and equality.

```text
1 2026-10-07T09:08:45.484Z 17 16
5445bde39fd405a7280f0038114fa6f87388a06d8e7b585cf98b512c93c265a4 true
```

7d923356e8 removed the MCP config writer. In http-mcp-server.service.ts lines 371–388, ensureRegisteredForSubagents checks readiness and may sweep retired entries. It writes no workspace or CLI slots. Session spawn config supplies MCP, including Claude SDK Options.mcpServers. The warning now reads `[SubsystemBringUp] MCP is unavailable to subagents` and retains the reason. The test covers the actual not-started response. I corrected the stale comments too.

## Focused verification

The repository lock ran one command at a time. All requested commands exited 0. The vscode-core Jest config emitted a module warning. Its root tsconfig contains only references, so I also checked both files with the TypeScript compiler API using tsconfig.spec.json. Ptah diagnostics exceeded its 1024 MB limit. ESLint skipped the Nx boundary rule because no cached project graph was available.

### Gate tests

```text
$ node scripts/verify.mjs --exec --task bench-refresh-0 -- npx jest --config tools/mcp-bench/jest.config.ts --runInBand --coverage=false --runTestsByPath tools/mcp-bench/src/gate/baseline.spec.ts tools/mcp-bench/src/gate/gate.spec.ts
[verify 2026-12-17T14:40:09.193Z] lock slot 1 acquired after 0s: bench-refresh-0
[verify 2026-12-17T14:40:09.194Z] starting npx jest --config tools/mcp-bench/jest.config.ts --runInBand --coverage=false --runTestsByPath tools/mcp-bench/src/gate/baseline.spec.ts tools/mcp-bench/src/gate/gate.spec.ts

Test Suites: 2 passed, 2 total
Tests:       45 passed, 45 total
Snapshots:   0 total
Time:        10.806 s
Ran all test suites within paths "tools/mcp-bench/src/gate/baseline.spec.ts", "tools/mcp-bench/src/gate/gate.spec.ts".
[verify 2026-12-17T14:40:20.525Z] lock released after 11.3s, exit code 0
```

### Benchmark TypeScript

```text
$ node scripts/verify.mjs --exec --task bench-refresh-1 -- npx tsc --noEmit --project tools/mcp-bench/tsconfig.json
[verify 2026-12-17T14:40:20.559Z] lock slot 1 acquired after 0s: bench-refresh-1
[verify 2026-12-17T14:40:20.559Z] starting npx tsc --noEmit --project tools/mcp-bench/tsconfig.json
[verify 2026-12-17T14:40:36.249Z] lock released after 15.7s, exit code 0
```

### Subagent tests

```text
$ node scripts/verify.mjs --exec --task bench-refresh-2 -- npx jest --config libs/backend/vscode-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-core/src/services/subsystem-bringup.spec.ts
[verify 2026-12-17T14:40:36.285Z] lock slot 1 acquired after 0s: bench-refresh-2
[verify 2026-12-17T14:40:36.285Z] starting npx jest --config libs/backend/vscode-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-core/src/services/subsystem-bringup.spec.ts
(node:257677) Warning: Failed to load the ES module: /home/abdo/projects/PtahCode/.claude-worktrees/chore-bench-baseline-refresh-103b40839444/libs/backend/vscode-core/jest.config.ts. Make sure to set "type": "module" in the nearest package.json file or use the .mjs extension.
(Use `node --trace-warnings ...` to show where the warning was created)
Test Suites: 1 passed, 1 total
Tests:       7 passed, 7 total
Snapshots:   0 total
Time:        0.693 s
Ran all test suites within paths "libs/backend/vscode-core/src/services/subsystem-bringup.spec.ts".
[verify 2026-12-17T14:40:37.641Z] lock released after 1.4s, exit code 0
```

### VS Code core TypeScript

```text
$ node scripts/verify.mjs --exec --task bench-refresh-3 -- npx tsc --noEmit --project libs/backend/vscode-core/tsconfig.json
[verify 2026-12-17T14:40:37.676Z] lock slot 1 acquired after 0s: bench-refresh-3
[verify 2026-12-17T14:40:37.676Z] starting npx tsc --noEmit --project libs/backend/vscode-core/tsconfig.json
[verify 2026-12-17T14:40:37.845Z] lock released after 0.2s, exit code 0
```

### Classifier tests

```text
$ node scripts/verify.mjs --exec --task bench-refresh-4 -- npx jest --config tools/mcp-bench/jest.config.ts --runInBand --coverage=false --runTestsByPath tools/mcp-bench/src/transport/call-recorder.spec.ts
[verify 2026-12-17T14:40:37.880Z] lock slot 1 acquired after 0s: bench-refresh-4
[verify 2026-12-17T14:40:37.880Z] starting npx jest --config tools/mcp-bench/jest.config.ts --runInBand --coverage=false --runTestsByPath tools/mcp-bench/src/transport/call-recorder.spec.ts
Test Suites: 1 passed, 1 total
Tests:       23 passed, 23 total
Snapshots:   0 total
Time:        6.331 s
Ran all test suites within paths "tools/mcp-bench/src/transport/call-recorder.spec.ts".
[verify 2026-12-17T14:40:44.679Z] lock released after 6.8s, exit code 0
```

### Focused lint

```text
$ node scripts/verify.mjs --exec --task bench-refresh-lint -- npx eslint tools/mcp-bench/src/transport/call-recorder.ts tools/mcp-bench/src/transport/call-recorder.spec.ts libs/backend/vscode-core/src/services/subsystem-bringup.ts libs/backend/vscode-core/src/services/subsystem-bringup.spec.ts
[verify 2026-12-17T14:41:44.961Z] lock slot 0 acquired after 0s: bench-refresh-lint
[verify 2026-12-17T14:41:44.961Z] starting npx eslint tools/mcp-bench/src/transport/call-recorder.ts tools/mcp-bench/src/transport/call-recorder.spec.ts libs/backend/vscode-core/src/services/subsystem-bringup.ts libs/backend/vscode-core/src/services/subsystem-bringup.spec.ts
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
[verify 2026-12-17T14:41:45.488Z] lock released after 0.5s, exit code 0
```

### Direct compiler diagnostics

```text
$ node scripts/verify.mjs --exec --task bench-refresh-focused-ts -- node -e 'const ts=require("typescript"),path=require("path"),file=path.resolve("libs/backend/vscode-core/tsconfig.spec.json"),config=ts.getParsedCommandLineOfConfigFile(file,{},ts.sys),files=["libs/backend/vscode-core/src/services/subsystem-bringup.ts","libs/backend/vscode-core/src/services/subsystem-bringup.spec.ts"].map(f=>path.resolve(f)),p=ts.createProgram(files,{...config.options,noEmit:true});for(const f of files){const src=p.getSourceFile(f),d=[...p.getSyntacticDiagnostics(src),...p.getSemanticDiagnostics(src)];console.log(f,d.length,"diagnostics");if(d.length){console.log(ts.formatDiagnostics(d,{getCurrentDirectory:process.cwd,getNewLine:()=>"\n",getCanonicalFileName:x=>x}));process.exitCode=1}}'
[verify 2026-12-17T14:42:01.273Z] lock slot 0 acquired after 0s: bench-refresh-focused-ts
[verify 2026-12-17T14:42:01.273Z] starting node -e const ts=require("typescript"),path=require("path"),file=path.resolve("libs/backend/vscode-core/tsconfig.spec.json"),config=ts.getParsedCommandLineOfConfigFile(file,{},ts.sys),files=["libs/backend/vscode-core/src/services/subsystem-bringup.ts","libs/backend/vscode-core/src/services/subsystem-bringup.spec.ts"].map(f=>path.resolve(f)),p=ts.createProgram(files,{...config.options,noEmit:true});for(const f of files){const src=p.getSourceFile(f),d=[...p.getSyntacticDiagnostics(src),...p.getSemanticDiagnostics(src)];console.log(f,d.length,"diagnostics");if(d.length){console.log(ts.formatDiagnostics(d,{getCurrentDirectory:process.cwd,getNewLine:()=>"\n",getCanonicalFileName:x=>x}));process.exitCode=1}}
/home/abdo/projects/PtahCode/.claude-worktrees/chore-bench-baseline-refresh-103b40839444/libs/backend/vscode-core/src/services/subsystem-bringup.ts 0 diagnostics
/home/abdo/projects/PtahCode/.claude-worktrees/chore-bench-baseline-refresh-103b40839444/libs/backend/vscode-core/src/services/subsystem-bringup.spec.ts 0 diagnostics
[verify 2026-12-17T14:42:01.985Z] lock released after 0.7s, exit code 0
```
