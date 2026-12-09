# Rules for every implementation batch (TASK_2026_2430_ac97, issue #1734)

- Worktree: `/home/amun/ptah-extension/.claude-worktrees/lane-routing-burn-1734` (branch
  `feat/lane-routing-burn-1734`). Work only there. Never edit the main checkout.
- Read `implementation-plan.md` (your item sections and the batch table row) and
  `decisions.md` in this folder before editing. Re-open every code anchor; line numbers
  may have moved. Waves 1-2 (B1, B2, B3, B6a, B7) are committed: `LaneFacts` in
  `libs/shared/src/lib/utils/lane-facts.ts`, `lane-health.ts`, `lane-burn.ts`,
  `lane-billing.ts`; router changes in `libs/backend/lane-routing`.
- Edit ONLY the files in your write set. Other batches run at the same time on other
  files. If you need a file outside the write set, stop and say so in your report.
- Do not reformat files you do not change. Do not run Prettier on whole projects.
- Strict TypeScript, no `any`, zod at boundaries, `@ptah-extension/*` aliases only,
  no deep relative imports across libs. Electron first. Keep `platform-cli` and
  `cli-engine` working (new constructor deps must be optional).
- Checks: do NOT run `npm run verify` or `nx`. Run only focused checks:
  `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <project>/tsconfig.lib.json` (and `tsconfig.spec.json` if it
  exists), `npx eslint <changed files>`. Write long output to `.ptah/tmp/<name>.log` and
  filter it. A failure that comes from a file outside your write set (another batch in
  flight) is not yours: note it and re-run once later.
- Do not commit, stage, push or open a PR. The coordinator does that.
- Finish by writing `batch-<ID>-report.md` in this folder: files changed, design notes,
  each check command with its exit code and pass/fail counts, and any open question.
