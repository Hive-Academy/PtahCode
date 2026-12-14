# Code Logic Review, round 1 — `TASK_2026_2464_8bf0`

Reviewer: claude (Opus 5.5), cross-family reviewer of record. The author family is codex.
Scope: `git diff 45c09c4a64..HEAD` (`c4e9eae278` redesign, `eed130d5ca` e2e click helper) and the
uncommitted fix round FR-1 (`git diff`, 14 source and spec files). I changed no source file. I ran
no `nx`, no `npm run verify`, no build and no e2e target.

## Summary

| Metric              | Value    |
| ------------------- | -------- |
| Overall score       | 7/10     |
| Assessment          | APPROVED |
| Blocking issues     | 0        |
| Serious issues      | 0        |
| Moderate issues     | 2        |
| Minor issues        | 2        |
| Failure modes found | 4        |

Why 7 and not 8: one Moderate item is a real loss of e2e hit-test coverage that this task's own
history (decision 31) shows to be valuable, and one Moderate item leaves an R-12 AC3 path open in
the drawer. Why 7 and not 6: the four seams that I was asked to attack hold. Rule O is honored on
every rendered path, contract A1 keys on the producing branch, the Overview absence logic states an
absent key exactly once in every reachable state, and the grouping cannot drop a connection.

Verification evidence that I read or ran: `ptah_get_diagnostics` on
`provider-connection-card.component.ts` and `overview-tab.component.ts` (FR-1 state) reports no
diagnostics in those files. The 397 errors that it lists are the known pre-existing sibling spec
errors. I did not run Jest. A green suite is not evidence for findings F-1 and F-2 below, because
neither path is exercised by any test.

---

## Focus 1 — `overviewStatusStatesKeyAbsence` against `overviewCheckApplies` and `checkDetail()`

**Verdict: sound. No reachable state states the absent key twice, and no reachable state with
`keyAbsent` true states it zero times.**

Code: `connection-drawer/overview-tab.component.ts:94-97` (`overviewCheckApplies`), `:100-103`
(`overviewStatusStatesKeyAbsence`), `:85` (`'no-stored-credential': 'No key saved.'`), `:339-342`
(`credentialStorageLabel`), `:361-368` (`checkDetail`), `:214` (generic row guard).

The two functions use the same "does the check apply" predicate, so the row decision and the
visible status always describe the same line. I traced every combination for a generic connection
with `keyAbsent` true:

| Route `status` | Check record | Visible status | Check detail | Row | Absence stated |
| --- | --- | --- | --- | --- | --- |
| `needs-key` | none | Needs key | none | omitted | 1 (status) |
| `needs-key` | failed, `no-stored-credential` | Check failed | "No key saved. Checked …" | omitted | 1 (detail) |
| `needs-key` | failed, other reason | Check failed | reason copy | "No key saved" | 1 (row) |
| `needs-key` | `authentication-deferred` | Sign-in checked on open | deferred copy | "No key saved" | 1 (row) |
| `needs-key` | verified (stale) | Needs key (record not applied: `needs-key` is not in `CHECK_CONFIRMABLE`) | none | omitted | 1 (status) |
| `checking` | any | Checking… (record never applies) | none | "No key saved" | 1 (row) |
| `check-failed` | any | Check failed (record never applies) | none | "No key saved" | 1 (row) |

`checkDetail()` returns `null` for a native state (`:362`), so the native path cannot collide with
it. The native row uses `nativeOverviewCredential` (`provider-connection-card.state.ts:508-523`) and
the template keeps it in a separate `@if (nativeState())` branch, so it never falls through to the
generic row.

I also checked the loading skeleton (`:172`), which hides the status and the detail but not the row.
While `loading` is true the route data is `null`, so `connectionStatus()` returns `checking` or
`check-unavailable`, never `needs-key` (`providers-settings.component.ts:1640-1643`), and the row
shows "No key saved". No "stated zero times" gap is reachable there.

Residual, not a finding: a stale failed record with reason `credential-rejected` under a current
`needs-key` route shows "The provider rejected the saved key." next to "No key saved". The absence
is still stated once. The contradiction comes from a stale record, and this task did not change it.
The OVERVIEW.spec cases at `overview-tab.component.spec.ts:549-574` pin rows 1 to 4 of the table.

## Focus 2 — contract A1 keys on the producing branch

