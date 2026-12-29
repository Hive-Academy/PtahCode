# B2a process rules and resolvers

Added gh-paths.ts, gh-environment.ts, gh-process.ts, gh-executable-resolver.ts, git-executable.ts and their five .spec.ts files under libs/backend/cli-agent-runtime/src/lib/github-cli/.

## API for B2b, B3 and B4

- Create one host-lifetime `lock = new GhUseLock()` and one `processes = new GhProcess(spawner, { lock })`. Share both with the gh and Git resolvers.
- `ghPaths(platform?, env?, home?)` returns `{ root, bin, executable }`. B2b owns private directory creation and validation. On Windows, stage the native binary under an .exe name before probing it.
- `executableGuard(path, platform?)` reads the native executable header and captures its canonical path, size, mtime, device and inode. It throws on refusal.
- `ghEnvironment(env?, platform?)` returns the complete setup environment. The process port sanitizes it again at dispatch. Git receives the fixed HTTPS protocol restriction.
- Construct `new GhExecutableResolver({ processes, lock, cwd, env?, platform?, managedPath?, timeoutMs? })` and `gitExecutable(options)`. Pass an existing absolute tool root or a directory created for the run as cwd.
- Acquire `lock.acquireShared(signal)` before `resolver.resolve({ signal })`. Pass the ready result's path and guard to every launch. On an actual launch's definite ELAUNCHGUARD non-start, invalidate and resolve once more under the lease. Version probes handle that retry internally.
- B2b takes `lock.acquireExclusive(signal)` around replacement and recovery. Probe under that lease directly. Call `resolver.invalidate()` on install or explicit refresh. Use `resolver.setManagedBlocked(true)` on recovery uncertainty and clear it after validated recovery.
- `processes.start({ path, args, cwd, env, guard?, stdin?, signal })` returns an OwnedProcess synchronously. Consume both byte streams. Apply the operation's deadline in its owning batch. Call stop on cancellation or deadline.
- `child.end` provides close or definite non-start evidence for classification. After a normal raw close, `child.stop()` can join any pending group cleanup and return its status. Await `confirmedEnd(child)` from gh-process.ts before releasing a slot, deleting scratch or releasing the outer lease. On a stop request use the result of `child.stop()`. Retain the original handle, slot, path and lease on unconfirmed. A later explicit stop can join existing termination evidence. Each process also pins the shared lock internally.
- `processes.terminateAll()` permanently fences new stages and initiates every active stop before joining them.
- B6a can receive `() => resolver.resolveForPr()`. The callback holds a shared reader lease, permits an old gh, and returns the command, guard, non-interactive environment and idempotent release function. Only this environment restores the four PR-reader compatibility variables.

## Acceptance evidence

- gh-paths.spec covers all three install roots, relative XDG data and Windows drive-relative paths.
- gh-environment.spec, “discards inherited tokens, gh overrides and git configuration” and “canonicalizes Windows PATH and provides no empty search component”, check the complete environment and mixed-case PATH handling.
- gh-executable-resolver.spec, “rejects wrappers and ignores a poisoned PATH”, “uses a ready managed binary after an old user gh and preserves old evidence”, and “caches until identity changes and retries a guard refusal once”, exercise selection, PR environment, invalidation and retry. gh-process.spec also refuses changed guard facts before dispatch.
- gh-executable-resolver.spec, “waits for all readers and cancels queued waiters” and “holds a probe lease through timeout until the child is safe”, cover update contention and timeout retention.
- gh-process.spec, “waits for a late PID and close, and fences all subsequent starts on shutdown”, exercises two concurrent stops and stdin closure.
- “keeps output and the fence after timeout and late close until full confirmation” reads late bytes, observes raw close, and verifies that a surviving group still blocks cleanup and new launches until an explicit retry confirms disappearance.
- “retains a kill error despite a subsequent close” and “uses Windows close plus tree-kill success” check reaper errors, close, and refusal to signal a closed Windows PID again. “preserves the guard refusal on definite non-start” checks the error code.
- “retains ownership when worker loss synthesizes a close” and “never signals an invalid process ID” exercise uncertain process identity.
- git-executable.spec checks the minimum version, a Windows version suffix, unparseable output and identity facts.

## Verification

The commands below use Bash brace expansion in the worktree. Each heavy check runs through the repository counting lock.

```bash
P=libs/backend/cli-agent-runtime
D=$P/src/lib/github-cli
node scripts/verify.mjs --exec --task B2a-jest -- npx jest --config "$P/jest.config.ts" --runInBand --coverage=false --runTestsByPath "$D"/{gh-paths,gh-environment,gh-process,gh-executable-resolver,git-executable}.spec.ts
node scripts/verify.mjs --exec --task B2a-tsc -- npx tsc --noEmit --project "$P/tsconfig.lib.json"
node scripts/verify.mjs --exec --task B2a-eslint -- npx eslint "$D"/{gh-paths,gh-environment,gh-process,gh-executable-resolver,git-executable}{,.spec}.ts
```

Jest passed all 23 tests in five suites. TypeScript exited 0 with zero diagnostics. ESLint exited 0 with zero errors and zero warnings across the ten new TypeScript files.

## Contract and platform notes

The frozen end promise carries raw close evidence. The additional confirmedEnd helper exposes the cleanup boundary, including POSIX group disappearance and latched stop failure. The platform spawner has no shell switch on its port. This implementation passes a guarded absolute native executable and argv. The Windows tree reaper already treats taskkill exit 128 as successful. Windows behavior was exercised with a fake reaper on Linux. Native Windows and macOS integration remain unverified. No required skills for this host batch.
