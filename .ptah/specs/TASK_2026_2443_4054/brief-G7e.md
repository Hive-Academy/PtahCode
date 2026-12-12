# Brief G7e — G-COST · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G7e.md`.

## Goal

Analytics dedup tests for shared native thread/run identity; guard edits only if a test fails.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.ts:150-180`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:132: | M-4 analytics | Map `gemini-api → antigravity` only at family reporting boundary `[1758] S/providers/usage-attribution.ts:21-29,49-57`. Guard/test `[1758] B/usage-analytics/src/lib/collectors/antigravity-transcript.collector.ts:161-169`, `[1758] Z/usage-analytics-sql.ts:33-65,113-120` and `[1758] Z/session-stats-repository.ts:294-297,375-424` for shared native thread/run identity, dedup live and replay. | Separate collector families split totals. Never infer the credential from imported transcripts or replay a ledger debit. |
- implementation-plan.md:134: **Tests** — `provider-session-usage-ledger.spec.ts`, `provider-session-usage-capture.spec.ts`, `provider-owner.resolver.spec.ts`, `lane-completion-outcome.spec.ts`, `plan-limit-owner-discovery.service.spec.ts`, `plan-limits-snapshot.service.spec.ts`, `lane-spend-ledger.service.spec.ts`, `antigravity-transcript.collector.spec.ts` and `session-stats-repository.spec.ts`. Compare priced chat, role and lane with reopens, revisions, replacement mid-turn, cache tokens, unknown and missing prices. One charge per actual API turn, zero for covered value.

## Acceptance criteria

- Parity 121: replay of each credential adds no spend; credential never inferred from transcripts.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.spec.ts
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json
npx eslint libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts
```
- Coordinator (D-34, from G7b): add a test that a `gemini-api` usage row (stored as `antigravity` by `canonicalUsageProviderId`) with an API `costBasis` is not reported as covered-by-subscription (session-stats-repository.ts:349-351).