**Verdict: complete. Every producing branch writes its own `NativeCredential`, no branch infers a
key fact from a literal, and no two branches produce the same credential line with a different key
fact.**

Codex, `provider-connection-card.state.ts:846-1047`, in branch order:

| Branch | Line | Credential |
| --- | --- | --- |
| `!input.hostSupported` | `:904-905` | `{ key: 'hidden', payer: false }`, written in the branch. The `'—'` last-check literal plays no part |
| `home?.busy` (`activating`) | `:906-916` | `stored` (saved → `payer: false`; unreadable, unavailable or none map by key status) |
| unreadable or `home.reason === 'slot'` | `:917` | `UNREADABLE_KEY` |
| unavailable | after `:917` | `UNAVAILABLE_KEY` |
| not installed | before `:940` | `stored` |
| `home-missing` | `:940-949` | `stored`. No key gives `needs-key` with `statesKeyAbsence` true. Saved gives `not-checked` with no flag |
| `home-unknown` | `:959` | `stored` |
| `storage` | `:967` | `stored` |
| rejected, activation failed | after `:967` | `savedKey` (`payer: false`) |
| activated or confirmed (check-failed, checking, ready, not-checked) | — | `paid` or `external` |
| `api-active-unsaved` | `:1013-1025` | `external`, `statesKeyAbsence: false` set explicitly (`:1020`) |
| no saved key (`needs-key` or `home-signed-out`) | — | `stored`, which can only be `NO_KEY` at this point |
| saved, inactive | `:1039-1041` | `{ ...savedKey, inactive: true }` |

Gemini keys on the state kind (`geminiCredential`, `:754-762`). Each kind that maps to a non-saved
fact (`needs-key`, `key-unreadable`, `check-unavailable`, `disabled`) has exactly one producer in
`geminiStateKind`, and that producer is the key status or `hostSupported`. So the state kind is a
faithful proxy for the key fact.

The three presenters switch on `credential.key` and cover all six facts:
`nativeCardProvenance` (`:491-505`), `nativeOverviewCredential` (`:508-523`) and
`nativeDrawerSubtitle` (`:526-537`).

