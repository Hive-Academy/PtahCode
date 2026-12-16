### The benchmark blocker this PR had to fix

The benchmark drives the real HTTP MCP transport, so making a token mandatory
broke it. `tools/mcp-bench/src/transport/mcp-client.ts` posted to
`/workspace/{root}` with `Content-Type` and `Accept` only, while
`http-mcp-server.service.ts` always passes `authenticate`. Every bench call
would therefore have answered HTTP 401. Reading the code found this before any
run did.

The fix is `fix(mcp-bench): give every bench client a caller token`:

- The `cli-headless` host resolves `MCP_CALLER_CREDENTIALS` from its own
  container and mints one privileged `workspace` credential per root it serves,
  returning them as `mcpTokens` on its ready line.
- The new `mcp-roots-env.ts` carries the extra roots into the host through
  `PTAH_BENCH_MCP_ROOTS`.
- The launcher gives the keep-alive client the token for the host's own root.
  `bench-hosts.ts` `callerFor` gives each per-root client the token for that
  root.
- `main.ts` names the extra roots: the three memory roots and
  `worktreeTaskRepo(join(scratch, 'scenario9'))`.

A binding carries one root, and `bindingMatchesUrl` compares the URL's
`/workspace/{root}` segment to it exactly, so every root a scenario touches
needs its own credential. The scenario-9 repository is declared before the run
creates it. That is safe: `extractCallerWorkspaceRoot` is a plain
`decodeURIComponent` with no normalization, and the gate never reads the
directory.

The Electron bench host closes the same gap in a second commit, `fix(mcp-bench,
ptah-electron): give the Electron bench host its caller tokens`. The benchmark
launches the built app as its own process and observes it only through its log,
so the app has to issue the credentials itself:

- `apps/ptah-electron/src/activation/bench-mcp-credentials.ts` mints one
  privileged `workspace` credential per requested root and logs them as one JSON
  line. `wire-runtime.ts` calls it after `startCodeExecutionMcp`.
- `PTAH_BENCH_MCP_ROOTS` carries the roots in. `electron-host.ts` waits for the
  line, keeps the map in memory, and gives each client the token for its own
  root.
- Attach mode cannot mint anything for an app it did not launch, so it now
  requires `PTAH_BENCH_ELECTRON_TOKEN` and refuses the run without it.

Containment, because this writes a credential to a log:

1. The app mints nothing unless `PTAH_BENCH_MCP_ROOTS` is set **and**
   `PTAH_BENCH_ISOLATED_HOME` is set **and** `os.homedir()` resolves to it. Only
   `isolatedEnv` in `host-launcher.ts` creates that combination, and it points
   the home at a throwaway temp directory. A desktop app on a real home mints
   nothing and logs nothing, not even a diagnostic.
2. The call site is the Electron app alone, not the shared
   `startCodeExecutionMcp`, so neither the VS Code extension nor the
   `cli-headless` bench host prints a credential line.
3. The app derives its log directory from the same temp home, which the
   benchmark removes when it stops the host, including on a failed boot.
4. The launcher reads the app's output one whole line at a time. A complete
   credential line is parsed and then dropped, so it never enters the output
   tail that a diagnostic quotes. `redactBenchCredentials` is the second layer:
   it strips anything from the prefix to the end of the line, which also covers
   a line that a chunk boundary cut in the middle of the token map. No token
   reaches the console, a CI log or the benchmark output.

Two failure modes also got a clear answer instead of a silent one. The launcher
now refuses the run when the token map misses any requested root, naming the
roots and no token, and the app logs one
`CodeExecutionMCP bench credentials failed: <reason>` line when it cannot issue
them, so the launcher reports the reason at once instead of waiting out its
whole boot timeout.

### Benchmark comparison

Both runs are the smoke subset on the `cli-headless` host, ubuntu-latest, in
GitHub Actions, on the same day, an hour apart. The `main` side was measured
with a throwaway pull request whose tree differs from `main` by one README
comment, because the workflow runs the smoke benchmark only for a pull request
carrying the `bench` label. The repository is public, so the minutes are free,
and the core `bench` run takes no model parameter: its suites are deterministic
tool-call questions over the MCP transport. The benchmark cost **US$0.00**.

| Measure | `main` | This branch |
| ------- | ------ | ----------- |
| `bench` exit code | 0 | 0 |
| Host exit | clean | clean |
| Hosts started and stopped clean | main, 2 polyglot, 2 lifecycle | main, 2 polyglot, 2 lifecycle |
| Gate verdict rows | 27 pass, 1 improved, **6 regression** | 28 pass, 1 improved, **5 regression** |
| Lifecycle rows matching the record | 15 of 16 | **16 of 16** |
| HTTP 401, HTTP 403 or credential error | **1** (`transport HTTP_403`) | **0** |
| Total scored tool calls | 457 | 456 |

