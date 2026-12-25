# Pi native tool review

Reviewed `fab80b71cd..a89464e3b4` at the clean tip against the installed Pi 1.10.0 code. Electron paths below are relative to `apps/ptah-electron/src/di/pi/`. SDK paths are relative to `@earendil-works/pi-coding-agent/dist/`.

**Recommendation — fix the target, cancellation and output issues before shipping.** The eight findings below come from source inspection. The Linux test results at the end cover the normal paths and do not reproduce these edge cases.

## High

### 1. Pi can operate on a different filename from the one on the card

`pi-operations.ts:134–146`, `pi-worker.ts:312–326`, SDK `core/tools/path-utils.js:42–47`, `utils/paths.js:6,100–104`, `core/tools/write.js:31,47`

The host checks the literal canonical filename. Pi replaces several Unicode spaces with ASCII spaces even in absolute paths. With `June\u00a0report.txt` and `June report.txt` in the same folder, a write approved against the first file overwrites the second. Its contents never appeared in the preview. Read and edit use the same normalization. This requires no concurrent filesystem change.

**Smallest fix** — reject canonical targets containing characters Pi would rewrite, including in parent components, before presenting the card. Add a two-file test that checks which file changed.

### 2. Switching to plan mode leaves a running shell active

`pi-composition.ts:356–369,446–457,821–825`, `pi-runtime.ts:736–741`, `pi-worker.ts:193–202,324`

The mode signal reaches the gate only. Once the gate returns approval, a shell can keep running through a change reported as effective immediately. For example, a build that generates files after a long compile can still write them in plan mode. The host accepts its eventual completion. The existing mode round-trip test at `pi-composition.spec.ts:1486` changes mode while approval is pending.

**Smallest fix** — keep the originating mode signal attached to approved non-read calls through completion. On revocation, close the call once and send the existing per-request refusal so RunningTool aborts. Remove the listener on every terminal path. Preserve admitted reads.

### 3. A turn timeout can strand an ordinary shell during shutdown

`pi-runtime.ts:915–920,947–959,1090–1092`, `pi-protocol.ts:401–409,450–464`, `pi-isolation.ts:99–108`, SDK `core/tools/bash.js:78–81`

If the turn timer fires while a parallel host reply awaits a transport ACK, stop removes the listener before queuing close. Only the ACK handler can advance that queue. The worker never receives close, so its abort handler never runs. Two seconds later the host kills only the utility process. On POSIX Pi itself starts the ordinary shell in a separate process group. A foreground build can continue after the timeout, with its SDK timer gone. No deliberate process detachment by the command is involved.

**Smallest fix** — keep the listener draining ACKs until exit for timeout and other graceful shutdown paths, as cancellation already does. The closing check already suppresses application messages. Test with an outstanding ACK and a live shell. A completely unresponsive worker would still need independent process-tree cleanup.

## Medium

### 4. The new output path inherits a short-key exception

`pi-composition.ts:264–272,719`, `pi-consent.ts:363–367`, `pi-runtime.ts:485–499`, `pi-worker.ts:338–340`, `pi-history.ts:1052–1056`

A local provider may use a short stored key, as explicitly tested in `pi-consent.spec.ts:359–376`. A 12-character local token appearing alone in tool text passes unchanged through the host filter, chat completion, model continuation and history filter. The 16-character threshold predates this change. The new toolDone route therefore cannot guarantee redaction of every stored key.

**Smallest fix** — distinguish local placeholder values from real credentials explicitly and protect real credentials regardless of length, or enforce a minimum for stored secrets. Keep the normal-frame test for local placeholders and add a tool-output test for a short real credential.

### 5. Redaction can change an approved path or cwd

`pi-composition.ts:191–194,446–457`, `pi-runtime.ts:738–741`, `pi-worker.ts:305–324`

The gate now returns execution parameters through a string previously used for display output. If an absolute workspace path contains a protected value, redaction substitutes `[redacted]` in the JSON before execution. A write can create a new directory under that substituted name, or bash can fail because the substituted cwd does not exist.

