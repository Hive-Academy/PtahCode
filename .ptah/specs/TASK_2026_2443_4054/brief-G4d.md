# Brief G4d — G-ACP · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G4d.md`.

## Goal

Separate Gemini background binding: approval sink, runner, eligibility.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/background-approval-sink.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:88: | Role execution | Register a separate Gemini binding sharing the agy profile at `[1758] E/provider-session-composition.ts:165,475-476`, `[1758] K/background-approval-sink.ts:8-17`, `[1758] K/provider-session-background-runner.ts:48,145,199,281-310,418-430,471,505`. Apply same connection-aware key callback, mode, permissions, effort parsing, MCP prefixes and error classification. Check readiness in `[1758] G/background-run/background-eligibility.service.ts:62-74`. | Reusing an entire CLI binding loses API authorization. Deny missing runner or restricted tool mode before a prompt. No generic SDK execution. |

## Acceptance criteria

- Parity 16,105: CLI role pin stays CLI; explicit Gemini role uses the id-gated key callback; missing runner or restricted tool mode denied before a prompt.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/background-run/background-approval-sink.ts libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.ts
```
