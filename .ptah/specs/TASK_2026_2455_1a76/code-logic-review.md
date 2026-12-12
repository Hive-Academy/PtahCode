Verdict: REVISE
Review family: claude (implementers: codex lanes + claude orchestrator edits)

Scope: the full uncommitted working-tree diff (36 changed files and 6 new files, `.ptah/` excluded).
I read the diff, the plan (AC1-AC6), D1-D20 and the call sites outside the diff. Focused check that I ran:
`npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath`
for session-coordinator, session-identity-and-lock, workspace-binding and page.controller specs:
4 suites, 112 tests pass. I did not run other checks (the orchestrator already ran them).

## Blocking

None.

## Serious

1. `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts:159-160` and `:216` — the
   expanded-card overlay takes 104 px from the title row of every Command Center card that has no workflow
   badge (this is the usual Command Center card).
   - Failure scenario: the rail is 272/288/304 px wide (`canvas-board-mode.ts` `railWidthPx`). The
     compact card has 14 px + 10 px padding and a 2 px border. The title row also holds the 8 px state
     dot, 4 px gaps, the state pill (about 35-50 px) and, with `.rc-corner-reserved`, 22 px right
     padding. After the 104 px margin, the title has about 40 px (sm) to 75 px (lg/xl). That is about
     5-10 characters. Most Command Center session titles become unreadable. The user cannot tell two
     Command Center cards apart in the rail, which is the surface where AC4 makes them visible.
   - Fix: use the D20 fallback. Show a short inline "CC" badge (with `title="Command Center"` and an
     sr-only "Command Center"). The best form is an input on `ptah-compact-rail-card` (for example
     `originBadge: string | null`) that renders the badge in the `.rc-title` row before the title span.
     This has no `::ng-deep`, no magic offset and no height change. If the chat-ui file must stay
     untouched, keep the overlay but change the text to "CC", set the width to about 24 px and change
     the margin to about 28 px. See "D20 answer".

## Moderate

1. `libs/frontend/command-center/src/lib/model/session-coordinator.ts:105-112` with
   `libs/frontend/chat/src/lib/services/chat-store/command-center-origin-stamp.provider.ts:36-40,56` —
   the backfill has no total time budget. The brief says "4 concurrent, 5 s timeout", but 5 s is only
   the timeout of one RPC.
   - Failure scenario: the host is slow or busy and each `session:setOrganization` call runs to the
     5 s timeout. With K distinct roots (marked tabs + last session + every run manifest; the manifest
     map has no cap), the start view stays in `loading` for ceil(K/4) x 5 s before `refreshSessions`
     starts. Also, `stampAndWait` loops again when a tab-manager trigger (attach or terminal pulse)
     sets `retry` during the attempt, so one entry can take 10 s or more.
   - Fix: put one deadline on the whole backfill, for example
     `await Promise.race([backfill, delay(5000)])` before `refreshSessions`. Let the late stamps finish
     in the background. They emit `session:organizationChanged`, so the next list read includes them.

2. `libs/frontend/command-center/src/lib/model/session-coordinator.ts:105-106` with `:189-190` — a
   concurrent `refreshSessions` stops the backfill for the rest of the page visit.
   - Failure scenario: the user clicks "All sessions" or the retry control while the backfill runs.
     `refreshSessions` increments `sessionListRequest`. `isListRequestCurrent` then returns false and
     `openStart` returns before the remaining batches. The filtered list does not show the unstamped
     legacy roots until the next page entry, so a legacy Command Center root can look lost.
   - Fix: use a separate backfill token (workspace + destroy only) for the stamp loop. Use
     `sessionListRequest` only to decide whether `openStart` itself calls `refreshSessions`. An
     alternative is to keep one backfill promise per workspace and let `refreshSessions` await it.

