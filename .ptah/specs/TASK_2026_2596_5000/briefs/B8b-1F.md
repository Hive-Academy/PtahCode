# B8b-1F: fixes of the activation review (fix round 1)

Read first, all binding: briefs/common.md, decisions.md (newest entry wins, AG entries), briefs/B8b-1.md, code-logic-review-b8b-1.md (D1 to D6, with sequences),
implementation-plan.md section 5.1.

Write set: `libs/frontend/core/src/lib/services/electron-layout.service.ts` + spec; `libs/backend/rpc-handlers/src/lib/handlers/workspace-activation.ts` + spec.
No other file. `electron-workspace-provider.ts` and `workspace-restore.ts` are read only: they show the real order of the pushes.

- D1, host: each push that one commit causes carries the origin of the commit: `addFolder`, `setActiveFolder` and each undo step of a rollback. The provider reads and clears the
  origin at each event, so set it again before each step. No origin stays set after the commit or the rollback, also when a step sends no event or a listener throws.
- D1, renderer: the attempt keeps its commit origin and ignores each push with it, also a late one after the reply. A push with another origin or none still supersedes.
  A commit that fails on the host gives `failed`, not `superseded`.
- D2: when the last ordinary operation ends, or a foreign push arrives, the settlement loop continues at once. The wait for an open ordinary dialog itself can stay
  only if the real state is not provable before; say in the report what `whenCommitSettled` waits for.
- D3: after a refusal, go back to the last folder that the host confirmed, not to an optimistic one. If the real folder is not known, read `workspace:getInfo`. Test A, B, C.
- D4: the fake host in the renderer spec sends the real pushes by itself on commit (two for a new folder beside an open one) and on a rollback. The D1 test must fail
  when only the host or only the renderer has the fix.
- D5: `onDestroy` settles each waiting promise. D6: an empty real state also clears the workspace information in `appState`, as `syncFromBackend` does.

Each new test must fail without its fix. The present tests of ordinary callers pass without an edit.
Checks, one at a time, each through the machine lock (`node scripts/verify.mjs --exec --task B8b1F-<name> -- <command>`): focused jest for both specs and
`workspace-rpc.handlers.spec.ts` with the jest config of each project (`--runInBand --coverage=false --runTestsByPath`), `npx tsc --noEmit` for `libs/frontend/core/tsconfig.lib.json`,
`libs/backend/rpc-handlers/tsconfig.lib.json` and its `tsconfig.spec.json`, `npx eslint <your files>`.
Report: add a section "Fix round" to reports/B8b-1.md (maximum 40 more lines).
