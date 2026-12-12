# Brief G2d — G-ID, G-KEY · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G2d.md`.

## Goal

RPC validation and model RPCs for `gemini-api`; the `antigravity` slot rejects blank-as-delete (Gemini only); native ids rejected on generic key writes.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/bots/bot-catalog-adapter.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/services/lane-model-listing.adapter.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:54: | D-8 validators | Registry inclusion feeds `isBuiltInProviderId`, custom collision guard, RPC provider refinement and the module function `isKnownProvider` in `A/auth/background-target-resolver.ts:42-46` via `getAnthropicProvider`. Test all four through their public callers and retain separate storage-slot validation. `[1758] S/providers/provider-registry.ts:334-337,559`, `[1758] T/repositories/custom-provider-store.ts:265`, `[1758] R/handlers/auth-rpc.schema.ts:35-36,60-95`, `[1758] A/auth/background-target-resolver.ts:42-46,79-101,148-183`. | Separate special-case allowlists diverge. Reject custom collisions and native ids on generic key writes before any mutation. |
- implementation-plan.md:56: | F5.3 models | Add `gemini-api → antigravity-cli` at `[1758] S/providers/claude-connection-ids.ts:11-18`. Apply at catalogue lookup, cache, tier and dynamic listing boundaries in `[1758] A/provider-models.service.ts:179,357,505,1502-1503`, `[1758] R/handlers/provider-rpc.handlers.ts:340-351,409-443,712,1087`. Test tier overrides at `[1758] R/handlers/config-rpc.handlers.ts:863-870`. Register discovery once per catalogue, return offers under requested id, preserve effort and missing-model feedback. Guard generic reads at `[1758] R/bots/bot-catalog-adapter.ts:104` and `[1758] R/services/lane-model-listing.adapter.ts:267-271`. | Duplicating discovery can produce conflicting tiers. Do not turn failed discovery into a new payer. Keep previously selected unavailable models visible. |
- implementation-plan.md:70: | Save/delete | `[1758] R/handlers/auth-rpc.schema.ts:60-95`, `[1758] H/api-key-methods.ts:181-225,283-326`. Keep `auth:setApiKey({provider:'antigravity',apiKey})` and G-confirmed `auth:deleteStoredKey({providerId:'antigravity'})`. In the Gemini slice require trimmed nonblank input and forbid blank-as-delete only for `antigravity`. Preserve the existing `codex` blank-as-delete, save with auto-login and delete/logout behavior until C-ACTION (`H/api-key-methods.ts:190-211,315-326`). Gate generic `providerApiKey` writes even when inferred from settings at `[1758] H/connection-settings-methods.ts:191-206`. Serialize per slot. | Saving through connection setup could change assignment. Refused/throwing store returns fixed safe error and causes no login. Re-read after uncertain deletion. Success bumps revision, clears API check, readiness and relevant model cache, retires warm API sessions and refreshes consumers. |

## Acceptance criteria

- Parity 40,43: slots stay `antigravity`/`codex`; `codex` blank-as-delete unchanged; tier overrides through the catalogue helper; collisions rejected before mutation.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/bots/bot-catalog-adapter.ts libs/backend/rpc-handlers/src/lib/services/lane-model-listing.adapter.ts
```
