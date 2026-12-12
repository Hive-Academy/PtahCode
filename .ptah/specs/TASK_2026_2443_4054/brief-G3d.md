# Brief G3d — G-KEY · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G3d.md`.

## Goal

Status readers split by connection: probes, cache, auth and LLM handlers, background eligibility facts.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-probes.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:72: | Status readers and RPC | Apply the same split in `[1758] H/auth-status-probes.ts:69-100,118-124`, `[1758] H/auth-status-cache.ts:213-226,261-276`, `[1758] R/handlers/auth-rpc.handlers.ts:80-87,181,316-323`, `[1758] R/handlers/llm-rpc-app.handlers.ts:166-194,349` and `[1758] R/handlers/background-eligibility-facts.adapter.ts:68-93`. Extend safe status/route DTOs at `[1758] S/types/rpc/rpc-auth.types.ts:101-112,271,305-331,672-708` and `[1758] S/types/rpc.types.ts:1555-1563,2336-2355,3941-3942,4120-4124`. | A generic `hasProviderKey(providerId)` asks for the wrong slot. Missing native host capability yields disabled status. A dashboard or Settings status read never supplies a credential to a CLI run. |

## Acceptance criteria

- Missing native host capability yields disabled status; a status read never supplies a credential to a CLI run.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-probes.ts libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.ts libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.spec.ts
```
- Coordinator (D-29): use the committed host-only `NativeApiKeyAccess` (exported from `@ptah-extension/auth-providers`): `status(providerId)`, `revision(providerId)`, `save(slot, value)`, `delete(slot)`, `forLaunch(providerId, expectedRevision)`. Key writes and deletes go through save/delete so the revision advances. Never send the secret to the renderer or a log.
- Coordinator (D-26): `llm:setApiKey` in llm-rpc-app.handlers.ts must refuse native ids (`gemini-api`) with a fixed safe error; native keys are written only via `auth:setApiKey({provider:'antigravity'})`. Add a spec case.
