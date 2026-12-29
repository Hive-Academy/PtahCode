# HF3a Report — Host Installer & Install Log Filter

Status: DONE

## Files Changed

- `libs/backend/cli-agent-runtime/src/lib/github-cli/gh-installer.ts`
- `libs/backend/cli-agent-runtime/src/lib/github-cli/gh-installer.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-setup/install-log-filter.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-setup/install-log-filter.spec.ts`

## Findings

| Finding | Fix | Test |
| --- | --- | --- |
| N6 (Y4) | `GhInstaller.retryStop()` delegates to `completeRetained()`: acquires exclusive lease only if not already held (`run.exclusive`), runs `recoverLocked()` before `finish(run)` and returning `true`; keeps `run.retained = true` and returns `false` on a secondary unconfirmed stop; blocks and frees slot on uncertain file states. | `gh-installer.spec.ts`: `recovers the old working copy inside retryStop before freeing the slot`; `handles retained boot recovery stops and secondary unconfirmed stops without deadlock`; `keeps managed blocked when retryStop recovery hits an uncertain file state`; updated `keeps the exclusive lease and pending evidence after an unconfirmed live probe` |
| N6 review #1 (bounded lease wait) | Added `exclusiveWithTimeout()` (default `2000ms`, injectable `lockTimeoutMs`) using `AbortController` so `GhUseLock` cancels and removes timed-out exclusive waiters; on timeout `run.retained` stays `true`, `this.active` remains set, managed stays blocked, and `retryStop()` returns `false` while later `retryStop()` skips re-killing cleared `run.child` and completes recovery. | `gh-installer.spec.ts`: `bounds retryStop lock wait when a reader is retained and resumes recovery without re-killing the child`; `removes a timed-out retryStop exclusive waiter from GhUseLock so later readers and writers succeed` |
| N6 review #2 (concurrent `retrying`) | `retryStop()` checks `run.retrying` before `run.retained` and returns the active `run.retrying` promise directly (without `async` wrapping), while `run.retained` stays `true` until recovery finishes or hits a non-uncertain terminal error. | `gh-installer.spec.ts`: `shares the active retryStop promise and result across concurrent callers during recovery` |
| N8 | `writeMarker()` removes `gh.pending` by `fstatSync` identity when `writeBytes`/`fsyncSync` fail; `install()` runs `recoverLocked()` on `ENOSPC` / pre-commit errors when no foreign marker exists (`!EEXIST`) and before `exclusive`, keeping the old copy unblocked and on `PATH`. | `gh-installer.spec.ts`: `keeps the old copy usable and cleans up on ENOSPC at open-archive` / `open-marker` / `write-marker` / `fsync-temp` / `fsync-marker`; `preserves another run marker on eexist failure` / `swapped-before-cleanup failure` |
| N12 | `sanitize()` in `install-log-filter.ts` removes optional `["']?\s*[:=]\s*` plus quoted/unquoted value on `gh..._` / `github_pat_` / `sk-` matches while keeping `gh_(?:enterprise_)?token` and `GITHUB_*_TOKEN` names readable. | `install-log-filter.spec.ts`: `removes quoted and unquoted values for other gh_ names with = or :` |

## Checks (via `node scripts/verify.mjs --exec`)

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/github-cli/gh-installer.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-setup/install-log-filter.spec.ts` -> PASS: 2/2 suites, 59/59 tests passed.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` -> PASS: exit code 0 (0 errors).
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` -> FAIL (exit code 2): 0 errors in HF3a files; 6 errors in concurrent HF3b file `libs/backend/cli-agent-runtime/src/lib/github-cli/github-readiness.spec.ts` lines 63, 71, 194, 215, 230, 245 (`processes.retryFenced()` returns `Promise<string>` instead of `Promise<'confirmed' | 'unconfirmed'>`).
- `npx eslint libs/backend/cli-agent-runtime/src/lib/github-cli/gh-installer.ts libs/backend/cli-agent-runtime/src/lib/github-cli/gh-installer.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-setup/install-log-filter.ts libs/backend/cli-agent-runtime/src/lib/cli-setup/install-log-filter.spec.ts` -> PASS: exit code 0 (0 errors, 1 pre-existing `max-lines` warning on `gh-installer.ts` line 724: 843/700).

## Deviations & Open Points

- Deviation: added optional `lockTimeoutMs?: number` to private `Options` in `gh-installer.ts` (default `2000ms`) so tests can exercise the timeout deterministically without changing public `GhInstaller` method signatures or result types.
- Open point: re-run `tsconfig.spec.json` once HF3b resolves `github-readiness.spec.ts`.
