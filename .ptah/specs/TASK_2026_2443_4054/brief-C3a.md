# Brief C3a — C-ACTION · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C3a.md`.

## Goal

Optional Codex-only consent fields on shared key RPCs; new `auth:activateSavedCodexKey` and `auth:setCodexActiveAccountConsent`; RPC map, exposure and baseline.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/rpc/rpc-auth.types.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/rpc.types.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.schema.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:213: | Extend parameter/result types, RPC map and exposure lists. Keep the shared key RPC fields optional. Apply strict variant schemas only inside the Codex branch and to dedicated Codex commands. Update registrations and host-source baseline. | `[1758] S/types/rpc/rpc-auth.types.ts:100-112,271,305-331,671-708`, `[1758] S/types/rpc.types.ts:1555-1563,2336-2355,3941-3942,4120-4124`, `[1758] S/types/rpc/host-source-registry.baseline.ts:20-29`, `[1758] R/handlers/auth-rpc.schema.ts:35-36,81-95`, `[1758] R/handlers/provider-account-rpc.schema.ts:33-42`, `[1758] R/handlers/auth-rpc.handlers.ts:80-87,181,316-323` |
- implementation-plan.md:216: **Shared RPC compatibility** — On `auth:setApiKey` and `auth:deleteStoredKey`, `intent`, `expectedRevision` and `confirmation` are **optional** and have **no effect unless the physical slot is `codex`**. Dispatch by `provider` on save and `providerId` on delete before parsing those fields. For `antigravity` and every registry provider, ignore them even if supplied. Keep the current `auth:setApiKey({provider,apiKey})` and `auth:deleteStoredKey({providerId})` calls, validation and results before and after C-ACTION. These callers never consult the Codex home or receive `confirmation-required`. Only the `codex` branch enforces the variant-specific requirements below for shared key RPCs.
- implementation-plan.md:218: **Codex command protocol** — use `auth:getAuthStatus` and `auth:checkConnection` for the safe C-HOME snapshot, including a fresh read before presenting a switch. Bind `expectedRevision` to the host-resolved home, observed kind, ownership, key revision and busy state. Compare against a fresh serialized read immediately before a mutation. No home path, marker, consumer list or provider override from the caller grants authority. Stale, missing required consent or wrong variant returns `confirmation-required` with fresh safe facts and no write, login or logout. Use exact §9.1 titles, payer, affected consumers, buttons, results and unknown variants from `design-spec.md:206-218,237-266`.

## Acceptance criteria

- Fields optional and ignored for `antigravity` and registry providers; strict variants only in the Codex branch.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx eslint libs/shared/src/lib/types/rpc/rpc-auth.types.ts libs/shared/src/lib/types/rpc.types.ts libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.schema.ts
```
