# Brief C2b — C-HOME · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C2b.md`.

## Goal

Serialized per-home queue, generation and invalidation in the status cache and Codex runtime composition.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/codex-runtime-composition.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:199: | Concurrency and refresh | Serialize per-home operations and global slot mutations in one host queue with monotonic generation, stale-response rejection and fresh precondition checks. Include pending interactive login until terminal result. Mark both routes busy while switching. Invalidate cached evidence, active contexts, checks, model offers, roles, Used By, owner and limits on external change or mutation. Reconcile on Settings open, check, restart, pre-dispatch and every success, cancel or failure. `[1758] H/auth-status-cache.ts:213-226,261-276`, `[1758] E/codex-runtime-composition.ts:653,863-876,1047,1077`. | A cached boolean permits stale dispatch. Discard late generation results, block new turns during transition. Preserve previous turns and pins. No account mutation from reads, selection or discovery. |

## Acceptance criteria

- Parity 66: late generation results discarded; a switch marks both routes busy.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts apps/ptah-electron/src/di/codex-runtime-composition.ts
```