Per-tool call count and error rate, branch against `main`:

| Tool | Branch calls / error rate | `main` calls / error rate |
| ---- | ------------------------- | ------------------------- |
| `ptah_ast_analyze` | 40 / 0 | 40 / 0 |
| `ptah_context_enrich_file` | 40 / 0 | 40 / 0 |
| `ptah_get_dependencies` | 40 / 0.025 | 40 / 0.025 |
| `ptah_get_dependents` | 58 / 0.4 | 63 / 0.45 |
| `ptah_get_symbol_index` | 40 / 0 | 40 / 0 |
| `ptah_memory_search` | 40 / 0 | 40 / 0 |
| `ptah_relevance_rank_files` | 40 / 0.725 | 40 / 0.725 |
| `ptah_search_files` | 40 / 0 | 40 / 0 |

Every tool matches except `ptah_get_dependents`, where the branch makes fewer
retries at a slightly lower error rate. Both sides pass that row inside the
gate's 0.1 margin.

**The one difference in the gate is in this branch's favour.** On `main`,
`lifecycle: ptah_code_search_symbols / large-file-1.5mib` is a regression:

```
recorded as passing, fails now: libs/mcp-bench-lifecycle/large-mib-...ts:
not found and not reported as too large; reindex: transport HTTP_403
```

That is the untokened bench client reaching `ptah_code_reindex`, which is not a
read-class tool, so the legacy read-only binding refuses it. On this branch the
bench holds a privileged credential and the same row **passes as recorded**. The
change removes an authorization failure the benchmark already had.

The five regressions this branch does report appear **identically on `main`**,
with the same tools and the same numbers: the two unscored
`ptah_code_search_symbols` suites, `ptah_relevance_rank_files` recall@10 at
-0.0313, `ptah_memory_search` hit@5 at 0.675, and `ptah_search_files`
recall_all at -0.194. They are drift against a baseline recorded on
2026-10-07, not an effect of this change. The `ptah_relevance_rank_files`
error rate of 0.725 is `unknown-coverage`: the tool returns well-formed ranked
results that the harness cannot classify. It is 0.725 on `main` as well. Each
of these deserves its own task.

Two further pre-existing failures, recorded for completeness and not addressed
here:

- The **full** benchmark aborts with `FATAL ERROR: Ineffective mark-compacts
  near heap limit` at `[native] memory native-comparison: 485 questions`, on
  `main` and on this branch alike. It happens while the native baselines are
  computed, before any MCP host starts.
- A local smoke run produced no data: every bench host died before ready with
  `ENOSPC: System limit for number of file watchers reached`, because the
  development machine's `fs.inotify.max_user_instances` is 128. No kernel
  setting was changed.

### Live test with three low-price models

Each lane made the same three tool calls and then `ptah_agent_report`. The model
ids were confirmed in `capability-seed.asset.ts` before the spawns: "Luna" is
`gpt-6-luna`, "Hydrogen" is `gemini-4-hydrogen-low`.

| Caller | Model id | `ptah_grep` | `ptah_read_symbol` | `ptah_json_validate` | `ptah_agent_report` | Authorization error |
| ------ | -------- | ----------- | ------------------ | -------------------- | ------------------- | ------------------- |
| Claude CLI lane | `haiku` tier | pass, lines 13 and 32 | pass, lines 194-213 | pass, file overwritten | accepted | none |
| Codex lane | `gpt-6-luna` | pass, lines 13 and 32 | pass, lines 194-213 | pass, file overwritten | accepted | none |
| Antigravity lane | `gemini-4-hydrogen-low` | pass, lines 13 and 32 | pass, lines 194-213 | pass, file overwritten | accepted | none |

Every probe file under `.ptah/tmp/live-*.json` is reformatted on disk, so the
write path of `ptah_json_validate` really ran for each caller. That matters
because this PR moves that tool out of the read class: a `read-only` caller can
no longer reach it, while all three lanes, which hold privileged credentials,
still can.

The first attempt of each lane passed an absolute path and met "Absolute paths
are not allowed. Use workspace-relative paths only." That rule is on
`origin/main` as well, so the lane brief was wrong, not the server. Each lane
repeated the call with a relative path and passed.

Cost of this round: **US$0.028** for Claude, with Codex and Antigravity on their
subscriptions at US$0. The benchmark and this round together had a US$5
ceiling, so the total of about US$0.03 is well inside it.
