# Batches

## Batch 1 — backend-developer — Codex home classification (S1 root cause)
Write set:
- `libs/backend/codex-runtime/src/lib/codex-account-probe.ts` (~L340-370)
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts`
  (`kind()` ~L57-62, `reconcile()` ~L255-270)

Status: dispatched.

## Batch 2 — frontend-developer — everything not depending on Batch 1's new contract
Write set:
- `libs/frontend/chat/src/lib/settings/providers/connection-usage.ts` (S2)
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
  (~L1215, S2 call site)
- `libs/frontend/ui/src/lib/card/ptah-card.css`,
  `libs/frontend/ui/src/lib/tokens/ptah-tokens.css` (M3)
- `libs/frontend/chat/.../connection-drawer/codex-api-key-block.component.ts`
  (M4 L69, M5 L96-103)
- copy sites for m6 (card subtitle vs drawer header "No key saved"/"No key stored"):
  `provider-connection-card.state.ts:659,751`, `elevenlabs-panel.component.ts:86`,
  `connection-detail-drawer.component.ts:312,330`,
  `connection-drawer/credentials-tab.component.ts:296-310`,
  `connection-credential-labels.ts:50`
- `connection-drawer/gemini-api-key-block.component.ts` (m7, L29, L74-77) and
  `connection-drawer/credentials-tab.component.ts` (~L143, stray tab stop)
- payer-label check (report only, fix if trivial):
  `execution-header.component.ts`, `agent-card-header.component.ts`

Status: dispatched.

## Batch 3 — frontend-developer — S1 UI branch (depends on Batch 1's chosen contract field)
Write set:
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts`
  (`connectionStateLabel` ~L127, `resolveCodexApiCardState` ~L830-838)

Status: done. Fixed the Codex API card. Found the Codex subscription card does NOT
go through this file at all — its status comes from the backend
(`effective-route-method.ts`) — and flagged a shared-type gap (see Batch 5).

## Batch 4 — frontend-developer — shared tab-group panel focus (m7 real root cause)
Write set: `libs/frontend/ui/src/lib/native/tab-group/native-tab-group.component.ts`
Status: done, verified (24/24 tests).

## Batch 5 — backend-developer — Codex subscription card neutral state + shared type
Traced end-to-end (orchestrator): `getTokenStatus()` in `codex-home-auth.service.ts`
treats `homeMissing` same as `unknown` (`isUnconfirmed()`), so `runCodexProbe()` in
`auth-status-probes.ts` returns `{}`, `codexAuthenticated` stays `undefined`, and
`effective-route-method.ts:177-183` falls to `status: 'unauthenticated'` ->
"Sign-in required". Fix: thread a `homeMissing`/`codexHomeMissing` flag through
`getTokenStatus()` -> `runCodexProbe()` -> `auth-status-cache.ts` ->
`effective-route-method.ts`, which should set `status: 'missing'` (already a valid,
used literal in that file, line 195) instead — it already resolves to "Not
configured" via the existing `resolveConnectionState`/`connectionStateLabel`
pipeline with zero frontend changes needed. Also widen the shared
`CodexHomeSnapshot` type (`libs/shared/.../rpc-auth.types.ts:103,109`) to close
Batch 3's `unknown`-cast workaround.
Status: done, verified (all tsc/jest runs passed, existing `'unauthenticated'` case
preserved).

## Review — codex CLI lane (different family from claude-family implementers)
Agent 92432d11-5a7c-43e8-89d9-1b356b0360dc, independent code-logic review of the
combined diff (`git diff main...HEAD`) before first push, per orchestration lean rule
5. Deliverable: `code-logic-review.md` in this task folder.
Status: dispatched.

## Decisions (see decisions.md for full log)
- m6 term: standardize on "No key saved" (majority usage, simplest phrase).
- GitHub issue for Antigravity cross-HOME credential read: orchestrator files it
  directly via `gh issue create` (explicit task authorization), not delegated.
