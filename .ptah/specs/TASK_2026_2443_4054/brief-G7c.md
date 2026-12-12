# Brief G7c — G-COST · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G7c.md`.

## Goal

Lane completion and plan-limit owner discovery emit a distinct spend-only Gemini entry.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:129: | F8.1 turn pricing | `[1758] G/provider-session/provider-session-turn-stream.ts:257-268,426-432`, `[1758] G/provider-session/provider-session-usage-ledger.ts:52-78,383-405`, `S/utils/pricing.utils.ts:416-443`. Keep model/version, input, output, cache read/write, context and reported-cost provenance. Charge API turns only, retain CLI covered value. Pass resolved `billingMode` and API-only opaque `ownerKey` into `[1758] G/provider-session/provider-session-usage-capture.ts:53-100,117-131` and `[1758] L/lane-completion-outcome.ts:224-248`. Include native role runs through the same contribution path once. | Price-only contributions miss the spend ledger. Missing price yields unpriced usage or a partial lower bound. Missing billing evidence stays unknown. No spend from plan or estimates of unobserved usage. |
- implementation-plan.md:131: | Spend and limits | Reuse `[1758] B/vscode-core/src/services/lane-spend-ledger.service.ts:65-89` and `[1758] E/phase-1-infra.ts:173`. Upsert by owner/run/event and revision. Emit distinct spend-only Gemini entry from `[1758] L/limits/lane-owner.resolver.ts:128-133,162-164`, `[1758] L/limits/plan-limit-owner-discovery.service.ts:474-501,645-698`, `[1758] R/services/plan-limits-snapshot.service.ts:413,454-467,498-516`. Use exact session id, provider and owner for selection and refresh. | Borrowing CLI quota can disable paid work. Keep CLI windows on CLI only. Preserve stale readings and expose retry separately from confirmed empty periods. |

## Acceptance criteria

- CLI windows stay on CLI; stale readings kept; retry separate from confirmed empty.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts
```
- Coordinator (D-34, from G7b): a `gemini-api` lane must never get `ownerForAntigravity()` (the CLI-store owner) from lane-owner.resolver.ts; it uses the launch-bound credential owner (see report-G4e.md). `ownerForProviderKey('gemini-api')` is for discovery only, never to attribute a completed run. Add a spec case.
- Coordinator (D-35, from G5a): a standalone `gemini-api` lane gets its key in the agy adapter (antigravity-cli.adapter.ts, `forLaunch`). Its lane owner must be the launch-bound credential owner of that launch; read report-G5a.md and report-G4e.md for where the opaque owner is exposed. If no carrier exists for lanes, report it.
- Coordinator (D-41, from G7d): G7a registers the launch-bound `gemini-api` owner as the session owner in the plan-limit ledger. Discovery (`plan-limit-owner-discovery.service.ts`) must list that owner as a distinct spend-only credential entry (no quota windows, no CLI plan), so the snapshot can resolve the session. Read report-G7d.md.
- Coordinator (D-41 detail): the discovered spend-only entry must have `owner.key` equal to the launch-bound key, `owner.providerId === 'gemini-api'` and `owner.identityKind === 'credential'` (the G7d snapshot matches on these three fields).
