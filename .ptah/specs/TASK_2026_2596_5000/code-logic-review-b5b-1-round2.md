# Code logic review B5b-1, round 2 (coordinator corrections D1, D2, R1, R2)

Reviewed-Run: none kept
Reviewer family: Claude (Opus). The author is Claude too: same family, weaker evidence.

Open: Blocking 1, Serious 0, Moderate 0, Minor 1.

## Open defects
### B1 (Blocking, reproduced). Every request of the adapter fails in real Electron, so no download can start
- File: `apps/ptah-electron/src/di/github-setup-composition.ts:79-82`. Not new with the D1 fix; the first review missed it. It makes the D1 fix unreachable.
- Sequence: `child.end()` finishes the request. Electron's `ClientRequest` is a `Writable` with `autoDestroy: true`, so it emits `close` as soon as the
  request side is finished, before the response. The `close` handler sees `ended === false` and calls `fail()`. The promise rejects, and a later response or redirect is ignored.
- Observed: the adapter code, copied unchanged, with the real `net` of the installed Electron 44.4.3 and a local HTTP server. All 10 cases gave
  `GitHub download failed`, also a 100 KB response, a 302 and a 2-byte response. Event order: `finish, close, response`.
- Effect: `downloadGh` through this port always ends with `download`. Managed install and update of `gh` cannot work in the app.
- Why the tests pass: the fake request emits `close` only when a test does so. "rejects close before headers" and "rejects an incomplete request close
  after headers" assert the wrong contract.
- Fix: remove the `close` listener of the request. Add `response.on('close', () => { if (!ended) fail(); })`. Before the headers, `error` and `abort` of the request are enough.
- Check of this fix (same probe): 100 KB, 128 MB, late headers and 302 succeed; abort, early return and a connection reset while paused end with an error or a clean return.
- Test: the fake must emit `finish` and `close` directly after `end()`, before `response` and `redirect`. Replace the two `close` tests.

### M1 (Minor, reproduced). `NAME+=Bearer value` now keeps the value for names of the shared redactor
- File: `libs/backend/cli-agent-runtime/src/lib/cli-setup/install-log-filter.ts:62-67`. Cause: the AI4 rewrite, not the R1 or R2 correction.
- Sequence: `API_KEY ?= Bearer hunter2`. Without the rewrite: `API_KEY ?= Bearer [removed]`. Now: `API_KEY = [removed] hunter2`, because the
  shared redactor removes only the word `Bearer`, and the later `bearer` rule finds nothing. `API_KEY=Bearer hunter2` has the same older gap.
- Effect: a short token after `Bearer` stays in the install log. Rare form. Tokens that match a provider, JWT, hex or long base64 shape are still removed.
- Fix: run the `bearer` rule of `sanitize` before `redactSecrets`, and add one row to the spec.

## Earlier findings
| Finding | State | Evidence |
| --- | --- | --- |
| D1 pause and resume | Logic correct, but not effective until B1 is fixed | `:107-114`. Test fails without `pause()` (1 MiB abort before; no `sent` limit without it) |
| D2 null only for `missing`, `failed` | Fixed | `:351-369` releases the lease and rethrows. `github-pr-status.reader.ts:710-720`: not a guard refusal, so `failed`, no spawn, no second 15 s wait. The timeout test and the exception test fail with the old `return null` |
| R1 URL query without a name | Fixed | `install-log-filter.ts:64`. Both URLs of R1 give `?[removed]`; the two new rows fail without the URL alternative |
| R2 `authorization` | Fixed | `AUTHORIZATION+=`, `Authorization ?=`, `Proxy-Authorization ?=`, with and without quotes and `Basic`: removed |

## Points of the task, checked
- Electron honors pause and resume: the source in the installed 44.4.3 binary shows `class IncomingMessage extends Readable`. It keeps the network `resume` callback until `_read` wants data.
  Probe with B1 fixed: with a body of 128 MB and no reader for 1 s, the server could send only 8 MB (socket buffers); then all bytes arrived.
- Paused states (with B1 fixed): `end` waits until the buffer is read; `error`, abort and early return destroy `body` and cancel the request.
  A hang ends through the 30 s idle limit of `downloadGh`, which aborts the signal. No `resume` is lost: `drain` follows each `write` that returned false.
- Filter against the version before R1/R2: 23 names, 12 separators, 11 values. 7 differences, no defect: 4 are a URL query with a space in the value
  (the URL rule stops at the space, as for each URL); 3 are `authorization?=1&token+="a b"`, not a real form.
- Run time at 4096 characters: 25 patterns with 3 prefixes, worst case 18 ms. No quadratic problem in practice.

## Limits
- Specs run under the lock, all passed: composition 34, log filter 25, reader 46. Failure without a fix is by reading. Probes were outside the worktree and are deleted.
- Linux only, HTTP on the local machine, no real GitHub, no TLS, no proxy. D3 is not reported (AK6).

Verdict: REVISE
