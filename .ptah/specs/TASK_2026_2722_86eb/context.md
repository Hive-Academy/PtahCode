# TASK_2026_2722_86eb - Delegation core for bot lane runs (G26-1)

Parent: `TASK_2026_2662_9528` (G26, plan in its `implementation-plan.md`). Built on main
`0e33df6ffc`; G25-1 (router, send admission) is already merged.

## Scope of this PR (no tool, no UI)

- Shared: snapshot gets optional `delegated`, `callerCap`, `available`; error codes
  `BOT_DELEGATION_CALLER_UNSUPPORTED`, `BOT_DELEGATION_LIMIT`.
- Persistence: JS migration 0110 (conversation kind and spawn id, caller cap, runtime columns,
  usage columns), direct-only `findConversation`, delegation repository methods.
- agent-sdk: `CallerCapProvider` port, `classifyToolAtLevel`, gate rule 3 (caller cap before any
  allow), `ask` outcome at both seams.
- bots: `delegate()`, claim merges the cap into every run, conversation-id methods, parallel caps,
  caller-type check, pump and reconcile resolve by conversation id.
- rpc-handlers: policy provider, live caller cap provider, usage at turn settle.

## Deviations from the plan (all can be undone)

- Snapshot keeps `schemaVersion: 1`; the new fields are optional and a run marks itself
  with `delegated`, so a delegated snapshot without a cap fails closed.
- The definition fields `available` and `runtimeAck` are not added here: nothing reads them until
  G26-4 and G27-2, which add them as optional fields.
- Snapshot `runtime` and `enforcement` (G27) are not added here; they are optional JSON fields that
  G27-1 adds without a migration. The G27 database columns are in migration 0110.
- Migration number is 0110 because 0109 is reserved for G30.
