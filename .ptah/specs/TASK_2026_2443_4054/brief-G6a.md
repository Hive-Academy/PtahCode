# Brief G6a — G-RESUME · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-G6a.md`.

## Goal

Pure directional `resolveNativeSessionProvider`; explicit non-secret credential kind on new sessions.

## Write set (only these)

- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-session-restore.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-session-restore.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/session-runtime.types.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/session-runtime.schemas.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/index.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:110: **Depends on** G-ID, G-ACP. **Input → output** immutable stored identity plus original native seed or recorded billing evidence → projected runtime identity and original write binding, or typed repair reason. Create `S/providers/native-session-restore.ts` with a pure `resolveNativeSessionProvider` and table tests. Add the Codex rules only in C-RUN.
- implementation-plan.md:114: | F9.4 restore evidence | At `S/types/session-runtime.types.ts:57,89,106-119`, `S/types/session-runtime.schemas.ts:35-68`, `[1758] G/session-metadata-store.ts:567-587,1695-1704,1898-1911` distinguish transient seed from strict execution identity. Read original `antigravity-cli` + `profile: 'antigravity'` + `billingBasis: 'api-key'` as `gemini-api`. Confirmed CLI stays CLI. Preserve explicit new id, block contradictory evidence. Leave unrelated providers alone. Persist exact id for new sessions plus explicit non-secret credential kind alongside execution metadata on creation where omission would be ambiguous. | Extending the strict identity object informally breaks parsing. No backfill, mutation on load or settings-based inference. A changed home, profile, runtime, workspace, unsupported consumer or unavailable credential blocks resume. |
- implementation-plan.md:117: **Assumption — verify after rebase**. Replay actual saved fixtures with and without seed fields through the metadata store and host loader. `[1758] G/provider-session/provider-session-usage-ledger.ts:67-78` restores totals and `[1758] S/types/session-runtime.schemas.ts:39-68` has no billing field. Do not assume all older records have the transient seed. Use explicit original evidence when present. Missing or conflicting evidence stays unresolved, including totals alone. A freshly created CLI session must round-trip unambiguously.

## Acceptance criteria

- Parity 101,112: `antigravity-cli` + `antigravity` + `api-key` -> `gemini-api`; confirmed CLI stays CLI; contradictory evidence = typed repair reason; Claude reconciliation untouched.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/native-session-restore.spec.ts
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
npx tsc --noEmit --project libs/shared/tsconfig.spec.json
npx eslint libs/shared/src/lib/providers/native-session-restore.ts libs/shared/src/lib/providers/native-session-restore.spec.ts libs/shared/src/lib/types/session-runtime.types.ts libs/shared/src/lib/types/session-runtime.schemas.ts libs/shared/src/lib/providers/index.ts
```
