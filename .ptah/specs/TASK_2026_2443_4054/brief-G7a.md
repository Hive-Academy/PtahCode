# Brief G7a — G-COST · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G7a.md`.

## Goal

Charge API turns only with the launch-bound owner; CLI keeps covered value.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/utils/pricing.utils.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:129: | F8.1 turn pricing | `[1758] G/provider-session/provider-session-turn-stream.ts:257-268,426-432`, `[1758] G/provider-session/provider-session-usage-ledger.ts:52-78,383-405`, `S/utils/pricing.utils.ts:416-443`. Keep model/version, input, output, cache read/write, context and reported-cost provenance. Charge API turns only, retain CLI covered value. Pass resolved `billingMode` and API-only opaque `ownerKey` into `[1758] G/provider-session/provider-session-usage-capture.ts:53-100,117-131` and `[1758] L/lane-completion-outcome.ts:224-248`. Include native role runs through the same contribution path once. | Price-only contributions miss the spend ledger. Missing price yields unpriced usage or a partial lower bound. Missing billing evidence stays unknown. No spend from plan or estimates of unobserved usage. |
- implementation-plan.md:134: **Tests** — `provider-session-usage-ledger.spec.ts`, `provider-session-usage-capture.spec.ts`, `provider-owner.resolver.spec.ts`, `lane-completion-outcome.spec.ts`, `plan-limit-owner-discovery.service.spec.ts`, `plan-limits-snapshot.service.spec.ts`, `lane-spend-ledger.service.spec.ts`, `antigravity-transcript.collector.spec.ts` and `session-stats-repository.spec.ts`. Compare priced chat, role and lane with reopens, revisions, replacement mid-turn, cache tokens, unknown and missing prices. One charge per actual API turn, zero for covered value.

## Acceptance criteria

- Parity 112,113: one charge per actual API turn, zero for covered value; missing price = unpriced.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.spec.ts
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx eslint libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.spec.ts libs/shared/src/lib/utils/pricing.utils.ts
```
- Coordinator (D-34, from G7b): read report-G4e.md for the field/accessor that carries the opaque launch-bound `gemini-api` owner key (computed once per launch with `ownerForCredential`); pass it with the resolved billingMode into usage capture. Never re-resolve the owner from the current slot at completion. Every `gemini-api` usage writer must stamp an explicit `costBasis` (API, priced) because `canonicalUsageProviderId` maps `gemini-api` rows to `antigravity` at write time and `subscriptionUsageProvider('antigravity')` is true: a row without `costBasis` would show covered-by-subscription (session-stats-repository.ts:349-351, usage-pricing.service.ts:17). Add a spec case.
- Coordinator (D-36): `readonly ownerKey?: string` now exists on `ProviderSession` (provider-session-contracts provider-session.types.ts) and `BackgroundRunResult` (agent-sdk background-run.types.ts). Electron sets it only for `gemini-api` (report-G4e.md, provider-session-composition.ts). Read `live.ownerKey` per turn and `result.ownerKey` per background run; never re-resolve at completion.
- Coordinator (D-41, from G7d): write set extended with `apps/ptah-electron/src/di/provider-session-composition.ts` + `.spec.ts` (G4f changed this file in G-W9; read the committed version). The plan-limit snapshot reads per-session owners only from `PlanLimitLedgerService.sessionOwners()`. When a `gemini-api` provider session opens, register its launch-bound owner (the opaque owner computed once per launch, carried on `ProviderSession.ownerKey`) with `ledger.setSessionOwner(<chat session id>, quotaOwnerRefFromKey(ownerKey), <model scope or null>)` (ledger token `AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER`, already resolved in this file for Copilot). Never register a CLI-store owner for `gemini-api`; never register a key-derived owner for `antigravity-cli`. Never re-resolve the owner from the current key slot. Add composition spec cases for both ids. Read report-G7d.md.
- Coordinator (D-41 detail, G7d snapshot contract): `plan-limits-snapshot.service.ts` `providerSessionOwnerKey` resolves a `gemini-api` session only when the ledger's bound owner key equals a listed owner with `providerId === 'gemini-api'` and `identityKind === 'credential'`. The registered owner ref must carry exactly those values (check what `quotaOwnerRefFromKey` returns for a `ownerForCredential('gemini-api', key)` key). Add a spec that proves the round trip key -> ref -> snapshot match.
