# Context - TASK_2026_2485_1817

Implement GitHub issue #1817: record a per-chunk bundle size table for the
webview build in CI.

## Request (issue #1817)

> Follow-up from PR #1811. Nx does not print the Angular per-chunk table in CI,
> so bundle size comparisons need a local production build. Add a CI step or
> script that records the per-chunk table.
> See `.ptah/specs/TASK_2026_2464_8bf0/completion-report.md` section 4.

The completion report records the gap: Nx prints the Angular size table with
its dynamic output style, so CI logs do not inline it, and the bundle record
held only the eager-closure figures and the budget result -- no per-chunk
table for either side of a comparison.

## Environment

- Worktree: `.claude-worktrees/webview-bundle-size-table`
- Branch: `ci/webview-bundle-size-table`, based on `main`
- Remote for the branch and PR: `fork` (`ModerIRAQ/PtahCode`); the PR targets
  upstream `Hive-Academy/PtahCode:main`

## What exists today

- `.github/workflows/ci.yml`, `checks` job: `nx affected -t build
--exclude=ptah-docs` builds the webview, then `npm run gate:eager-closure`
  runs only when `dist/apps/ptah-extension-webview/browser-stats.json` exists.
- `apps/ptah-extension-webview/project.json`: production configuration has
  `statsJson: true` and `outputPath` `dist/apps/ptah-extension-webview`, so the
  esbuild metafile lands beside `browser/`.
- `scripts/eager-closure-gate.js` and `scripts/electron-only-chunks.js` already
  read that metafile (`outputs[file].bytes`, `inputs`, `imports`).
- `scripts/jest.config.ts` runs `scripts/**/*.spec.ts` through
  `npm run test:scripts`, a step the `checks` job already runs. `scripts/` is
  not an Nx project, so `nx affected` cannot see it.

## In scope

- A deterministic script under `scripts/` that renders the per-chunk table
  (chunk, raw bytes, gzip when computable) sorted largest first, with a total.
- A unit test on a synthetic stats fixture; no production webview build.
- One CI step after the webview build in the job that builds it, writing the
  table to the console and the job summary.
- An npm script entry, following the `gate:eager-closure` precedent.

## Out of scope

- A size gate or threshold: the issue asks to record, not to gate, and the
  Angular budgets in `apps/ptah-extension-webview/project.json` remain the only
  size limit.
- Uploading the stats file as a build artifact or comparing against a base
  branch build.
- Any change to the webview application code or its build configuration.
