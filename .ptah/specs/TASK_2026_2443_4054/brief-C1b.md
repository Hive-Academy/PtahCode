# Brief C1b — C-ID · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C1b.md`.

## Goal

Catalogue row `codex-api -> openai-codex`; Codex role cells; widen `CodexProfileSeed.providerId`.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/claude-connection-ids.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/claude-connection-ids.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/background-role-matrix.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/background-role-matrix.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/session-runtime.types.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:183: | D-8 dispatch | Add to registry, `AnthropicProviderId` and built-in check in `[1758] S/providers/provider-registry.ts:245-277,334-337,660-661,685-689`. Use guard for `providerRuntimeFor` → `codex-app-server`. Keep out of `PROVIDER_SESSION_PROVIDER_IDS`. Widen `CodexProfileSeed.providerId` at `[1758] S/types/session-runtime.types.ts:70-98`. Update `[1758] A/auth/provider-env-resolver.ts:241-254` to return empty env for both, retain legacy `codex` dispatch alias, extend `[1758] A/auth/codex-native-runtime-refusal.ts:18,34,49`, `[1758] A/auth/strategies/oauth-proxy.strategy.ts:41` and `[1758] A/auth/curator-proxy-manager.ts:76` guards. | Matching only the original id would hit generic auth. A family alias conveys no authorization. Assert zero SDK/proxy construction on both routes. |
- implementation-plan.md:184: | Models and role matrix | Add `codex-api → openai-codex` to `[1758] S/providers/claude-connection-ids.ts:11-18`. Reuse G-ID catalogue paths and App Server `model/list` once per applicable home/account generation. Clear on switch. Mirror Codex supported cells and disclosures for all four role columns at `[1758] S/providers/background-role-matrix.ts:99-201`. Registry membership feeds the module function `isKnownProvider` at `[1758] A/auth/background-target-resolver.ts:42-46,79-101`. | An old account's offers cannot establish eligibility. Preserve unavailable selections and report model errors without changing account or pin. |

## Acceptance criteria

- Parity 42: shared models only.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/claude-connection-ids.spec.ts libs/shared/src/lib/providers/background-role-matrix.spec.ts
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx tsc --noEmit --project libs/shared/tsconfig.spec.json
npx eslint libs/shared/src/lib/providers/claude-connection-ids.ts libs/shared/src/lib/providers/claude-connection-ids.spec.ts libs/shared/src/lib/providers/background-role-matrix.ts libs/shared/src/lib/providers/background-role-matrix.spec.ts libs/shared/src/lib/types/session-runtime.types.ts
```
- Coordinator (D-67, C-W1): `background-role-matrix.ts` `NativeProviderId` already includes `'codex-api'` (type-only fix after C1a widened `AnthropicProviderId`; it restored zero shared tsc errors). C1b still owns the `codex-api` role cells and their spec; until then `codex-api` has no cell, so no background role is eligible for it.
