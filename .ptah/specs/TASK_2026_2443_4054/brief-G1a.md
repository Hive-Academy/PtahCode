# Brief G1a — G-ID · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G1a.md`.

## Goal

Register `gemini-api` as a native provider-session descriptor; create native id guards and the API id -> slot map; keep native ids out of generic Ptah CLI instances (registry:693-699).

## Write set (only these)

- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-connection-ids.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-connection-ids.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/provider-registry.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/provider-registry.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/index.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/provider-registry.ts:240-340,630-700`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:48: **Depends on** merged #1758. **Input → output** scoped provider id and optional model → exact validated connection, native runtime and independent catalogue key. Create `S/providers/native-connection-ids.ts` for narrow type guards, API id → physical slot and the inverse for status invalidation. Export through the shared provider surface. Add Gemini entries only here, extend for Codex in C-ID.
- implementation-plan.md:52: | F1.4 descriptor | Add `gemini-api` alongside `[1758] S/providers/entries/provider-session-provider-entries.ts:18-32` with `providerSession: 'antigravity'`, `authType: 'apiKey'`, `pricingModel: 'usage'`, empty base URL, `requiresProxy: false`. Legacy descriptor env metadata stays inert. Register once at `[1758] S/providers/provider-registry.ts:245-257`. Extend `AnthropicProviderId` at `[1758] S/providers/provider-registry.ts:263` and `PROVIDER_SESSION_PROVIDER_IDS` at `[1758] S/providers/provider-registry.ts:284` for profile lookup at `[1758] S/providers/provider-registry.ts:643-651`. | A new ACP profile duplicates agy protocol support. Require the existing profile capability and report unavailable where missing. |
- implementation-plan.md:54: | D-8 validators | Registry inclusion feeds `isBuiltInProviderId`, custom collision guard, RPC provider refinement and the module function `isKnownProvider` in `A/auth/background-target-resolver.ts:42-46` via `getAnthropicProvider`. Test all four through their public callers and retain separate storage-slot validation. `[1758] S/providers/provider-registry.ts:334-337,559`, `[1758] T/repositories/custom-provider-store.ts:265`, `[1758] R/handlers/auth-rpc.schema.ts:35-36,60-95`, `[1758] A/auth/background-target-resolver.ts:42-46,79-101,148-183`. | Separate special-case allowlists diverge. Reject custom collisions and native ids on generic key writes before any mutation. |
- implementation-plan.md:102: | Native exclusion | Guard `[1758] B/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts:106,569,636,735,843-845,954` and `[1758] S/providers/provider-registry.ts:693-699`. Keep native selections out of the generic Ptah CLI instance path. | An injected SDK instance bypasses the native gate. Keep unavailable edits visible with an explanation. |

## Acceptance criteria

- F1.4; parity 40,41,43: `isBuiltInProviderId('gemini-api')` true; `anthropic`/`anthropic-api` unchanged, no `claude-api`; `providerRuntimeFor('gemini-api')` is provider-session; profile antigravity; slot map `gemini-api -> antigravity` plus inverse.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/native-connection-ids.spec.ts libs/shared/src/lib/providers/provider-registry.spec.ts
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx tsc --noEmit --project libs/shared/tsconfig.spec.json
npx eslint libs/shared/src/lib/providers/native-connection-ids.ts libs/shared/src/lib/providers/native-connection-ids.spec.ts libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts libs/shared/src/lib/providers/provider-registry.ts libs/shared/src/lib/providers/provider-registry.spec.ts libs/shared/src/lib/providers/index.ts
```
