# Brief C4b — C-RUN · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C4b.md`.

## Goal

Chat host guards the context before open, resume and each turn.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/codex-runtime/src/lib/codex-context.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:245: | F4.4 chat and F7.1 | Guard actual context before open, resume and turn at `[1758] X/codex-context.ts:1597`, `[1758] R/chat/codex-host/codex-chat-host-ports.ts:222-258,296-303`, `[1758] G/codex-app-server/codex-chat-adapter.ts:571-580,1092-1097`. Extend `[1758] K/codex-background-runner.ts:70,137-138,171-183,203` availability, target and profile. Check generation and normalized home again at submit, invalidate stale contexts on change. | Admission only at picker time misses external changes. Deny unknown/displaced and unsupported consumers, retain prior turns. Mark rejection only on explicit native evidence for this attempt. Never send a saved key to a run, spawn env or ChatGPT path. |

## Acceptance criteria

- Switch between admission and turn: zero wrong-account turns; the saved key never reaches a run.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.lib.json
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx eslint libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.spec.ts libs/backend/codex-runtime/src/lib/codex-context.ts
```

## Coordinator note (C2b, D-71)

- Chat `turn/start` checks in `codex-context.ts` and `codex-chat-host-ports.ts` belong to this batch.
  Electron (C2b) supplies `billingAuth.admit(home, providerId)` next to `forHome` on that port. Call
  `admit` immediately before dispatch, for the selected connection id only. A refused admission
  fails the turn; it never falls back to the other Codex connection (D-12).

## Coordinator note (C-W6 file fence, D-73)

- Do NOT edit `apps/ptah-electron/src/di/codex-runtime-composition.ts`: C4d edits its `readAccount` in
  this same wave. C2b already passes host admission from `SDK_CODEX_HOME_AUTH` (report-C2b.md). If the
  Electron object needs a change so that `admit` reaches your port type, report the exact change and
  the coordinator applies it after the wave.
- C3c/C4e are on HEAD (report-C3c.md, report-C4e.md, D-73): a restored `openai-codex` session with no
  billing evidence stays `openai-codex`, so `admit(home, 'openai-codex')` before each dispatch is what
  keeps the payer correct. Never skip it on resume.
