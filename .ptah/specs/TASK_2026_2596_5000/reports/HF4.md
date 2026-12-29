# HF4: minor host findings

Status: DONE. K1, K2, K3 and K5/H6 are implemented and verified.

## Files changed

- `libs/backend/cli-agent-runtime/src/lib/cli-setup/install-log-filter.ts` and `.spec.ts`.
- `libs/backend/cli-agent-runtime/src/lib/github-cli/gh-installer.ts` and `.spec.ts`.
- `libs/backend/cli-agent-runtime/src/lib/github-cli/github-setup.service.ts` and `.spec.ts`.
- This report. No files in the other lane's write set were edited.

## Acceptance evidence

- K1: `github-setup.service.spec.ts`, `keeps "Not now" final across Check again and refuses allow after decline; omits manual command for foreign helper`: offline checks retain `declined` and the manual command; later allow stays refused.
- K1 race: `stores "Not now" during a waiting check that ends with %s`: deferred stop, immediate refusal, needs-setup/offline API/offline Git outcomes; a successful check still yields `verified`.
- K2: `install-log-filter.spec.ts`, `removes the entire uncertain credential value in %s`: all seven K2 table inputs, mixed quotes, escaped spaces, repeated separators, underscore prefixes, incomplete quote/escape.
- K2 bounded runtime: `bounds credential filtering near the line limit for ambiguous shell words and prefixes`: 14 adversarial patterns, 4090 characters, LF/CR/EOF, under 1000 ms total. Existing quoted-value and readable-path expectations pass.
- K3: `gh-installer.spec.ts`, `retains first installs and updates when a recovery probe has no exit code: %j`: closed/null, EMFILE, ETXTBSY; live bytes, exact marker and backup remain, managed stays blocked, no rejected file/PATH publication; next boot completes recovery.
- K3 existing controls: `restores the verified backup after a bad last probe` and `isolates a rejected first install and returns failure` still pass.
- K5/H6: `github-setup.service.spec.ts`, `pushes idle after a confirmed retry of an ownerless stop-failed install in a replacement window`: cancelled install returns stop-failed; owner destruction triggers retry; replacement reads busy=true/install=null, refuses another install, then receives busy=false/install=null after confirmation, before the deferred readiness result can push.
- H6: corrected the existing ownerless sign-in test name to describe its actual body.

## Verification

Paths below use `W=<worktree>`, `P=$W/libs/backend/cli-agent-runtime`, `S=$P/src/lib` (expanded to absolute paths at execution).
Each command uses `node $W/scripts/verify.mjs --exec --task HF4-<name> --`.

- `HF4-red`: `npx jest --config $P/jest.config.ts --runInBand --coverage=false --runTestsByPath $S/cli-setup/install-log-filter.spec.ts $S/github-cli/gh-installer.spec.ts $S/github-cli/github-setup.service.spec.ts --testNamePattern 'uncertain credential|bounds credential|probe has no exit|stores "Not now" during|keeps "Not now" final|ownerless stop-failed install'` — before product fixes: 14 failed, 5 passed, 78 skipped; exit 1. K5 validates behavior already fixed by the host correction.
- `HF4-jest` and `HF4-jest-final`: same three-spec Jest command without the name filter — each passed 3 suites / 97 tests; exit 0. Final run includes strengthened K5 push-before-readiness assertion.
- `HF4-k5-mutation`: same Jest command scoped to `$S/github-cli/github-setup.service.spec.ts --testNamePattern 'pushes idle after a confirmed retry of an ownerless stop-failed install'`; suppressing retry notifications produced exactly 1 failure / 23 skipped (exit 1, empty push list). The original notification code was restored in `finally`.
- `HF4-tsc-lib`: `npx tsc --noEmit --project $P/tsconfig.lib.json` — exit 0, no diagnostics.
- `HF4-tsc-spec` and `HF4-tsc-spec-final`: `npx tsc --noEmit --project $P/tsconfig.spec.json` — each exit 0, no diagnostics; final run includes the strengthened K5 assertion.
- `HF4-eslint`: `npx eslint $S/cli-setup/install-log-filter.ts $S/cli-setup/install-log-filter.spec.ts $S/github-cli/gh-installer.ts $S/github-cli/gh-installer.spec.ts $S/github-cli/github-setup.service.ts $S/github-cli/github-setup.service.spec.ts` — exit 0; 0 errors, 2 existing max-lines warnings (gh-installer.ts and github-setup.service.ts).
- Prettier applied only to the six assigned source/spec files using repository configuration.
- Scoped `ptah_get_diagnostics` attempted twice: unavailable after 45 seconds; tool returned no completed compiler result. Required locked native TypeScript checks supply the explicit results above.

## Decisions

- Extend the existing access-result mapper to preserve declined on inconclusive, rather than introduce another state/record. Evidence: the refusal set already owns the decision and the race regressions reproduce K1. Reversible, no public contract change.
- Scan quoted/escaped values with a bounded forward loop, rather than enlarge the nested value regex; retain existing one-word/closed-quote suffixes and discard the rest when ambiguous. Evidence: K2 table and original spec expectations. Reversible internal implementation.
- Treat every not-started or closed/null result as lacking an exit code, rather than enumerate launch error codes. Evidence: K3/AD4 and the existing ECANCELED recovery behavior. Reversible internal classification; normal wrong-version rejection remains.
- K5 is a coverage correction: existing host behavior already passes the new facade test, so no extra runtime change is needed for K5. Evidence: baseline run and host review H6/K5. Reversible test/name changes.

## Risks and deviations

- No scope deviations; no required host skills (plan section 11). No open implementation blockers.
- Real installers, provider CLIs, network writes and host processes were not started; process/network boundaries are fakes.
- Import-graph impact lookup was incomplete (assigned files omitted by graph cap); no absence-of-dependents claim is made.
