# Batch 2 — Codex native chat billing

The shared worktree already contained in-progress Batch 2 edits during this lane. The implementation was retained and the contract spec now also asserts one lookup per home with `refresh: false`.

## Files and behavior

- `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts` now resolves billing with `billingAuth.forHome(profile.normalizedHome).getBillingMode()`. This replaces parsing local credential fields. API key maps to `api-key` and ChatGPT maps to `subscription`. Signed-out, unavailable, timeout, absent reader and rejected reads map to `unknown`. Unexpected rejection is logged with a credential-free error and a degradation audit marker.
- `apps/ptah-electron/src/di/codex-runtime-composition.ts` supplies the existing `SDK_CODEX_HOME_AUTH` reader via the container. The shared service reuses the existing Codex App Server probe, which sends `account/read` with `refreshToken: false` and starts zero model turns. The CLI compositions do not call this chat host factory. Its reader remains optional for hosts without the binding.
- `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-native-contract.spec.ts` replaces credential fixtures with typed per-home App Server results for API key, ChatGPT, signed-out and request failure. A separate case covers reader rejection.

## Credential-file audit

Ptah grep scoped to `apps` and `libs` was cross-checked against the working tree with `rg -n -i 'auth\.json' apps libs -g '!*.spec.*' -g '!*.test.*' -g '!*.ndjson' -g '!**/__fixtures__/**'`. No production Codex home credential-file read was found. The remaining file I/O is the accepted development evidence harness copy in `libs/backend/codex-runtime/tools/evidence-harness.ts:293` and the one-shot evidence case copy in `libs/backend/codex-runtime/tools/evidence-cases-round.ts:509`. Other Codex matches are a file-link denylist, renderer copy and its harness expectations, and comments in the legacy freshness utility. References to Grok, OpenCode and Pi concern other providers.

## Verification

- `npx.cmd ts-node --transpile-only tools/degradation-audit/check-degradation.ts` passed with zero unsuppressed sites.
- The first Electron Jest run caught a missing Zod import still needed for MCP routing validation. The import was restored in the shared worktree before the retry.