Same line, different facts: "Pay-as-you-go" on the card is produced by `external`, by `saved` with
`payer` true and no hint, and by Gemini `hidden` with `payer` true. Plan contract A2 specifies all
three. In every case the status text differs ("Using active account" or "Key active, not saved in
Ptah", "Connected" or "Not checked", "Not available on this host"), and D1 differs ("Key saved on
this machine" only for `saved`). So the card line is not ambiguous in context. No finding.

Note, no severity: `nativeOverviewCredential` decides its `unreadable` row from the state name
`'key-unreadable'` (`:518-520`), not from a fact. Today only the `activating` and `key-unreadable`
branches produce `UNREADABLE_KEY`, so the rule is complete, and it implements decision 25 (show the
cause in D2 during a home switch). A future producer of `UNREADABLE_KEY` whose status states the
read failure would state the cause twice. A spec that pins the producer set would guard this.

## Focus 3 — Rule O fall-throughs

**Verdict: Rule O holds on every rendered slot that the matrix governs. I found one fall-through on
a hover-only surface (F-3, Minor) and one set of unreachable forbidden strings (F-4, Minor). I found
one matrix-forbidden fact on a drawer surface, but it does not come from a Rule O chain (F-2,
Moderate).**

Final owners, verified:

- Card C2: `if (native) return nativeCardProvenance(native)` (`provider-connection-card.component.ts:696`).
  A `null` renders no text, and `sourceLabel`, the times and the modality are not read.
- Drawer D1: `if (native) return nativeDrawerSubtitle(...)` (`connection-detail-drawer.component.ts:306`),
  then `if (labels) return labels.drawerSubtitle` (`:308`) without a truthiness test, then the kind
  switch. Generic `api-key` without a key returns `null` (`:317-318`), and the template renders
  the subtitle only for a non-empty value.
- Drawer D2: `credentialLabel` returns `labels.overviewCredential` when labels exist, and `null` for
  `api-key` (`:342`). The Overview keeps native and generic rows in exclusive branches (`overview-tab.component.ts:203`
  and `:214`).
- Generic C2 chain: the `sourceLabel === signInMethod()` skip (AD-06) and the modality equality skip
  (AD-08) fall through to real sources only (last connected, last failed). This is correct per the
  Rule O table row "C2 of every other card".

Fall-through found:

- `cardTitle` (`provider-connection-card.component.ts:631-636`): `nativeStateCopy(native, name) ||
  native.statusText`. This change made `nativeStateCopy` return `''` as an intentional omission when
  `statusStatesKeyAbsence` is true (`:85-87`). The `||` then falls through to the status text. See F-3.

Forbidden fact on a surface, outside the Rule O chains: see F-2.

## Focus 4 — can the grouping drop a connection?

**Verdict: no. `groupConnectionsByPair` emits every input entry exactly once, either as a single or
as a group member.**

Code: `connection-pairs.ts:88-125`, `providers-settings.component.ts:1442-1454` (grid items, applied
after the filter), template `:543-561`.

- Unknown vendor, or an id outside `CONNECTION_PAIRS`: `apiId` is `undefined`, so the entry becomes a
  single (`connection-pairs.ts:99`).
- A pair id without a parseable display name: `pairedConnectionLabels` returns `null`, and the entry
  becomes a single. Not dropped. All six pair ids have a "Vendor (modality)" name, and both members
  of each pair share the vendor (`libs/shared/src/lib/providers/connection-display-names.ts:4-11`),
  so the header label does not depend on which member is visible first.
- An id that two rules claim: `CONNECTION_PAIRS.find` takes the first pair. No id is in two pairs
  today, and the entry is not dropped in any case.
- A filter that hides one partner: the remaining member keeps the key `group:{apiId}`, so the item
  keeps its identity and is not re-created as a single. A paired card never switches form under a
  filter, so focus does not move.
- Duplicate id: the grouping keeps both copies. Two singles with one id give two `single:{id}` track
  keys, which Angular warns about in dev mode. The old template had the same property (`track
  connection.id`). Upstream, `orderConnectionsByPair` collapses duplicate **paired** ids through
  `new Map(...)` (`connection-pairs.ts:31`). That line is unchanged by this task, so it is not a
  regression.
- Focus return after the drawer closes uses a descendant selector
  (`providers-settings.component.ts:1683`), which still finds a sub-card inside a group.

---

## Other areas

**`provider-vendor-group.component.ts`.** No finding. It is presentational, has no activator
(`SurfaceCardComponent` without `interactive`), and has no spine. `role="group"` with
`aria-labelledby` points to a per-instance id from a module counter, so two groups never share an id.
`ProviderMarkComponent` renders `aria-hidden="true"`, so the group name is the vendor text only.

**Focus and keyboard order.** No finding. The group header holds no focusable element. Tab order is
sub-card 1 trigger, its inline action, its sibling hint or scope row, then sub-card 2. Each trigger
keeps the full connection name in `cardAriaLabel` ("Claude (API): …"), while the visible label is
"API" or "Subscription". `NgTemplateOutlet` updates its context in place, so a recompute of
`connectionGridItems` does not re-create a card. The e2e "focus stays on the card" checks
(`settings-providers.e2e.spec.ts:403-411`, `:478-480`) would catch a re-creation.

**Sign-in gating (G-01 to G-20).** No finding. The `inlineAction` logic changed only the "Add key"
label (`provider-connection-card.component.ts`, `add-key` case). The page binds the same outputs
(`signInRequested`, `checkAgainRequested`, `activateKeyRequested`, …) through the shared template.
`signInMethod` renders only in sub-card form (`isSubCard() ? pairedSignInMethod(id) : null`), and it
sits outside every status branch, so it shows in every state (R-14 AC6).

**E2E click helper (`eed130d5ca`).** It does not use `force: true`
(`libs/frontend/webview-e2e-harness/src/lib/open-card-details.ts:5`), so Playwright still checks
that the trigger receives the click at that point. But it can hide a real regression. See F-1.

## FR-1 review (template change and spec edits only)

**Template change** (`provider-connection-card.component.ts:397-411`). No change to the accessible
name of the card: the trigger takes its name from the computed `cardAriaLabel`, not from DOM text.
The blocked line `<p data-testid="status-badge">` has no role and no ARIA reference. Its reading
order is now "Main agent · Needs attention", then the status, with the separator `aria-hidden`.
That removes one spoken middle dot and changes nothing else. No focusable element was added or
moved, so the keyboard order is unchanged.

**Edited spec assertions.**

- `provider-connection-card.component.spec.ts:737-741` changed from `toContain` to `trim().toBe`.
  This is stronger.
- `:775-780` replaced the joined-text check with three checks: the separator is the previous sibling
  of the status, it is `aria-hidden`, and the status shares a wrapper that is a direct child of the
  line. Together with `:737`, this still proves the order of the line. Small gap: the unreadable
  branch inside the blocked line has no separator assertion. It shares the same wrapper.
- `:872` `not.toContain('Needs key')` keeps its meaning. It now matches the current needs-key label.
  Before FR-1 the generic label was "Needs API key", and the old negative matched that. "Needs key"
  is not a substring of any remaining label in the providers folder.
- `credentials-tab.component.spec.ts:620-624` now asserts the exact heading `API key` on
  `#credentials-key-label`, which is stronger than `toContain` on the whole block, and keeps the
  "no fallback copy" negative.
- The remaining FR-1 spec edits swap a positive literal for the new literal. None of them was a
  negative assertion.
- I found no negative assertion in `libs/frontend/chat/src/lib/settings/providers/**/*.spec.ts` that
  became vacuous through FR-1.

---

## Five logic questions

### 1. How does this fail silently?

- An e2e regression in card-face click-through passes every e2e run, because every trigger click
  lands in the card padding (F-1).
- If a future edit makes `nativeState` `null` for `gemini-api` or `codex-api`, the forbidden strings
  in the label table appear with no error (F-4).

### 2. What user action produces unexpected behaviour?

- A user opens the drawer of a generic API-key connection whose key cannot be read. The header says
  "Saved key unreadable", and the Overview status can say "Needs key" (F-2).
- A user hovers a native card that needs a key. The tooltip repeats "Needs key" instead of telling
  the user what to do (F-3).

### 3. What input data produces a wrong answer?

- A route status `needs-key` for a connection with `keyUnreadable: true` gives a contradictory
  Overview (F-2).
- A stale failed record with reason `credential-rejected` under a current `needs-key` route gives
  "rejected the saved key" next to "No key saved" (Focus 1 residual, not changed by this task).

### 4. What happens when a dependency fails?

- A failed route read gives `check-failed`, which displaces the native line. The native D2 row then
  states the absence or the unreadable read, and the generic row states the absence (Focus 1 and
  contract B1). Both work as designed.
- An undecryptable secret that the host reports as "no key" reaches the drawer as `needs-key` (F-2).

### 5. What is missing that the requirements never mentioned?

- An e2e assertion that a click on the card face, at a point that is not a control, opens the
  drawer (F-1).
- A test that pins the set of branches that produce `UNREADABLE_KEY` (Focus 2 note).

## Failure modes

### F-1 — The e2e click helper never hit-tests the card face (Moderate)

- Trigger: a change that makes `.connection-face` intercept pointer events. Examples: the face loses
  `pointer-events-none`, or a new `pointer-events-auto` element spans the face.
- Symptom: a click on the card name or provenance no longer opens the drawer, but every e2e and shot
  still passes.
- Evidence: `open-card-details.ts:5` clicks at `{ x: 8, y: 8 }` of the trigger. The trigger is
  `absolute inset-0` over `.ptah-card`, which is `position: relative` with `padding: var(--_pad)`
  (`libs/frontend/ui/src/lib/card/ptah-card.css:20`, `:110-119`). Compact density gives
  `data-padding='sm'` (`:92-93`), which is `--ptah-card-padding-sm: var(--ptah-space-3)` = 0.75 rem =
  12 px (`ptah-tokens.css:13`, `:424`). So the point (8, 8) is inside the padding, outside the face.
  Commit `eed130d5ca` moved the shot (`settings-providers-cards.shot.ts:171-175`) and the visual specs
  (`settings-visual.e2e.spec.ts:1206`, `:1236`; `onboarding-ready-visual.e2e.spec.ts:485`) from a
  centre click to this helper. I found no other e2e path that clicks the face, and no
  `elementFromPoint` check on a card. The unit specs call `.click()`, which skips hit-testing
  (decision 32).
- Current handling: none. Decision 31 correctly forbids `force: true`, and the helper honors that.
  But the centre click was the only check that exercised face click-through, and it found the
  defect that decision 31 records.
- Recommendation: keep the helper for opening drawers. Add one assertion in the providers shot or
  in `settings-drawer.reach.ts` that resolves `document.elementFromPoint` at the centre of
  `[data-testid="provider-name"]` of one single card and one sub-card, and expects the
  `provider-card-details-trigger` of that card. Alternatively, click that point with normal
  actionability and expect the drawer.

### F-2 — A generic unreadable key can read "Needs key" on the drawer Overview (Moderate)

- Trigger: a generic `api-key` connection with `keyUnreadable: true` while the route reports
  `needs-key` for it.
- Symptom: the drawer header says "Saved key unreadable" (`connection-detail-drawer.component.ts`
  kind switch), and the Overview status says "Needs key" (`overview-tab.component.ts:50`). This
  breaks matrix rule 6 ("never infer an absent key from a failed read") and R-12 AC3 ("In M-04 … no
  surface shows … 'Needs key'"). It also states two contradictory facts in one view (R-15).
- Evidence: the backend maps `provider.hasApiKey ? 'connected' : 'needs-key'`
  (`libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts:207`). The drawer passes
  the route status unchanged (`providers-settings.component.ts:1655-1661`, `:1631-1650`). The card
  guards this exact case (`provider-connection-card.component.ts:616-619` and the spec title at
  `provider-connection-card.component.spec.ts:846`, "even when the route says needs-key"). The
  Overview tab has no `keyUnreadable` input and no equivalent guard. The DRAWER.spec unreadable case
  (`connection-detail-drawer.component.spec.ts:365-379`) renders with the default status
  `not-checked`, so it does not exercise the realistic route value.
- Current handling: none in the drawer. Not a regression: before this task the same path showed
  "Needs API key" with "API key · Stored key unreadable".
- Reachability: likely, not proven. It depends on whether `llm:getProviderStatus` reports
  `hasApiKey: false` for a secret that is present but cannot be read. The card spec shows that the
  authors expect the route to say `needs-key` here.
- Recommendation: when the generic connection has `keyUnreadable`, have the drawer pass a status
  that does not state an absent key. One option is to map `needs-key` to `not-checked` in
  `drawerStatus()` for that case, as the card does on its face. Add a DRAWER.spec case with
  `status: 'needs-key'` and `keyUnreadable: true` that asserts no "Needs key" on any tab. If this
  is out of scope, record it against R-12 AC3 in the completion report rather than claim the AC.

### F-3 — The native needs-key hover title falls through to the status text (Minor)

- Trigger: a native card with `statusStatesKeyAbsence` true (Gemini or Codex `needs-key`, Codex
  `home-missing` without a key).
- Symptom: the card and trigger `title` reads "Needs key" (or "Main agent · Needs attention · Needs
  key"), which repeats the visible status. Before this task it read "Add an API key to connect …".
  A generic card in the same state still has "Add a key to connect {name}." in its title and in its
  `aria-label`, so the two card kinds now describe one state differently.
- Evidence: `nativeStateCopy` returns `''` at `provider-connection-card.component.ts:85-87`, and
  `cardTitle` uses `nativeStateCopy(...) || native.statusText` at `:634`. `cardAriaLabel` handles the
  empty copy correctly, so the accessible name is not doubled.
- Current handling: the matrix does not count hover titles (R-14 scope), so no matrix row is broken.
  It is the exact pattern that Rule O names: an intentional omission that falls through to the next
  source.
- Recommendation: let `cardTitle` return `null` (or the action copy) when `nativeStateCopy` returns
  `''` on purpose, or keep `connectionStateCopy('needs-key', …)` for the title only. Then align the
  native and generic `aria-label` for the needs-key state.

### F-4 — Unreachable forbidden copy stays in the label table (Minor)

- Trigger: any future edit that makes `nativeState` `null` for a native id on the card or in the
  drawer.
- Symptom: D1 would show "API key · No key saved", "API key · Saved key unreadable", "API key · Not
  active" or "API key · Active in Codex, not saved in Ptah", and C2 would show "API key ·
  pay-as-you-go". Each breaks M-03 D1, R-12 AC2 or M-01 C2.
- Evidence: `libs/frontend/core/src/lib/services/connection-credential-labels.ts:50-51`, `:56-57`,
  `:78`, `:100`. Today they are unreachable. The drawer resolves `nativeState` for every native id
  (`connection-detail-drawer.component.ts:276-279`) before it reads labels (`:306-308`), and the page
  resolves `apiState` whenever the card renders (`providers-settings.component.ts:1329-1331`).
- Recommendation: delete the `none`, `unreadable`, `not-active` and `active-unsaved` rows and the two
  `cardSubtitle` values for the native ids, or make them `null`. Rule O then holds by data, not only
  by branch order.

## Blocking issues

None.

## Serious issues

None.

## Moderate and minor issues

| ID | Severity | Location | Issue |
| --- | --- | --- | --- |
| F-1 | Moderate | `libs/frontend/webview-e2e-harness/src/lib/open-card-details.ts:5`; `apps/ptah-electron-e2e/src/design-preview/settings-providers-cards.shot.ts:171-175` | Every trigger click lands in the 12 px card padding. No e2e path hit-tests the card face, so a face click-through regression passes |
| F-2 | Moderate | `providers-settings.component.ts:1655-1661`; `overview-tab.component.ts:50` | A generic unreadable key can show "Needs key" on the drawer Overview under "Saved key unreadable". Breaks rule 6 and R-12 AC3. Not a regression |
| F-3 | Minor | `provider-connection-card.component.ts:85-87`, `:634` | An intentional `''` falls through `||` to the status text in the hover title |
| F-4 | Minor | `libs/frontend/core/src/lib/services/connection-credential-labels.ts:50-57`, `:78`, `:100` | Forbidden key-state strings stay as unreachable fallbacks |

## Data flow

Route and connection reads → `connectionStatus()` / `drawerStatus()` and `apiState()` → native
producers (`resolveGeminiApiCardState`, `resolveCodexApiCardState`) → `NativeCredential` and
`statusStatesKeyAbsence` → three pure presenters (C2, D1, D2). Generic connections go
`connections()` → `orderConnectionsByPair` → filter → `groupConnectionsByPair` → shared card
template, and the drawer kind switch plus `keyAbsent` → `overviewStatusStatesKeyAbsence`. The only
value that I found lost or contradicted on its way is the `keyUnreadable` fact, which the drawer
status does not receive (F-2).

## Requirements fulfilment

| Requirement | Status | Evidence |
| --- | --- | --- |
| Rule O on C2, D1 and D2 | Met | Focus 3 |
| Contract A1, A2, B1, C1 | Met | Focus 2 |
| Contract B2 with decision 30 (check detail) | Met | Focus 1 |
| AD-02, groups after the filter, no dropped entry | Met | Focus 4 |
| AD-06, R-14 AC6, method in every state | Met | sign-in method span outside every status branch |
| AD-11, unique group name | Met | per-instance id; mark is `aria-hidden` |
| R-12 AC3 for generic M-04 in the drawer | Partly met | F-2 |
| Decision 31, no `force: true` | Met | `open-card-details.ts:5` |

## Edge cases

Checked: empty filter result, filter that hides one partner, unknown id, id without a display name,
duplicate ids (paired and single), stale verified and stale failed check records, loading skeleton,
route read failure, home switch with an unreadable key, Codex hint that fails the mask check, Gemini
hint `null`, blocked main route with a native and a generic card.

## Places where I found nothing

- `overviewStatusStatesKeyAbsence`, `overviewCheckApplies`, `checkDetail` and the Overview row
  branches.
- The A1 producers in both native resolvers, and the three presenters.
- `groupConnectionsByPair`, `pairedConnectionLabels`, `pairMarkProviderId` and the grid template.
- `ProviderVendorGroupComponent`.
- Keyboard order through a group and focus return after the drawer closes.
- Sign-in gating: no logic change beyond the "Add key" label.
- The FR-1 template change: no accessible-name change and no keyboard-order change.
- The FR-1 spec edits: every edited assertion proves at least what it proved before, and no negative
  assertion lost its meaning.

Out of my scope, not reviewed: the copy term table (already audited), the visual layout, and the
Gemini and Codex key blocks beyond the FR-1 strings.

## Verdict

**APPROVED, score 7/10.** I found no Blocking or Serious defect in the redesign, the e2e click fix
or FR-1. The four seams that I was asked to attack hold. Before merge, I recommend these steps:

1. Add one face hit-test assertion (F-1). Without it, the class of defect that decision 31 found
   cannot be caught again.
2. Fix F-2, or record it against R-12 AC3 in the completion report instead of claiming that AC.

F-3 and F-4 can go to a follow-up.
