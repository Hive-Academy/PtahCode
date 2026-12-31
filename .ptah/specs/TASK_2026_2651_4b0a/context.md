# Context: `$tests` shows "not detected" when no test run was detected

The task title and summary in `task.md` still say "not run" (the first wording, D1); D3
replaces it.

Program: TASK_2026_2646_36a8 (visual agent reports), phase 2, PR 0.

## Problem
A ptah-ui stat bound to `$tests.passed` showed `0` in a turn that ran no tests.
`buildTurnSourceSnapshot` marks the tests source `available` with `runs: []`, and the
resolver returned the summary counts. "0 passed" reads as a result. Design principle 3:
no-data states are visible words, never 0.

## Fix
`libs/shared/src/mcp-apps-contracts/ptah-ui-resolver.ts`, `scalarValue`, `case 'tests'`:
- The host only sees the test commands that it detects (Bash commands that the matcher
  knows). With no detected run it cannot say that no tests ran.
- Every tests scalar (`total`, `passed`, `failed`, `unknown`) reads `not detected` when
  `runs` is empty. `table $tests` and `list $tests` read "No test run detected this turn".
  The text form follows (`Passed: not detected`).
- Real counts, including a real 0 after a failed run, stay. `pending` and `unavailable`
  do not change. No consumer needs `total` as a number: the turn recap reads the snapshot,
  not the resolver, and only `stat` components take a scalar.

Docs: both copies of `ptah-surface-authoring/references/ptah-ui.md` describe `not detected`
and the Bash-only detection. `content-manifest.json` regenerated. Prettier re-padded one
table of the plugin copy (whitespace only).

## Decisions
- D1 (first version): `not run`, `total` = 0. Replaced by D3.
- D3 (parent): "not run" states a fact the host does not know; tests through
  `npm run verify`, `ptah_run_check` or a lane are not detected. Use `not detected`
  for every scalar, including `total`.

## Follow-ups (not in this PR)
- PR 3 (live data), named item: widen test detection to `npm run verify`,
  `node scripts/verify.mjs`, `ptah_run_check`, CLI lanes, `node --test`, `make test`,
  `mvn test`, `./gradlew test`.
- Runs still running show numeric zeros with no `running` scalar.
- Reloaded history without tool nodes may read `not detected` (suspected, not traced).

## Verification
- Shared resolver, pipeline, agents-compactness and text-fallback specs: 139/139.
- Related chat-ui specs (ptah-ui-block, turn-summary model and chip): 98/98.
- Shared pipeline and agents-compactness specs: 84/84.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/shared`: pass.
- `tsc --noEmit -p libs/shared/tsconfig.spec.json`: pass.
- `manifest:check`, `validate-skill-mirrors`: pass.
- Reviews: Claude code-logic-reviewer, codex (other vendor).
- Electron visual check (`tests-not-run.shot.ts`): dark and light, 1440 and 390 px;
  first version shot; re-shot for `not detected` (see the PR comment).

## Done (2026-12-29)

Evidence: merged #2186. #2186 (merged 2026-12-29) makes every $tests scalar, table and list show a no-data state instead of 0. D3 in context.md changes the wording from 'not run' to 'not detected'. Real counts stay.
