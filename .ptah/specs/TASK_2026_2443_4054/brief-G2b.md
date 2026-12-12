# Brief G2b — G-ID · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G2b.md`.

## Goal

Catalogue-aware model lookup and role resolution for `gemini-api`; known-provider acceptance.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/provider-models.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/provider-models.service.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/active-provider-resolver.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts:40-110`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:54: | D-8 validators | Registry inclusion feeds `isBuiltInProviderId`, custom collision guard, RPC provider refinement and the module function `isKnownProvider` in `A/auth/background-target-resolver.ts:42-46` via `getAnthropicProvider`. Test all four through their public callers and retain separate storage-slot validation. `[1758] S/providers/provider-registry.ts:334-337,559`, `[1758] T/repositories/custom-provider-store.ts:265`, `[1758] R/handlers/auth-rpc.schema.ts:35-36,60-95`, `[1758] A/auth/background-target-resolver.ts:42-46,79-101,148-183`. | Separate special-case allowlists diverge. Reject custom collisions and native ids on generic key writes before any mutation. |
- implementation-plan.md:56: | F5.3 models | Add `gemini-api → antigravity-cli` at `[1758] S/providers/claude-connection-ids.ts:11-18`. Apply at catalogue lookup, cache, tier and dynamic listing boundaries in `[1758] A/provider-models.service.ts:179,357,505,1502-1503`, `[1758] R/handlers/provider-rpc.handlers.ts:340-351,409-443,712,1087`. Test tier overrides at `[1758] R/handlers/config-rpc.handlers.ts:863-870`. Register discovery once per catalogue, return offers under requested id, preserve effort and missing-model feedback. Guard generic reads at `[1758] R/bots/bot-catalog-adapter.ts:104` and `[1758] R/services/lane-model-listing.adapter.ts:267-271`. | Duplicating discovery can produce conflicting tiers. Do not turn failed discovery into a new payer. Keep previously selected unavailable models visible. |
- implementation-plan.md:57: | F7 roles | Add explicit Gemini cells mirroring Antigravity in `[1758] S/providers/background-role-matrix.ts:58,99-201,214-231`. Setup tools and curator supported with ACP disclosures, setup tools off and enhancement retain `tools-off-reads-workspace`. Preserve exact ids in `[1758] S/providers/background-admission.ts:221-223` and `[1758] A/auth/workspace-llm-resolver.ts:246,317,353,384,487,589,614,727,753,884`. Exempt API ids from catalogue quota collapse here and in `planOwnerProviderId`. | Runtime-only inference loses restrictions. Deny unsupported roles with their reason, before execution. |

## Acceptance criteria

- F5.3, parity 42,100: offers under `gemini-api`, one discovery per catalogue, effort kept; `isKnownProvider` accepts `gemini-api` via target resolution; API ids exempt from quota collapse.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/provider-models.service.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx eslint libs/backend/auth-providers/src/lib/provider-models.service.ts libs/backend/auth-providers/src/lib/provider-models.service.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/active-provider-resolver.ts
```
