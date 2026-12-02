# B6 lane brief: part C (host-run Gate 0.1 + dogfood finding 29)

Task TASK_2026_2379_60cb. Working directory (the ONLY place you edit):
`C:\projects\PtahCode\.claude-worktrees\host-routing-hooks` (branch `feat/host-routing-hooks`).
Batches B1..B5c are already committed on this branch; build on them.

## Scope

Implement batch B6 = all of part C, exactly as specified in
`.ptah/specs/TASK_2026_2379_60cb/plan-part-C.md` (read the whole file, including "Decisions",
"Assumptions — verified by the orchestrator", "Tests mapped to criteria", "Team-leader handoff",
"Cross-part requirements" and "Gate 2 round 1 resolution"):

1. `Gate01Runner` (component 1) — `libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.ts` + spec.
2. Plan identity and phase extraction (component 2) — `gate01-plan.ts` + spec (pure).
3. Trigger subscriptions T1-T3 (component 3).
4. Reminder formatting and queue priority (component 4).
5. `RouteDecideService` host gate entry in lane-routing (component 5).
6. Dogfood finding 29: no per-turn roster while a Gate 0.1 route is active (component 6).
7. Electron DI wiring + `expected-resolvable.ts` entries.

Batch row (implementation-plan.md): `B6 | C: runner, plan identity, triggers T1-T3, reminder queue
priority, host gate entry, dogfood 29, Electron DI + expected-resolvable.ts | rpc-handlers,
agent-sdk, task-specs, lane-routing, vscode-lm-tools, ptah-electron, cli-engine`.

Acceptance criteria: section 3.x of `.ptah/specs/TASK_2026_2379_60cb/task-description.md`
(lines 409-422 and 472-474). Each test in "Tests mapped to criteria" must exist and pass.

## Binding review rows (must be satisfied and each one tested)

- **R2-4 Runner scheduling.** Separate physical in-flight gate work from reminder state. Do not
  publish a result or promote pending work while a newer admitted candidate is unresolved (with an
  invalid/duplicate control). Keep the invocation slot until cancel or settle, also across setting
  reset. Test both interleavings with deferred reads and gates. (`plan-part-C.md:78-127`)
- **R2-5 T2 atomicity.** Serialize host task-status mutations per carrier through the commit so two
  in-process writers cannot both claim one transition; test that interleaving. Document the
  external-edit limit. (`task-writer.service.ts:1151-1163,1224-1273`)
- **R2-6 Containment base.** Check that the canonical specs directory is under the canonical session
  root before the trigger and plan files are checked; test a linked `.ptah/specs` as well as a
  linked task directory. (`plan-part-C.md:140-168`)
- **R2-9** B6 verify scope adds `cli-engine`. C's dispatcher path is corrected at implementation:
  verify every file path in the plan against the current code before editing, and record any
  corrected path in your report.

## STRICT rules (repeat of CLAUDE.md, mandatory)

- Edit only inside the worktree above. Never touch `C:\projects\PtahCode` (main checkout) or `D:\`.
- **No git write commands at all**: no `git add`, `commit`, `stash`, `checkout`, `reset`, `merge`,
  `push`, `rebase`, `restore`. Read-only git (`status`, `diff`, `log`, `show`) is fine. The
  coordinator commits and pushes.
- **Do NOT run `npm run verify`, `nx`, `build`, `serve`, `dev`, `e2e` or `package`.** Run focused
  checks only:
  - `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
    (cli-engine uses `jest.config.cjs`).
  - `npx tsc --noEmit --project <tsconfig>` for each touched project (lib and spec tsconfigs).
  - `npx eslint <changed files>`.
  Write long output to `.ptah/tmp/<name>.log` and filter the file.
- Electron first: `apps/ptah-electron` is the priority host; DI wiring must go there. Keep
  `platform-cli` and `cli-engine` compiling and their touched specs passing.
- Never log plan text (3.12). No `any`, no placeholder/TODO code, no skipped tests.
- Migrations are not in scope for B6. Do not add or renumber migrations.

## Deliverable

Write `.ptah/specs/TASK_2026_2379_60cb/b6-report.md` with: files created/modified, how each of
R2-4/R2-5/R2-6/R2-9 is met (with test names), criteria 3.x → test mapping, the exact focused
commands you ran with pass/fail counts, any plan path corrections, and open issues. Report
failures honestly; do not claim a check passed that you did not run.
