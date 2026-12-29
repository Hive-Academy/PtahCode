# Context

## Request

Contribution to the open-source PtahCode repository: fix open issue #1635
(`bots: legacy-casing workspace-root rows unreadable after case-fold fix`),
which is not covered by any open pull request and is not assigned.

## Classification

- Type: BUGFIX (fix/bug/error keywords, defect in existing code)
- Depth: Minimal - one library area, scope fully specified by the issue.
- Flow: implement directly -> verify (scoped lint/typecheck/tests) ->
  independent code-logic review -> commit -> push -> PR.

## Environment notes

- Worktree: `.claude-worktrees/bot-workspace-root-casing`, branch
  `fix/bot-workspace-root-casing`, from `main` at 678d8d6f6b.
- Dependencies were not installed in this checkout; `npm ci` was run once in
  the primary checkout and `node_modules` is junctioned into the worktree.
- Host Node is v22.22.0 while `package.json` engines say 24.x; npm only warns
  (no engine-strict), and the native rebuild for Electron succeeded.

## Original issue summary

PR #1433 folded the bots workspace-root key to lowercase on win32 in
`root()` (`sqlite-bot-repository.ts:74`). Rows written by a pre-fix build under
the old, unfolded casing are no longer found by exact
`workspace_root IS ?` predicates. Affected paths named by the issue:
`list`, `get`, avatar reads, revision/delete lookups (through `get`), direct
`save` scope check, and the snapshot consistency check in `decode()`.

No released build ever wrote such rows (bots first shipped already folded);
only internal dogfood rows can exist. The issue asks for a Windows-only
case-insensitive comparison across those paths, keeping other platforms
exact, and preserving the JSON-stored path spelling for display. It also
leaves open whether to backfill old rows or rely on the read-side fix.

## Original task text

# TASK_2026_2465_1635 - bots: legacy-casing workspace-root rows unreadable after case-fold fix

status: in_review
type: BUGFIX
issue: Hive-Academy/PtahCode#1635
branch: fix/bot-workspace-root-casing