3. `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts:569-583` — the Rail badge
   disappears for a marked root tab while the cache holds `origin: 'chat'` and the stamp is not yet
   written (session metadata not created at attach, `session-not-found`, or organization temporarily
   unavailable).
   - Failure scenario: a new Command Center tab attaches its session. The cache reads the row before
     the stamp succeeds, gets the default `'chat'`, and the badge goes away. It comes back only after a
     successful stamp and the change push. With a persistent `session-not-found`, the badge stays away.
     The plan says to use the tab marker "while the origin is unknown or the tab is a draft", and a
     default `'chat'` on a root marked tab is not proof of a non-Command-Center session.
   - Fix: for a root (no `parentSessionId`, `startedBy !== 'agent'`, no `agentOrigin`), return
     `origin === 'command-center' || validCommandCenterOrigin(tab.commandCenterOrigin)`. Children still
     get no badge because of the parent and agent guards.

## Minor

1. `libs/frontend/command-center/src/lib/model/session-coordinator.ts:97` and `:312` — each page entry
   queues a new `requestCanvasTab` request for each draft or loaded marked tab, without `timeoutMs`.
   When the canvas is not mounted (Command Center page is shown), the requests stay in the queue and
   their promises stay pending. `adoptTab` removes duplicates, so this only grows the queue across
   entries. Fix: skip a tab that is already a tile, or remove duplicate tab ids from the queue before
   you add one.

2. `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts:202` — with a workflow badge,
   the row has the workflow badge and "Command Center" side by side, with `shrink-0` and no wrap or
   ellipsis. A long workflow label overflows the 20 px row horizontally in a 272 px rail. Fix: give the
   Command Center badge `min-w-0 truncate`, or use the short "CC" form there too.

3. `libs/backend/session-organization/src/lib/session-organization.store.ts:1135` with
   `session-organization.service.ts:536` — a combined `session:setOrganization` patch
   (for example `status` + `origin: 'command-center'`) on a child is refused as a whole, so the
   `status` change is lost too. There is no such caller now (the renderer sends `origin` alone). Fix:
   document "origin is sent alone" on `SessionSetOrganizationParams.origin`, or apply the other fields
   and report the origin refusal separately.

4. `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts:216` — the expanded overlay
   badge is outside the card's select button and is not in its accessible name. Screen readers read
   "Command Center" as loose text before the card. Fix: set `aria-hidden="true"` on the overlay and add
   ", Command Center" to the card's accessible name, as the collapsed button already does.

## D20 answer

Recommendation: do not keep the overlay. Use the short inline "CC" fallback.

- `:has()`: supported in Chromium 105 and later. The Electron Chromium in use supports it, and the file
  already uses `:host(:has(...))`. This is not a risk.
- RTL: `start-7` and `margin-inline-start` are logical properties. This is correct.
- `::ng-deep .rc-title > .rc-ellipsis`: this couples the canvas card to the private class names of
  `ptah-compact-rail-card` in chat-ui. A rename or a new element in the title row (for example the
  `feat/session-rail-tree` work on these files) breaks the badge position, and no type check finds it.
- Magic numbers: 104 px (badge width 100 + gap), `start-7` (28 px = 1 px border + 14 px padding + 8 px dot
  + 4 px gap + 1), and `top` 10/9 px per density all copy the compact card's internal geometry. In the
  attention-frame layout the frame's 1 px border moves the card by 1 px.
- Title truncation: this is the real defect (Serious 1). The title keeps only about 40-75 px.
- Height: the overlay adds no height, and the short form also adds no height. `sampleRailGeometry` stays
  valid in both cases, because the host height formula (`cardHeight() + (workflow ? 20 : 0) +
  attentionExtra()`) does not change.

Best form of the fallback: an input on `ptah-compact-rail-card` that renders "CC" inline in the
`.rc-title` row (with `title`/sr-only "Command Center"). It needs no `::ng-deep` and no offsets, and it
costs about 24 px of title width. If chat-ui must not change in this PR, keep the overlay mechanism but
use "CC", a width of about 24 px and a margin of about 28 px.

