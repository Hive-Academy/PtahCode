# Brief C1a — C-ID · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C1a.md`.

## Goal

Register `codex-api` (App Server runtime, usage pricing, empty endpoint); set stale `requiresProxy: true` on OpenAI Codex to false; extend native id guards.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-connection-ids.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-connection-ids.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/entries/codex-provider-entry.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/entries/codex-provider-entry.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/provider-registry.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/provider-registry.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:178: **Depends on** released Gemini slice, especially G-ID. **Input → output** connection id → exact App Server target and shared Codex catalogue. Extend all G-ID registration, validation, scope, collision, quota, SDK guard and picker tests for `codex-api`. Extend `S/providers/native-connection-ids.ts` with `isCodexConnectionId` for precisely the two connections and `codex-api → codex` for slot commands.
- implementation-plan.md:182: | M-1 descriptor | Define `codex-api` next to `openai-codex`, usage pricing, API auth, same defaults, empty endpoint. Change stale `requiresProxy: true` on OpenAI Codex to `false` and correct both comments to describe App Server and physical-slot distinction. `S/providers/entries/codex-provider-entry.ts:34,43-48`, `[1758] S/providers/entries/codex-provider-entry.ts:42-56`, `R/handlers/auth-rpc.schema.ts:28-36` and `[1758] R/handlers/auth-rpc.schema.ts:31-36,81-95`. | A translation proxy conflicts with native transport. Require host capability and fail before SDK/proxy routing. |
- implementation-plan.md:183: | D-8 dispatch | Add to registry, `AnthropicProviderId` and built-in check in `[1758] S/providers/provider-registry.ts:245-277,334-337,660-661,685-689`. Use guard for `providerRuntimeFor` → `codex-app-server`. Keep out of `PROVIDER_SESSION_PROVIDER_IDS`. Widen `CodexProfileSeed.providerId` at `[1758] S/types/session-runtime.types.ts:70-98`. Update `[1758] A/auth/provider-env-resolver.ts:241-254` to return empty env for both, retain legacy `codex` dispatch alias, extend `[1758] A/auth/codex-native-runtime-refusal.ts:18,34,49`, `[1758] A/auth/strategies/oauth-proxy.strategy.ts:41` and `[1758] A/auth/curator-proxy-manager.ts:76` guards. | Matching only the original id would hit generic auth. A family alias conveys no authorization. Assert zero SDK/proxy construction on both routes. |

## Acceptance criteria

- Parity 40,43: `providerRuntimeFor('codex-api')` = `codex-app-server`; not in `PROVIDER_SESSION_PROVIDER_IDS`; `isCodexConnectionId` exactly two ids; `codex-api -> codex` slot.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/native-connection-ids.spec.ts libs/shared/src/lib/providers/entries/codex-provider-entry.spec.ts libs/shared/src/lib/providers/provider-registry.spec.ts
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx tsc --noEmit --project libs/shared/tsconfig.spec.json
npx eslint libs/shared/src/lib/providers/native-connection-ids.ts libs/shared/src/lib/providers/native-connection-ids.spec.ts libs/shared/src/lib/providers/entries/codex-provider-entry.ts libs/shared/src/lib/providers/entries/codex-provider-entry.spec.ts libs/shared/src/lib/providers/provider-registry.ts libs/shared/src/lib/providers/provider-registry.spec.ts
```
- Coordinator (Gemini phase done, D-64): `isNativeApiProviderId` (`native-connection-ids.ts`) matches only `gemini-api` today. Gemini-phase code already names `codex-api` by string and will change behavior once the guard includes it: G9a native activation (`providers-connection-setup.service.ts`), G9b add-CLI modal exclusion, G4g curator sibling map (`sdk-internal-query.curator-llm.ts`), G8e drawer API tab set and shared catalogue (`connection-kind.ts`, `models-tiers-tab.component.ts` `toCatalogueProviderId` must map `codex-api` -> `openai-codex`), G10b Settings usage section, G10a `fetchModels` Gemini branch (`isGeminiConnectionId`, must stay Gemini-only). Do not edit those files (outside the write set). Run `git grep -n "isNativeApiProviderId\|'codex-api'" -- libs apps` and list in your report every caller whose behavior changes when `isNativeApiProviderId('codex-api')` becomes true, with what changes, so the coordinator can route them.
