# Brief G3b — G-KEY · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G3b.md`.

## Goal

Gemini key save/delete: trimmed nonblank, serialized per slot, invalidation on success; Codex save/login/delete unchanged until C-ACTION.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:69: | F2, N-2 status | `H/api-key-methods.ts:365-421`, `[1758] H/api-key-methods.ts:369-421`. Keep `auth:getApiKeyStatus({})` settled reads, append each physical slot once, exclude the corresponding native descriptors from generic enumeration. Map only that slot's `hasApiKey`, optional `keyHint` and `keyUnreadable` to the API card. Expose pending and failed fetch separately. | A blanket registry read would create phantom keys. A rejected slot is unreadable, all rejected or missing response is an error with Retry. Never infer CLI auth from slot presence. |
- implementation-plan.md:70: | Save/delete | `[1758] R/handlers/auth-rpc.schema.ts:60-95`, `[1758] H/api-key-methods.ts:181-225,283-326`. Keep `auth:setApiKey({provider:'antigravity',apiKey})` and G-confirmed `auth:deleteStoredKey({providerId:'antigravity'})`. In the Gemini slice require trimmed nonblank input and forbid blank-as-delete only for `antigravity`. Preserve the existing `codex` blank-as-delete, save with auto-login and delete/logout behavior until C-ACTION (`H/api-key-methods.ts:190-211,315-326`). Gate generic `providerApiKey` writes even when inferred from settings at `[1758] H/connection-settings-methods.ts:191-206`. Serialize per slot. | Saving through connection setup could change assignment. Refused/throwing store returns fixed safe error and causes no login. Re-read after uncertain deletion. Success bumps revision, clears API check, readiness and relevant model cache, retires warm API sessions and refreshes consumers. |

## Acceptance criteria

- Parity 53,55,65,66,69: refusal returns a fixed safe error; failed delete re-reads; generic `providerApiKey` write gated for native ids; existing `codex` tests unchanged.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts
```
- Coordinator (D-29): use the committed host-only `NativeApiKeyAccess` (exported from `@ptah-extension/auth-providers`): `status(providerId)`, `revision(providerId)`, `save(slot, value)`, `delete(slot)`, `forLaunch(providerId, expectedRevision)`. Key writes and deletes go through save/delete so the revision advances. Never send the secret to the renderer or a log.
- Coordinator (D-26, G2d open issues): wire the committed `AuthSetApiKeySchema` (libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts) into `registerSetApiKey` in api-key-methods.ts with a fixed safe error text on parse failure; a blank `antigravity` key must NOT delete the slot; keep CUSTOM provider ids writable (add a spec case that saves a key for a custom provider id); gate the inferred `providerApiKey` write to `gemini-api` in connection-settings-methods.ts (`llm:setApiKey` is G3d). Codex save/login/delete stays unchanged until C-ACTION.