**Smallest fix** — fail the native approval if redaction would change its serialized parameters. Keep redacting actual tool output separately.

### 6. The edit preview and Pi disagree on line endings

`pi-operations.ts:100–119,153–159`, SDK `core/tools/edit.js:117–126`, `core/tools/edit-diff.js:9–18,258–264`

On an unchanged LF file, replacing `a` with `b\r\nc` previews CRLF but Pi writes LF. On a CRLF file the host can reject a multiline LF match that Pi accepts, and Pi can insert CRLF where the preview counted LF. This can also invalidate the host's final byte count. Exact matching wins before fuzzy matching in the SDK. I found no general fuzzy fallback overriding a unique exact match on ordinary unchanged LF text.

**Smallest fix** — use Pi's BOM and newline handling for the preview and size check, requiring unique exact matches in that normalized representation. Cover both directions of line-ending conversion.

### 7. The Windows CI environment assertion omits forwarded variables

`.github/workflows/ci.yml:549–553`, `pi-isolation.spec.ts:27–45`, `pi-protocol.ts:102–112`

The new selector includes the isolation suite. Its exact key list adds only SystemRoot on Windows. On a runner with ProgramFiles, ComSpec or PATHEXT populated, the implementation returns additional keys and the test fails. The linked-parent fixture in `pi-composition.spec.ts:594` also creates a directory link without specifying a directory type, which defaults to a file link on Windows.

**Smallest fix** — include the populated Windows allowlist entries in the expected keys and keep the synthetic secret exclusion. Use a Windows junction for directory fixtures at `pi-composition.spec.ts:155,594,601`, as in `pi-operations.spec.ts:22`.

### 8. Journal fixtures fail when the macOS temp path is an alias

`pi-history.spec.ts:34–37`, `pi-worker.spec.ts:713–716`, `pi-history.ts:970–978`, `.github/workflows/ci.yml:551–553`

With TMPDIR under `/var/folders` resolving to `/private/var/folders`, the fixtures pass the noncanonical temp directory directly into PiHistory. The constructor rejects it as unsafe before any journal assertion. This depends on the runner's TMPDIR spelling.

**Smallest fix** — wrap the two mkdtempSync results in realpathSync before deriving journal paths. Keep the production canonical-directory check.

## Other checks

- **Credits and ordering.** By inspection, worker reservations include pending registrations. Approval retains the same request until the final result or refusal. The host deletes the running call on toolDone or expiry, ignores a late completion for a known closed request and re-arms idle monitoring. The worker waits for calls and reservations before normal settlement. Cancellation releases local waiters and the host drains entries. I found no separate double release or four-credit overflow in the normal FIFO paths. See `pi-worker.ts:128–160,220–256,772–781,834–836`, `pi-runtime.ts:436–438,477–500,512–534,579–583,777–784` and `pi-isolation.ts:524–535,568–583`.
- **Arguments and results.** Both raw argument reads precede the first asynchronous yield. The strict small edit conversion agrees with `pi-tools.ts:233–249`. Native successes and exceptions both wait for the host reply. The worker discards SDK details. The Linux worker tests exercise real shell timeout, cancellation and refusal with children. Disabling Pi invokes retirement and runtime disposal, distinct from a mode change.
- **Scope and portability.** The host resolves existing links and checks the canonical target against roots, including absolute cross-drive relative results. I found no additional ordinary-path defect in the connection store, history mode handling or skill reader. Windows filesystem and process behavior remain unverified here.
- **Environment and offline behavior.** The worker reconstructs an allowlisted environment, carrying PATH and Windows shell lookup values. Pi prepends its bin directory. The worker and shared CLI base set both offline flags (`pi-protocol.ts:95–101`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:426–429,492–495`). I read the SDK startup checks. I did not capture network traffic or run the CLI lane.

## Verification run

Linux, focused Jest with `apps/ptah-electron/jest.config.ts`, `--runInBand --coverage=false --runTestsByPath`. **295 tests passed across 8 suites** covering worker, runtime, operations, history, connection, composition, isolation and tools. No macOS or Windows execution, CI run or type-check. No source edits.
