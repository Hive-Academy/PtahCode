# Brief G6c — G-RESUME · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G6c.md`.

## Goal

Gateway resume policy and provider-session execution use the projected clone.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:115: | Read/write separation | Read through `R/chat/session/chat-runtime-profile.service.ts:92-97`, `[1758] R/chat/session/chat-runtime-profile.service.ts:90-98,144-149`, `[1758] R/chat/session/chat-carry-over.service.ts:125,143,381-405` and `[1758] A/auth/provider-session-execution.ts:110-145` before target resolution and comparison. Pass the projected clone to native admission, resume and display. Match existing metadata updates against the original immutable binding, keep its stored provider field even on later turn writes, attribute only new turns to the resolved id. Check gateway policy at `[1758] B/gateway-chat-bridge/src/lib/gateway-native-resume-policy.ts:28-43`. | Generic equality aliases could also accept a new API id as CLI. Keep all mismatch guards. No implicit new session or thread transfer. Offer repair or explicit new session. |
- implementation-plan.md:119: **Tests** — `native-session-restore.spec.ts`, `session-metadata-store.spec.ts`, `chat-runtime-profile.service.spec.ts`, `chat-carry-over.service.spec.ts` and `gateway-native-resume-policy.spec.ts`. Freeze inputs, change workspace settings and key contents, restore twice, compare saved binding and raw seed before and after, exercise missing key, contradictory billing, changed workspace/home and explicit ids. Verify zero settings or migration writes.

## Acceptance criteria

- Changed home, profile or workspace, or an unavailable credential, blocks resume; no implicit new session.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx jest --config libs/backend/gateway-chat-bridge/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.spec.ts
npx tsc --noEmit --project libs/backend/gateway-chat-bridge/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/gateway-chat-bridge/tsconfig.spec.json
npx eslint libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.ts libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.spec.ts libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts
```
