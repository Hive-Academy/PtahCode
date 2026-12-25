# Batch 1B · Gate

## Deliverables

The four new TypeScript files are in `apps/ptah-electron/src/di/pi/`.

- `pi-gate.ts` implements the phase 1 permission table for resolved direct and deferred calls. Each turn owns a replay ledger. Each prompt uses the existing session approval sink, a unique relay request ID and a 120-second deadline. Approval covers only one invocation, including an affirmative session-scoped reply.
- `pi-operations.ts` implements the SDK argument shapes for read, bash, edit and write. The host computes file contents and replacements. Approval cards show the canonical target, version and complete before/after text. The bash card shows command, canonical cwd, timeout and user rights.
- `pi-gate.spec.ts` exercises every table cell, prompt and execution counts, simulated resolved lane/session instructions, stale input and authority, relay errors, timeout and concurrent approvals.
- `pi-operations.spec.ts` exercises real temporary workspaces, real shell descendants, output limits, synthetic environment secrets, concurrent publication and file/directory identity swaps.

## Coordinator interfaces

`checkPiHostSupport(probes?: PiHostProbes): PiHostSupport` is exported from `pi-operations.ts`. Call it independently when advertising Pi and admitting an open. Success returns `{ supported: true }`. Failure returns `{ supported: false, reason }` with one of `platform`, `python3-unavailable`, `bash-unavailable` or `proc-unavailable`. The default probes check Linux, regular executable files at both fixed paths, an open directory resolved through procfs, and the availability of the procfs children file. The synchronous preflight creates no files or processes and keeps no cached result. The kernel subreaper registration still runs before each command.

`new PiGate(current: () => PiGateAuthority | undefined, lifetime: AbortSignal, approvals: ProviderApprovalSink | undefined)` owns one admitted turn. The host supplies sessionId, threadId, generation, turnId, monotonic policy revision, existing permission mode and explicit read-only or privileged capability. Invalidate the lifetime on turn end, disable, close or worker loss. Use the open request's session-addressed approval sink.

`gate.call<T>(callId, tool, input, signal, resolve): Promise<T>` accepts bounded wire input and a host-only resolver of the final target. Resolve after the runtime verifies port ownership. The resolver must return undefined for unknown, disabled, out-of-scope or ineligible calls. Bind the existing caller and scheduling policies at resolution. Direct and deferred target execution must use the same entry point.

`createPiNativeOperations(workspaceRoots: readonly string[], options?: PiNativeOperationOptions)` returns a resolver for the four native names. Supply canonical roots from the live host record. Relative paths and bash use the first root. `PiNativeResult` is text or a shell result with output, truncated and exitCode. Worker integration must map a nonzero exit code to its tool outcome.

`PiNativeOperationOptions` has one optional host-only field, `extraExecutableDirectories?: readonly string[]`. To populate it, call `derivePiExecutableDirectories(hostPath: string, workspaceRoots: readonly string[], inspect?: (path: string) => { canonicalPath: string; mode: number } | undefined): string[]`. A supplied filesystem metadata snapshot makes selection pure. By default the function reads fresh metadata for candidates in the supplied PATH. The result contains only extra directories, in lookup order. The factory checks these again during bash preparation and immediately before launch. Only the host composition supplies this option.

`PiOperationKind`, `PiGateAuthority`, `PiInstructionCard`, `PiHostOperation<T>` and `PiPreparedOperation<T>` are exported by the gate. The latter two ports separate host validation/preview from execution. A prepared effect receives a synchronous authority check and a live abort signal. Run the check again at every delayed commit. The trusted Bridge must keep resolved values separate from worker arguments. For delegation it must verify adapter support, ownership, folder, live mode and network and revalidate the approved tuple at launch, enqueue and delayed delivery. Actual dispatcher, lane starts, session routing, SDK execution wrappers and worker IPC are owned by later integration.

## Host behavior and limits

