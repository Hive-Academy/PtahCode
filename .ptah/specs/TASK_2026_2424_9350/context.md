# TASK_2026_2424_9350 — path containment treats backslash per host OS

Side task of the task-sources program (TASK_2026_2412_64ac). Found in PR #1703 review
(CodeRabbit thread 4828235540, "Authorize the same path that the report reads").

## Defect

`libs/backend/platform-core/src/utils/path-containment.ts` `normalize()` does
`path.resolve(p.replace(/\\/g, '/'))` on every OS. On POSIX, `\` is a valid file-name
character for `path.resolve`, so the containment check and the real filesystem path disagree:

- open folder `/ws`, input `/ws/a\b/../../private`
- containment sees `/ws/a/b/../../private` → `/ws/private` → inside → authorized
- `path.resolve` / `normalizeWorkspaceRoot` / `fs` see `/private` → outside the open folder

`isAuthorizedWorkspace` (`libs/backend/rpc-handlers/src/lib/utils/workspace-authorization.ts`)
is the RPC-boundary consumer. PR #1703 patched two call sites only (authorize the normalized
root in `TasksRpcHandlers.resolveRoot` and `TasksEvidenceRpcHandlers.resolveRoot`). Any other
caller that authorizes the raw input and then uses the raw input for fs/git/spawn is exposed.

`workspace-path-guards.ts` in the same directory has a `normalize` it "mirrors"; check it too.

## Goal

1. Fix the mechanism: containment must interpret the candidate and the roots exactly as the
   host's `path` module will (win32: `\` and `/` are separators; POSIX: only `/`). Keep win32
   case fold, the separator-boundary check and the lexical-only (no realpath) contract.
2. Audit every caller of `isPathWithinRoots`, `isAuthorizedWorkspace` and the guards in
   `workspace-path-guards.ts`; list each with: what is authorized, what path is then used,
   whether it was exposed, and whether the mechanism fix closes it.
3. Tests: POSIX vectors (backslash traversal refused, a real `\` in a POSIX file name inside the
   root still allowed) and win32 vectors (both separators), using the `platform` parameter so
   they run on any OS.

## Constraints

- Electron first. Keep provider CLI lanes, `platform-cli` and `cli-engine` working.
- Do not widen what is authorized on Windows.
