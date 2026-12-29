# Logic review: batches 1B (Gate), 1C (Sources), 1F (launch order)

Scope: uncommitted worktree code, read in full: `apps/ptah-electron/src/di/pi/{pi-gate,pi-operations,pi-inference,pi-consent}.ts`, `libs/backend/auth-providers/src/lib/auth/pi-model-source.ts` and the `index.ts` diff, and `git diff HEAD` of `chat-session.service.ts`. Specs were read by test name, with a few bodies. Nothing was executed (no jest, tsc or lint, per the rules).

## Verdicts

| Batch | Verdict | Blocking | Serious | Moderate |
|---|---|---|---|---|
| 1B Gate and operations | APPROVED | 0 | 0 | 3 |
| 1C Sources | REVISE | 0 | 1 | 4 |
| 1F Launch order | APPROVED | 0 | 0 | 3 |

## 1B: Gate (`pi-gate.ts`) and host operations (`pi-operations.ts`)

I found no Blocking or Serious defects. The checks I made:

- **Mode matrix.** The `decisions` table (`pi-gate.ts:25-34`) matches the plan table cell by cell.
  - `lane` and `session` default to deny in plan mode.
  - `schedule` is allowed only in yolo.
  - `forbidden` is denied in every mode.
  - Read-only capability allows only the `read` kind (`:172-178`).
  - A prompted operation with no approval sink is denied before `prepare` runs (`:175`), so nothing is prepared that cannot be approved.
- **Approval reuse.** None. `acceptForSession` is treated as a one-shot accept, `seen` rejects a replayed call ID, and the gate holds no cache.
- **Stale approval.**
  - `checkPolicy` compares session, thread, generation, turn, revision, mode and capability before and after the prompt.
  - It also takes the input snapshot and the card snapshot.
  - A mode change during the prompt therefore denies.
  - A timeout or abort during the prompt rejects without leaking an unhandled rejection. `Promise.race` attaches handlers to both branches, and `pending.throwIfAborted()` runs after the reply.
- **Files.**
  - Every symlink is refused: `O_NOFOLLOW`, an `lstat` `isFile()` check, `nlink === 1`, and the realpath-equals-path check on each pinned directory (`directory()`, `:150-176`).
  - The approved ancestor is held open and children are addressed through `/proc/self/fd/N`.
  - The version tuple includes dev, ino, ctime, mtime, size and mode.
  - A same-path `writing` lock prevents two concurrent creates.
  - A file that grows during the read is caught (`contents()`: `used !== size`).
  - New directories are rolled back on failure, and the staged file is unlinked in `finally`.
- **Bash.**
  - The environment is only PATH, HOME and LANG, and the PATH extras are filtered out of any workspace root and any group- or world-writable directory.
  - A double supervisor with `PR_SET_CHILD_SUBREAPER` kills the whole tree on abort, timeout or host death. The control-pipe EOF reaches both supervisors.
  - Output is capped at 64 KiB for stdout and stderr together, and the byte cap is re-applied after UTF-8 decoding.
  - The cwd is pinned to the approved inode, and the PATH is re-derived and compared at spawn.

Moderate findings:

1. **No hard-kill fallback for bash** (`pi-operations.ts:535-540`, `:557-581`).
   - Abort and timeout only close the supervisor's stdin (`cancel = child.stdin.end()`).
   - If the Python supervisor stalls, `reap_tree` loops until `ChildProcessError`. A task that cannot be killed (uninterruptible I/O) or a fork storm faster than the 5 ms poll keeps it spinning.
   - `'close'` never fires, so the turn hangs past `timeout` and past the user's abort. `detached: true` already makes a process group, but nothing ever calls `process.kill(-pid, 'SIGKILL')`.
   - Fix: a second timer, for example 5 s after `cancel()`, that kills the group and rejects.
2. **Partial output is lost on timeout or abort** (`:564-565`). The command is rejected as a plain error with no tail. The model gets nothing to diagnose a slow build. Fix: attach the truncated output to the error, or return it with a `timedOut` flag.
3. **Output truncation keeps the head, not the tail** (`:530-534`). Compiler and test failures print their errors last, so a 64 KiB head loses the useful part. Fix: a ring buffer that keeps the head and the tail.