- The Linux broker pins open parent directory descriptors through procfs, rejects links and non-regular targets, binds snapshots to file identity and version, serializes overlapping host commits and rechecks before publication. Existing files use atomic rename. New files use exclusive publication. A same-user process outside the broker can still race the final version check and rename of an existing file. Node exposes no atomic inode-conditional replacement. The tests cover malicious swaps during approval and parallel broker calls.
- The file broker supports UTF-8 regular files up to 1 MiB. Write can create missing parent directories after approval. Read supports line offset and limit. Edit matches all disjoint replacements against the original file, including overlapping-occurrence detection. The serialized invocation also has a 1 MiB ceiling.
- Bash requires Linux procfs, fixed /usr/bin/python3 and /bin/bash. Two Linux subreapers supervise bash. If the inner supervisor dies, the guard adopts and reaps its children. If the guard dies, the inner supervisor sees EOF and reaps the tree. Python starts with `-I -S` and fixed supervisor code. The command is its own argv element and goes directly into the fixed bash argv. Only the requested bash interprets it. Closing the private control pipe cancels the tree. Each invocation creates a private temporary home. Its replacement environment contains only HOME, PATH and LANG. Default command timeout is 120 seconds, maximum 600 seconds, with 64 KiB combined stdout/stderr. The approved command runs with the user's file and network rights.
- The coordinator selected Linux as the sole first-release platform. Other platforms return the platform reason. Installed Electron packaging, live SDK integration and renderer/history/worker secret checks remain unverified.

## Focused verification

Commands ran from the task worktree. All four TypeScript files passed the final checks.

- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-{gate,operations}.spec.ts` passed both suites, 89 tests after the nested-write and PATH changes. A PATH fixture initially inherited a group-writable mode and was correctly excluded; the test now assigns its intended permissions explicitly. Earlier successful runs covered 61, 66, 69, 71, 78 and 88 cases.
- `npx eslint apps/ptah-electron/src/di/pi/pi-{gate,operations}{,.spec}.ts` exited 0 with no findings.
- `npx prettier --write` on the four changed TypeScript files formatted them. `npx prettier --check apps/ptah-electron/src/di/pi/pi-{gate,operations}{,.spec}.ts` exited 0.
- `ptah_get_diagnostics` with the four absolute changed paths returned unchecked after its 45-second wait on both attempts. As a fallback, `npx tsc --noEmit --project "$cfgdir/tsconfig.json"` exited 0. The temporary config extended the Electron spec config, enabled strict checking and listed only the four changed source/spec files. The check removed its temporary config afterward.

The scoped tests ran in Node on Linux. They exercised the existing approval sink contract with fake relay responses. Live Ptah presentation and downstream launch/enqueue behavior remain integration checks.

## Linux helper death evidence

Separate fixtures sent SIGKILL directly to the outer guard and directly to the inner supervisor. In each case the fixture observed three live processes before the signal, then zero live survivors at call completion: the bash shell, its ordinary sleep child and a sleep child that had established a separate session. The direct guard death rejected the call. Inner death produced exit code 137. The test inspects the real guard's argv and environment keys. Only HOME, LANG and PATH reach it. Simultaneous loss of both subreapers is outside this single-helper-death result.

## Nested writes and executable lookup

The write card includes `foldersToCreate` in creation order. After approval, the host creates each missing component relative to the pinned descriptor of its parent, requests mode 0700 and pins the new directory before advancing. When two approvals both cover a missing folder, the first creation invalidates the competing preview. In the concurrent test exactly one file was published. A fresh call can use the now-existing directory.

Denial left the temporary workspace empty. An abort after the second of three planned directories also left it empty. Rollback works from the deepest directory up and removes only empty directories with the recorded identity. If another process populated, moved or replaced one, its entries can remain. Tests substituted symlinks at each of the three levels and observed no file or folder creation in the external target. Directory creation, identity capture and opening the descriptor are separate syscalls. An independent same-user writer can race those steps with a replacement real directory. The identity check and removal of an empty directory are also separate syscalls, as with the final version check and existing-file rename.

Bash keeps `/usr/bin:/bin` first, followed by unique canonical absolute directories outside all supplied workspace roots. The filter excludes missing entries, files, symlinks, relative/empty entries and group- or world-writable directory modes. This is a check of the directory at launch time. The approved command retains its user's filesystem rights. HOME stays private, and the helper's environment still consists of HOME, LANG and PATH. A real shell resolved and ran the Node binary from the approved extra directory; the approval card contained no extra-directory metadata.
