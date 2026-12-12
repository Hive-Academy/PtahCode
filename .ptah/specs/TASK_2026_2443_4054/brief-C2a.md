# Brief C2a — C-HOME · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C2a.md`.

## Goal

Four home kinds from fresh `account/read`; shared snapshot and admission in the home-auth service; create `codex-activation-state.ts` (no key material, keyed by home digest).

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/codex-runtime/src/lib/codex-account-probe.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.spec.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/platform-core/src/interfaces/state-storage.interface.ts:12-23`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/platform-electron/src/implementations/electron-state-storage.ts:46-88`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:192: **Depends on** C-ID, G-KEY. **Input → output** host-resolved verified home plus fresh App Server account and masked slot observations → safe `{homeAccount, installed, ptahActivated, activeAccountConfirmed, revision, busy, reason?}` and an internal admission result. Extend `CodexHomeAuthService` at `[1758] A/providers/codex/codex-home-auth.service.ts:37-57` with shared snapshot, reconciliation and admission methods for auth handlers, chat, role and lane compositions. Create only the marker module `A/providers/codex/codex-activation-state.ts` to keep versioned validation, persistence and cross-home invalidation out of the 124-line home-auth service as it gains those methods. Keep any further split contingent on a documented file-size reason.
- implementation-plan.md:196: | F4.5, F4.8 four kinds | `X/codex-account-probe.ts:343-387`, `[1758] X/codex-account-probe.ts:348-388` and `[1758] A/providers/codex/codex-home-auth.service.ts:91-117`. Fresh `account/read` on verified home with `refreshToken: false`. Recognize `chatgpt` / `apiKey`. A successful no-account signed-out response means `signedOut`. Unavailable, timeout, unrecognized or mismatched home means `unknown`. Keep missing executable as separate cause. Guard the existing null-account `requiresOpenaiAuth === false` special case from granting either payer. | Generic signed-in status discards payer. Never enable either on unknown, signed out or unsupported. Do not ask for quota until verified ChatGPT. |
- implementation-plan.md:197: | D-18 ownership | Resolve global `IStateStorage` via `PLATFORM_TOKENS.STATE_STORAGE` (`B/platform-core/src/interfaces/state-storage.interface.ts:12-23`, `[1758] apps/ptah-electron/src/activation/bootstrap.ts:465`). Electron's global file-backed `ElectronStateStorage` loads synchronously on startup (`libs/backend/platform-electron/src/implementations/electron-state-storage.ts:46-88`). Store **no key material** in `codex.connectionActivation.v1`. Key the dictionary by digest of normalized home and store only mutually exclusive `ptahActivated` / `activeAccountConfirmed` flags and a non-secret slot generation. New per-feature state only. No selection migration, key fingerprint, credential copy or early ownership claim on upgrade. | Memory-only loses ownership on restart. Workspace storage splits a shared home. Invalid/unreadable store implies no ownership or consent. Refuse dependent activation or logout when state cannot be safely recorded. |
- implementation-plan.md:198: | Lifecycle | Set marker only after Ptah's own saved-key login succeeds and fresh read confirms API. E only on API home and confirmed absent slot. Clear E on Stop or successful save. Clear both on logout, completed ChatGPT sign-in or a fresh read no longer reporting API, including unknown. Invalidate stale ownership before replacing/deleting the one shared slot across homes. `design-spec.md:141-144,204-218,374-381`. | Presence, masked suffix and API kind cannot prove key identity. After an undetectable external API-to-API swap, marker means only last Ptah activation. Show “Connected”, never guarantee a particular key. |
- implementation-plan.md:201: **Assumption — verify after rebase**. Check actual shared-host storage persistence, normalized-home key equivalence, multiple Electron windows and CLI process visibility with restart fixtures. Re-read state at action boundaries. If a host cannot establish current consent, do not enable owned actions from stale cached data. Keep login and repair paths available where supported.
- implementation-plan.md:203: **Tests** — `codex-account-probe.spec.ts`, `codex-home-auth.service.spec.ts` and `codex-activation-state.spec.ts`. Cover all kinds, missing executable, null-account exception, two homes sharing a slot, two restarts, changed home, stale probes, cancelled login, invalid state, storage failures and E/marker exclusivity.

## Acceptance criteria

- Parity 86. Rebase check 6 as tests: two restarts, normalized-home equivalence, storage failure = no ownership; marker and E mutually exclusive; the null-account exception grants neither payer.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.spec.ts
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts
npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json
npx eslint libs/backend/codex-runtime/src/lib/codex-account-probe.ts libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.ts libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.spec.ts
```
