# Brief G3a — G-KEY, G-ACP · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G3a.md`.

## Goal

Create host-only native key access (trimmed retrieval by API id, status projection, credential revision, launch function); register for native hosts; extend safe status/route DTOs.

## Write set (only these)

- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/di/register.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/rpc/rpc-auth.types.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/rpc.types.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/di/register.ts:60-90`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:65: **Depends on** G-ID. **Input → output** exact connection/check request or physical key command → masked slot status, per-id readiness and invalidation. Create `A/auth/native-api-key-access.ts` for trimmed host-only retrieval by API connection id, status projection and a process-local credential revision. Keep renderer DTOs separate from the secret-bearing host result. Extend `registerAuthProvidersServices` at `[1758] A/di/register.ts:75` to register the host-only accessor for native hosts.
- implementation-plan.md:72: | Status readers and RPC | Apply the same split in `[1758] H/auth-status-probes.ts:69-100,118-124`, `[1758] H/auth-status-cache.ts:213-226,261-276`, `[1758] R/handlers/auth-rpc.handlers.ts:80-87,181,316-323`, `[1758] R/handlers/llm-rpc-app.handlers.ts:166-194,349` and `[1758] R/handlers/background-eligibility-facts.adapter.ts:68-93`. Extend safe status/route DTOs at `[1758] S/types/rpc/rpc-auth.types.ts:101-112,271,305-331,672-708` and `[1758] S/types/rpc.types.ts:1555-1563,2336-2355,3941-3942,4120-4124`. | A generic `hasProviderKey(providerId)` asks for the wrong slot. Missing native host capability yields disabled status. A dashboard or Settings status read never supplies a credential to a CLI run. |
- implementation-plan.md:80: **Depends on** G-ID, G-KEY. **Input → output** exact selected or restored id, model, workspace, consumer and revision → bound seed, private launch options and native evidence. Use a shared host function in `A/auth/native-api-key-access.ts` at launch. No global environment mutation. The table covers N-2 with the standalone lookup in G-LANE. Codex uses a native home rather than a key lookup during a run. Its existing family-slot status, save and delete paths are at `H/api-key-methods.ts:205,243,315-318,365-421`. C-ACTION confines the new saved-key read to explicit API activation.

## Acceptance criteria

- Parity 53,55: no write on read; secret only in the host result type, never a renderer DTO; thrown sentinel absent from errors and logs; revision bumps on save/delete.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx eslint libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts libs/backend/auth-providers/src/lib/di/register.ts libs/shared/src/lib/types/rpc/rpc-auth.types.ts libs/shared/src/lib/types/rpc.types.ts
```
