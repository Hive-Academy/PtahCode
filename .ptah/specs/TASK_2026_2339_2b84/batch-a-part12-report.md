# Batch A, Parts 1-2 — wrap-up report

Scope: Codex OAuth-refresh removal and the private `/backend-api/codex/models` catalog
removal. Parts 3/4 (quota probe, readiness) were not touched.

## Files changed

Changed by earlier subagents (checked with `git diff --stat`, not redone):

- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.ts`
- `libs/backend/auth-providers/src/lib/providers/codex/codex-provider.types.ts`
- `libs/backend/codex-runtime/src/lib/codex-home-auth-reader.ts`
- `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts`
- specs: `codex-home-auth.service.spec.ts`, `codex-auth.service.spec.ts`,
  `cli-model-list.service.spec.ts`, `oauth-proxy.strategy.spec.ts`,
  `codex-account-usage.service.spec.ts`, `codex-runtime/src/lib/di/registration.spec.ts`,
  `codex-account-usage-client.spec.ts`

Changed in this wrap-up:

- MODIFIED `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts`: this was a
  real straggler. `registerCodexDynamicFetcher` still called
  `this.codexAuthService.listModels()`, which no longer exists, so the typecheck would have
  failed. I removed that fallback step. The fetcher now uses only the app-server `model/list`
  catalog. If the catalog has no models, it throws `not-signed-in`, or the classified failure
  reason, or returns `[]` when the catalog answered with an empty list. I updated the JSDoc
  and the log text to match.
- MODIFIED `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts`:
  - Removed `listModels` from `MockCodexAuthService`.
  - Deleted the test "falls back to the account API".
  - Rewrote the "both sources fail" test so that only the catalog fails (`ENOTFOUND` gives
    `network`).
  - Removed the `listModels` stubs and assertions from the signed-out and catalog tests.
  - Renamed the empty-list test.

## Straggler audit

- `codex-home-auth.service.spec.ts`: I read it in full. It has no axios or HTTP stub, no
  refresh mock, and no `listModels`/`ensureTokensFresh` call. The `refresh_token` and
  `last_refresh` fields that remain are auth.json fixture data for the stale/fresh
  classification, which the service still performs. No change was needed.
- I searched each directory (`git grep`) in `auth-providers`, `codex-runtime`, `rpc-handlers`,
  `cli-agent-runtime`, `agent-sdk`, `platform-electron`, `cli-engine` and
  `apps/ptah-electron/src`. The patterns were `codex*.listModels`, `codex*.ensureTokensFresh`,
  `<reader>.ensureTokensFresh(home…)` and the removed `'refreshed'` event kind. The only
  remaining caller was the `provider-rpc.handlers` pair above, and it is now fixed. The other
  `listModels`/`ensureTokensFresh` hits belong to unrelated lane or provider interfaces
  (Copilot, Antigravity, LM Studio, `CliAdapter`). The other `'refreshed'` hits are the
  plugin and skills `userLayer` values, which are unrelated.
- `codex-home-auth.service.ts` still has a comment that mentions
  `CodexAppServerLaneAdapter.ensureTokensFresh`. That lane method still exists
  (`cli-agent-runtime/.../codex/codex-app-server-lane-auth.ts` uses `isCodexAccessTokenStale`),
  so the comment is still correct.

## Verification

**Status: BLOCKED.** I could not run any check. The coordinator is reinstalling
`node_modules` in this worktree, and it was still incomplete after two waits (about 3 minutes,
then 5 more): `node_modules/.bin/jest`, `.bin/eslint` and `typescript/lib/tsc.js` are missing.

| Command | Result |
| --- | --- |
| `node node_modules/typescript/bin/tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | FAIL (environment): `MODULE_NOT_FOUND` from `node_modules\typescript\bin\tsc:2:1` (TypeScript is only partly extracted) |
| `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath` (the 4 auth-providers specs) | NOT RUN: jest is not installed |
| `npx jest --config libs/backend/codex-runtime/jest.config.ts ...` (`registration.spec.ts`, `codex-account-usage-client.spec.ts`) | NOT RUN |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts ...` (`cli-model-list.service.spec.ts`, `provider-rpc.handlers.spec.ts`) | NOT RUN |
| `npx tsc --noEmit -p` for the `tsconfig.lib.json` and `tsconfig.spec.json` of `auth-providers`, `codex-runtime` and `rpc-handlers` | NOT RUN |
| `npx eslint <changed files>` | NOT RUN |

Once the install finishes, the coordinator needs to run these commands, including
`provider-rpc.handlers.spec.ts` in the rpc-handlers Jest run.

## Proposed Removals

**For user review: these capability losses must be confirmed before this is finalized.**

1. **No automatic Codex OAuth token refresh.** Ptah no longer calls the OAuth token endpoint
   to refresh an expired ChatGPT-subscription token. A stale token stays stale until the Codex
   CLI refreshes it itself or the user runs `codex login`. Until then, the auth UI shows the
   stale badge (`getTokenStatus().stale`). The removed `'refreshed'` watch event also means
   no event marks a refresh that Ptah made itself. Every auth.json change is now treated as
   an external change.
2. **The model picker no longer has account metadata.** The private
   `/backend-api/codex/models` route supplied context-window sizes and account display names.
   App-server catalog entries now map to `contextLength: 0` and `description: ''`, and the
   names come from the app-server catalog.
3. **No Codex model list when the app-server catalog fails.** Before, the private account
   endpoint answered when the app-server `model/list` read failed or came back empty. Now,
   both in `cli-model-list.service.ts` and in the `provider-rpc.handlers.ts` Codex dynamic
   fetcher, a failed catalog read gives a `ModelListError` (or `not-signed-in`), and an empty
   catalog gives `[]`. There is no list at all in that case, and there is no static fallback.
4. **Dead settings remain in the benchmark tool, outside this task's write set.**
   `tools/mcp-bench/src/memory-skills/host/recording-bootstrap.ts` still writes
   `ptah.provider.openai-codex.oauthTokenEndpoint` (`UNREACHABLE_OAUTH_TOKEN_ENDPOINT`, lines
   49-54 and 65). Its JSDoc still refers to `getOAuthTokenEndpoint` and a token refresh. Ptah
   no longer reads that setting, so the write does nothing, but it is harmless. I found no
   `oauthClientId` write in that file. Any related setting registrations or docs in other
   places should be cleaned up in a follow-up.
