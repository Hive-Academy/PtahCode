# Brief C4a — C-RUN · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C4a.md`.

## Goal

Admission by exact id: ChatGPT for `openai-codex`; API activation or E for `codex-api`.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:244: | F4.8 eligibility | Extend G-KEY effective route, checks, status probes, background facts and native discovery by exact id. `[1758] A/auth/workspace-provider-profile-resolver.ts:316-333,359-390,417,446-459,642,909` hardcodes the old id in start, comparison and seed. Propagate the chosen id through `[1758] G/codex-app-server/routing-agent-adapter.ts:129-138,377,412` and `[1758] E/codex-runtime-composition.ts:653,863-876,1047,1077`. | A signed-in predicate admits both payers. Explicit `openai-codex` requires confirmed ChatGPT. Explicit `codex-api` requires confirmed API with current readable saved activation or E on absent slot, no rejection or pending switch. Mismatch blocks without a login, fallback, prompt or assignment rewrite. |
- implementation-plan.md:245: | F4.4 chat and F7.1 | Guard actual context before open, resume and turn at `[1758] X/codex-context.ts:1597`, `[1758] R/chat/codex-host/codex-chat-host-ports.ts:222-258,296-303`, `[1758] G/codex-app-server/codex-chat-adapter.ts:571-580,1092-1097`. Extend `[1758] K/codex-background-runner.ts:70,137-138,171-183,203` availability, target and profile. Check generation and normalized home again at submit, invalidate stale contexts on change. | Admission only at picker time misses external changes. Deny unknown/displaced and unsupported consumers, retain prior turns. Mark rejection only on explicit native evidence for this attempt. Never send a saved key to a run, spawn env or ChatGPT path. |

## Acceptance criteria

- Parity 17,100,114: mismatch blocks without login, fallback or rewrite.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx eslint libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.ts libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts
```