Minor:
- A user decline and a policy denial both give `Pi tool call denied` (`pi-gate.ts:223`).
- The first-line tool-name regex (`:167`) matches only `browser_*`, `ptah_browser_*`, `execute_code` and `approval_prompt`. A namespaced form such as `mcp__ptah__execute_code` is stopped only if the host resolver (2D) classifies it as `forbidden`. That resolver contract must classify by resolved target, not by name.
- Symlinked in-workspace files cannot be read or edited. This is safe but surprising.
- No `fsync` before the rename in `fileOperation`.

## 1C: Sources (`pi-model-source.ts`, `pi-inference.ts`, `pi-consent.ts`)

What holds up:
- **Binding.** `bindPiModel` matches the literal origin by regex and rejects built-in IDs for the local source. Anthropic is pinned to `https://api.anthropic.com/v1`.
- **Key path.**
  - The key is read only after the grant check.
  - The lease is re-validated after the async key read and compared by identity (`pi-consent.ts:137`), so a grant revoked during the read is caught.
  - The slot comes from the record, never from model input.
  - The key must be visible ASCII.
- **Transport.** `redirect: 'error'` and `credentials: 'omit'` are set.
- **Response limits.** The response is limited to `text/event-stream`, 1 MiB per frame and 16 MiB in total. A hold-back buffer catches a key echo split across deltas.
- **Hangs and cleanup.** Every failure path I traced ends in a typed `PiInferenceError`. The timers and the `request.abort()` in `finally` stop a hung read.

Serious:

- **S1. The key-echo scan refuses ordinary output when the key is short, and nothing enforces a minimum key length.** The key check at `pi-consent.ts:349` is only `/^[\x21-\x7e]+$/` with length at most 8192. The scans run on every frame:
  - `frame.includes(key)` at `:187`.
  - `safeData.includes(key)` at `:213`.
  - `safeFrame.includes(key)` at `:244`. This one also covers the fixed `event: ` and `data: ` framing text.
  - A `local` source accepts any user-typed key, such as `x`, `local` or `1234`.
  - Scenario: the key is `x`. The first response containing the letter `x` ends the turn with `key-echo`, which tells the user their key leaked. A key such as `id` or `data` matches the JSON structure of every frame, so the chat is unusable.
  - Existing guards do not help: `EchoGuard` adds the same substring logic, and the tests use long keys (`pi-consent.spec.ts:359-415`).
  - Fix: scan for the echo only when the key is long enough to be unique, for example 16 characters or more. For shorter keys, either skip the scan and rely on the host never exposing the key, or refuse to send with a clear `key-too-short` message at consent time. Add a test with a 1-character key.

Moderate:

- **M1. A hard 600 s cap on the whole request conflicts with the local profile** (`pi-consent.ts:308`, `AbortSignal.timeout(600000)`). The local record allows 300 s for the first byte (`pi-model-source.ts:24`), and up to 4096 output tokens are allowed. At 5 tok/s, generation alone takes about 13 minutes. A slow local model that is progressing normally is cut off with `timeout` after 10 minutes even though the idle timer is satisfied. Fix: a per-source total, or drop the cap and rely on the first-byte and idle timers.
- **M2. A usage anomaly discards a completed stream.** `PiUsageObserver` throws a plain `Error('Invalid Pi usage')` (`pi-inference.ts:246-249` and the `total_tokens` check) from inside `release`. The outer catch maps it to `response-invalid`. All the text has already been streamed to the UI. A local server whose `total_tokens` includes something different, or whose `cached_tokens` exceeds `prompt_tokens`, therefore fails a good reply on its last frame. Fix: treat unusable usage as "unknown" (return undefined, flag it) instead of an abort.
- **M3. The request filter refuses legitimate keys.**
  - `boundedTree` (`pi-inference.ts:174-192`) rejects any object key named `$ref`, `$schema`, `$id`, `constructor`, `prototype` or `__proto__` anywhere in the body.
  - On the Anthropic protocol, `tool_use.input` is a record, so an ordinary call with an argument named `constructor`, `prototype` or `$schema` kills the request.
  - Tool schemas generated from zod or MCP routinely carry `$schema`, `$ref` or `$defs`. The Bridge (2D) must therefore strip or inline them. This is a contract for 2D, and it is not written down.
  - String values (source text) are not filtered, which is correct. Fix: reject only `__proto__`. Treat the other keys as plain data, and document that Bridge schemas are normalized.
