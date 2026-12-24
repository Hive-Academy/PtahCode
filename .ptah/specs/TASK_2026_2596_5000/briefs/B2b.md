# B2b: download and installer

Read first, all binding: briefs/common.md, then decisions.md (newest entry wins), then implementation-plan.md: your batch in section 11, "Rules for each
brief" at the start of section 11, the path short forms in section 1, and the sections that your batch names. Files named here are relative
to .ptah/specs/TASK_2026_2596_5000/ unless they start with libs/ or apps/.

Use the finished B2a API. Read "API for B2b, B3 and B4" in reports/B2a.md, and the sources gh-process.ts, gh-executable-resolver.ts, gh-environment.ts,
gh-paths.ts and github-ports.ts in libs/backend/cli-agent-runtime/src/lib/github-cli/. Do not edit them. If one has a defect or lacks something, report
BLOCKED or list it, do not work around it.
Two other lanes write other new files in the same folder now. Do not import, edit or format their files. Use B1 ports and your own fakes.

Points that reviewers will check:
- `child.end` is raw close evidence only. Cleanup, slot release and lease release wait for `confirmedEnd(child)` or for `stop()` returning `confirmed`.
- Read both output streams of each child, with a size limit. Never put raw output, a token, a signed address or the environment in a log, an error or a result.
- Argument arrays only. `--` or a fixed prefix before each user value. No test starts a real gh, a real installer, a download or a remote write.
- Section 4.1 steps 1-11 in order, with the exact constants of its table. No process reads the archive before size and SHA-256 pass.
- Hold the exclusive lease for steps 8-11 and for recovery. Probe under that lease directly; do not take a shared lease inside it.
- Every uncertain state keeps files and blocks the managed path. It never deletes a live file or a good backup.
- Give one entry for boot recovery, so that B5b can validate the private folder before it goes on PATH.
- Archive member names are in artifact-record.md. The Windows ZIP has `bin/gh.exe` without a versioned folder. Put the exact member of each asset in the catalog.
- The artifact record is complete coordinator work. Do not download anything.

Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task B2b-<name> -- <command>`):
`npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <your specs>`, `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`,
`npx eslint <your files>`. If the project check reports only files of another lane, name them in the report and do not fix them.
Report: reports/B2b.md, maximum 80 lines, with the final result counts (write it early as a skeleton, complete it at the end).
