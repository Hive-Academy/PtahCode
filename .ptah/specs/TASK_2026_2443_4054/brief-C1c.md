# Brief C1c — C-ID · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C1c.md`.

## Goal

Empty env for both Codex ids with the legacy `codex` alias kept; native refusal and proxy guards.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:183: | D-8 dispatch | Add to registry, `AnthropicProviderId` and built-in check in `[1758] S/providers/provider-registry.ts:245-277,334-337,660-661,685-689`. Use guard for `providerRuntimeFor` → `codex-app-server`. Keep out of `PROVIDER_SESSION_PROVIDER_IDS`. Widen `CodexProfileSeed.providerId` at `[1758] S/types/session-runtime.types.ts:70-98`. Update `[1758] A/auth/provider-env-resolver.ts:241-254` to return empty env for both, retain legacy `codex` dispatch alias, extend `[1758] A/auth/codex-native-runtime-refusal.ts:18,34,49`, `[1758] A/auth/strategies/oauth-proxy.strategy.ts:41` and `[1758] A/auth/curator-proxy-manager.ts:76` guards. | Matching only the original id would hit generic auth. A family alias conveys no authorization. Assert zero SDK/proxy construction on both routes. |
- implementation-plan.md:186: **Tests** — extend G-ID suite plus `codex-provider-entry.spec.ts`, `codex-native-runtime-refusal.spec.ts` and `workspace-llm-resolver.spec.ts`. In `background-target-resolver.spec.ts` verify that both `gemini-api` and `codex-api` pass the module function `isKnownProvider` through target resolution. Verify both App Server ids, unchanged alias behavior, native settings/RPC validation, no generic key lookup and distinct quotas.

## Acceptance criteria

- Zero SDK or proxy construction on both routes; alias behavior unchanged.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.spec.ts
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx eslint libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.ts libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.spec.ts libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.ts
```
- Coordinator (D-67, from report-C1a.md caller audit): write set extended with `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts` + its spec. Since C1a, `codex-api` hits the native guard at :46 and throws the provider-session refusal; the Codex-specific branch matches only `openai-codex`. Route both Codex ids to the Codex native-runtime refusal, with a test. In `provider-env-resolver.ts` (:122) keep the legacy `codex` dispatch alias working while `codex-api` returns an empty env.
- Coordinator (D-68): `openai-codex` keeps `requiresProxy: true` for now (C1a flipped it; restored because `resolveStrategy` would route ChatGPT OAuth to `api-key`). Flip it here together with the strategy route for both Codex ids (`resolveStrategy`, `provider-env-resolver.ts` proxy decision, `effective-route` specs in auth-providers and rpc-handlers, `auth-strategy.types.spec.ts` EXPECTED map), with tests.
