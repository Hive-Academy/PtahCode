# Brief G7b — G-COST · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G7b.md`.

## Goal

Gemini spend owner from the launch-bound key; family mapping at the reporting boundary.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/quota/plan-credential.source.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/usage-attribution.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/usage-attribution.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:130: | F8.2 owner | Separate `gemini-api` before catalogue normalization at `A/quota/provider-owner.resolver.ts:189,526`, `[1758] A/quota/provider-owner.resolver.ts:232-239,362-374,530-531,664`. Use existing `credentialOwnerKey('gemini-api', key)` with the credential bound at launch. Discovery reads only via the G-KEY slot map. Keep the Antigravity CLI-store owner. Guard `[1758] A/quota/plan-credential.source.ts:102` from treating native slots as generic plan keys. | A profile or current-slot lookup on completion moves spend on replacement. Unknown owner stays unattributed. No secret, prefix or raw home in labels. |
- implementation-plan.md:132: | M-4 analytics | Map `gemini-api → antigravity` only at family reporting boundary `[1758] S/providers/usage-attribution.ts:21-29,49-57`. Guard/test `[1758] B/usage-analytics/src/lib/collectors/antigravity-transcript.collector.ts:161-169`, `[1758] Z/usage-analytics-sql.ts:33-65,113-120` and `[1758] Z/session-stats-repository.ts:294-297,375-424` for shared native thread/run identity, dedup live and replay. | Separate collector families split totals. Never infer the credential from imported transcripts or replay a ledger debit. |

## Acceptance criteria

- Parity 117,118: `credentialOwnerKey('gemini-api', key)`; replacement does not move spend; no secret or prefix in labels.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/usage-attribution.spec.ts
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx tsc --noEmit --project libs/shared/tsconfig.spec.json
npx eslint libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts libs/backend/auth-providers/src/lib/quota/plan-credential.source.ts libs/shared/src/lib/providers/usage-attribution.ts libs/shared/src/lib/providers/usage-attribution.spec.ts
```
