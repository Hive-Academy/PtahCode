# Brief C5c — C-COST · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C5c.md`.

## Goal

Lane owner and plan-limit discovery separate `spendOwnerKey`; the rollout reader keeps raw `codex`.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:262: | F8.2–3 spend keys | `A/quota/provider-owner.resolver.ts:457-473`, `[1758] A/quota/provider-owner.resolver.ts:232-239,461-480`. Separate display/snapshot owner `unknownOwnerKey('codex-api', ownerHome)` from durable API spend lookup. Reuse the existing normalized-home derivation and legacy `unknownOwnerKey('openai-codex', ownerHome)` as the single home API ledger address for reads and writes, including E and key replacement. Separate `spendOwnerKey` from snapshot `owner.key` at `[1758] L/limits/plan-limit-owner-discovery.service.ts:645-698`. Never use a cached ChatGPT account key as API spend owner. | A key hash would fragment history. A second ledger or synthetic copy double counts. Preserve legacy events in place, no repartition of unattributable history. One actual home total across keys, isolated from other homes and plan accounts. |
- implementation-plan.md:263: | F8.4 quota | Keep ChatGPT account invalidation and official windows only for ChatGPT at `[1758] A/providers/codex/codex-account-usage.service.ts:606-636` and `[1758] A/quota/plan-usage.service.ts:258`. Gate `includeQuota` inside `[1758] X/codex-account-probe.ts:373-384` as well as lane callers. Update `[1758] L/limits/lane-owner.resolver.ts:128-133,162-164`, `[1758] L/limits/plan-limit-owner-discovery.service.ts:474-501,645-698` and `[1758] R/services/plan-limits-snapshot.service.ts:454-467,498-516`. Select using projected connection and actual owner. Keep both entries discoverable. | Home-only selection could show API totals as a ChatGPT plan. API and unknown never request ChatGPT quota. Mark stale values inactive, retain attribution, support Retry. |
- implementation-plan.md:264: | M-4 analytics | Add `codex-api → openai-codex` to family-only `[1758] S/providers/usage-attribution.ts:21-29,49-57`. Keep `[1758] L/cli-adapters/codex/codex-rollout-usage.reader.ts:171-175` emitting raw `codex` (canonical analytics `openai-codex`) and the Antigravity collector emitting `antigravity`. Extend G-COST SQL and session-stat dedup tests. | A second per-id collector would double-import a rollout. Preserve native thread, event and revision matching. Never import credentials from transcripts or account files. |

## Acceptance criteria

- Parity 117,121: one sum per home; no duplicate import.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.spec.ts
```
- Coordinator (D-41, from G7d): the plan-limit snapshot resolves a `codex-api` session only through a known spend entry with the same `ownerForCodexHome` key and either `apiKeyUsage` or an explicit `codex-api` provider. Make sure that entry exists (C5c discovery) and is selected (C5d snapshot). Read report-G7d.md.
