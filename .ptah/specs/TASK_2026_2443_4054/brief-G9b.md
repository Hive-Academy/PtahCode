# Brief G9b — G-USE · TASK_2026_2443_4054

Required Skills: angular-developer

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G9b.md`.

## Goal

Consumer rows and assignments: Gemini choices with credential label, eligibility and tools disclosure; natives kept out of generic CLI creation.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-commit.service.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:163: | F6 Used By | `[1758] P/connection-usage.ts:47,84-113`, `[1758] P/provider-consumer-rows.ts:274-281`, `P/providers-settings.component.ts:472-477,535,987-1013`, `D/overview-tab.component.ts:201-236`. Share one scoped consumer projection across badges, hints, links and rows. Key by effective connection, distinguish pinned/follow-main, named and system. | A raw selection count misses inherited consumers. Preserve blocked names and deep links. Loading, incomplete, error with Retry and confirmed zero remain distinct. |
- implementation-plan.md:164: | F7 choices | `P/provider-consumer-assignments.component.ts:820-827,1048-1066,1151-1156`, `C/providers-commit.service.ts:217-221,361-362,658`, `P/add-cli-instance-modal.component.ts:46-53,145-160`. Render setup including tools-off, memory curator, enhancement and named-agent choices with credential label, eligibility reason, tools disclosure and native model pair. Preserve setup save/undo and unavailable edits. | Filtering invalid saved assignments hides recovery. Block unsupported submits, keep both native connections out of generic CLI creation. |

## Acceptance criteria

- Parity 102,103,105,106: curator pinned to Gemini API, enhancement follows main, switch main to Antigravity: only main and follower move; setup undo kept. Leave `codexSignInLabels` at provider-consumer-rows.ts:296-303 (C6a).
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.
- Template changes keep visible names, text status and focus behavior per design-spec.md §13; the coordinator runs typecheck-templates and the Electron visual review.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
npx eslint libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.ts libs/frontend/core/src/lib/services/providers-commit.service.ts
```
