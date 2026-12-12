# Brief C5a — C-COST · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C5a.md`.

## Goal

Dispatch-time mode and owner on Codex turns and checkpoints.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/session-metadata-store.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:261: | F8.1 pricing | Use dispatch-time verified mode and owner in `[1758] R/chat/codex-host/codex-chat-host-ports.ts:222-258,296-303`, `[1758] G/codex-app-server/codex-chat-turn-stream.ts:272-299`, `[1758] G/codex-app-server/codex-session-usage-owner.ts:81,208-215,226-239` and `[1758] G/session-metadata-store.ts:412-432,2058`. Preserve token/cache semantics, provenance, model, pricing segments, checkpoint revisions and corrections. Carry resolved connection on new contributions even where the original saved identity was aliased. | Deriving mode on replay moves history. Unknown stays unknown. Missing price keeps usage and known lower bound. Use one accepted delta per revision with idempotent correction. |

## Acceptance criteria

- Parity 115: one accepted delta per revision; unknown stays unknown.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.spec.ts
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx eslint libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.spec.ts libs/backend/agent-sdk/src/lib/session-metadata-store.ts libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts
```

## Coordinator note (C4b, C4e, D-73..D-75)

- C4e (report-C4e.md "Rebase check 5"): the usage owner accepts a legacy checkpoint `billingMode` but its
  serializer omits it. Record the dispatch-time billing mode (the live mode that passed admission for this
  turn) in the checkpoint, so later restores have evidence. Never derive the mode from pricing, the
  current home or a stored key. Keep the C4e checkpoint validation and the D-73 restore rule intact.
- C4b put `admitChatDispatch` on the frozen chat profile in `codex-chat-host-ports.ts`; keep it. Usage for
  `codex-api` goes to `codexApiSpendOwnerKey(home)` and the owner to `ownerForCodexApiHome(home)` (C5b,
  D-75); `openai-codex` keeps `ownerForCodexHome(home)`. Never use a cached ChatGPT key for API spend.
