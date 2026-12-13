# Lane rules (repeat of CLAUDE.md, mandatory)
- Worktree: /home/abdo/projects/PtahCode/.claude-worktrees/feat-codex-multi-account-c8cc756369d8 (branch feat/codex-multi-account). Edit only there.
- Read first: .ptah/specs/TASK_2026_2444_0645/implementation-plan.md (sections "R1-G", batch rows B11b/B11f/B11g/B11k), decisions.md (D-20, D-25, D-26, G-4), impl/B11d-report.md, impl/B11i-report.md, impl/B11j-report.md. Origin/main (incl. #1732) is already merged in.
- Do NOT commit, push, run `npm run verify`, `nx`, build, serve or e2e. Run ONLY focused checks:
  `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <tsconfig>` (lib + spec tsconfig), `npx eslint <changed files>`.
- Edit only the files of your write set. Other lanes edit other projects in parallel.
- Never read, print or copy keys, tokens, auth.json or keyring data. Official surfaces only.
- Privacy guard: no real account names, user names or home paths in code, tests or docs (scripts/check-home-paths.mjs).
- Prerequisite batches B7d/B8a/B10 of the plan are NOT implemented. Where the plan says a value comes from them, add the smallest optional, backward compatible seam (optional field, absent => legacy behaviour) and test both present and absent.
- Finish with a report file impl/<BATCH>-report.md (changes with file:line, tests, commands run and results, open items). Do not paste secrets.
