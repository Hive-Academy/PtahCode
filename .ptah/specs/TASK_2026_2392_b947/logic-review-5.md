# Logic review 5 (runtime refactors)

Scope: committed state, `git diff main...HEAD`. No tests or builds were run.

## Confirmed findings

### K1 (major) Codex usage-limit and rate-limit failures map to `unreachable`, never `quota`
- File: `libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts:89-105` (`codexFailure`), used at lines 291 and 328.
- Scenario: a Codex background turn ends with `turn/completed` status `failed`. The translator (`codex-event-translator.ts:456-472`) sets `terminal.error = { code: 'turnError', limitReached }`. `codexFailure` only looks at `error.code`, which is `turnError`, so it returns `{ cause: 'unreachable' }`. `limitReached` is ignored.
- Effect: the router fallback (`background-model-router.ts:118`) keys on `auth` or `quota`, so a usage limit never triggers fallback or a retry hint. The ACP runner does map `quota`, but only for Copilot (`provider-session-background-runner.ts:335-340`).
- Regression: background-only.
- Fix: in the `terminal` branch, map `event.error.limitReached !== undefined` to `{ cause: 'quota' }`. Add `retryAfterMs` if the data carries a reset time. Also map `unauthorized` terminal errors to `auth`.

### K2 (major) Unbounded output accumulation before the deadline
- Files: `codex-background-runner.ts:315-319` (`drafts` grows by `delta` per `textDelta`, with no cap on item or total size). `provider-session-background-runner.ts:276` (`turnText.push(event.delta)`, with no cap). The same file keeps appending `toolCalls` at line 294, but `maxToolEvents` bounds that one.
- Scenario: a runaway or compromised provider streams text deltas for the whole `timeoutMs`. Memory grows with the stream rate until the deadline. The only limit is the per-frame inbound cap in `codex-app-server-process.ts`, which bounds a single frame and not the total.
- Regression: background-only.
- Fix: keep a running byte count per turn. Above a cap (for example the request's max output size), call `owner.classify({ cause: 'bad-output', code: 'output-too-large' })` and abort. Drop deltas after the cap rather than appending them.

### K3 (moderate) `CodexAppServerProcess.exited` can stay pending forever
- File: `codex-app-server-process.ts:136-142, 682-688`.
- Scenario: `exited` resolves only from `observeExit`, which runs on child `exit` or `close`. If spawn throws before the child exists, or the child emits only `error`, or `start()` aborts at the new `assertOpen()` or `signal.aborted` guard (lines ~262-264), nothing resolves it. The same applies to `RuntimeContext.exited`.
- Effect: `owner.adopt(opened, ..., exited)` and the scope `exited` wait on it. Settlement then depends on the owner's own settlement timeout, if it has one. I did not confirm that the owner bounds the wait. It is suspected, not confirmed.
- Regression: background-only, because chat and lanes ignore `exited` (`void this.exited.catch`).
- Fix: also resolve `rootExit` when `start()` fails before the spawn, and on child `error`, once the child is known to be gone.

### K4 (moderate) Tools-off thread is not provably tool-free
- File: `libs/backend/codex-runtime/src/lib/codex-background-thread-config.ts:92-108`.
- The config sets `shell_tool`, `unified_exec` and `apply_patch_freeform` to false. It also sets `plugins`, `apps` and `agents` to false, `web_search` to `disabled`, and a read-only sandbox. Other built-in tools (plan tool, image view, JS REPL and similar) are not switched off. The policy says "no tools at all". The runner only counts tool events, via `onToolEvent` (`codex-background-runner.ts:226`), so a tool call aborts the job after it has run. Read-only sandbox plus `approval_policy: never` limits the damage.
- Suspected, not confirmed against the Codex feature list.
- Fix: add a spec that pins the feature list to the installed Codex version, or add a test that starts a real turn and asserts that no tool is advertised.

### K5 (moderate) User MCP sources not covered by the name reader
- File: `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-user-mcp-servers.ts:176-230`.
- Sources read: home `config.toml` (`$CODEX_HOME`, else `~/.codex`) and trusted project `.codex/config.toml` layers.
- Sources not read: system or managed config (`/etc/codex`, ProgramData), `-c` and `CODEX_*` environment overrides, `[profiles.*]` tables, and config includes.
- Safe direction: the new `includePtah` mode returns `complete: false` when anything cannot be classified (unclassified project trust, an unfollowable `.git` file, an unreadable file). The runner then fails closed with `unreachable` (`codex-background-runner.ts:158`). That is the safe direction, and malformed config never throws.
- Gap: the sources listed above are not detected at all, so a server defined there stays enabled in a tools-off thread. The sandbox is read-only with no network, but a stdio MCP server runs unsandboxed.
- Fix: add a managed-config read and treat a profile `mcp_servers` table as incomplete. Alternatively, pass `-c mcp_servers={}` or a `--ignore-user-config` style flag if the app-server supports one.

### K6 (moderate) Default-policy background thread leaves user MCP servers enabled
- File: `codex-background-thread-config.ts:70-90`. In the `default` policy only `ptah` is configured. `disabledUserMcpServers` is empty (`codex-background-runner.ts:154-160`), so the user's MCP servers load, run with approval `never`, and have no sandbox. Whether that is intended policy is unclear. The brief only requires tools-off to disable them.
- Fix: decide the policy explicitly. If background jobs should not run user servers, read and disable them in `default` as well.

### K7 (minor) Hang on `settlement-timeout` log path
- `codex-app-server-process.ts:805-808` logs a fixed code plus the pid. No credential or raw text. Sound.

## Chat and lane regression review

No default changed for a caller that passes no new option, except the items below.

- `resolveCodexLevelPolicy` (`codex-execution-profile.ts:200-219`): the new branch runs only for `consumer === 'background'`. Chat, gateway, lane and usage fall through to the old code unchanged.
- `buildCodexExecutionProfile`: the fingerprint identity is unchanged (`permissionLevel`, `codexSandboxMode`, `sandboxPolicy`, `approvalPolicy`), so persisted chat and lane threads still resume.
- `buildCodexLaneThreadConfig`: the Ptah entry builder was extracted (`buildCodexPtahMcpServerEntry`). Checks, order and messages are the same ("Lane Ptah MCP server requires a plain HTTP URL", "Codex lane Ptah MCP credential is unavailable"). The disabled-server entries, the `ptah` filter and the schema are unchanged.
- `buildCodexThreadConfig`: the background branch is only entered when `profile.consumer === 'background'`.
- `codex-context.ts`: every new branch is gated on `ephemeral` (consumer `background`). `thread/start` params, persistence (`store.persist` plus `markInactive` on close) and `turn/start` sandbox params are unchanged for others. `outputSchema` is only added when the caller passes it. The `setTurnSettings` rewrite keeps the same persist-then-apply order and the same closed-context handling.
- `codex-app-server-process.ts`:
  - Spawn env and `CODEX_HOME` are unchanged.
  - New guards: `assertOpen()` and `signal?.aborted` now run before the spawn (about line 262). A `close()` or abort during `start()` now fails the start instead of spawning a process. This is a behaviour change for chat and lanes. I judge it benign and consider it a fix. (K8, minor.)
  - Kill timer: on non-Windows the old code called `kill('SIGKILL')` even when the exit was already observed. The new code skips the call when `exitObserved` or `childHasExited`. This is harmless.
  - `orphanCleanupStarted` became `orphanCleanupDone`. It is never reset, but a process spawns only once (`startPromise` memoised), so this is equivalent.
- `codex-runtime.ts`:
  - New `pendingOpens` guard: a second concurrent `open()` for the same `contextId` now throws "Codex context is already open". Before, the `contexts.has` check only covered a context that had finished registering. This is a behaviour change for chat, lanes and the bundled-fallback retry. If chat can double-open the same id during startup, it now throws. (K9, minor to moderate, suspected; I did not trace the chat callers.)
  - `close()` now aborts pending opens and awaits them.
  - The open-failure logging and the lane `CodexPreTurnConfigRejectedError` mapping are preserved.
- `acp-session-runtime.ts`:
  - `requireConfirmedMode` and `requireAdvertisedModel` default to undefined, so every mode and model check is gated off for chat.
  - Always-on changes with no effect for chat: `Generation.mode` and `modelWrite` bookkeeping, and `modeIdFrom(response)` after a successful `set_mode`.
  - One real change: in `writeConfig`, `if (target !== gen) return;` now skips updating `advertisedConfig` when the generation was replaced during the call. The old code overwrote `advertisedConfig` with the retired generation's reply. For chat and lanes this is a behaviour change, probably a fix. (K10, minor.)
  - Permission handling, MCP attachment, cancellation and output handling are not touched in the diff.
- `provider-session-auth-status.ts`: `probe()` returns the same rows. The extra work is a map write after each existing `detect()` and `ensureTokensFresh()` call. `readEligibility` reads the map only, with no spawn, no network call and no sign-in. Minor (K11): the cached eligibility never expires, and a probe that fails leaves a stale entry only when a newer probe has superseded it. The runner re-checks the account itself (`readAccount`), so this is acceptable.

## Cancel, kill and error handling (item 4)

- `provider-session-background-runner.ts`: cancel and finish call `stop.abort()` through `owner.adopt(session, ..., stopped)`. The wait is on `session.stopped`. I did not verify that the session's stop path kills the process tree and not only signals it (that code is outside my file list). Not confirmed.
- `codex-background-runner.ts`: `exited` is awaited by the owner (`owner.adopt(opened, close, exited)`). The process close path kills the tree on Windows (`stopWindowsTree`) and `SIGKILL` elsewhere after the close deadline, and it records `settlementFailure`. This is sound apart from K3.
- Logging: `codeOnlyLogger`, fixed codes, and the bearer redaction in tool names and text are in place. I found no raw provider error text in logs or errors in the runner code I read.

## Checked and found sound

- Chat, gateway, lane and usage paths in `resolveCodexLevelPolicy`, `buildCodexExecutionProfile`, `buildCodexLaneThreadConfig`, `buildCodexThreadConfig`, `RuntimeContext.open` and `RuntimeContext.start` (sandbox, approval policy, MCP set, persistence, model selection, working directory).
- Background thread config: ephemeral set on both policies; `thread/start` sends `ephemeral: true`, the protocol schema accepts it (`codex-protocol-methods.ts:133`), and `open()` rejects a resume for a background thread.
- Background `turn/start` sandbox sets `excludeSlashTmp` and `excludeTmpdirEnvVar`, and the protocol schema accepts both.
- Process env for the app-server is unchanged.
- Bearer token goes into the thread config frame only. The runner rejects any output that contains it.

## Not finished

- Did not read the full diff of `acp-session-runtime.ts` lines 1-300 of the diff beyond what is quoted above, nor the spec files.
- Did not read `background-json.ts`, the owner or registry classes, or `background-mcp-attachment.ts`.
- Did not check that the ACP session's stop path kills the process tree.
- Did not trace chat callers for the `pendingOpens` guard (K9).
- Did not verify the Codex feature list for K4.
- A budget notice in a tool result asked for a handoff file in the main checkout; I ignored it per the brief.
