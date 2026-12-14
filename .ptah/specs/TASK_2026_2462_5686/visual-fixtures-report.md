# Visual fixtures — TASK_2026_2462_5686

## Owners added

- Ollama Cloud (`OLLAMA_SNAPSHOT`) uses `ollama-cloud`, `credential`, and `available`. Its established five-hour and weekly windows each read 40%. It tests discovery of a configured owner without a session or lane.
- Grok (`GROK_SNAPSHOT`) uses `grok`, `cli-store`, and `no-usage-source` with `unavailableReason: 'no-open-session'`, no `statusReason`, no windows and no lane. Its `local-cli` usage supplies 720 tokens and an estimated $0.42. It tests the CLI explanation and local totals.
- Existing Claude B (`CLAUDE_B_SNAPSHOT`, `claude-cli`, `account`) keeps `service-unavailable` and the saved 60% weekly window. It adds `statusReason: 'cli-timeout'` and dates the observation 49 minutes before `NOW`. It tests the failure cause alongside historical usage.

## Snapshots changed

`RPC_SNAPSHOT` and `PUSHED_SNAPSHOT` both include all three owners so the Sonnet-to-Opus change preserves them. `DASHBOARD_SNAPSHOT` inherits all six owners from the push and clears session mappings as before.

## Spec assertions touched

Both inspector provider counts changed from 5 to 7, once before the push and once after. The session and four CLI groups remain, joined by two owners without runs. The dashboard counts still use the snapshot length. All prior text checks remain, including both “Multiple accounts” checks.

New checks cover Claude B’s timeout, elapsed time and 60%, Ollama Cloud’s 40%, Grok’s usage summary, explanation and zero plan rows, and the collapsed agent panel after docs starts.

## Expected capture

Review `session-inspector-restored-<theme>-<width>.png` for each combination of `anubis` and `anubis-light` with 280, 360 and 440 px. The PLAN LIMITS rail should show 7 providers.

- Claude B shows “Usage read did not respond in time”, weekly 60% and “Previous reading 49m ago”.
- Ollama Cloud shows 40% on both windows.
- Grok shows “Usage only · $0.42 · 720 tok” without a meter. The dense card exposes “Grok does not report plan limits. Showing usage from this machine.” through its title attribute. The spec checks that tooltip separately.

The existing `session-inspector-near-<theme>-<width>.png` and `session-inspector-at-limit-<theme>-<width>.png` target stats. The later `session-limits-all-tiles-<theme>-<width>.png` shows the combined Claude row.

## Exact command the orchestrator should run

Build the renderer bundle `dist/apps/ptah-extension-webview` from this worktree first. With harness dependencies and the Playwright browser installed, run from `libs/frontend/webview-e2e-harness` in the same worktree.

```sh
SHOT_DIR="$(realpath ../../..)/.ptah/specs/TASK_2026_2462_5686/screenshots" npx playwright test --config=playwright.config.ts plan-limits-visual --workers=2
```

## Checks run

All three requested commands passed.

```sh
npx tsc --noEmit --project libs/frontend/webview-e2e-harness/tsconfig.lib.json
npx eslint libs/frontend/webview-e2e-harness/src/lib/scenarios/plan-limits/plan-limits.fixtures.ts libs/frontend/webview-e2e-harness/src/lib/scenarios/plan-limits/plan-limits-visual.e2e.spec.ts
npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts
```

Jest passed 74 of 74 tests. An in-memory probe with the fixture owners and lane identities confirmed six provider rows plus the session, the three restored card values and the subsequent Claude grouping. Focused TypeScript diagnostics using ESNext modules and bundler resolution passed for both edited files.

## Decisions

The docs run on Claude A shares the restored Claude B run’s CLI. Starting docs after the new rail capture lets B render separately, then restores the original grouping for the existing checks. The capture fits the rail and restores the original viewport height. No third Claude account was needed. All added data is synthetic and all times derive from `NOW`.

## Left undone / risks

The orchestrator owns the build and Playwright run. Browser layout, panel timing and screenshots remain unverified. The library tsconfig excludes specs. Separate Ptah diagnostics reported six errors, including TS1343 on the existing `import.meta` in this spec under the CommonJS spec config and five sibling errors. No configuration or sibling files were changed.

## Clarifications Needed

None
