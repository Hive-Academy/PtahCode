# Brief C4e — C-RUN · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C4e.md`.

## Goal

Codex restore projection: legacy `openai-codex` with API billing -> `codex-api`.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-session-restore.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-session-restore.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/session-runtime-identity.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/session-metadata-store.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.ts:70-90,200-240`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:247: | F9.4 projection | Extend G-RESUME. Legacy `openai-codex` with original API `billingMode` resolves to `codex-api`. Subscription remains `openai-codex`. Keep explicit new ids intact. Use trusted original seed or compatible session-bound `codexUsageCheckpoint.billingMode` when available. `G/session-metadata-store.ts:567,1696`, `[1758] G/codex-app-server/codex-session-usage-owner.ts:81,208-215` and `[1758] G/codex-app-server/session-runtime-identity.ts:65-73`. Apply before live/persisted comparison. Keep #1758 Claude reconciliation scoped to Claude. | Today's home, a rate, stored key or workspace driver cannot prove old billing. Conflicting, mixed or absent evidence blocks. A legacy system thread carrying only `codex` requires matching independent native payer evidence. No identity rewrite. |
- implementation-plan.md:249: **Assumption — verify after rebase**. Inspect real restored Codex fixture checkpoint retention. `[1758] S/types/session-runtime.types.ts:88-98` has no billing field on `CodexProfileSeed` and `[1758] G/session-metadata-store.ts:567` makes checkpoint optional. Test pre-first-turn resume with the new explicit creation evidence and older records with no trustworthy mode.

## Acceptance criteria

- Parity 101. Rebase check 5 as tests: pre-first-turn resume works; older records without a trustworthy mode stay unresolved.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/native-session-restore.spec.ts
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx tsc --noEmit --project libs/shared/tsconfig.spec.json
npx eslint libs/shared/src/lib/providers/native-session-restore.ts libs/shared/src/lib/providers/native-session-restore.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/session-runtime-identity.ts libs/backend/agent-sdk/src/lib/session-metadata-store.ts libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts
```
