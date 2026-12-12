# Brief C5d — C-COST · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C5d.md`.

## Goal

Snapshot selection by projected connection and owner; `codex-api -> openai-codex` family mapping.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/usage-attribution.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/usage-attribution.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:263: | F8.4 quota | Keep ChatGPT account invalidation and official windows only for ChatGPT at `[1758] A/providers/codex/codex-account-usage.service.ts:606-636` and `[1758] A/quota/plan-usage.service.ts:258`. Gate `includeQuota` inside `[1758] X/codex-account-probe.ts:373-384` as well as lane callers. Update `[1758] L/limits/lane-owner.resolver.ts:128-133,162-164`, `[1758] L/limits/plan-limit-owner-discovery.service.ts:474-501,645-698` and `[1758] R/services/plan-limits-snapshot.service.ts:454-467,498-516`. Select using projected connection and actual owner. Keep both entries discoverable. | Home-only selection could show API totals as a ChatGPT plan. API and unknown never request ChatGPT quota. Mark stale values inactive, retain attribution, support Retry. |
- implementation-plan.md:264: | M-4 analytics | Add `codex-api → openai-codex` to family-only `[1758] S/providers/usage-attribution.ts:21-29,49-57`. Keep `[1758] L/cli-adapters/codex/codex-rollout-usage.reader.ts:171-175` emitting raw `codex` (canonical analytics `openai-codex`) and the Antigravity collector emitting `antigravity`. Extend G-COST SQL and session-stat dedup tests. | A second per-id collector would double-import a rollout. Preserve native thread, event and revision matching. Never import credentials from transcripts or account files. |
- implementation-plan.md:266: **Tests** — `codex-session-usage-owner.spec.ts`, `codex-chat-turn-stream.spec.ts`, `codex-account-usage.service.spec.ts`, `codex-rollout-usage.reader.spec.ts`, `usage-attribution.spec.ts` and G-COST suites. Seed a legacy home total, record two API keys and E in the same home and a separate second home, alternate with ChatGPT. Reopen and replay, verify unchanged historical records, one sum per home, no API quota request even on a lane check, no selected-owner duplication and working plan resets.

## Acceptance criteria

- Both entries discoverable; stale values marked inactive.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/usage-attribution.spec.ts
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx tsc --noEmit --project libs/shared/tsconfig.spec.json
npx eslint libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts libs/shared/src/lib/providers/usage-attribution.ts libs/shared/src/lib/providers/usage-attribution.spec.ts
```
- Coordinator (D-41, from G7d): the plan-limit snapshot resolves a `codex-api` session only through a known spend entry with the same `ownerForCodexHome` key and either `apiKeyUsage` or an explicit `codex-api` provider. Make sure that entry exists (C5c discovery) and is selected (C5d snapshot). Read report-G7d.md.
- Coordinator (from G7e, G-W11): G7e tests start at the canonical checkpoint family and raw `codex` replay. After you add the raw `codex-api -> openai-codex` alias to the shared map, cover the raw `codex-api` alias in `usage-attribution.spec.ts` (your write set) and report to the coordinator if a SQLite dedup test (`session-stats-repository.spec.ts`, outside your set) is still needed; never add a duplicate alias in SQLite. Read report-G7e.md.

## Coordinator note (C5b/C5c contract, D-75)

- `ProviderOwnerResolver.ownerForCodexApiHome(home?)` (snapshot owner, key `unknownOwnerKey('codex-api', ownerHome)`)
  and `codexApiSpendOwnerKey(home?)` (durable API spend address = legacy `unknownOwnerKey('openai-codex', ownerHome)`)
  come from C5b. C5c discovery emits `{ owner, spendOwnerKey }` for `codex-api`. The snapshot selects the
  `codex-api` spend entry by `spendOwnerKey`, never by a cached ChatGPT account key. This refines the D-41 note above.
- C5c exposes an optional `spendOwnerKey` on a known `DiscoveredPlanOwner` for `codex-api`. Match the snapshot
  owner with `ownerForCodexApiHome(home).key` and the spend entry with `codexApiSpendOwnerKey(home)`.
- From C5c: check the provider (`codex-api`) BEFORE comparing `entry.spendOwnerKey` with
  `codexApiSpendOwnerKey(home)`. The legacy spend address alone can equal an unknown ChatGPT home's key.
  Prefer matching the explicit `codex-api` entry by `snapshot.owner.key` for the normalized home.
