# Context — F7, provider mismatch shows as authentication failure

Source: `.ptah/specs/TASK_2026_2475_6884/credential-test-report.md`, section F7 (read-only,
worktree `chore-credential-test-main`).

## Root cause

- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts:964-975`
  (`rejectStoredProviderMismatch`) throws `AuthRequiredError` with a message that embeds the
  raw provider ids, when the session's stored provider differs from the workspace's active
  provider. This is called from two sites: `resolveExecutionProfile` (line 425) and
  `resolveProviderProfileForWorkspace` (line 514).
- Every consumer of `AuthRequiredError` maps it to RPC `errorCode: 'AUTH_REQUIRED'` with no way
  to tell a real credential failure from a provider mismatch:
  `chat-session.service.ts` `authErrorFields` (~1124-1135),
  `chat-slash-command-router.service.ts` (~558-568).
- The renderer keys only on `errorCode === 'AUTH_REQUIRED'`
  (`message-sender.service.ts` `handleAuthRequired`, ~301-325) and the banner hard-codes
  "Authentication required" (`auth-required-banner.component.ts`).
- `chat-view.component.ts` `onAuthReauth()` branches on `providerId` to decide the recovery
  action (re-check CLI sign-in vs open Settings). For a provider-session id that is not
  `openai-codex` (e.g. `claude-cli`, `anthropic` is a native API id so it already falls to
  "Open Settings" — but `claude-cli`/`antigravity-cli` do not), it re-checks sign-in instead of
  opening Settings, which is wrong for a mismatch: nothing is wrong with that session's
  credential.

## Design decided (evidence-based, no ambiguity — not escalated)

1. **New RPC error code `PROVIDER_MISMATCH`** added to
   `libs/shared/src/lib/types/rpc/rpc-error-codes.types.ts` `RPC_USER_ERROR_CODES`. Wire values,
   ids and storage stay unchanged; only a new code is added.
2. **`AuthRequiredError` gets an additive discriminant** `kind: 'credential' | 'provider-mismatch'`
   (default `'credential'`) in `libs/backend/agent-sdk/src/lib/errors/auth-required.error.ts`.
   Chosen over a new error subclass because every other call site only does
   `instanceof AuthRequiredError` (commit-message-generator, gateway-chat-bridge,
   workspace-llm-resolver, `isCodexNativeRuntimeRefusal`/`isProviderSessionNativeRuntimeRefusal`
   which key on exact message text) — adding an optional field cannot change their behavior,
   while a subclass would need every one of those sites re-checked for `instanceof` narrowing.
3. **`rejectStoredProviderMismatch` composes the message with display names**, mapping both the
   stored and the active provider id through `connectionDisplayName()` (fallback to the raw id
   only if unmapped), and sets `kind: 'provider-mismatch'`. `providerId` on the error stays the
   *stored* (session's) provider id — unchanged field semantics, nothing new on the wire besides
   the code.
4. **Two backend RPC-mapping sites branch on `error.kind`**: `'provider-mismatch'` →
   `errorCode: 'PROVIDER_MISMATCH'`, else → `'AUTH_REQUIRED'` (unchanged). Sites:
   `chat-session.service.ts` `authErrorFields`, `chat-slash-command-router.service.ts` (~562-568).
5. **`AuthStateService.AuthRequiredBanner` gets an `errorCode` field** so the chat surface can
   tell the two cases apart; `flagAuthRequired` takes an optional 4th `errorCode` param. Guard:
   only set `_codexTokenStale` when the code is not `PROVIDER_MISMATCH` (a mismatch away from
   Codex is not a stale Codex token).
6. **`onAuthReauth()` checks `errorCode === 'PROVIDER_MISMATCH'` first** and goes straight to
   Settings (clears the banner), before the provider-session re-check branch.
7. **Banner gets a `providerMismatch` input**, presentational only — no new outputs. When true:
   - aria-label / header text: "Provider mismatch" instead of "Authentication required ... for X".
   - reauth button label: "Restore the session's provider" (overrides the provider-based label).
   - carry-over button label (shown only when a carry-over offer exists, unchanged condition):
     "Start a new session" instead of "Continue with X".
   - body `message()` is already the backend-composed sentence; no component-side change.
   This reuses the existing carry-over wiring (`TASK_2026_865`) untouched — it already offers a
   ready active-provider continuation; only wording was wrong.

## Known existing specs pinning the old shape — must update, not just add new tests

- `libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts:970-993`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.native.spec.ts:860-944`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.native.spec.ts:~470-530`
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.connection-switch.spec.ts:137-149`

## Out of scope

- `libs/backend/rpc-handlers/src/lib/chat/session/provider-session-failure.ts` — a different ACP
  `'auth-required'` code for a real provider-session credential failure, not a mismatch. Unchanged.
- The carry-over launch/offer mechanics (`provider-carry-over.service.ts`,
  `provider-carry-over-launch.ts`) — already correct; only the banner text and recovery action for
  the non-carry-over path change.
