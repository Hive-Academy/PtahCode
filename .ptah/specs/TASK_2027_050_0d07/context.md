# Context

User report (2 Jan 2027), from a screenshot of Settings (Providers and Lanes):

1. The "Embedding API key" card ("The built-in model needs no key. Choose a provider in Advanced
   under Memory upkeep.") is misplaced. Move it into the Background models section, show the
   embedding model that is in use, and give a way to change it there.
2. The "API key usage" card (Codex (API): today / 7 days / 30 days requests, tokens, price) belongs
   on the Analytics page, not on the Settings page.
3. The "Run payer" button under the Permission select of the Antigravity CLI lane row breaks the
   row layout. Move it into that lane's expandable details section (the row's chevron), with a
   short line of text explaining what the run payer is.

Known code locations:
- `libs/frontend/chat/src/lib/settings/providers/embedding-key.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts` (~678 "API key usage")
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.ts` (~587 "Run payer")

Screenshot: `visual/user-report-before.png` (git-ignored).

Assumptions (coordinator, reversible):
- Moving means the old place no longer shows the card (no duplicate), with no loss of function.
- Behaviour and RPCs stay the same; this is placement, copy and small display work.
- Remote device parity (G31) applies: the moved surfaces must work on paired remote devices too.

Decisions (front desk):
- D-FD6-3: drop the "API key usage" card from Settings and add no new card on Analytics. The
  Analytics page already shows API-key spend in its Plan limits panel, so a second card would be a
  duplicate.
- D-FD7-1: the memory index progress panel moves with the embedding model into Providers >
  Background models.
