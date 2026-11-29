# Batch D report — opencode `--auto` double-push fix

**Task**: TASK_2026_2339_2b84, Batch D
**File owned**: `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts` and its `*.spec.ts`

## Root cause

`--auto` was pushed onto the spawned opencode argv from **two independent
code paths** whenever the lane's permission was `yolo`, so every yolo
opencode lane spawn carried `--auto` twice — exactly the reported
`Invalid value for flag --auto: "2 occurrences". Expected: at most 1 value`.

1. **Site 1** — `OpencodeCliAdapter.runSdk()`, directly on `baseArgs`:

   ```ts
   const baseArgs: string[] = ['run', '--format', 'json'];
   if (policy.requested.permission === 'yolo') {
     baseArgs.push('--auto');
   }
   ```

   (previously lines 750-753).

2. **Site 2** — the SAME `baseArgs` (plus `--model <id>` when a model is set)
   is passed through `applyLaneArgvPolicy()` inside the `startTurn` closure a
   few lines later:

   ```ts
   const args = [
     ...spawnDescriptor.prefixArgs,
     ...applyLaneArgvPolicy(
       model ? [...baseArgs, '--model', model] : baseArgs,
       policy.cli === 'opencode' ? policy.argv : { addArgs: [], removeArgs: [] }),
   ];
   ```

   `policy.argv` comes from `translateLaneSpawnPolicy()` →
   `opencodeArgv(validated.permission)` in
   `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts`
   (not touched — outside batch D's owned file set):

   ```ts
   function opencodeArgv(permission) {
     if (permission === 'plan')
       return { addArgs: ['--agent', 'plan'], removeArgs: ['--auto'] };
     if (permission === 'yolo')
       return { addArgs: ['--auto'], removeArgs: ['--agent', 'plan'] };
     return { addArgs: [], removeArgs: ['--auto'] };
   }
   ```

   `applyLaneArgvPolicy` only removes args listed in `removeArgs` (a `Set`)
   and then unconditionally appends `addArgs`. For `permission === 'yolo'`,
   `removeArgs` does **not** include `'--auto'`, so the `'--auto'` already in
   `baseArgs` (from Site 1) survives the filter, and `opencodeArgv`'s own
   `addArgs: ['--auto']` is appended on top — two `--auto` flags in the final
   `args` array, for both the `--standalone` path and the
   `legacyAutoFallback` ("legacy opencode run --auto, standalone
   unavailable") path, since Site 2 does not condition on `standalone` at
   all; `this.name === 'opencode'` always, so `policy.cli === 'opencode'` is
   always true in this adapter.

`this.name = 'opencode'` is declared at `opencode-cli.adapter.ts` line 322,
confirming `policy.cli === 'opencode'` is always true here, so Site 2 always
runs for this adapter whenever `policy.requested.permission === 'yolo'`.

## Fix

Removed the direct `baseArgs.push('--auto')` in `runSdk()` (Site 1). Site 2
(`opencodeArgv` via `applyLaneArgvPolicy`) is the single remaining source for
the flag and already fires for every yolo permission, standalone or legacy
fallback alike, since it is driven by the same
`policy.requested.permission === 'yolo'` condition and does not depend on
`standalone`. A short comment was left in place of the removed push
explaining why `--auto` is not added there, to prevent re-introduction.

No change was made to `lane-spawn-policy.ts` — it is outside batch D's
owned file set (`opencode-cli.adapter.ts` and its spec only), and the policy
module's `addArgs`/`removeArgs` contract is correct in isolation; the bug was
only in the adapter calling it on top of an array that already had the same
flag pushed independently.

## Regression spec added

`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.spec.ts`,
new test `'spawns --auto exactly once for a legacy built-in yolo default'`
(inserted right after the existing `'uses legacy --auto for a built-in yolo
default on older binaries'` test, in the `describe('runSdk() — --standalone')`
block). It exercises the exact combination that double-pushed before the
fix — `permission: 'yolo'`, `permissionSource: 'built-in'`, non-standalone
binary (the legacy fallback path) — and asserts:

```ts
const args = mockSpawnCli.mock.calls[0][1] as string[];
expect(args.filter((arg) => arg === '--auto')).toHaveLength(1);
```

using a filter + length check rather than `toContain`, since `toContain`
does not detect a duplicate entry. This test fails against the pre-fix code
(2 occurrences) and passes against the fix (1 occurrence).

Verified the existing `--auto`-related assertions still hold under the fix
(traced manually, not by a passing jest run — see Verification below):

- `'omits --auto when autoApprove is false'` — `permission` is `undefined`
  in this test; unaffected by the change either way.
- `'uses legacy --auto for a built-in yolo default on older binaries'` and
  `'uses legacy --auto when the built-in policy help probe fails'` — both
  `toContain('--auto')`; still satisfied, now by exactly one occurrence
  instead of two.
- The plan-path test asserting `['--agent', 'plan', '--standalone']` present
  and `not.toContain('--auto')` — `opencodeArgv('plan')` returns
  `removeArgs: ['--auto']`, independent of this change.

## Verification

- **typecheck**: `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json`
  → ran clean, no output, exit 0. **Pass.**
- **eslint**: `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.spec.ts`
  → `0 errors, 1 warning` (pre-existing `max-lines` warning on
  `opencode-cli.adapter.ts`, 967 lines vs. the 700 limit; this file was
  already over the limit before this change and this change only removes
  lines). **Pass (no new issues).**
- **jest**: `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.spec.ts`
  → **could not run** — this worktree
  (`fix-codex-opencode-official-apis-b4cb7d71fc58`) has **no `node_modules`
  directory at its root at all**. `jest.preset.js` maps the bare `marked`
  specifier to `path.resolve(__dirname, 'node_modules/marked/lib/marked.umd.js')`
  with `__dirname` rooted at this worktree, so the mapped path does not
  exist here even though most other modules resolve fine by walking up to
  `D:\projects\PtahCode\node_modules`. Checked sibling worktrees under
  `.claude-worktrees/`: the other three fix-* worktrees created for this same
  round of fixes also have no `node_modules`, while unrelated older
  worktrees do — this is a shared environment-setup gap for this round, not
  something introduced by this change, and it blocks jest for every batch
  (A/B/C/D) in this worktree. I did not run `npm install` myself: it is a
  slow, shared-environment action affecting all concurrently-running
  batches, and only the coordinating session is supposed to run
  installs/checks in a shared worktree. **Not run — environment blocker,
  reported, not claimed as passing.**

## Plan deviations

None beyond the above (fix confined to `opencode-cli.adapter.ts`; no change
to `lane-spawn-policy.ts`).

## Out-of-scope observations

- `opencode-cli.adapter.ts` is at 967 lines, already over this repo's
  700-line `max-lines` eslint limit before this change (pre-existing
  `max-lines` warning). Not addressed — out of batch D's scope (bug fix
  only, no refactor requested).
- This worktree and its three sibling fix-* worktrees have no `node_modules`
  installed, blocking jest (and likely full `npm run verify`) for all
  batches here until an `npm install` is run at the worktree root by the
  coordinating session.

## Verdict

**Done** for the code fix and regression test — root cause identified and
fixed at its single correct site, typecheck and eslint are clean. **Blocked**
on running the jest suite to directly observe the new test pass, due to a
pre-existing missing-`node_modules` environment issue in this worktree
unrelated to this change. Recommend the coordinating session run `npm
install` at the worktree root, then re-run:
`npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.spec.ts`
to confirm all tests (including the new regression test) pass before this
batch is marked verified.
