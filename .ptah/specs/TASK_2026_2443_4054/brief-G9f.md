# Brief G9f — G-USE · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G9f.md`.

## Goal

Plan-limits store and settings state select once per connection and owner.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/plan-limits.store.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/plan-limits.store.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings-state.service.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:166: | F8 account and limits | `[1758] U/provider-account-card/provider-account-grouping.model.ts:19-65`, `[1758] U/plan-limits/plan-limits-panel.component.ts:232-256,302-316`, `[1758] U/plan-limits/provider-limit-card.view-model.ts:338-404,446-447,501-502`, `[1758] C/plan-limits.store.ts:239,297`, `C/providers-settings-state.service.ts:507-516`. Reuse `apiKeyUsageOnly` view for dashboard, Plan limits and Settings. Group/dedupe by connection and owner, select once, keep inactive/stale sibling, link back by id. Display “Recorded by Ptah”, “No plan limits for API keys. Showing usage only.”, Today/7-day/30-day counts and costs, price source, rates and units. | Catalogue grouping loses an account. Distinguish zero, partial lower bound, unpriced and unavailable with retry. CLI retains refresh, windows, reset, exhaustion and model-pool detail. |
- implementation-plan.md:168: **Tests** — `main-agent-options.spec.ts`, `main-agent-reassign-popover.component.spec.ts`, `connection-usage.spec.ts`, `provider-consumer-rows.spec.ts`, `provider-consumer-assignments.component.spec.ts`, `cli-matrix-rows.spec.ts`, `provider-account-grouping.model.spec.ts`, `provider-limit-card.view-model.spec.ts` and `plan-limits.store.spec.ts`. Pin curator to Gemini API, follow main with Enhancement, switch main to Antigravity. Only main and follower move. Check named assignment, setup undo, model feedback, per-scope inheritance, failed write, two cold restarts, same-model distinct owners and total reconciliation.

## Acceptance criteria

- One Selected; inactive or stale sibling kept; link back by id.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/plan-limits.store.spec.ts
npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/core/tsconfig.spec.json
npx eslint libs/frontend/core/src/lib/services/plan-limits.store.ts libs/frontend/core/src/lib/services/plan-limits.store.spec.ts libs/frontend/core/src/lib/services/providers-settings-state.service.ts
```