- **M4. IDs are limited to `^[a-zA-Z0-9_-]{1,128}$`** (`pi-inference.ts:8`: tool-call IDs, tool names, `tool_call_id`). Some OpenAI-compatible local servers return IDs such as `functions.name:0`. One such ID in the history makes every later request fail with `invalid-request`, so the chat is stuck. Fix: allow `.`, `:` and `|`, or have the worker rewrite IDs.

Not verified for 1C: I did not run the SDK. `pi-worker.ts` sets `cacheRetention: 'none'`, `supportsEagerToolInputStreaming: false` and `maxTokensField: 'max_tokens'`. That matches the strict schemas as far as I could read `@earendil-works/pi-ai`. A real streamed turn through `preparePiRequest` is not tested anywhere I found (the `betas` and tool-streaming fields could still appear). The Anthropic-direct path to the real endpoint is untested.

## 1F: Launch order (`chat-session.service.ts` diff)

I found no Blocking or Serious defects. The change fails closed. `assertPreparationProvider` throws unless the provider that was prepared matches the provider that was admitted. It runs after `prepare` and before the adapter starts, in both `launchSdkSession` and the resume path.

For non-Pi providers behaviour is unchanged. The only differences are an extra provider lookup and an extra metadata read, and `gateAccount` still runs before admission.

Moderate:

- **F1. `activateSession` can now reject where it used to return a result** (`chat-session.service.ts`, the new `const preparationProviderId = await this.storedPreparationProvider(sessionId)`, placed before the `try` that wraps `gateAccount`).
  - `storedPreparationProvider` can throw `The stored Pi session has an inconsistent provider binding.`, and the metadata read can reject.
  - The callers (rewind, watchdog recovery) then get a rejected promise, not `{ resumed: false, error }`.
  - It is a new failure for every session, and not only Pi sessions, whenever `runtimeProfile` is set.
  - Fix: move the call inside the `try`, or catch it and return the error result.
- **F2. Agent-child and handoff starts are not covered** (`startAgentChildSession` around `:1834`, `startHandoffSession` around `:1958`). They call `gateAccount` and `launchSdkSession` without a `preparationProviderId`. With Pi active, the Claude account gate runs first and may refuse a Pi-only user. If the gate passes, `assertPreparationProvider(undefined, …)` throws `The chat provider changed during launch preparation.`, which is a misleading message. The result is fail-closed, but it should be a deliberate refusal. Phase 3 may own this. It is only a join if later work cannot pass the identity in.
- **F3. A Pi session whose stored binding needs repair** (`restored && !restored.ok` returns `undefined`). The Claude account gate then runs for a Pi session, and the later assertion throws the "provider changed" message. It is safe, but the message is wrong, and the gate may have run with side effects. Fix: return a distinct "needs repair" marker and surface a repair message.

Tests: `chat-session-provider-profile.spec.ts` covers a skipped gate for Pi, a workspace switch during admission, and a repair-needed history load. It has no test for the F1 rejection or for F2.

## Failure modes, summarised

| Mode | Where | Severity |
|---|---|---|
| Short key makes the echo scan abort normal replies | `pi-consent.ts:187,213,244,349` | Serious |
| Bash survives cancel if the supervisor stalls | `pi-operations.ts:535-581` | Moderate |
| 600 s whole-request cap vs a 300 s first-byte allowance | `pi-consent.ts:308` | Moderate |
| Usage anomaly aborts a complete stream | `pi-inference.ts:246-281` | Moderate |
| `$ref`, `$schema`, `constructor` keys refused | `pi-inference.ts:174-192` | Moderate |
| ID character set too narrow | `pi-inference.ts:8` | Moderate |
| `activateSession` now rejects early | `chat-session.service.ts` (`activateSession`) | Moderate |

## What I did not verify

- Linux-only behaviour of the bash supervisor (subreaper, `/proc/thread-self/children`, fork-storm timing). I read it but did not run it.
- The real Electron `utilityProcess` and `fetch` behaviour, including proxy handling for loopback.
- The key-rotation and consent revocation wiring in the host (2D). I only checked that the lease is re-validated after the key read.
- The Anthropic and local servers' real SSE shapes, and the full SDK request shape through `preparePiRequest`.
- The rest of `chat-session.service.ts` (I read only the diff and its direct neighbours), and `pi-history.ts`, `pi-runtime.ts` and `pi-worker.ts` beyond a grep.
