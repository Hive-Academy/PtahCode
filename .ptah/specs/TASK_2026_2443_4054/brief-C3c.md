# Brief C3c — C-ACTION · TASK_2026_2443_4054

Required Skills: none

## Lane rules

Follow CLAUDE.md. You are a lane; the coordinator owns the worktree. Never commit, push, run `npm run verify` or `nx`. Run only focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`. Edit only the files in your write set. Electron first (renderer apps/ptah-extension-webview). Protocol rule: official surfaces only (Codex App Server JSON-RPC, ACP methods the agent advertises, documented CLI flags and env vars); never private endpoints; never read or copy another tool's token files or keyring. Never put a real or raw key in code, logs, fixtures or errors; use sentinel values in tests. Escalate removals and contract changes to the coordinator; do not decide them. End with a report: files changed, checks run with their results, open issues.

## Working directory

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`

Report: return it as your final message; the coordinator stores it as `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/report-C3c.md`.

## Goal

Confirmed save, activate, delete, login and consent handlers with the outcome contract.

## Write set (only these)

- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts`
- create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts`
- modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts`

## Read set

- Every file:line anchor inside the plan rows quoted below. `[1758]` anchors are valid on this branch; prefixes expand per `implementation-plan.md:20-30`. Read only those ranges, not whole files.
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/design-spec.md:204-267`
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/decisions.md` rows D-12, D-13, D-14 (four separate providers, one credential each, no fallback, no data migration)
- `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/.ptah/specs/TASK_2026_2443_4054/implementation-plan.md:9-16` (contract table)

## Contract excerpts (quoted from implementation-plan.md, binding)

- implementation-plan.md:222: | `auth:setApiKey({provider:'codex',apiKey,intent?,expectedRevision?,confirmation?})` F4.1–2 | Require intent and expected revision for `codex`. `store-and-activate` requires A on ChatGPT (all consumers lose plan), F on API including C5/C12/C17/C18 (replace current API account), H on signed out. Confirm before first write. `store-only` allowed on ChatGPT by “Save without activating” or automatically on unknown with disclosure. Exactly one trimmed nonblank save. Never change assignments. | Blind auto-login would displace the shared account. On write refusal keep draft and skip login. Invalidate prior activation durably before replacing the secret. On ambiguous write fail closed and re-read. Store-only never asserts activation. |
- implementation-plan.md:223: | New `auth:activateSavedCodexKey({expectedRevision,confirmation})` F4.1, F4.3 | A, F for C18, or H. No key parameter and no resave. Host reads only Ptah `getProviderKey('codex')` via G-KEY for `codex-api`. Share post-save activation path. Send value only to `loginWithApiKey(resolvedHome,key)` → `account/login/start` with `{type:'apiKey',apiKey}`. Confirm fresh API home, then mark. | A renderer readback would expose the secret. Empty, unreadable, unknown, already active or missing capability stops before login. C7 Retry reads again and chooses A/F/H afresh. Unknown stays C10. |
- implementation-plan.md:224: | `auth:codexLogin({mode,restart,expectedRevision,confirmation?})` and existing cancel F4.3 | B mandatory on any API home including external, confirmed E and no stored key, also on unknown with the unknown warning. Existing flow directly on ChatGPT/signedOut. Guard all entry points including wizard, restart and supported host command path. Retain stored key as inactive after ChatGPT success. | A slot-only guard misses external API accounts. Cancel before confirmation starts nothing. Cancel after start uses `auth:codexLoginCancel`, reconciles terminal state and never starts the opposite login. |
- implementation-plan.md:225: | New `auth:setCodexActiveAccountConsent({use,expectedRevision,confirmation?})` F4.9 | E with `use:true` only for C12, explicitly bill the external API account. `use:false` stops C17. Toggle only per-home E flag. | Importing another tool's credential is forbidden. No key material, secret write, sign-in or logout. Failed consent persistence leaves use blocked. |
- implementation-plan.md:226: | `auth:deleteStoredKey({providerId:'codex',expectedRevision?,confirmation?})` F4.6–7 | Require expected revision and C/D/I confirmation for `codex`. C requires current API plus marker from Ptah's own login for this slot generation. Capture verified ownership, invalidate authority, delete locally, revalidate same home and operation generation, then attempt `account/logout` once. D on ChatGPT or signed out deletes locally only. I on unknown, missing server or unmarked API deletes locally only and warns that the home may remain signed in. | Logout by slot presence could sign out another account. Delete failure never logs out. Preserve/reload prior state. If post-delete ownership becomes uncertain skip logout and warn. Logout failure leaves deletion successful and offers recheck. Never auto-login ChatGPT. |
- implementation-plan.md:228: **Codex outcome contract** — retain compatible `success` for the requested storage operation, add discriminated `storage`, `activation`, `logout` outcomes and a safe reason code. A committed key with failed login is partial success even on replacement. Clear draft, keep saved status, revoke prior authority, block old API account as substitute, show C7 or evidence-based C8. Reconcile both cards on every outcome. If activation succeeded but state write or verification failed, show ownership unconfirmed and require explicit reactivation. A full failure must never echo thrown errors, RPC payloads, provider responses or telemetry containing a key.
- implementation-plan.md:230: **Tests** — `api-key-methods.spec.ts`, `interactive-login-methods.spec.ts`, `codex-login.service.spec.ts`, `codex-account-login-client.spec.ts` and RPC schema/registration specs. Exercise every cell of §9 including stale and forged variants, race two saves, double activation, marker write failure, cancelled B, failed replacement, first-turn rejection and logout failure. Use a saved sentinel and throwing store. Assert only the native login receives it, no renderer readback, resave, CLI env, error, log, event, trace or telemetry leakage. Count writes and login/logout calls exactly.
- implementation-plan.md:234: | `api-key-methods.spec.ts` and RPC schema tests · run save then delete for Gemini (`antigravity`) and a registry provider (`openrouter`) using only `{provider,apiKey}` and `{providerId}` with no consent fields. Repeat with unrelated consent fields supplied. | Both providers still save and delete successfully in both cases. Assert unchanged results, one write and one delete per case, zero Codex probes, login or logout calls and no `confirmation-required`. |

## Acceptance criteria

- Parity 65,69,82-85 and the regression row at plan :234: Gemini and `openrouter` save/delete unchanged with and without consent fields; zero Codex probes.
- No hidden credential fallback: `antigravity-cli` and `openai-codex` never read or bill a saved API key (D-12).
- Tests use sentinel keys only; assert the sentinel never appears in errors, logs or non-native outputs.
- A spec whose expected result inverts for `antigravity-cli` is rewritten (kept positive for the API id), never removed.

## Focused checks (lane)

```bash
cd /home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
npx eslint libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts
```

## Coordinator note (C2b, D-71)

- `AuthStatusCache` (C2b) exposes `duringCodexTransition(() => homeAuth.transition(...))`. Every
  Codex command handler in this batch (save, delete, activate, logout, ChatGPT login, confirm, stop)
  must wrap its `CodexHomeAuthService.transition(home, revision, action, perform)` call in it. The
  cache invalidates both Codex routes on entry and on terminal settlement and fences both routes
  across overlapping commands. Do not invalidate the cache by hand around a transition.
- The status DTO has no Codex busy field. `snapshot(home).busy` from C2a stays authoritative.

## Coordinator note (C3b, D-71)

- `NativeApiKeyAccess.forLaunch` returns a credential for `gemini-api` only (native-api-key-access.ts:83).
  `CodexLoginService.loginWithApiKey(home, apiKey)` (C3b) cannot prove where a key came from.
- Pre-approved write-set extension: `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts`
  (+ its spec). Add one narrow read for `auth:activateSavedCodexKey` and the post-save activation path,
  for example `forCodexActivation(expectedRevision)`: it reads only the `codex` slot, returns the trimmed
  key only while the revision is current and no write is pending, and never logs or forwards the value
  or store errors. Pass the value only to `loginWithApiKey(resolvedHome, key)` inside the confirmed
  `transition(...)` (see the C2b note). Do not widen `forLaunch`; Codex launches against a verified home.
- C3b already refuses blank keys, maps transport errors to fixed copy, and strips ambient
  `OPENAI_API_KEY` / `CODEX_API_KEY` from the browser and device login subprocesses.

## Coordinator note (C3a, D-72)

- C3a committed the contract (report-C3a.md): `CodexHomeSnapshot`, `CodexCommandResult`, strict Codex
  variants for `auth:setApiKey` / `auth:deleteStoredKey` on the physical `codex` slot,
  `auth:activateSavedCodexKey`, `auth:setCodexActiveAccountConsent`, and `CodexLoginParamsSchema`
  (now requires `expectedRevision`, optional `confirmation: 'B'`).
- These rpc-handlers tests fail on HEAD after C3a and are yours to fix (8 tests, expected):
  `handlers/auth/api-key-methods.spec.ts` (5 Codex tests send revisionless fixtures),
  `handlers/auth-rpc.handlers.delete-stored-key.spec.ts` (`codex` delete without consent),
  `handlers/auth-rpc.handlers.spec.ts` (Jest worker crash near :544 on `auth:codexLogin`),
  `host-profile/manifest.spec.ts` and `rpc-allowlist.spec.ts` ("claims every registry method exactly
  once": add both new names to the `AuthRpcHandlers` method list at auth-rpc.handlers.ts:87 and register
  them). Pre-approved write-set extension: `auth-rpc.handlers.spec.ts`,
  `auth-rpc.handlers.delete-stored-key.spec.ts`, and those two manifest specs only if a fixture there
  lists methods by hand. Run all five in your focused Jest run.
- Map an absent or wrong consent, a stale revision and any Codex-branch schema failure to
  `reason: 'confirmation-required'` with zero mutation (C3a notes that the existing invalid-params path
  does not do this).
- Interim coordinator change in `libs/frontend/core/src/lib/services/codex-sign-in.service.ts`: it sends
  `expectedRevision: expectedRevision ?? 0` until C6e passes the snapshot revision. Your handler must
  treat that like any other revision: compare it with the fresh snapshot, and still require B for an
  API or unknown home.
