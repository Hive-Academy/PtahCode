# Code-logic review — round 4 (B1 fix only)

Scope: re-review of ONLY the round-3 blocking finding B1 fix. Codex changed 4 files under
`libs/backend/vscode-lm-tools` (working-tree diff vs base 38e3e4c6bd):

- `src/lib/code-execution/mcp-core/task-close-out.tools.ts`
- `src/lib/code-execution/mcp-core/task-cleanup-completed.tool.ts`
- `src/lib/code-execution/mcp-core/task-close-out.tools.spec.ts`
- `src/lib/code-execution/mcp-core/task-cleanup-completed.tool.spec.ts`

Tooling note: no `ptah_*` workspace tools were present in this lane's tool list, so native
read/grep tools were used as the documented fallback.

## The change

Both tool files replace the old regex (`/^TASK_\d{4}_\d{3,4}(?:_[a-zA-Z0-9]+)?$/`) with a
local single-path-segment rule:

```ts
const taskId = z.string().min(1).refine(
  (id) =>
    !id.startsWith('.') &&
    !/[\\/]/.test(id) &&
    !id.includes('\0') &&
    (process.platform !== 'win32' || !id.includes(':')),
);
```

Both specs add a positive case: `TASK_2026_AGENT_BUDGET` (scanner-supported, no numeric
sequence) parses successfully.

## Check 1 — Parity with task-end-hook, exploit surface

Reference rule: `closeOutTaskIdSchema` in
`libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts:22-26` — comment
"The task scanner admits non-hidden folders. Keep the ID within one path segment."

The two new copies are logically identical to the reference, clause by clause:
`min(1)`, no leading `.`, no `/` or `\`, no NUL, no `:` on win32. No parity gap.

Exploit analysis of the rule itself (taskId reaches
`join(mainRoot, '.ptah', 'specs', taskId)` at task-close-out.service.ts:199 and the
store/cleanup journal):

- Traversal: `..` / `.` rejected by the leading-dot clause; `a/../b`, `a\b` rejected by the
  separator clause. `join` cannot escape `.ptah/specs`.
- Absolute paths: POSIX `/...` and UNC `\\...` contain separators; `C:\...` and drive-relative
  `C:x` contain `:` on win32. All rejected. (`C:x` on POSIX is an inert literal segment.)
- NUL truncation (`foo\0/bar`) rejected.
- Windows ADS (`file:stream`) rejected on win32 via the `:` clause.
- No regression for previously valid IDs: the old regex's accepted set is a strict subset of
  the new rule (existing tests still use `TASK_2026_898_c1a5` as the base input and pass).

Residual accepted oddities — whitespace-only IDs, trailing dots/spaces on win32, reserved
device names (`NUL`, `CON`), `:` in names on POSIX — all remain single inert segments inside
`.ptah/specs`; none crosses the directory boundary. Not exploitable. Non-blocking note N1.

## Check 2 — No vscode-lm-tools → task-end-hook import

Grep for `task-end-hook` across `libs/backend/vscode-lm-tools` matches only two comments
documenting the deliberate non-import (`ptah-api-builder.service.ts:285-287`,
`namespace-builders/tasks-namespace.builder.ts:162`). No import statements, and
`package.json` has no `@ptah-extension/task-end-hook` dependency. The rule is correctly
duplicated locally. PASS.

## Check 3 — Traversal still refused in both specs

- `task-close-out.tools.spec.ts:34-38`: `callTaskCloseOut({ ..., taskId: '../bad' })`
  returns `status: 'refused'` and asserts the service was NOT called a second time
  (`toHaveBeenCalledTimes(1)`) — refusal happens at the schema boundary.
- `task-cleanup-completed.tool.spec.ts:58-62`: `callTaskCleanupCompleted({ ..., taskId:
  '../bad' })` returns `status: 'refused'`.

Both tool entry points (`callTaskCloseOut`, `callTaskCleanupCompleted`) safeParse before
touching `api.tasks`, so the refine is the enforcement point and it is exercised. PASS.
(Embedded-separator/NUL/colon branches share the same refine and are not separately
asserted — non-blocking note N2.)

## Focused test run

```
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false \
  --runTestsByPath .../task-close-out.tools.spec.ts .../task-cleanup-completed.tool.spec.ts
```

Result: 2 suites passed, 7 tests passed, 0 failed.

## Blocking findings

None.

## Non-blocking observations

- N1 (cosmetic/hardening): the rule still admits IDs that are inert but odd on win32
  (trailing dots/spaces, reserved device names like `NUL`, whitespace-only). None escape
  `.ptah/specs`; a stricter allowlist could reject them, but the reference rule in
  task-end-hook behaves identically, so parity is preserved either way.
- N2 (test depth): negative coverage in both specs exercises only `'../bad'`. The embedded
  separator (`a/b`, `a\b`), NUL, and win32-colon clauses of the refine are untested here
  (and were untested under the old regex too). One parametrized rejection case per clause
  would harden against future edits.
- N3 (drift risk): the same rule now exists in three places
  (`task-close-out.service.ts:23`, `task-close-out.tools.ts:4`,
  `task-cleanup-completed.tool.ts:4`) with no cross-reference comment. The repo already uses
  "Must match: <path>" comments for this pattern (ptah-api-builder.service.ts:287); adding
  one above each copy would reduce silent-divergence risk.

VERDICT: APPROVE
