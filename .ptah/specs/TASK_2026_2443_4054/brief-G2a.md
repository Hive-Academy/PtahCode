# Brief G2a — G-ID · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G2a.md`.

## Goal

Explicit native early exit for `gemini-api` in env resolution; refuse generic key/proxy/SDK/draft paths for native ids before any secret read.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-proxy-pool.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/draft-verification.service.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:55: | D-8 env and routing | Make the native early exit explicit for Gemini in `A/auth/provider-env-resolver.ts:238-249` / `[1758] A/auth/provider-env-resolver.ts:241-254,349`. Return `emptyResolvedProviderEnv` with `env: {}`. Guard generic key, proxy, SDK and draft paths at `[1758] A/auth/provider-auth-resolver.ts:157,292,533`, `[1758] A/auth/provider-proxy-pool.ts:216-242`, `[1758] A/auth/strategies/api-key.strategy.ts:118,356,583`, `[1758] A/auth/draft-verification.service.ts:542,777`, `[1758] G/helpers/sdk-query-options-builder.ts:261` and `[1758] G/helpers/sdk-query-runner.service.ts:454`. Limit catalogue equality for key-owner invalidation at `[1758] G/sdk-agent-adapter.ts:174-175` to the existing Claude relationship. Compare native connections literally. | Generic key handling could leak into a Claude child. Refuse incompatible internal calls before resolving any secret or building an environment. |

## Acceptance criteria

- Parity 43: `gemini-api` returns `emptyResolvedProviderEnv` with `env: {}`; zero SDK, proxy and secret calls (spies); Claude and other ids unchanged.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx eslint libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts libs/backend/auth-providers/src/lib/auth/provider-proxy-pool.ts libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts libs/backend/auth-providers/src/lib/auth/draft-verification.service.ts
```
