# Implementation plan review r2 — TASK_2026_2443_4054

Gate 2 re-check of `implementation-plan.md` revision 2 against findings S-1, M-1..M-5 and m-1..m-3 only. Artifact not edited. D-12, D-14 and D-18 were not reopened. No removal is approved here.

Reviewer skills: none required. `ui-ux-designer` and `angular-frontend-patterns` are present in this worktree and were not applied; this pass does not author UI.

Evidence: plan text in this worktree. Current `main` via Ptah reads. Sibling `#1758` worktree `refactor-flatten-provider-id-d2cb8f7a27a3` via native read after `ptah_read_symbol` rejected `workspaceRoot` outside the open workspace.

VERDICT: APPROVED

No Blocking or Serious finding remains open. No new Blocking or Serious issue. No user-reserved decision is taken.

## Status

| id | status | reason |
|---|---|---|
| S-1 | RESOLVED | C-ACTION states `intent`, `expectedRevision` and `confirmation` are optional and have no effect unless the physical slot is `codex`; `antigravity` and registry providers keep `{provider,apiKey}` / `{providerId}` and never get `confirmation-required` (plan lines 213–216). The post-C-ACTION row runs save then delete for Gemini (`antigravity`) and registry provider `openrouter`, with no consent fields and again with unrelated consent fields, and asserts success, one write, one delete, and no `confirmation-required` (plan lines 232–234). |
| M-1 | RESOLVED | G-ID extends `AnthropicProviderId` at `[1758] provider-registry.ts:263` and `PROVIDER_SESSION_PROVIDER_IDS` at `:284`. Both anchors match the type and the const. Lines 110 and 134 are no longer cited. |
| M-2 | RESOLVED | G-KEY extends `registerAuthProvidersServices` at `[1758] A/di/register.ts:75` (function declaration). C-HOME stores no key material in `codex.connectionActivation.v1` and names global file-backed `ElectronStateStorage`, whose no-worker path `loadSync`s at `electron-state-storage.ts:46-88`. `bootstrap.ts:465` only lists `PLATFORM_TOKENS.STATE_STORAGE` in a resolve check; the store class is the persistence site, so that cite does not reopen the finding. |
| M-3 | RESOLVED | C-RUN replaces `providerId: 'codex'` only at `codex-lane-composition.ts:165,215` and `codex-lane-runtime-composition.ts:176,242` (same lines on current `main` and `[1758]`). Lines 235 and 361 are off the edit list. `buildCodexAccountProbeProfile` at `codex-account-probe.ts:416-428` stays a non-payer probe label, and the C-RUN tests forbid a third payer `codex` on usage rows. |
| M-4 | RESOLVED | G-ACP marks `[1758] provider-session-open-request.spec.ts:107-131` **rewrite** (the `apiKeyEnv('antigravity')` / `GEMINI_API_KEY` expectation, same range on current `main`) and any composition spec with that expectation, positive injection kept for `gemini-api` only (plan line 90). G-LANE still marks the two inventory specs **rewrite** (plan line 104). |
| M-5 | RESOLVED | G-KEY forbids blank-as-delete only for `antigravity` and preserves Codex blank-as-delete, save with auto-login, and delete/logout until C-ACTION (plan line 70), matching `api-key-methods.ts:190-211`. |
| m-1 | RESOLVED | N-2 status anchors are `api-key-methods.ts:365-421` and `[1758]:369-421`, inside `registerGetApiKeyStatus` (method starts at 354 on both trees). Line 141 is not cited. |
| m-2 | RESOLVED | C-HOME extends `CodexHomeAuthService` (`[1758]` class at lines 37–124; the file is 124 lines) and C-ACTION extends `api-key-methods.ts` and `interactive-login-methods.ts`. The only new module is `codex-activation-state.ts`, with that size given as the split reason (plan lines 192, 209). |
| m-3 | RESOLVED | G-ID and C-ID name the module function `isKnownProvider` at `background-target-resolver.ts:42-46` (same on `[1758]`). C-ID tests require both `gemini-api` and `codex-api` to pass it through target resolution (plan lines 54, 184, 186). |

## New findings

None.

## Cites checked

| cite | result |
|---|---|
| `[1758] provider-registry.ts:263` `AnthropicProviderId`; `:284` `PROVIDER_SESSION_PROVIDER_IDS` | OK |
| `[1758] A/di/register.ts:75` `registerAuthProvidersServices` | OK |
| `electron-state-storage.ts:46-88` global file store, `loadSync` when no worker options | OK |
| `[1758] bootstrap.ts:465` `PLATFORM_TOKENS.STATE_STORAGE` in the verify list | OK as a token check; persistence is the store class above |
| `codex-lane-composition.ts:165,215` and `codex-lane-runtime-composition.ts:176,242` `providerId: 'codex'` (current and `[1758]`) | OK |
| `codex-account-probe.ts:416-428` `buildCodexAccountProbeProfile` | OK |
| `api-key-methods.ts:365-421` and `[1758]:369-421` inside `auth:getApiKeyStatus` | OK |
| `api-key-methods.ts:190-196` blank key deletes; `:205-211` Codex auto-login | OK |
| `[1758]` and current `provider-session-open-request.spec.ts:107-131` profile `antigravity` injects `GEMINI_API_KEY` | OK |
| `background-target-resolver.ts:42-46` module function `isKnownProvider` | OK |
| `[1758] codex-home-auth.service.ts` file ends at line 124; class starts at 37 | OK |
