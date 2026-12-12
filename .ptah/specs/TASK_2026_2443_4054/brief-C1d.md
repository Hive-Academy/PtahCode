# Brief C1d — C-ID · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C1d.md`.

## Goal

Validation and target-resolution tests for `codex-api` (and `gemini-api` via `isKnownProvider`).

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:184: | Models and role matrix | Add `codex-api → openai-codex` to `[1758] S/providers/claude-connection-ids.ts:11-18`. Reuse G-ID catalogue paths and App Server `model/list` once per applicable home/account generation. Clear on switch. Mirror Codex supported cells and disclosures for all four role columns at `[1758] S/providers/background-role-matrix.ts:99-201`. Registry membership feeds the module function `isKnownProvider` at `[1758] A/auth/background-target-resolver.ts:42-46,79-101`. | An old account's offers cannot establish eligibility. Preserve unavailable selections and report model errors without changing account or pin. |
- implementation-plan.md:186: **Tests** — extend G-ID suite plus `codex-provider-entry.spec.ts`, `codex-native-runtime-refusal.spec.ts` and `workspace-llm-resolver.spec.ts`. In `background-target-resolver.spec.ts` verify that both `gemini-api` and `codex-api` pass the module function `isKnownProvider` through target resolution. Verify both App Server ids, unchanged alias behavior, native settings/RPC validation, no generic key lookup and distinct quotas.

## Acceptance criteria

- Both `gemini-api` and `codex-api` pass `isKnownProvider` through target resolution; distinct quotas.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts
```
- Coordinator (D-67, from report-C1a.md caller audit): write set extended with `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts` + its spec. At :187 the provider-session condition is false for `codex-api`, so `includeNativeApi` does not gate the new entry; check host availability (a host without the Codex App Server must not list `codex-api` as usable) and test it. In `auth-rpc.schema.ts` fix the stale proxy comment at :30-34.
