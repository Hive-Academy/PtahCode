# Brief G2e — G-ID · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G2e.md`.

## Goal

Scoped settings and custom-provider storage round-trip `gemini-api` and reject unknown values.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/settings-core/src/schema/provider-schema.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/settings-core/src/repositories/custom-provider-store.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/settings-core/src/repositories/custom-provider-store.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/platform-core/src/file-settings-keys.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:53: | F1.4 type and storage boundaries | Keep `ProviderId` as the adapter discriminator, reusing `provider-session` and later `codex-app-server`. Widen connection literals, RPC and error allowlists where closed. Check open string types without expanding the adapter enum. See `S/types/ai-provider.types.ts:42-47,531,543`, `[1758] S/types/ai-provider.types.ts:43-48,443-464,526,539`, `[1758] S/types/rpc/rpc-providers.types.ts:377-383`, `[1758] G/errors/auth-required.error.ts:55-80`. Preserve scoped third-party selection resolution at `[1758] T/schema/provider-schema.ts:30-51`, `[1758] B/platform-core/src/file-settings-keys.ts:188-191,417-420`, `[1758] A/auth/active-provider-resolver.ts:167-169`. | Adding adapter kinds fragments host compatibility. Round-trip each scope, reject unknown values, preserve previous setting on write failure. |
- implementation-plan.md:54: | D-8 validators | Registry inclusion feeds `isBuiltInProviderId`, custom collision guard, RPC provider refinement and the module function `isKnownProvider` in `A/auth/background-target-resolver.ts:42-46` via `getAnthropicProvider`. Test all four through their public callers and retain separate storage-slot validation. `[1758] S/providers/provider-registry.ts:334-337,559`, `[1758] T/repositories/custom-provider-store.ts:265`, `[1758] R/handlers/auth-rpc.schema.ts:35-36,60-95`, `[1758] A/auth/background-target-resolver.ts:42-46,79-101,148-183`. | Separate special-case allowlists diverge. Reject custom collisions and native ids on generic key writes before any mutation. |

## Acceptance criteria

- Custom provider id `gemini-api` rejected; each scope round-trips the id; previous value kept on write failure.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx tsc --noEmit --project libs/backend/platform-core/tsconfig.lib.json
npx jest --config libs/backend/settings-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/settings-core/src/repositories/custom-provider-store.spec.ts
npx tsc --noEmit --project libs/backend/settings-core/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/settings-core/tsconfig.spec.json
npx eslint libs/backend/settings-core/src/schema/provider-schema.ts libs/backend/settings-core/src/repositories/custom-provider-store.ts libs/backend/settings-core/src/repositories/custom-provider-store.spec.ts libs/backend/platform-core/src/file-settings-keys.ts
```
