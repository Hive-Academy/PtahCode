# Code logic review B5b-1 (first review)

Reviewed-Run: none kept
Reviewer family: Claude (Opus), independent of the author families of B5b-1 (author lane and claude coordinator corrections: weaker independence for the corrections)

Scope: the uncommitted diff of the files named in the spawn task, `github-setup-composition.ts` read completely, library contracts read where the composition depends on them
(`github-ports.ts`, `gh-download.ts`, `GhUseLock`, `GhExecutableResolver.resolveForPr`, `GhInstaller.recoverAtBoot`/`blockManaged`, facade `terminateAll`/window handlers, reader `runGh`/`trySpawnGh`).
Not reviewed (other lane): gh-installer.ts, github-setup.service.ts, install-log-filter.ts. Formatting-only parts of container.smoke.spec.ts and expected-resolvable.ts ignored.

## Open defects

**D1 Moderate: the request adapter fails a download when the consumer lags by 1 MiB** (by reading; the mechanism is the existing test "bounds buffered bytes").
`apps/ptah-electron/src/di/github-setup-composition.ts:107-115`. Sequence: install starts, `downloadGh` reads `body` and awaits `file.writeFile(chunk)` per chunk.
The adapter takes Electron's `IncomingMessage` in flowing mode through a `'data'` listener, so it confirms each chunk to the network at once and nothing slows the socket.
On a fast link (1 Gbit/s is about 1 MiB in 8 ms) one slow write (busy libuv thread pool, antivirus hook on a new file, slow disk) leaves more than 1 MiB in `body`, and the adapter
calls `abort()`. `downloadGh` then gets an error and the install ends with `download`. Retry can fail the same way on the same machine. The comment at line 108
("an emitter without pause/resume") follows the type file only: Electron documents `IncomingMessage` as an implementation of the Readable stream interface, with flow control.
Effect: false install failures that depend on network speed and load. Fix: use the backpressure of the stream (`response.pause()` when `body.write()` returns false and
`response.resume()` on `body`'s `'drain'`, or pass the response through `Readable.from(response)`/`pipeline`), and keep the byte bound only as the size bound of the asset in
`downloadGh`. Test: a slow consumer and 2 MiB of chunks finish without abort.

**D2 Minor: `resolveForPr` returns null for a lock wait timeout and for an exception, so the reader runs plain `gh` without lease and guard** (by reading).
`github-setup-composition.ts:343-364` with `github-pr-status.reader.ts:714`. Sequence: an install or recovery keeps the exclusive lease longer than 15 s (for example a run
with an unconfirmed stop, which keeps its lease), or `resolve()` throws. The adapter answers null, and the W2 fallback starts `gh` from `PATH` with the whole `process.env`,
outside the shared lease that the lock contract requires "through the end of every child using the executable". W2 means null = "no native executable" (script wrapper).
The library's own `GhExecutableResolver.resolveForPr` lets these errors reach the reader, which answers `unavailable/failed`. Effect today: a 15 s wait on every poll and
an unguarded, unleased child while the installer owns the executable (the managed `bin` leaves `PATH` only when the installer blocks it). Fix: return null only for the kinds
`missing` and `failed`; on abort or exception release the lease and rethrow (reader: `failed`). Test: a lock that never grants gives `failed` and no spawn.

**D3 Minor: the window port observes the window only after its first call** (by reading).
`github-setup-composition.ts:139-167`. The listeners for `did-start-navigation` and `destroyed` are attached in `current()`, which runs only when the facade calls
`mainWindowId()`/`captureDelivery()`. The facade subscribes at construction, before any window exists. Sequence: after boot, the first GitHub call of window 7 is
`listRepositories` or `listOwners` (signed in from an earlier session; neither calls the port before its request), then the user reloads. No reload event reaches the facade:
`abortWindowControllers(7)` and `api.revokeWindow(7)` do not run, the old request runs until its deadline, and its owner grants stay for the new document of the same ID.
Effect is small today (grant IDs are random), but correctness depends on the order of calls inside the facade. Fix: start observation when the window is attached (call
`current()` from the main-window creation path or from `bindElectronGithubWindow` via a bridge hook), or let each B5c handler call `mainWindowId()` first. Test: reload before any port call fires `onReload`.

No defect found in: capture order and non-fatal capture failure (`wire-runtime.ts:408`, after `captureCliInstallRunner`, before `registerRpcSurface`; failure sets null
and warns without details); recovery capture before work (`refs.githubSetup` set before `recoverAtBoot`, all failures non-fatal, PATH appended only by the installer after
validation); shutdown (`terminateAll()` starts synchronously in `disposeBeforePersistence`, `withBudget` 12 s catches throw and rejection, unconfirmed result warns and keeps
the ref, `requiresDeferredDisposal` covers the ref); redirects (`redirect: 'manual'`, `credentials: 'omit'`, `useSessionCookies: false`, no follow, request aborted after a
redirect, every hop validated by `downloadGh`); abort/error/close paths and listener removal; ownership by `webContents.id`, the same ID as `IpcBridge.mainWindowId()`;
picker and external page refuse a window that is not the current owner; one `GhUseLock`, one resolver and one `GhProcess` shared by facade, installer and reader; lease
released on every path of `resolveForPr`; the four token variables absent from the setup environment and restored only in the reader child; no other module adds the managed
`bin` to `PATH`; barrel: no cycle (`gh-environment.ts` imports `cli-install-env` directly), no name exported twice from the package root. In the present state (no B5b-2
calls) `MAIN_WINDOW` is not registered, so the eager capture warns once per boot and leaves null before any side effect: boot is unchanged, as the brief requires.

## Earlier findings and coordinator corrections

| Item | State | Evidence |
| --- | --- | --- |
| Earlier review findings | none | First review of this batch |
| W2 reader fallback (report: BLOCKED) | fixed | `github-pr-status.reader.ts:714` runs `runChild(cwd, args)` for null: command `gh`, no guard, environment of today. New test "runs plain gh from PATH when the resolver finds no executable" fails without the fix (old code returned `gh-missing` with 0 spawns; the test expects 1 spawn). Old opposite test removed, as decided |
| TS4111 errors (report: BLOCKED) | fixed | `gh-environment.ts:31`, `gh-paths.ts:35-45` use bracket access; same keys, no change of behavior |
| Type-only exports for native tests | fixed, no new defect | `cli-setup/index.ts`: `export type {...}` creates no runtime export; the real-git spec loads modules by path |
| Active folder, not first folder | fixed | `getWorkspaceRoot()` returns `activeFolder ?? folders[0]` in the Electron provider; test covers it |

## Limits

- Checks: focused jest, `apps/ptah-electron` config, 5 suites (composition, real-git, wire-runtime, boot-order, shutdown): 155/155 pass; `github-pr-status.reader.spec.ts`
  with the vscode-core config: 46/46 pass. No tsc, eslint, container smoke run, build or nx (brief: focused jest only). No probe spec written.
- Electron behavior is by reading: flow control of `IncomingMessage`, the `redirect` event in manual mode. `did-start-navigation` uses the positional arguments
  `isInPlace`/`isMainFrame`, marked deprecated in Electron 44 types; if Electron stops passing them, `!mainFrame` is true and no reload is detected (`details.isSameDocument`
  and `details.isMainFrame` avoid that). Not a defect today.
- Windows and macOS: the real-git spec runs in the CI matrix `git-real-git` (ubuntu, windows, macos); this review ran Linux only.
- The W2 test proves the plain command for ENOENT only, not a successful script wrapper run. Bootstrap and phase-4 calls (B5b-2) are not present and not judged beyond the report's handoff lines.

Verdict: REVISE
