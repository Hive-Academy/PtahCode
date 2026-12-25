# HF2: fix round for the host review, clone, create, processes and facade

Read first, all binding: briefs/common.md, decisions.md (newest entry wins, rulings X1-X6), code-logic-review-host.md (file, sequence, impact and proposed fix of each
finding), and the sections of implementation-plan.md that the finding names.

Fix S1, S2, S3, S4 (X2), M1, M2, M3, M4, M6, M7 (X4), M8, M9 (X3), minors 1, 2, 3, 4 and 6, and HK1 and HK2 (decisions.md, entry "B4 delivered").

Write set, nothing else: libs/backend/cli-agent-runtime/src/lib/github-cli/ except gh-installer.ts, gh-download.ts, gh-release-catalog.ts and their specs;
and reports/HF2.md. You may change github-ports.ts; adapt github-setup.service.ts (B5a) to the changed contracts in the same batch.

- HK1, S2, M8, minors 3 and 4 are one rule: each result after `mkdtemp` names each folder that stays on disk, with the path where it really is. No folder is named that
  does not exist.
- S1 and S3: every unconfirmed stop keeps the slot and has a working Retry stop. Shutdown starts each stop in the same turn.
- S4: test with a file system hook that ignores chmod. A create must not reach the request when the stage cannot be used.
- M3 and minor 6: skip an invalid item; mark an owner list that is incomplete. If shared RPC types would need a field, do not edit them: report the exact change.
- M4: `ls-remote --heads origin`; an empty repository must still give `empty`, and a repository with tags only must not give a failure.

For each finding add a test that fails without the fix and follows the sequence of the review. Change an existing test only when it asserts the defect. The section
"Tests that prove less than their name" of the review also applies to these files.

Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task HF2-<name> -- <command>`):
`npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <all specs in github-cli>`,
`npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`, `npx eslint <changed files>`.
Report: reports/HF2.md, maximum 90 lines: one row for each finding (fix, test name), check results with counts, open points.

Addition: `organizationsFailed` already exists in the shared type `GithubOwnerList`. Minor 6 is therefore complete in this batch: `github-api.ts` returns it, and the
facade passes it on without the defensive default (see "Contract gap" in reports/B5a.md).
