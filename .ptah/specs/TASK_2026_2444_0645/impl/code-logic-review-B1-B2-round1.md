# Code logic re-review — B1/B2, revise round 1 of 2

Verdict: APPROVED
Review family: claude (implementer: codex + coordinator)

Scope: only the three fixes of decision E-3 for defects 1-3 in `code-logic-review-B1-B2.md`.
The changes are uncommitted in the worktree.

## Defects from round 0

1. **Closed.** `codex-app-server-lane.adapter.spec.ts:908` now has `provider: 'openai-codex'`.
   `tsc --noEmit -p libs/backend/cli-agent-runtime/tsconfig.spec.json` gives no errors. The
   adapter suite runs with ts-jest diagnostics on and 116/116 tests pass.
2. **Closed.** `provider-account-rpc.handlers.spec.ts:1247-1264` sends
   `provider:startAccountSignIn` with `apiKey` for `claude` and `openai-codex`. It expects
   `invalid params`, an empty `actions.commands` and an empty `sent`. The test really reaches
   the strict schema:
   - `base` plus `expectedRevision: 0` matches `profileWriteShape` exactly
     (`provider-account-rpc.schema.ts:77-83`). So `apiKey` is the only extra key.
   - `ProviderStartAccountSignInSchema` is `.strict()` (`:100-102`). `ProviderSchema` is
     `z.enum(PROVIDER_ACCOUNT_PROVIDERS)` and accepts `openai-codex`.
   - Without `apiKey`, `openai-codex` would pass the parse and get a `wrong-provider` result
     (handler header `:22`), not a throw. So the throw for both cases comes from the strict
     key check, and the `parse` path (`provider-account-rpc.handlers.ts:348-355`).
   - Both cases pass (2/2).
3. **Closed.** `provider-account.schemas.ts:121` has `workspaceRoot: z.string().min(1)`.
   `:133-136` adds a `.refine` that refuses `ambient` when `provider === 'claude'`, with
   `path: ['ambient']`. Both Codex ids (`openai-codex`, `codex-api`) can still carry
   `ambient`, as the plan expects. The new spec cases (`provider-account.schemas.spec.ts:124`,
   `:127-130`) pass. The installed zod is 4.6.7. In zod 4, `.refine` returns the same schema
   type, so the `z.ZodType<ProviderAccountsSnapshot>` annotation stays valid.
   `tsc` for `libs/shared/tsconfig.lib.json` and `tsconfig.spec.json` gives no errors.

## New defects

None found. The three edits are local to a fixture, one new spec case and one schema. The
snapshot schema still has no runtime consumer, so the stricter rules cannot break a live path.

## What I ran

- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/provider-account.schemas.spec.ts` — 75/75 passed.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.spec.ts -t "apiKey sign-in"` — 2 passed, 87 skipped.
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath .../codex-app-server-lane.adapter.spec.ts` — 116/116 passed.
- `npx tsc --noEmit --project` for `libs/shared/tsconfig.spec.json`, `libs/shared/tsconfig.lib.json`,
  `libs/backend/cli-agent-runtime/tsconfig.spec.json`, `libs/backend/rpc-handlers/tsconfig.spec.json` — no errors.
- Log: `.ptah/tmp/r1-review.log`. No source edits, no git writes, no `nx` or `npm run verify`.
