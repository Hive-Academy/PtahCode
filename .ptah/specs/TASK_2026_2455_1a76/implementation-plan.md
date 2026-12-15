# Implementation plan — TASK_2026_2455_1a76 (revision 1)

Author: orchestrator session (Claude family). Cross-side review: Codex lane (`implementation-plan-review.md`,
round 1 REVISE, findings F1–F9). This revision answers every finding; the mapping is in the last section.
Context and evidence: `context.md`. Decisions: `decisions.md` (D1–D16).

## Goal and acceptance criteria

1. AC1 — A **root** session used by a Command Center tab is stored with `origin = 'command-center'` in its session
   organization row. Root = no `parentSessionId` and `startedBy !== 'agent'`. Existing Command Center roots are stamped
   when the Command Center page opens if an open marked tab, the last-session record or a run manifest references
   them. The backend refuses `command-center` on a non-root and clears it when a later child capture makes the row a
   child.
2. AC2 — `session:list` accepts `origin?: SessionOrigin[]`. With `['command-center']` it returns only root rows with
   that origin; children are excluded before pagination, and `total`/`hasMore` reflect the filtered set. Without the
   field the result is unchanged (rows, order, total, query-mode rules). Exception: a host without the organization
   store ignores the filter and reports `organizationAvailable` false/absent (today's contract).
3. AC3 — The Command Center start view and "All sessions" list only Command Center roots. If the first page reports
   `organizationAvailable !== true`, the coordinator restarts once at offset 0 with an empty accumulator in legacy
   (unfiltered) mode. One mode per result; filtered pages keep backend order (pinned first), legacy pages keep today's
   activity sort; no duplicate rows; stale requests are dropped.
4. AC4 — Main chat surfaces never hide Command Center sessions. Every marked tab that the Command Center creates,
   restores or reuses requests a non-focusing canvas tile. The Rail card and the Previous sessions row show a
   "Command Center" badge. Rail badge source: cached persisted origin, else the tab's valid `commandCenterOrigin` while
   the origin is unknown or the tab is a draft. The badge is inline and adds no card height.
5. AC5 — Children of a Command Center session keep `origin = 'chat'` and show no badge.
6. AC6 — Migration 95 adds `origin TEXT NOT NULL DEFAULT 'chat'`. Existing rows keep every other field and link.

## Contract (shared) — owned by B1

- `libs/shared/src/lib/types/session-organization.types.ts`: `SESSION_ORIGINS = ['chat', 'command-center'] as const`,
  `SessionOrigin`, `SESSION_ORGANIZATION_DEFAULTS.origin = 'chat'`, `SessionOrganizationSummary.origin: SessionOrigin`
  (required). The barrel already re-exports the module (`libs/shared/src/index.ts:61`).
- `libs/shared/src/lib/types/rpc/rpc-session.types.ts`: `SessionSetOrganizationParams.origin?: SessionOrigin`;
  `SessionListParams.origin?: SessionOrigin[]` (an organization query field); doc the AC2 exception.
- `session:organizationChanged` payload is unchanged (it carries ids and reason, `payload-map.ts:343-351`).

## Batch B1 — shared + backend + type fixtures (Codex lane)

Write set (all literal fixture repairs for the required field are B1, so the contract lands type-safe):
1. Shared: the two type files above; `session-organization.types.spec.ts:86-91` defaults assertion.
2. Migration: `libs/backend/persistence-sqlite/src/lib/migrations/0095_session_organization_origin.ts` + spec;
   register after `migrations/index.ts:123,606-610`. Follow `0050_session_organization.ts:15,25-35` (no CHECK).
3. Store `libs/backend/session-organization/src/lib/session-organization.store.ts`: row type, SELECTs (`:248`,
   `:265`), origin SQL setter and patch descriptor next to `:317`, `:449`, `applyPatch` `:1098-1104`, `toOrganization`
   (unknown → `'chat'` via the tally), `emptyOrganization`.
   - Root eligibility: an origin write of `command-center` on a row with `parent_session_id` or
     `started_by = 'agent'` is refused (service returns a validation-style failure; no write).
   - Enforce root eligibility in the **shared transactional patch path** (`applyPatch`/`upsertOrganization`,
     `:839-848`, `:1091-1104`), so both capture methods obey it: `recordAgentStartedSession` (`:949-975`) and the CLI
     `recordLineage` path (`libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.ts:918-923` → service
     `:365-381` → `upsertOrganization`). When a patch sets a non-null `parentSessionId` or `startedBy = 'agent'`, the
     same transaction sets `origin = 'chat'`. A fork-only update (`forkOfSessionId`) keeps the origin. An explicit
     `command-center` write on an ineligible row is refused.
   - Rekey (`:1024-1088`, conflict path `:1066-1072`): the normal move copies the column; on a destination conflict,
     preserve a `command-center` origin onto an eligible destination before the source row is deleted, keeping the
     destination's other edits. Test both directions.
   - Unchanged origin-only writes are a no-op: no timestamp bump, no change event (`:302`, `:1098`,
     service `:532-535`, `:920-931`).
4. Service `libs/backend/session-organization/src/lib/session-organization.service.ts`: the mapper `:182-196` adds
   `origin`; `setOrganization` `:503-534` — empty-patch guard and message count `origin`, validate with
   `SESSION_ORIGINS`, conditional patch, root-eligibility refusal.
5. RPC: `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.schema.ts:30-53,75-89` — scalar enum
   `origin` on the mutation (update the "at least one field" refinement and error); bounded enum array `origin` on the
   list query next to `priority`. `session-list-query.ts`: add `'origin'` to the query keys (`:48-75`), predicate
   `origin` membership with default `'chat'`. When `origin` includes `command-center`, a `command-center` row must
   also be a root: **null `parentSessionId` AND `startedBy !== 'agent'`** (a new predicate; keep the existing
   `isChild`/grouping helper `:192-198` unchanged for ordinary lists). Filtering happens before pagination
   (`session-rpc.handlers.ts:583-595,635-641`).
6. Test harnesses that build the schema only through versions 50 and 63 add version 95:
   `session-organization.store.spec.ts:110-114`, `libs/backend/session-organization/src/testing/sqlite-test-db.ts:105-106`,
   `libs/backend/rpc-handlers/src/lib/handlers/session-list.perf.spec.ts:213-217`.
7. Literal fixtures (add `origin: 'chat'` or spread defaults; update exact expectations):
   `session-organization-rpc.handlers.spec.ts:100,1198,1224,1291`, `session-list-query.spec.ts:43`,
   `session-rpc.handlers.spec.ts:1445`, `chat/host-routing/host-routing.coordinator.spec.ts:356-364`,
   `session-organization.service.spec.ts:153,773,1153`, `session-organization.store.spec.ts:252,321,922`, and in the
   chat project `compact-session-card.component.spec.ts:381`, `previous-sessions-modal.component.spec.ts:63`,
   `session-row-groups.spec.ts:13-28`, `session-task-reader.spec.ts:102-117`, `session-organizer.service.spec.ts:38`,
   `session-organization-cache.store.spec.ts:38`. Any further compile error that names a fixture is in scope; report it.
8. New tests: migration on a populated row and a fresh insert; store round trip, refusal on child/agent rows, capture
   clears origin, rekey both directions, no-op repeat write; service validation; RPC origin-only success through the
   real handler, empty and invalid requests; list filter (with, without, no-org-row default, child excluded, totals
   before slicing, concurrent filtered/unfiltered requests). Round 2 regressions: stamp then CLI `recordLineage`
   (origin cleared, summary `origin = 'chat'`), agent-only capture with no parent (cleared), a fork-only update
   (origin kept), and an inconsistent agent-only row with `origin = 'command-center'` excluded from filtered rows and
   totals.

## Batch B2a — renderer wiring (Codex lane, after B1)

Boundary rule: chat-state must not import `@ptah-extension/core` (`model-refresh-control.ts:5-13`,
`tab-manager.service.ts:264-270`). Pattern to copy: `ModelRefreshControl` token in chat-state, provider in chat
(`libs/frontend/chat/src/lib/services/chat-store/model-refresh-control.provider.ts:20-33`), bound in
`apps/ptah-extension-webview/src/app/app.config.ts:367`.

Write set:
1. chat-state: new `command-center-origin-stamp.ts` — `COMMAND_CENTER_ORIGIN_STAMP` InjectionToken with interface
   `{ stamp(workspacePath: string, sessionId: string): void }` and a no-op default. Export from the barrel.
2. `tab-manager.service.ts`: inject the token at construction (optional, no-op default). Call `stamp(workspace,
   sessionId)` in `attachSession` for a marked tab (`:2272-2290`) and on the terminal transition of a marked tab
   (`:2018-2045`). Do not drain terminal pulses (`chat-failed-turn-attention.service.ts:30` owns them).
3. `command-center-records.ts`: a public, validated, workspace-wide accessor of run-manifest root SDK ids
   (`:12-18`, `:41`, `:127-134`) + spec.
4. chat: new `command-center-origin-stamp.provider.ts` (+ spec) — the RPC adapter. Calls
   `session:setOrganization { sessionId, origin: 'command-center' }`. Memoize **only successes** per
   workspace+id; coalesce in-flight attempts by workspace+id; a later trigger during an in-flight attempt re-runs once
   after it; `session-not-found`, unavailable and RPC errors stay retryable at the next trigger; no timers, no polling.
   A root-eligibility refusal is memoized as "do not stamp". Export it and bind it in `app.config.ts:367`.
5. `libs/frontend/command-center/src/lib/model/session-coordinator.ts`:
   - `openStart` backfill: union and deduplicate same-workspace marked tabs with a `claudeSessionId`, the last-session
     record and the manifest root ids; await bounded, failure-isolated stamp attempts (adapter exposes an awaitable
     variant for this) before `refreshSessions`; guard workspace/request changes across the await.
   - `refreshSessions`: filtered mode sends `origin: ['command-center']` and keeps backend order. If the first page has
     `organizationAvailable !== true`, restart once at offset 0 with an empty accumulator in legacy mode (today's
     unfiltered request and activity sort). One mode per result.
   - Tile requests: after `newCommandCenter`, after a successful restore in `chooseSession` (new-tab and current-tab
     paths, `:161-184`, `:194-211`) and in `chooseCurrentTab` (`:227-244`), call
     `appState.requestCanvasTab(tabId, workspace, 'Command Center', false)` without awaiting the canvas
     (`app-state.service.ts:1390-1407`); a refusal is retried on the next page entry. Keep the unrelated-open-tab guard
     (`:186-193`). No tile request for a failed restore.
6. Wiring tests: token default, tab-manager calls on attach and terminal transition for marked tabs only, adapter
   (success memo, retry after not-found, coalescing, refusal memo), coordinator (backfill sources incl. manifest-only
   root, workspace change during await, filtered vs legacy mode, page-two failure, no duplicates, stale request, tile
   requested for new/restored/reused and not for failed restore).

## Batch B2b — badges (Codex lane, parallel with B2a after B1; file-disjoint)

1. `libs/frontend/chat/src/lib/components/atoms/session-organization-chips/session-organization-chips.component.ts`
   (`:64`, `:100`): "Command Center" chip when `org.origin === 'command-center'`, same markup and tone pattern as the
   `startedBy === 'agent'` chip. Spec: shown / hidden / child row hidden.
2. `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts` (`:85-90`, `:158-194`, `:553`): inline
   badge, no added height, works in expanded and collapsed layouts with the workflow badge present or absent. Source:
   cached persisted origin from `session-organization-cache.store.ts:75-87,128` (pattern
   `compact-session-card.component.ts:528-530`), else the tab's valid `commandCenterOrigin` while unknown or draft.
   Keep the hunk minimal (the file is also edited on `feat/session-rail-tree`; anchor next to the
   `ptah-workflow-badge` block). Spec: badge sources, no badge for a child, no height change.

## Out of scope

Orchestrator-only enforcement (TASK_2026_2452_d902); renaming "+ New session" (D9); backend stamping from `sessionRole`
(D11); the header "idle" defect (TASK_2026_2456_c97d).

## Verification (coordinator runs; lanes run only focused jest/tsc/eslint on their files)

- Inner loop: `npm run verify -- --related -p <changed projects>`, then `npm run verify -- -t lint,typecheck -p <...>`.
- Templates (chips, rail card): `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
- Projects: shared, persistence-sqlite, session-organization, rpc-handlers, chat-state, chat, command-center, canvas,
  ptah-extension-webview (app.config wiring). Exact Nx names resolved at run time.
- Rendered check: Electron screenshots of the Rail card badge (expanded/collapsed, dark/light) only if a running
  Electron instance is available; otherwise stated as not run in the PR.

## Risks

- Migration number collision with another open branch → renumber at commit time.
- `canvas-rail-card.component.ts` conflict with `feat/session-rail-tree` B5 → minimal inline hunk.
- Query mode side effect on the Command Center page (archived hidden, pinned first) → accepted, same as other filters.
- Legacy picks: before this change the picker could attach any session; root eligibility stops a child being marked,
  but a normal root chat session the user once opened in the Command Center can be marked. Accepted (the user chose
  it there).

## Review mapping (round 1)

| Finding | Change |
|---|---|
| F1 Blocking, chat-state → core | Token in chat-state, adapter in chat, bound in app.config (B2a 1, 2, 4) |
| F2 Blocking, fixtures and harnesses | All literal fixtures and the three harnesses in B1 (B1 6, 7) |
| F3 Serious, children promoted | Root eligibility in store/service, capture clears origin, list excludes children (B1 3, 5); refusal memo (B2a 4) |
| F4 Serious, manifest-only roots | Workspace-wide manifest accessor + union backfill (B2a 3, 5) |
| F5 Serious, temporary unavailability | Memoize only successes, coalesce, retry on attach/terminal/page entry (B2a 2, 4) |
| F6 Serious, Rail visibility | Tiles for new/restored/reused marked tabs; badge from cached origin with local fallback (B2a 5, B2b 2) |
| F7 Serious, validation gates | Explicit schema file and service guard edits (B1 4, 5) |
| F8 Moderate, rekey and repeat writes | Conflict-path preservation and no-op repeats (B1 3) |
| F9 Moderate, mixed pages | One mode per result, restart at offset 0, AC2/AC3 exceptions (AC2, AC3, B2a 5) |
| R2 Serious, F3 partly (round 2) | Root rule in the shared patch path for both capture methods; fork-only keeps origin; filtered predicate needs null parent AND non-agent; regressions (B1 3, 5, 8) |
