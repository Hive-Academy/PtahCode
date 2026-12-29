# HF3 correction · short independent review (read-only)

Scope: only the coordinator correction for findings H1–H6 of `code-logic-review-host-round3.md`. The author is of the Claude family.
Do not review the rest of HF3a and HF3b again: round 3 accepted it.

Paths (under `libs/backend/cli-agent-runtime/src/lib/`):

| Finding | Where | Claim to test |
| --- | --- | --- |
| H1, H2 | `github-cli/github-ports.ts`, `gh-process.ts` (`onFenceChange`, `notifyFenceChange`, `stop`, `complete`, `release`), `github-setup.service.ts` (`handleFenceChange`, `pushBusyChange`, `lastReportedBusy`, `getState`, `runRetryUnconfirmedStops`) | Each change of the busy value reaches the live main window by push, and `busy` returns to false after a confirmed stop |
| H1, H2 | `gh-process.ts` `complete` | A child that ends after a failed stop lifts its fence without a second signal to a process ID that the system can use again |
| H3 | `github-cli/gh-installer.ts` (`startRefused`, `recoverLocked`) | A probe that the host refused to start (`ECANCELED`) is not a rejection of the new copy. The marker and the block stay |
| H4 | `github-setup.service.ts` (`answerGitAccess`, `performCheckGitAccess`) | "Not now" during a check that waits is stored as `declined`, and the check cannot replace it. An `allow` answer still waits |
| H5 | `cli-setup/install-log-filter.ts` | No value of a `gh…`-type name stays in the log line, and a normal line stays readable. The regular expression has no exponential run time |
| H6 | tests | Report if the ownerless `stop-failed` install still has no test |

Look also for: a listener that runs in the constructor or after shutdown or window destruction, a push loop
(`push` → `getState` → `push`), a wait for an event that never comes, and a test that passes when the fix is absent.

Rules
- Do not edit a source file, do not commit, push, build, or run `nx` or `npm run verify`. Other lanes edit `libs/shared`,
  `libs/backend/vscode-core` and `libs/backend/rpc-handlers`: ignore these folders.
- Prove a defect with a temporary spec when possible. Name it `zz-review-*.spec.ts`, put it in the `github-cli` folder and delete it at the end.
- Tests: `node scripts/verify.mjs --exec --task hf3-review -- npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`.
- Each defect needs `file:line`, a sequence that reaches it, its effect and a severity (Blocking, Serious, Moderate, Minor).
  Write what you ran and what is not proven. Do not write a home path, an account name or a token. Use `<worktree>`.
- Write in short, simple English. Maximum 120 lines. End with `Verdict: APPROVED` or `Verdict: REVISE`.
