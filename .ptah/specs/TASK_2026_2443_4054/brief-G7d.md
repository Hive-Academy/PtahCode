# Brief G7d — G-COST · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G7d.md`.

## Goal

Spend ledger upserts by owner/run/event/revision; plan-limit snapshot selects by exact session, provider and owner.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/vscode-core/src/services/lane-spend-ledger.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/vscode-core/src/services/lane-spend-ledger.service.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/phase-1-infra.ts:165-185`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:131: | Spend and limits | Reuse `[1758] B/vscode-core/src/services/lane-spend-ledger.service.ts:65-89` and `[1758] E/phase-1-infra.ts:173`. Upsert by owner/run/event and revision. Emit distinct spend-only Gemini entry from `[1758] L/limits/lane-owner.resolver.ts:128-133,162-164`, `[1758] L/limits/plan-limit-owner-discovery.service.ts:474-501,645-698`, `[1758] R/services/plan-limits-snapshot.service.ts:413,454-467,498-516`. Use exact session id, provider and owner for selection and refresh. | Borrowing CLI quota can disable paid work. Keep CLI windows on CLI only. Preserve stale readings and expose retry separately from confirmed empty periods. |

## Acceptance criteria

- Parity 117,118: no duplicate debit on replay.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx jest --config libs/backend/vscode-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-core/src/services/lane-spend-ledger.service.spec.ts
npx tsc --noEmit --project libs/backend/vscode-core/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/vscode-core/tsconfig.spec.json
npx eslint libs/backend/vscode-core/src/services/lane-spend-ledger.service.ts libs/backend/vscode-core/src/services/lane-spend-ledger.service.spec.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts
```
