# Brief C3b — C-ACTION · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C3b.md`.

## Goal

Login service and App Server login client: saved-key activation only on the resolved home.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/codex-runtime/src/lib/codex-account-login-client.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/codex-runtime/src/lib/codex-account-login-client.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:214: | For the `codex` slot only, replace automatic save/login and unconditional logout branches and reject blank saves that bypass confirmed deletion. Preserve browser/device login, cancellation and native API client. | `H/api-key-methods.ts:205,243,315-318`, `[1758] H/api-key-methods.ts:179-225,232-245,278-338`, `[1758] H/interactive-login-methods.ts:51-95,113-125`, `[1758] A/providers/codex/codex-login.service.ts:177-198`, `[1758] X/codex-account-login-client.ts:64-77` |
- implementation-plan.md:223: | New `auth:activateSavedCodexKey({expectedRevision,confirmation})` F4.1, F4.3 | A, F for C18, or H. No key parameter and no resave. Host reads only Ptah `getProviderKey('codex')` via G-KEY for `codex-api`. Share post-save activation path. Send value only to `loginWithApiKey(resolvedHome,key)` → `account/login/start` with `{type:'apiKey',apiKey}`. Confirm fresh API home, then mark. | A renderer readback would expose the secret. Empty, unreadable, unknown, already active or missing capability stops before login. C7 Retry reads again and chooses A/F/H afresh. Unknown stays C10. |

## Acceptance criteria

- Only `account/login/start {type: apiKey}` receives the saved sentinel; browser/device login and cancel preserved.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.spec.ts
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-account-login-client.spec.ts
npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json
npx eslint libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.spec.ts libs/backend/codex-runtime/src/lib/codex-account-login-client.ts libs/backend/codex-runtime/src/lib/codex-account-login-client.spec.ts
```