## Checked and fine

- Migration 0095: `ALTER TABLE ... ADD COLUMN origin TEXT NOT NULL DEFAULT 'chat'`, registered as version
  95. Existing rows get `'chat'` and keep all other fields. The migration runner applies a version once.
- Store: `origin` is in both SELECTs, in the patch descriptors, in `toOrganization` (unknown value reads
  as `'chat'` through the tally) and in `emptyOrganization`.
- Root rule in `applyPatch` (shared path of `upsertOrganization` and `recordAgentStartedSession`, so also
  CLI `recordLineage`): an explicit `command-center` on a row with a parent or `startedBy = 'agent'`
  throws before `ensureOrganization`, and the transaction rolls back. A patch with a non-null
  `parentSessionId` or `startedBy: 'agent'` sets `origin = 'chat'` in the same transaction. A fork-only
  patch keeps the origin.
- Unchanged origin-only write returns false: no row is created, no timestamp changes, no change event.
- Rekey: the move path copies the column. The conflict path copies `command-center` to an eligible
  destination before the source row is deleted, and keeps the destination's other edits.
- Service: validation with `SESSION_ORIGINS`, the empty-patch message counts `origin`, the refusal maps
  to `SessionOrganizationInputError` and then to `RpcUserError(message, 'INVALID_PARAMS')`. The RPC
  handler returns `errorCode` and `error` unchanged, so the adapter's exact-message check matches.
- RPC schema: bounded enum array on `session:list`, enum on `session:setOrganization`, refinement updated.
  `parseSessionListQuery` passes `origin`, so the in-flight dedup key includes it.
- `session:list`: the origin filter is in the predicate, before `slice`; `total`/`hasMore` use the
  filtered set. A `command-center` row must be a root (null parent AND not agent). Without `origin` the
  query mode and results do not change. Without an organization map, `origin` alone does not turn on
  query mode, and the host reports `organizationAvailable: false`.
- Adapter: memo only on success or the exact refusal; `session-not-found`, unavailable, timeout and
  thrown errors stay retryable; in-flight calls coalesce per workspace + id; one re-run after a trigger
  during the attempt. No timers. No stamp loop (the change push only re-reads the cache).
- Tab manager: stamp only for tabs with a valid `commandCenterOrigin` (attach) and a matching workspace
  (terminal pulse). Unmarked tabs are never stamped. Terminal pulses are not drained.
- Coordinator: filtered mode keeps backend order. A first page with `organizationAvailable !== true`
  restarts once at offset 0 in legacy mode with an empty accumulator. A later-page change is an error.
  One mode per result. Rows deduplicate by id. Stale requests are dropped. The `refreshSessions` counter
  now increments before the null-workspace check, which also cancels an older in-flight list.
- Tile requests use `focus: false` and are not awaited. There is no tile request after a failed restore.
- Sidebar chip (`session-organization-chips.component.ts`): shows only for `origin === 'command-center'`
  with no parent and `startedBy !== 'agent'`. Main chat lists send no `origin` filter, so Command Center
  sessions stay visible there with the flag. Only the Command Center page filters.
- Rail card: no badge for `agentOrigin` tabs, rows with a parent or agent-started rows.
- Callers outside the diff: `session-list-row` and `session-organization-editor` spec fixtures spread
  `SESSION_ORGANIZATION_DEFAULTS` (now includes `origin`); `session-worktree-lookup` spec uses a cast.
  `readRunManifestRootIds` and `CommandCenterOriginStampAdapter` are mocked or provided in every
  command-center spec that builds the coordinator (4 suites, 112 tests pass). No other production
  literal of `SessionOrganizationSummary` or `StoredOrganization` exists.
- Boundary: chat-state does not import `@ptah-extension/core`. The token has a no-op default, and the
  adapter is bound in `app.config.ts` with `useExisting`, so the coordinator and the tab manager use one
  instance.
