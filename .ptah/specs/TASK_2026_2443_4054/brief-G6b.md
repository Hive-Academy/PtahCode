# Brief G6b — G-RESUME · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G6b.md`.

## Goal

Metadata store and chat restore read through the projection; writes match the original immutable binding.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/session-metadata-store.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:114: | F9.4 restore evidence | At `S/types/session-runtime.types.ts:57,89,106-119`, `S/types/session-runtime.schemas.ts:35-68`, `[1758] G/session-metadata-store.ts:567-587,1695-1704,1898-1911` distinguish transient seed from strict execution identity. Read original `antigravity-cli` + `profile: 'antigravity'` + `billingBasis: 'api-key'` as `gemini-api`. Confirmed CLI stays CLI. Preserve explicit new id, block contradictory evidence. Leave unrelated providers alone. Persist exact id for new sessions plus explicit non-secret credential kind alongside execution metadata on creation where omission would be ambiguous. | Extending the strict identity object informally breaks parsing. No backfill, mutation on load or settings-based inference. A changed home, profile, runtime, workspace, unsupported consumer or unavailable credential blocks resume. |
- implementation-plan.md:115: | Read/write separation | Read through `R/chat/session/chat-runtime-profile.service.ts:92-97`, `[1758] R/chat/session/chat-runtime-profile.service.ts:90-98,144-149`, `[1758] R/chat/session/chat-carry-over.service.ts:125,143,381-405` and `[1758] A/auth/provider-session-execution.ts:110-145` before target resolution and comparison. Pass the projected clone to native admission, resume and display. Match existing metadata updates against the original immutable binding, keep its stored provider field even on later turn writes, attribute only new turns to the resolved id. Check gateway policy at `[1758] B/gateway-chat-bridge/src/lib/gateway-native-resume-policy.ts:28-43`. | Generic equality aliases could also accept a new API id as CLI. Keep all mismatch guards. No implicit new session or thread transfer. Offer repair or explicit new session. |
- implementation-plan.md:117: **Assumption — verify after rebase**. Replay actual saved fixtures with and without seed fields through the metadata store and host loader. `[1758] G/provider-session/provider-session-usage-ledger.ts:67-78` restores totals and `[1758] S/types/session-runtime.schemas.ts:39-68` has no billing field. Do not assume all older records have the transient seed. Use explicit original evidence when present. Missing or conflicting evidence stays unresolved, including totals alone. A freshly created CLI session must round-trip unambiguously.
- implementation-plan.md:119: **Tests** — `native-session-restore.spec.ts`, `session-metadata-store.spec.ts`, `chat-runtime-profile.service.spec.ts`, `chat-carry-over.service.spec.ts` and `gateway-native-resume-policy.spec.ts`. Freeze inputs, change workspace settings and key contents, restore twice, compare saved binding and raw seed before and after, exercise missing key, contradictory billing, changed workspace/home and explicit ids. Verify zero settings or migration writes.

## Acceptance criteria

- Rebase checks 4-5 as tests: replay saved fixtures with and without seed fields, restore twice, zero settings or migration writes; a new CLI session round-trips unambiguously.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx eslint libs/backend/agent-sdk/src/lib/session-metadata-store.ts libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts
```
- Coordinator (D-28, D-27): persist `credentialKind` ('sign-in' | 'api-key') on session creation (G6a nativeSessionCredentialKind) BEFORE restore uses `resolveNativeSessionProvider`. An old `antigravity-cli` session with no evidence resolves to `antigravity-cli` (sign-in), not to a repair state.
- Coordinator (from G6c lane, G-W8): `ExecutionProfileRequest` carries no original evidence, so this batch must supply the projected `existingIdentity` (from `resolveNativeSessionProvider`, G6a) to the execution/gateway resume path that G6c changed (`provider-session-execution.ts`, `gateway-native-resume-policy.ts`). Read report-G6c.md for the exact field before you edit.
- Coordinator (D-29 correction): the credential kind values are the shared `SessionCredentialKind` `'cli-sign-in' | 'api-key'`, not `'sign-in'`.
