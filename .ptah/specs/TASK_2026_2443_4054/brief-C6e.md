# Brief C6e — C-VIEW · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C6e.md`.

## Goal

ChatGPT sign-in gated by confirm B on API and unknown homes, wizard included.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-agent-behavior.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/codex-sign-in.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/codex-sign-in.service.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/auth-state.service.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:204-267`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:280: | ChatGPT and hint | Keep `D/codex-sign-in-block.component.ts:25-76,93-107,160-164`, `D/codex-agent-behavior.component.ts:5-16`, `[1758] C/codex-sign-in.service.ts:69,96`, `[1758] C/auth-state.service.ts:552,1138,1306`, `P/providers-settings.component.ts:366-378,644-648,1378-1380`. Gate B before browser/device sign-in per C-ACTION including wizard. Preserve progress, device code copy, restart/cancel, detection and stale status. Behavior and sandbox edited only on OpenAI Codex, API has §10 link. | A second editor risks conflicting writes. O1 shows §8 alert and “Open Codex API” only on confirmed ChatGPT plus G-VIEW selection rule. Otherwise pointer and relevant repair state. Hint navigation never activates or assigns. |
- implementation-plan.md:293: | O1–O6 | O1 ChatGPT hint when eligible. O2 API home → Sign in with ChatGPT, B. O3 blocked overlay on O2/O4/O5/O6. O4 unknown → Retry then B on sign-in. O5 signed out → sign in directly. O6 missing server → Check again. |

## Acceptance criteria

- Parity 79,80,81: progress, device code copy, restart and cancel kept; behavior/sandbox only on OpenAI Codex.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.
- Template changes keep visible names, text status and focus behavior per design-spec.md §13; the coordinator runs typecheck-templates and the Electron visual review.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/codex-sign-in.service.spec.ts
npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/core/tsconfig.spec.json
npx eslint libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-agent-behavior.component.ts libs/frontend/core/src/lib/services/codex-sign-in.service.ts libs/frontend/core/src/lib/services/codex-sign-in.service.spec.ts libs/frontend/core/src/lib/services/auth-state.service.ts
```

## Coordinator note (C3a, D-72)

- `CodexSignInService.start/restart(mode, expectedRevision?)` currently sends `expectedRevision ?? 0`
  (interim, marked with a comment). Pass the real `codexHome.revision` from the latest status snapshot,
  send `confirmation: 'B'` only after the user confirms switching away from an API or unknown account,
  and remove the `?? 0` fallback. Handle `reason: 'confirmation-required'` and `'busy'` in the UI.
