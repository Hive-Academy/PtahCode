# B6c: host commit for activation

Read first, all binding: briefs/common.md, then decisions.md (newest entry wins), then implementation-plan.md: "### B6c. Host commit for activation" in section 11,
"Rules for each brief" at the start of section 11, the path short forms in section 1, section 4.10 (window identity) and all of section 5.1 (activation protocol).

Write set, nothing else:
- libs/shared/src/lib/types/rpc/rpc-workspace.types.ts and its spec
- libs/backend/rpc-handlers/src/lib/handlers/workspace-activation.ts (new) and its spec
- libs/backend/rpc-handlers/src/lib/handlers/workspace-rpc.handlers.ts and its spec
- libs/backend/vscode-core/src/services/workspace-context-manager.ts and its spec (new, if none exists)
- .ptah/specs/TASK_2026_2596_5000/reports/B6c.md
Do not edit rpc.types.ts, registries, manifests, host profiles or a new RPC name: batch B5c does that. Parse the optional new fields from unknown until then.
B6b is complete: read libs/backend/rpc-handlers/src/lib/remote-access/rpc-caller-context.ts for the window ID.

Points that reviewers will check:
- A call without the new fields gives exactly the result and the order of effects of today, for each host (Electron, VS Code, CLI, worker). Prove it with the present tests unchanged.
- One activation generation covers picker, registration and commit. The commit is one synchronous turn: check generation, owner window, pending ID and active path, then
  set the storage and call the lifecycle callback. Nothing is registered late after an invalidation or a timeout.
- A late or lost reply never commits two times. A status read gives the true state. An unknown key proves nothing.
- `activation` from a remote call, another window or an internal source is refused before any effect.
- Storage failure: the previous folder stays active and nothing is half registered. Maps are bounded and entries end.

Checks, one at a time (`node scripts/verify.mjs --exec --task B6c-<name> -- <command>`):
- `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <your specs and the present specs of the changed files>` for each project
- `npx tsc --noEmit --project <project>/tsconfig.lib.json` and `npx tsc --noEmit --project <project>/tsconfig.spec.json` for libs/shared, libs/backend/vscode-core and
  libs/backend/rpc-handlers
- `npx eslint <changed files>`
Report: reports/B6c.md, maximum 80 lines, with the final result counts (write it early as a skeleton, complete it at the end).
