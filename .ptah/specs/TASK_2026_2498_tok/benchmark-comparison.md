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

### Navigation benchmark with Claude Haiku, branch against `main`

The core `bench` run takes no model, so it cannot answer "does the agent still
use the tools well". The repository's one agent benchmark that does is the
navigation harness of TASK_2026_2320_15a6 (round 7, PR #1493): 8 navigation
tasks over a pinned corpus, with `haiku` hardcoded in `stage2.mjs`. The
`ptah-haiku` arm runs them through Ptah's own chat on an isolated desktop
instance, so it measures the tool surface this pull request changes.

Both sides ran here, one after the other, on 2026-12-16:

- Branch side: this worktree at `544a8de524`.
- `main` side: the `bench-baseline` worktree, detached at `95bed7316e`, which is
  this branch's merge base with `main`.
- Same corpus on both: `git archive cd25c1cac` made into its own git repository,
  14,247 files, and both instances indexed it to the same 50,718 code symbols.
- Each instance is isolated: its own HOME, XDG, settings and database under
  `.ptah/tmp/live-test-home`, launched through Playwright `_electron`. The
  user's own app (PID 53504, port 51820) stayed alive and untouched.

| Measure | `main` | This branch |
| ------- | ------ | ----------- |
| Correct answers | **8 of 8** | **8 of 8** |
| Tool calls | 10 | 12 |
| Calls by class | `ptah` 10 | `ptah` 12 |
| Tool errors | **0** | **0** |
| HTTP 401, HTTP 403 or authorization refusal | **0** | **0** |
| Wall time, 8 tasks | 116 s | 114 s |

Both sides used the same four tools, and nothing else: `ptah_grep` (4 against
5), `ptah_read_symbol` (4 against 5), `ptah_ast_analyze` (1 against 1) and
`ptah_search_files` (1 against 1). No tool was refused, and no answer needed a
native fallback.

The one per-task difference is noise, not degradation: on `main` the model
answered `concept-clamp-read-tail` correctly with no tool call at all, and on
the branch it used two. Both are correct rows.

Weighted tokens are **not** comparable between these two runs and are left out
of the table. The branch instance was restarted once, so its arm ran against a
warm prompt cache (43k cache write, 727k cache read, 134k weighted), while the
`main` arm wrote its cache fresh (189k cache write, 577k cache read, 303k
weighted). That is a cache state, not a product difference.

Two notes on method, for anyone who repeats this:

- The committed harness links only the Codex login into the isolated home. The
  Claude arms also need `~/.claude/.credentials.json` linked there, or
  `chat:start` cannot authenticate. A symlink is enough, and no secret is
  copied anywhere.
- `stage2.mjs` takes 0-based inclusive task indices, so the full set is
  `ptah-haiku 0 7`. The `1 8` of the round-7 header skips task 0 and then
  throws on an index past the end.

This run also confirms the containment claim of the Electron credential change
in a real app run: the branch build started its MCP
(`CodeExecutionMCP server started on http://localhost:51821`) and logged **zero**
`bench credentials` lines, in the console output and in every log file under
its home, because `PTAH_BENCH_MCP_ROOTS` was not set.

Cost of this round: **US$0.42** of Claude usage, priced at the
`claude-haiku-5-5` list rate in `anthropic-rate-card.ts`. That covers the two
8-task arms, a first 7-task pass on the branch that an app exit cut short, and
one authentication probe. It is an upper bound: a turn under 100k context bills
at the low-context tier, which is about five times cheaper.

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
subscriptions at US$0.

### Navigation benchmark, round 3, at the current head

Round 2 above measured the branch at `544a8de524`. Three commits landed after
it, and two of them change the Electron bench credential path
(`1054d91ded`, `93d36c96f2`). Round 3 repeats the pair at the heads that
matter now:

- Branch side: this worktree at `93d36c96f2`. The built app under
  `dist/apps/ptah-electron` was produced at 22:03 on 2026-12-16, after the
  production commit `1054d91ded` (22:02:43). The last commit is test-only, so
  the build matches the head.
- `main` side: the `bench-baseline` worktree, detached at `95bed7316e`.
- Same corpus, same isolated homes and the same `ptah-haiku` arm as round 2.

| Measure | `main` | This branch |
| ------- | ------ | ----------- |
| Correct answers | **8 of 8** | **8 of 8** |
| Tool calls | 13 | 11 |
| Calls by class | `ptah` 12, `native` 1 | `ptah` 11 |
| Tool errors | **0** | **0** |
| MCP calls the server logged | 12 | 11 |
| `callerKind` on every logged call | `session` | `session` |
| HTTP 401, HTTP 403 or gate refusal | **0** | **0** |
| Wall time, 8 tasks | 111 s | 118 s |
| Output tokens | 8,129 | 8,253 |
| Cache read tokens | 616,860 | 553,002 |
| Cache write tokens | 187,194 | 208,170 |
| List-price equivalent, 8 tasks | US$0.3364 | US$0.3568 |
| List-price equivalent per task | US$0.0420 | US$0.0446 |

Tools used, branch against `main`: `ptah_grep` 5 against 6,
`ptah_read_symbol` 4 against 3, `ptah_ast_analyze` 1 against 1,
`ptah_search_files` 1 against 1. The `main` side also used
`ptah_lsp_references` once and the native `Read` once; the branch side used no
native fallback. Both error logs hold the same pre-existing lines
(`task-specs` fingerprint, `child-process-gone`), and neither holds a
credential error.

The cost difference between the two sides is cache state, not model work. Round
2 measured the branch at US$0.1642 and `main` at US$0.3350 with the same price
table, because the branch run met a warm prompt cache. Output tokens, which the
cache does not change, differ by 1.5 percent between the sides in round 3.

### Long runs and token problems

A short run cannot show that a credential survives a long one. The evidence for
that is the smoke `bench` job on the branch head (run 49896756751, job
153772299796): **51 minutes 58 seconds**, 5 hosts started and stopped clean, 456
scored tool calls over the real HTTP transport, and **no HTTP 401, HTTP 403 or
credential error in the whole log**. The `main`-side job (run 49811845299, job
153470684662) holds **2 `transport HTTP_403` lines** in the same suite.

### Total live spend

| Round | Cost |
| ----- | ---- |
| `bench` smoke comparison, both sides, in GitHub Actions | US$0.00 |
| Live tool test, three low-price models | US$0.028 |
| Navigation benchmark with Haiku, round 2, both sides | US$0.50 |
| Navigation benchmark with Haiku, round 3, both sides | US$0.69 |
| **Total** | **about US$1.22** |

The ceiling for the whole task was US$5. Every figure is the list-price
equivalent of the recorded token counts (Haiku 5.5: US$1.00 input, US$5.00
output, US$0.10 cache read, US$1.25 cache write, per million tokens). The
account is a Max subscription, so the benchmark was not billed per token. The
round-2 figure is recomputed here with the same price table as round 3; the
earlier note of US$0.42 used a slightly different table.
