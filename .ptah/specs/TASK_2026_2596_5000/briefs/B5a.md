# B5a: facade

Read first, all binding: briefs/common.md, then decisions.md (newest entry wins), then implementation-plan.md: "### B5a. Facade" in section 11, "Rules for
each brief" at the start of section 11, the path short forms in section 1, and sections 4.10, 5, 6 and 9.

Write set: libs/backend/cli-agent-runtime/src/lib/github-cli/github-setup.service.ts and its spec, github-cli/index.ts, reports/B5a.md. Nothing else.
Read and use, do not edit: every other file in github-cli/ and the reports B2a, B2b, B3 and B4. If one has a defect or a contract gap, finish the parts that do
not depend on it, then report it one time with a proposed exact change.

Points that reviewers will check:
- One owner window for each grant, question, code, result and push. Another window sees only "busy". A reload of the same window attaches again.
- Install, sign-in, sign-out and repository work exclude one another. The installer needs a synchronous `operationActive()`.
- `not-dispatched` (decision W6) means that nothing was written: no block and no uncertainty.
- "Not now" is final for the Git setup question (design-spec.md:295,304-305). It stays `declined` after Check again. Do not offer or run the setup after it.
- `terminateAll()` starts every stop in the same turn and refuses each new stage. A late close with a surviving writer keeps the block.
- The state read never returns a device code. No token, signed address, raw output or environment in a result, push, error or log.

Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task B5a-<name> -- <command>`):
`npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <your spec>`,
`npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json`, `npx eslint <your files>`.
Report: reports/B5a.md, maximum 80 lines, with the final result counts (write it early as a skeleton, complete it at the end).
