# B2b download and installer

Implemented the six-asset release catalog, credential-free redirect handling, verified extraction, exclusive activation and boot recovery.

## Files

All five TypeScript files are under `libs/backend/cli-agent-runtime/src/lib/github-cli/`.

- `gh-release-catalog.ts` pins release 2.108.0, exact archive sizes, digests and member paths.
- `gh-download.ts` implements the one-hop `ghRequest` port and bounded, hashed transfer to the caller's exclusive file handle.
- `gh-installer.ts` owns private files, probes, the pending marker, rollback and PATH publication.
- `gh-download.spec.ts` and `gh-installer.spec.ts` use injected responses and owned-process fakes.
- This report is the only changed specification artifact.

## Consumer API

Construct one host-lifetime `GhInstaller({ processes, request: ghRequest, resolver, lock, operationActive })` with the shared B2a instances. The synchronous callback reports active sign-in or repository work. Call `install(signal)` only for an explicit user install or update. Success is `installed`. Other results give a stable reason such as `busy`, `integrity`, `policy-blocked` or `stop-failed`.

Call `recoverAtBoot(signal)` before resolver use or adding the managed directory to PATH. It acquires exclusive access and publishes PATH itself for `pinned` and `previous`. `absent` is a normal empty installation. On an unconfirmed stop the instance retains the child, running slot, scratch and any exclusive lease. `retryStop()` can release these after confirmation. Run recovery before using a blocked installation again.

## Acceptance evidence

- Download suite, “refuses redirect %s before contact” and “refuses the fourth redirect and omits signed addresses from errors”, covers host, scheme, credentials, port, wrong GitHub release path and redirect count. “uses a single credential-free HTTPS request with no cookie headers” observes the native request arguments with a mocked transport.
- “maps each asset to its recorded member” checks both CPU variants for all three systems. Windows uses `bin/gh.exe`.
- Installer suite, “rejects wrong size or digest before tar”, asserts zero process launches. “rejects missing or linked archive member” and “refuses an unavailable tar” cover extraction failures. A bounded verbose listing checks the member type before its contents stream into the exclusive staged file.
- “refuses a failed macOS signature”, “rejects a staged version difference” and “installs first copy and appends the bin only after the live probe” cover staged and final validation.
- “rejects an install during a repository operation” checks admission. “retains scratch and slot until an explicit stop confirms” and “keeps the exclusive lease and pending evidence after an unconfirmed live probe” exercise raw close followed by an unconfirmed stop. The fake shared-lock entry throws on any nested acquisition.
- “blocks unsafe %s” covers wrong ownership, hard link, symlink, junction, backup collision and partial backup. “preserves a partial pending marker and refuses PATH publication” checks incomplete metadata.
- “preserves old bytes and backup on a sharing violation” exercises the rename retry deadline. “restores the verified backup after a bad last probe” and “isolates a rejected first install and returns failure” cover replacement and first-install rollback.
- “recovers after interruption %s” reconstructs eight persistent transaction states around marker creation, backup creation, replacement, restore and cleanup. “retains backup after failed restore and retries on restart” and “preserves restored bytes and blocks when the restored probe fails” cover failed recovery. These are restart fixtures on Linux. They do not simulate a power cut.

## Focused checks

Commands ran serially in the worktree through the verification lock.

```bash
P=libs/backend/cli-agent-runtime
D=$P/src/lib/github-cli
node scripts/verify.mjs --exec --task B2b-jest -- npx jest --config "$P/jest.config.ts" --runInBand --coverage=false --runTestsByPath "$D"/{gh-download,gh-installer}.spec.ts
node scripts/verify.mjs --exec --task B2b-tsc -- npx tsc --noEmit --project "$P/tsconfig.lib.json"
node scripts/verify.mjs --exec --task B2b-eslint -- npx eslint "$D"/gh-release-catalog.ts "$D"/{gh-download,gh-installer}{,.spec}.ts
```

Jest passed 43 of 43 tests in two suites. TSC exited 2 with five diagnostics, all in the concurrent B3 file `github-api.ts` (lines 78, 79 twice, 80 and 144). Zero diagnostics named B2b files. ESLint exited 0 with zero errors and zero warnings across all five files.

## Artifact and platform evidence

The coordinator's `artifact-record.md` records matching sizes, digests and successful attestations for all six archives. This batch used that record without network downloads or real executable launches. Release evidence still needs native Windows and macOS tar, filesystem and policy behavior, macOS codesign and quarantine, and system tar version recording on CI. The plan assigns that evidence and the manual fallback to the coordinator. No CLI skill is required for this host batch.
