# Brief C4d — C-RUN · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C4d.md`.

## Goal

Lane adapter and background runner carry the confirmed id.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:245: | F4.4 chat and F7.1 | Guard actual context before open, resume and turn at `[1758] X/codex-context.ts:1597`, `[1758] R/chat/codex-host/codex-chat-host-ports.ts:222-258,296-303`, `[1758] G/codex-app-server/codex-chat-adapter.ts:571-580,1092-1097`. Extend `[1758] K/codex-background-runner.ts:70,137-138,171-183,203` availability, target and profile. Check generation and normalized home again at submit, invalidate stale contexts on change. | Admission only at picker time misses external changes. Deny unknown/displaced and unsupported consumers, retain prior turns. Mark rejection only on explicit native evidence for this attempt. Never send a saved key to a run, spawn env or ChatGPT path. |
- implementation-plan.md:246: | F7.3 N-3 system lane | Replace fixed `providerId: 'codex'` in execution and catalogue profiles at `E/codex-lane-composition.ts:165,215`, `B/cli-engine/src/lib/codex-lane-runtime-composition.ts:176,242`, `[1758] E/codex-lane-composition.ts:165,215`, `[1758] B/cli-engine/src/lib/codex-lane-runtime-composition.ts:176,242`. Keep `providerId: 'codex'` in `buildCodexAccountProbeProfile` at `X/codex-account-probe.ts:416-428` as a non-payer probe label only. Never propagate it into connection usage rows. Project the **selected lane home's confirmed account** to `openai-codex` or `codex-api`, use the same F4 gates including E. Pass to `[1758] L/cli-adapters/codex/codex-app-server-lane.adapter.ts:310,368,495,769,1394,1487`, owner, run label and Used By. | Family `codex` identifies a binary only. It cannot override a pinned id, change a resumed payer or authorize a different home. Block missing proof. Count a detected lane under its confirmed account kind even when that assignment requires repair. |

## Acceptance criteria

- Unknown or displaced consumers denied; prior turns kept.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts
```

## Coordinator note (C2b, D-71)

- After C2b, `CodexBackgroundRunnerPorts.readAccount` receives only `{ codexHome, selection, signal }`,
  the runner admits only `openai-codex`, and Electron's `readAccount`
  (`apps/ptah-electron/src/di/codex-runtime-composition.ts`, about :1105) checks for a ChatGPT account.
- When this batch enables `codex-api` in the runner, add `providerId` (from `target.providerId`) to the
  `readAccount` input. Pre-approved write-set extension in this same wave:
  `apps/ptah-electron/src/di/codex-runtime-composition.ts` (+ `codex-runtime-composition.spec.ts`),
  limited to `readAccount`. It must check that the selected account type matches the connection
  (`chatgpt` for `openai-codex`, `apiKey` for `codex-api`) and call
  `billingAuth.admit(codexHome, providerId)`. A mismatch or a refused admission fails the run.
  No API fallback for `openai-codex` and no ChatGPT fallback for `codex-api` (D-12).
- No other C-W6 lane edits that file. C4c (C-W7) edits it after you.
