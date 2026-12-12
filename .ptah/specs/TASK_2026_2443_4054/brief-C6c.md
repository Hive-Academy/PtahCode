# Brief C6c — C-VIEW · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C6c.md`.

## Goal

Pure §9 confirmation model; add the `[codex-api, openai-codex]` pair.

## Write set (only these)

- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:204-267`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:272: **Depends on** C-ID, C-ACTION, C-RUN, C-COST, G-VIEW, G-USE. **Input → output** scoped driver, safe home revision, slot, checks and both consumer lists → paired card models, confirmed commands, refreshed owners and recovery. Extend G-VIEW and G-USE files for the second pair. Create `P/codex-connection-confirmation.ts` for the pure §9 command/confirm selection and copy model.
- implementation-plan.md:279: | F2, F4 drawers | Move `D/codex-api-key-block.component.ts:37-107,128-205` from `[1758] D/credentials-tab.component.ts:174-198,415` to `codex-api` only. Bind `homeAccount`, `ptahActivated`, `activeAccountConfirmed`, `consumersOfSelf`, `consumersOfPartner` and expected revision. Reuse Gemini form rules, OpenAI field and exact home-dependent warnings. Render A/C/D/E/F/H/I inline, including ChatGPT-only secondary store option, C17 Stop and no false saved label. | Saving before confirmation is irreversible. Cancel retains typed draft at confirm, abandon edit clears it. Storage failure refocuses input. Partial success clears it and offers activation retry, replace or remove. |

## Acceptance criteria

- §9 truth table incl. A/B/C/D/E/F/H/I and stale or forged variants.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx eslint libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts
```
