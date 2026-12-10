# Renderer R2 fixes

- `session-task-reader.ts` pins the active session organization, releases it on context changes or destruction, and keeps a Re-check card visible during temporary organization loss. It retries with backoff after removal lookup failures and clears the card on confirmed unlink. Document actions remain unavailable during recovery.
- `session-organization-cache.store.ts` fences queued reads by slot identity, distinguishes pending or retryable organization from answered reads, and invalidates potentially matching task links regardless of their resolution label. Removal reads remain observation-driven.
- `file-link-router.service.ts` and `file-link-opener.token.ts` forward `requireRegisteredTaskRoot: true` and `taskWorkspacePath` for inspector document Open.

## Decisions

- Removal uses broad invalidation for task links because the notice carries no host canonical identity and legacy links can fall back to a tab root. Lexical filtering could miss a junction alias, a main-labeled worktree, or an unresolved link. Canonical identities could narrow the scope later.
- Inspector document Open uses the existing singular `file:open` RPC, which opens the native editor on Electron. The previous Electron display-dock route reads through `file:viewContent`. No plural `files:open` method is present in the workspace. This routing is scoped to flagged requests and can be revised if the host contract targets the display viewer instead.

## Regression coverage

- `session-task-reader.spec.ts` — keeps an unlisted inspector and its preview mounted through 65 cache lookups
- `session-task-reader.spec.ts` — dispatches a legacy fallback through guarded host admission for a junction spelling and a case-only spelling
- `session-task-reader.spec.ts` — retries a rejected removal refresh without a list update until recovery or unlink
- `session-organization-cache.store.spec.ts` — invalidates main and unresolved task links when a removal path could be an alias
- `session-organization-cache.store.spec.ts` — fences a queued read from an evicted slot even when its session id is reused
- `file-link-router.service.spec.ts` — uses the guarded native Open RPC for task documents

## Verification and host dependency

The parent owns focused Jest, TypeScript, and ESLint verification. This lane ran no checks and made no backend edits. Both contract reports returned `no-parent-recorded`. The host needs to accept and enforce the two optional fields on `file:open`; the renderer flags alone do not enforce admission.
