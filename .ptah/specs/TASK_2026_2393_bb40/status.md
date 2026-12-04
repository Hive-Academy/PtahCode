# Status (parent report not delivered: unattributed-caller)

## Batch B1 — remove v1 `mcp-installed.json` support

- Implemented by a codex lane.
- `verify --related` (harness-sync, rpc-handlers, shared, cli-agent-runtime): 3 tasks pass;
  `harness-sync:test` fails with 14 tests in
  `harness-reconciler.{skill-consent,linked-worktree,gitignore}.spec.ts` (398 pass).
- The same 3 files fail 14/26 on the unchanged main checkout at `979b493b10`: pre-existing on this
  machine. Cause not known; CI will show whether it also fails there.
- Lint/typecheck and the independent code-logic review: running.
- Nothing committed yet.
