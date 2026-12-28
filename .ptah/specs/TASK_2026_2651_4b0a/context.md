# Context: `$tests` shows "not run" when no tests ran

Program: TASK_2026_2646_36a8 (visual agent reports), phase 2, PR 0.

## Problem
A ptah-ui stat bound to `$tests.passed` showed `0` in a turn that ran no tests.
`buildTurnSourceSnapshot` marks the tests source `available` with `runs: []`, and the
resolver returned the summary counts. "0 passed" reads as a result. Design principle 3:
no-data states are visible words, never 0.

## Fix
`libs/shared/src/mcp-apps-contracts/ptah-ui-resolver.ts`, `scalarValue`, `case 'tests'`:
- `total` counts test runs, so it keeps its true value: 0 when no tests ran.
- `passed`, `failed` and `unknown` resolve to `not run` when `runs` is empty.
- Real counts, including a real 0 after a failed run, stay. `pending` and `unavailable`
  do not change.
- Table and list rows already show "No tests ran this turn". The text fallback
  (`renderSurfaceText`) reads the resolved values, so it shows `Passed: not run`.
- There is no `$tests.runs` field; `total` is the run count.

Docs: both copies of `ptah-surface-authoring/references/ptah-ui.md` describe `not run`
and say that only Bash test commands are detected. `content-manifest.json` regenerated.
Prettier reformatted the table padding of the plugin copy (whitespace only).

## Decisions
- D1: `total` stays numeric (parent: "runs = 0 is a true value").
- D2: keep the wording `not run` although detection covers Bash commands only; the docs
  say so. Widening the matcher is a follow-up.

## Follow-ups (not in this PR)
- Test command matcher misses `npm run verify`, `node scripts/verify.mjs`, `node --test`,
  `make test`, `mvn test`, `./gradlew test`, and tests run through `ptah_run_check` or lanes.
- Runs still running show numeric zeros with no `running` scalar.
- Reloaded history without tool nodes may read `not run` (suspected, not traced).
- `ptah-ui-pipeline.spec.ts:125` asserts a status anywhere in a three-stat block; assert the
  Tests value directly.

## Verification
- `ptah-ui-resolver.spec.ts` + `ptah-ui-pipeline.spec.ts`: 110/110.
- Related chat-ui specs (ptah-ui-block, turn-summary model and chip): 98/98.
- Shared pipeline and agents-compactness specs: 84/84.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/shared`: pass.
- `tsc --noEmit -p libs/shared/tsconfig.spec.json`: pass.
- `manifest:check`, `validate-skill-mirrors`: pass.
- Reviews: Claude code-logic-reviewer, codex (other vendor).
- Electron visual check (`tests-not-run.shot.ts`): dark and light, 1440 and 390 px;
  "Tests passed not run" with no runs, "0" after one failed run; no overflow.
