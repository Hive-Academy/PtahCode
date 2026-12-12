# Brief G9e — G-USE · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G9e.md`.

## Goal

Dashboard: API usage-only account view, grouped and deduped by connection and owner.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:300-308`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:166: | F8 account and limits | `[1758] U/provider-account-card/provider-account-grouping.model.ts:19-65`, `[1758] U/plan-limits/plan-limits-panel.component.ts:232-256,302-316`, `[1758] U/plan-limits/provider-limit-card.view-model.ts:338-404,446-447,501-502`, `[1758] C/plan-limits.store.ts:239,297`, `C/providers-settings-state.service.ts:507-516`. Reuse `apiKeyUsageOnly` view for dashboard, Plan limits and Settings. Group/dedupe by connection and owner, select once, keep inactive/stale sibling, link back by id. Display “Recorded by Ptah”, “No plan limits for API keys. Showing usage only.”, Today/7-day/30-day counts and costs, price source, rates and units. | Catalogue grouping loses an account. Distinguish zero, partial lower bound, unpriced and unavailable with retry. CLI retains refresh, windows, reset, exhaustion and model-pool detail. |

## Acceptance criteria

- Parity 119,120: "Recorded by Ptah", "No plan limits for API keys. Showing usage only.", Today/7-day/30-day; zero, partial, unpriced and unavailable distinct; CLI windows unchanged.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.
- Template changes keep visible names, text status and focus behavior per design-spec.md §13; the coordinator runs typecheck-templates and the Electron visual review.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.spec.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts
npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.spec.json
npx eslint libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.ts libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.spec.ts libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts
```
