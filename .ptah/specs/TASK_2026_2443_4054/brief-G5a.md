# Brief G5a — G-LANE · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G5a.md`.

## Goal

Standalone agy lane: bare system lane = `antigravity-cli` with zero key reads; only explicit `gemini-api` receives the host key.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/agent-process.types.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:100: | F7.2 D-13 | In `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts:69,248-254,409-421` and `[1758] L/cli-adapters/antigravity-cli.adapter.ts:256-260,396,412-421` replace the free family-key lookup with the G-ACP id guard. A bare system agy lane is `antigravity-cli`. Only explicit `gemini-api` receives the host key, matching ACP method, owner and billing basis. Share detection at `[1758] L/cli-detection.service.ts:199-201`. | A family key toggle recreates the hidden payer. Reject contradictory or unsupported lane requests and changed resume bindings. |
- implementation-plan.md:101: | Producer → spawn | Thread a narrowed native connection field through `[1758] S/types/agent-process.types.ts:584-596,772`, `[1758] L/cli-adapters/cli-adapter.interface.ts:180,284`, `[1758] L/agent-process-manager.service.ts:1020,1845,1987,4632` and `[1758] L/messaging/agent-lane-resume.service.ts:79`. Align `[1758] B/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.ts:90-100`, `[1758] B/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.ts:460` and `[1758] B/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts:208-230`. | CLI type alone cannot encode the key lane. Reject cross-family ids, untrusted env/key overrides and silent downgrade by older hosts. |
- implementation-plan.md:104: **Tests** — `L/cli-adapters/antigravity-cli.adapter.acp.spec.ts:415-420` and `Y/antigravity-acp-profile.spec.ts:146-153` (also `[1758] L/cli-adapters/antigravity-cli.adapter.acp.spec.ts:415-424` and `[1758] Y/antigravity-acp-profile.spec.ts:136-160`) each **rewrite: inverted for antigravity-cli, kept for gemini-api**. Retain the positive assertions under Gemini. In `agent-process-manager.service.spec.ts`, `agent-lane-resume.service.spec.ts` and `ptah-cli-registry.spec.ts` test bare system, explicit API, resumed, unsupported, inherited and malicious override inputs. Capture all CLI child envs with the key saved. Assert no sentinel anywhere on CLI sign-in spawns and no `GEMINI_API_KEY` on agy CLI, exactly one allowed destination on the API launch.

## Acceptance criteria

- D-13, parity 15,78. REWRITE `antigravity-cli.adapter.acp.spec.ts:415-424`: inverted for `antigravity-cli`, kept for `gemini-api`.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx eslint libs/shared/src/lib/types/agent-process.types.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts
```
