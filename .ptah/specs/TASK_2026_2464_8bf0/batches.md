# Batches — TASK_2026_2464_8bf0, Settings > Providers grouped vendor cards

Phase input: `implementation-plan.md` (1,731 lines), approved at Gate 2 on 2026-12-14.
Written by the orchestrator (child session "providers vendor cards 4") after Gate 2 closed.
Base commit: `45c09c4a64`. Every line citation in this file is against that commit.

**Read order for an executor**: this file's own batch row, then the plan ranges that the row
names, then the code. Never read the whole plan.

## 0. Rules that bind every batch

1. **Focused checks only.** A lane never runs `npm run verify`, `nx`, or a `build`, `serve`,
   `dev`, `e2e` or `package` target. The commands per project are in §4 below.
2. **One writer per file pair at a time.** The owner table is `implementation-plan.md:1515-1530`.
   A lane edits only the files in its own write set.
3. **No assertion disappears.** Every fixture stays. Each string expectation is replaced in
   place. The 27-site table is `implementation-plan.md:1600-1612`.
4. **Agents never read, print or copy real keys or token files.** Fixtures use sentinel values.
5. **Lanes never commit, push, or open a pull request.** The coordinating session does that.
6. **Electron first.** The renderer is `apps/ptah-extension-webview`; the libraries are
   `libs/frontend/chat`, `libs/frontend/core` and `libs/frontend/webview-e2e-harness`.
7. **Report the write set back** with a one-line verdict per file. Do not summarize the plan.

Path prefix used below: `PROV = libs/frontend/chat/src/lib/settings/providers/`.

## 1. Wave and dependency map

```
Wave 1 (parallel, file-disjoint)   B1 · B2 · B3
Wave 2                             B4        (needs B1, B2)
Wave 3 (parallel)                  B5 ∥ B6   (needs B4; B5 also needs B1)
Wave 4  — stage T opens            B7        (needs B4, and B5 + B6 checks finished)
Wave 5 (parallel)                  B8 ∥ B9   (needs B7; B8 also needs B5)
        — stage T gate (orchestrator) —      (needs B7, B8, B9)
Wave 6                             B10       (needs the gate, B6, B9, B5, B8)
        — tests phase —                      (needs the last writer of each spec)
```

**Stage T** (`implementation-plan.md:1467-1487`) is the reason waves 4 to 6 are serial. B7 changes
`NativeCardState.credential` from `string` to a structured `NativeCredential`, which breaks both
production readers (`CARD:648`, `OVERVIEW:199`) until B8 and B9 migrate them. During that window:

- B7 runs **only** STATE.spec and `eslint`. It does **not** run the chat `tsc` projects.
- B8 and B9 run only their own spec and `eslint`.
- **Nobody runs DRAWER.spec or PAGE.spec** from B7 until their owners finish. This red window is
  expected, not a failure.
- The **stage T gate** is the orchestrator's: STATE.spec, CARD.spec and OVERVIEW.spec together,
  plus `npx tsc --noEmit` for `libs/frontend/chat/tsconfig.lib.json` and `tsconfig.spec.json`.
  All must pass before B10 starts.

## 2. Executor assignment

Route `0716af56-6780-42b9-b871-bfd6fcdb2b37`, stage `gate-0.1`, phase `implement`:
`ptah_agent_spawn { cli: 'codex', model: 'gpt-6.2-sol', effort: 'max', taskKind: 'implement' }`.

**Every implementation batch runs on a codex lane.** This is deliberate and not only the route's
ranking. The `review` phase is a claude lane, chosen because `authorFamilies` is `['codex']`. If
any batch ran on a claude lane, the phase review and the final pull-request review would become
same-family for that part of the diff, which rule 5 of the orchestration skill forbids without a
recorded weaker-evidence label. Keeping all code on codex keeps both reviews cross-family.

Effort per batch is in the table: `max` for the contract batches (B4, B5, B7, B8, B9, B10),
`high` for the mechanical ones (B1, B2, B3). The codex warning is
`burn-rate: Weekly 57% resets 5d burn high`, so effort is spent where the risk is.

`Required Skills:` `angular-developer`, `tailwind-css-patterns`. UI batches (B1, B5, B6) add
`ui-ux-designer`. `angular-frontend-patterns` is not in this host's skill list
(`implementation-plan.md:1430-1431`); no batch waits for it.

## 3. The batches

### B1 — vendor group component and pair helpers (CS-1 + CS-2)

| Field | Value |
| --- | --- |
| Wave | 1 |
| Units | CS-1 (`implementation-plan.md:488-524`), CS-2 (`:525-569`) |
| Effort | `high` |
| Depends on | nothing |
| Blocks | B4, B5 |

**Write set**

- `PROV/provider-vendor-group.component.ts` (**create**)
- `PROV/provider-vendor-group.component.spec.ts` (**create**)
- `PROV/connection-pairs.ts`
- `PROV/connection-pairs.spec.ts`

**Read set** (plan): `:186-200` (AD-01), `:201-224` (AD-02), `:225-240` (AD-03), `:241-271`
(AD-04), `:434-448` (AD-10), `:449-460` (AD-11), `:473-485` (AD-13), `:488-569` (CS-1, CS-2),
`:1367-1423` (§6 style budget, bundle rule, accessibility floors, keyboard contract).
**Read set** (code): the two write-set source files as they exist, and
`libs/shared/src/lib/providers/connection-display-names.ts` (read only, no change, N-03).

**Do not read**: the CS-7 contracts (`:820-1255`), the A1 migration table (`:1594-1674`), the
parity inventory. No wording in this batch.

**Acceptance**

1. `ProviderVendorGroupComponent` is presentational and non-interactive (AD-01), with
   `role="group"` and `aria-labelledby` to a unique id (AD-11), and a one-column grid for the
   sub-card stack (AD-13).
2. The pair helper is a pure function applied **after** the filter (AD-02) and returns a fixed
   API-then-Subscription order inside a group (AD-03, Q-06).
3. `connection-pairs.spec.ts` covers T-11 and Q-06, including the three pairs and two singles of
   the fixture, so the grouped surface yields **5 top-level items**.
4. No `PROVIDER_BRAND_SLUGS` row is added (AD-09).

### B2 — wording pass across the key blocks and drawer tabs (CS-7a-1)

| Field | Value |
| --- | --- |
| Wave | 1 |
| Unit | CS-7a-1 (`implementation-plan.md:1174-1184`, plus the copy table at `:1206-1255`) |
| Effort | `high` |
| Depends on | nothing |
| Blocks | B4 |

**Write set** (each source file and its spec, where a spec asserts a changed string)

- `libs/frontend/core/src/lib/services/connection-credential-labels.ts` (LABELS) + `.spec.ts`
- `PROV/connection-drawer/overview-tab.component.ts` (OVERVIEW) — **wording only**: P11 at `:48`,
  `:107`; A1 at `:75`, `:84-85`, `:211`; the generic template rows of contract B2; and
  `credentialLabel` made nullable at `:300` with the non-empty render rule (contract B2 step 1).
  **Not** the native credential row. Spec: `OVERVIEW.spec:523` expects `•••• 8f21`.
- `PROV/connection-drawer/credentials-tab.component.ts` (CREDS) + spec
- `PROV/connection-drawer/gemini-api-key-block.component.ts` (GKEY) + spec
- `PROV/connection-drawer/codex-api-key-block.component.ts` (CKEY) + spec — includes the
  `homeMissing` condition at `CKEY:79` (E-50)
- `PROV/setting-scope-row.component.ts` (SCOPE) + spec
- `PROV/provider-setup-wizard.component.ts` (WIZARD, key-state term only, Q-03) + both specs
  (`provider-setup-wizard.component.spec.ts`, `provider-setup-wizard.stored-key.spec.ts`)
- `PROV/sibling-key-hint.component.ts` (HINT) + spec
- `PROV/codex-connection-confirmation.ts` (CONFIRM) + spec
- `PROV/connection-drawer/advanced-tab.component.ts` (ADV) + spec
- `PROV/connection-drawer/advanced-tab.component.html` (ADVH)

**Read set** (plan): `:1173-1184` (the CS-7a-1 split), `:1206-1255` (the mandatory copy table),
`:839-862` (Rule O), `:1079-1135` (contract D, which CS-7a-1 owns), `:1007-1026` (contract B2
template rows).
**Do not read**: contracts A and C, table CS-7-T, the A1 migration table, §7.3.

**Out of scope, already in `main` since PR #1798 (N-2). Do not apply again.**

- `LABELS:50` (`API_KEY_SUBTITLES.none`) and `CREDS:310` (`credentials-key-mask`): the
  "No key stored" → "No key saved" edits, with their specs `CREDS.spec:141` and `:202`.
- The same term at `DRAWER:312` and `:330`. B10 still applies contracts C2 and B2 there, which is
  a structural change, not a term edit.

**Acceptance**

1. One term per concept. "No key saved" is the single absence term; "saved key" replaces
   "stored key" in ADVH at `:61-62`, `:203`, `:234-235`.
2. "Delete connection" (`ADVH:200`) and "Delete {name} for good?" (`:234`) keep "Delete": the
   object is the connection (P4).
3. `credentialLabel` is nullable and renders only when non-empty (contract B2 step 1). The drawer
   still passes a string until B10, so no rendered output changes yet.
4. CS-7a-1 adds **no new sentence**. The Codex save warning (`CKEY:73-78`) is hidden for
   `homeMissing`.

### B3 — e2e harness and design-preview shot, including the group-header capture (CS-8)

| Field | Value |
| --- | --- |
| Wave | 1 |
| Unit | CS-8 (`implementation-plan.md:1256-1278`), **plus the harness addition below** |
| Effort | `high` |
| Depends on | nothing |
| Blocks | the `visual-review` phase evidence |

**Write set** (CS-8 is the **only** owner of these files, T-21 included)

- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-reachability.table.ts`
  (**T-21**)
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-drawer.reach.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-visual.e2e.spec.ts`
- `libs/frontend/webview-e2e-harness/src/lib/scenarios/onboarding/onboarding-ready-visual.e2e.spec.ts`
- `apps/ptah-electron-e2e/src/design-preview/settings-providers-cards.shot.ts` (**untracked; it
  belongs to this task and must be committed with it**)

**Read set** (plan): `:1256-1278` (CS-8 and the T-21 note), `:461-472` (AD-12, selectors move from
visible text to the trigger's accessible name), `:410-433` (AD-09, which header carries the mark).
**Read set** (code): the five write-set files, and `baseline-evidence.md:63-72`.

**The group-header capture (carry item 1, the reason this batch exists in wave 1).**
`settings-providers-cards.shot.ts:129-146` enumerates connection cards and resolves each id
through `closest('[data-connection-id]')`. A vendor group header is **not** a connection card, so
the header's brand mark is invisible to the inventory and `hasSvg` would read `false` for every
row even after the marks land. Add a **separate list beside `cards`** in the captured JSON that
records, per vendor group header: the header name, and whether the header renders an `svg` mark.
Keep the existing `cards` list and its field order unchanged, so the `*-base.*` inventory stays
comparable. **Without this addition the icon work has no objective proof.**

**Acceptance**

1. The shot harness writes a group-header list with a name and an `svg` flag per header, beside
   the unchanged `cards` list.
2. T-21: keep the masked hint assertion (`:1602-1604`). Replace `:1605-1607` with
   `connection-drawer-subtitle` (`DRAWER:85`) having the text "Key saved on this machine", and
   `connection-credential-storage` **not** containing "on this machine".
3. The lane runs `eslint` and `tsc --noEmit` only. **It never runs an e2e target.** The harness
   assertions are verified by the `visual-review` phase or by CI.

### B4 — card state additions (CS-3)

| Field | Value |
| --- | --- |
| Wave | 2 |
| Unit | CS-3 (`implementation-plan.md:570-601`), with `STATE:324` folded in |
| Effort | `max` |
| Depends on | **B1** (CS-2 pair helpers), **B2** (LABELS terms) |
| Blocks | B5, B6, B7 |

**Write set**

- `PROV/provider-connection-card.state.ts`
- `PROV/provider-connection-card.state.spec.ts`

**Read set** (plan): `:570-601` (CS-3), `:272-287` (AD-05), `:288-330` (AD-06), `:331-386` (AD-07
mark resolution and initials), `:387-409` (AD-08 exact equality), `:434-448` (AD-10), `:89-145`
(§2.1 verified contracts).
**Do not read**: the CS-7 contracts and the A1 migration table. **B4 does not change the
`credential` type.** That is B7's work, and mixing them breaks the stage T staging.

**Why the dependency.** CS-3 case 2 asserts equality with `LABELS:74,93` and
`authModalityLabel('cli')`, so `STATE:324` is folded into this batch and this batch starts after
B2 (`implementation-plan.md:1497-1500`).

**Acceptance**

1. The state exposes what a sub-card needs (AD-05) and the sign-in method as its own element on a
   paired Subscription sub-card (AD-06, R-14 AC6).
2. Mark resolution follows AD-07: brand art where it exists, initials otherwise, with no new
   `PROVIDER_BRAND_SLUGS` row.
3. Single-card provenance drops the modality fallback **only on exact equality** (AD-08).
4. `STATE:324` produces "CLI sign-in". `credential` is still `string`.

### B5 — card, then page (CS-4 → CS-5)

| Field | Value |
| --- | --- |
| Wave | 3, parallel with B6 |
| Units | CS-4 (`implementation-plan.md:602-698`), then CS-5 (`:699-780`) |
| Effort | `max` |
| Depends on | **B4**, and **B1** for CS-5 |
| Blocks | B7, B8, B10 |

**Write set** (in this order, CS-4 complete and checked before CS-5 starts)

1. `PROV/provider-connection-card.component.ts` + `.spec.ts`
2. `PROV/providers-settings.component.ts` + `.spec.ts`
3. `libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.spec.ts` — **check first,
   edit only if it asserts the flat card structure** (T-23, §5.5)

**Read set** (plan): `:241-271` (AD-04, one card binding block through `NgTemplateOutlet`),
`:272-287` (AD-05), `:288-330` (AD-06), `:473-485` (AD-13), `:602-780` (CS-4, CS-5), `:807-819`
(mark wiring summary), `:1281-1296` (§5.1 data flow), `:1327-1353` (§5.5 the onboarding "ready"
step), `:1367-1423` (§6).
**Do not read**: the A1 migration table. **This batch asserts no final C1 or C3 string.** The
assertions that need "Needs key" and "Add key" belong to B8, not here
(`implementation-plan.md:1501`).

**Acceptance**

1. One card binding block, rendered through `NgTemplateOutlet` (AD-04); the card takes one input
   that switches it to sub-card form (AD-05).
2. The page renders **5 top-level items** for the fixture: 3 group cards plus `copilot-cli` and
   `kimi-cli` (`baseline-evidence.md:47-50`). F-01 keeps the full two-groups-plus-single order.
3. A paired sub-card title sheds the vendor word ("API", "Subscription"); the header carries it.
4. The status spine, sign-in gating, drawer opening and keyboard focus order all still work
   (§6.3, §6.4).
5. The onboarding "ready" step still mounts; its spec is edited only if it asserted the flat
   structure.
6. **Five observed red assertions, with their exact values, measured after wave 2.** None is in the
   plan's 27-site table, because none is a `credential` type site. All five are string
   expectations against copy that B2 and B4 already changed on purpose. B5 owns the first four;
   `PAGE.spec:593` is B10's.

   | Site | Expects today | Must become | Cause |
   | --- | --- | --- | --- |
   | `CARD.spec:247-249` | `'CLI subscription'` | `'CLI sign-in'` | P8, through `STATE:324` folded into CS-3 |
   | `PAGE.spec:651` | `'ChatGPT sign-in · plan'` | `'ChatGPT sign-in'` | row A4, `LABELS:93` |
   | `PAGE.spec:2172-2174` | contains `'CLI sign-in · Antigravity CLI'` | contains `'CLI sign-in'` | row A4, `LABELS:74` |
   | `PAGE.spec:2150` | `['antigravity-cli', 'gemini-api', 'first']` | `['gemini-api', 'antigravity-cli', 'first']` | AD-03, the inner sort removed in B1 |
   | `PAGE.spec:593` (**B10, not B5**) | `'•••• 8f21 (stored on this machine)'` | `'•••• 8f21'` | A1 row, the repeated place removed at `OVERVIEW:211` |

7. **`PAGE.spec:2150` and the plan's 27-site table.** The case
   "the active card leads its pair to the top" asserts
   `['antigravity-cli', 'gemini-api', 'first']`. B1 removed the inner sort from
   `orderConnectionsByPair` per AD-03, so the intra-group order is now fixed API-then-Subscription
   and the case receives `['gemini-api', 'antigravity-cli', 'first']`. Migrate the expectation in
   place and rename the case to say that the **group** leads, not the card. This is a real failure
   observed in the wave-1 inner loop, not a type-migration site, which is why the A1 table misses
   it.

### B6 — drawer header mark (CS-6)

| Field | Value |
| --- | --- |
| Wave | 3, parallel with B5 |
| Unit | CS-6 (`implementation-plan.md:781-806`) |
| Effort | `max` |
| Depends on | **B4** |
| Blocks | B10 |

**Write set**

- `PROV/connection-detail-drawer.component.ts`
- `PROV/connection-detail-drawer.component.spec.ts`

**Read set** (plan): `:331-386` (AD-07), `:410-433` (AD-09), `:434-448` (AD-10), `:781-819`
(CS-6 and the mark wiring summary).
**Do not read**: contracts A to D and the A1 migration table. **B6 changes no credential text.**
Contracts C1, C2, C4 and B2 step 3 belong to B10.

**Acceptance**

1. The drawer header renders the brand mark, with the initials fallback on the drawer as well as
   the card (AD-07, AD-09).
2. Drawers keep the **full** standalone names, "Claude (subscription)" and "Claude (API)", from
   `CONNECTION_DISPLAY_NAMES` (AD-10).
3. This batch is file-disjoint from B5. It must not touch the card, page or state files.

### B7 — stage T opener: the `NativeCredential` type (CS-7b-STATE)

| Field | Value |
| --- | --- |
| Wave | 4 |
| Unit | CS-7b-STATE (`implementation-plan.md:1190-1194`) |
| Effort | `max` |
| Depends on | **B4**, and **B5 + B6 have finished their checks** |
| Blocks | B8, B9, the stage T gate, B10 |

**Write set**

- `PROV/provider-connection-card.state.ts`
- `PROV/provider-connection-card.state.spec.ts`

**Read set** (plan): `:839-862` (Rule O), `:863-976` (contract A, with A1 at `:865-962`),
`:920-940` (the absence flag), `:1136-1172` (table CS-7-T, including the N-1 mapping),
`:1190-1194` (the sub-step), `:1594-1626` (the A1 test migration contract and the T-02 header),
`:1627-1659` (the per-line T-02 table).

**Contract A1 keys on the producing branch, never on the literal.** At
`provider-connection-card.state.ts:805` the `host-unsupported` branch passes `'—'` as the
**credential**. At the `home-missing` branch the credential is `stored` and the `'—'` is the
**time** argument. `'—'` is also a last-check value at `:815`, `:829`, `:860` and `:946`. Mapping
`{ key: 'hidden' }` on the literal is wrong.

**Checks for this lane only** (the red window): `--runTestsByPath` STATE.spec, and `npx eslint` on
its two files. **It does not run the chat `tsc` projects**, because `CARD:648` and `OVERVIEW:199`
do not match the new type until B8 and B9 finish.

**Acceptance**

1. `NativeCardState.credential` becomes the structured `NativeCredential` (contract A1), and the
   lane adds `statesKeyAbsence`, `statusStatesKeyAbsence`, `nativeCardProvenance`,
   `nativeOverviewCredential` and `nativeDrawerSubtitle`.
2. **T-02, all 27 sites accounted for.** The 20 literal STATE.spec lines (`:340`, `:365`, `:434`,
   `:502`, `:515`, `:528`, `:703`, `:719`, `:730`, `:762`, `:778`, `:802`, `:816`, `:832`, `:847`,
   `:862`, `:941`, `:970`, `:982`, `:995`) are migrated **in place**, plus the two inherited
   `home-missing` fixtures at `:899` and `:912`. **No fixture and no assertion is deleted.**
3. `statusStatesKeyAbsence` is added to the `row()` default (`:333-349`, `false`) and to the
   `ready` fixture (`:696-711`, `false`).
4. The three `home-missing` fixtures that PR #1798 added (`STATE.spec:899`, `:912`, `:927`) are
   covered. `home-missing` is deliberately neutral, not an error.
5. **Carry item, Gate 2 Minor 2 — pin the busy-plus-unreadable invariant.** `:890-900`, `:991` and
   `:1056` assume a visible native line always names an unreadable key, but `STATE:806-823` checks
   `busy` first. If a busy home and an unreadable slot coexist, the line reads "Switching home…"
   while `stored` carries the unreadable fact (`:751-759`). **Either pin that invariant with a
   test in STATE.spec, or show the cause in D2 for that combination.** State which one you chose
   and why in the report.

### B8 — card reader migration (CS-7b-CARD)

| Field | Value |
| --- | --- |
| Wave | 5, parallel with B9 |
| Unit | CS-7b-CARD (`implementation-plan.md:1195-1198`) |
| Effort | `max` |
| Depends on | **B5** (CS-4), **B7** |
| Blocks | the stage T gate, B10 |

**Write set**

- `PROV/provider-connection-card.component.ts`
- `PROV/provider-connection-card.component.spec.ts`

**Read set** (plan): `:839-862` (Rule O), `:863-976` (contract A, C2 provenance), `:1136-1172`
(table CS-7-T), `:1195-1198` (the sub-step), `:1668-1673` (the other rendered assertions).

**Acceptance**

1. Rule O applies at `CARD:648`; "Used by {n}: {names}" at `:250-259` and `:663-665`; "Add key" at
   `:706-708`; the retry name at `:308`; `cardAriaLabel`.
2. `CARD.spec:1006` is migrated **in place** to `Key ···· 8f21 · pay-as-you-go`, with the same
   hint characters as today.
3. R-14 AC1 **and** AC2: the modality word is counted once on the counted text (CS-4 case 3).
4. **"Add key" is the card stop only.** The drawer shows no "Add key" (E-49).
5. Checks: CARD.spec and `eslint` on the two files. **No chat `tsc` project run** until the gate.

### B9 — Overview credential consumer (CS-7a-2)

| Field | Value |
| --- | --- |
| Wave | 5, parallel with B8 |
| Unit | CS-7a-2 (`implementation-plan.md:1185-1189`) |
| Effort | `max` |
| Depends on | **B7**, and **B2** for the nullable `credentialLabel` |
| Blocks | the stage T gate, B10 |

**Write set**

- `PROV/connection-drawer/overview-tab.component.ts`
- `PROV/connection-drawer/overview-tab.component.spec.ts`

**Read set** (plan): `:977-1043` (contract B, with B1 at `:979-1006` and B2 at `:1007-1043`),
`:1136-1172` (table CS-7-T), `:1185-1189` (the sub-step), `:1668-1670` (the `OVERVIEW.spec:735`
migration).

**Acceptance**

1. The native credential row consumer at `OVERVIEW:196-200` follows contract B1 and passes
   `nativeLineShown = this.nativeLine() !== null` (`OVERVIEW:322`).
2. The generic absence decision follows contract B2 steps 2 and 3: `keyAbsent = input(false)` and
   `overviewStatusStatesKeyAbsence`. "No key saved" appears **only when the effective status does
   not already state the absent key**, and is omitted when the effective status is "Needs key".
3. Both "effective status" outcomes are tested: `status: 'needs-key'` with no key, and the other
   branch.
4. `OVERVIEW.spec:735` is migrated **in place** to the literal `•••• 8f21`.
5. **Carry item, AS-8 — this batch is the checking owner.** Before editing, inspect the **whole**
   Overview template and the drawer slot for **any other element that states an absent key**. AS-8
   is a residual assumption, not a verified fact. Report what you found, even if the answer is
   "no other element states it".
6. Checks: OVERVIEW.spec and `eslint` on the two files. **No chat `tsc` project run** until the
   gate.

### Stage T gate — orchestrator, not a lane

Runs after B7, B8 and B9 report. All of the following must pass before B10 starts:

1. STATE.spec, CARD.spec and OVERVIEW.spec together, by path.
2. `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`
3. `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json`

DRAWER.spec and PAGE.spec are still expected to fail at this point. That is the documented red
window (`implementation-plan.md:1484-1487`); it closes with B10.

### B10 — drawer, then page (CS-7b-DRAWER → CS-7b-PAGE)

| Field | Value |
| --- | --- |
| Wave | 6, runs last |
| Units | CS-7b-DRAWER (`implementation-plan.md:1199-1202`), then CS-7b-PAGE (`:1203-1205`) |
| Effort | `max` |
| Depends on | **the stage T gate**, **B6**, **B9**, **B5**, **B8** |
| Blocks | the `tests` phase |

**Write set** (in this order, the drawer complete and checked before the page starts)

1. `PROV/connection-detail-drawer.component.ts` + `.spec.ts`
2. `PROV/providers-settings.component.ts` + `.spec.ts`

**Read set** (plan): `:839-862` (Rule O), `:1007-1043` (contract B2 step 3), `:1044-1078`
(contract C, C1, C2 and C4), `:963-976` (contract A3), `:1136-1172` (table CS-7-T), `:1199-1205`
(both sub-steps), `:1660-1673` (the T-04 table and the other rendered assertions).

**Acceptance — drawer**

1. Rule O in `subtitle()`; contracts C1, C2, C4 and B2 step 3 (`[keyAbsent]`, nullable
   `credentialLabel()`).
2. **T-04 migration, owned here.** `DRAWER.spec:148` → the `connection-credential` text is
   `sentinel-hint`, plus a new assertion that `connection-drawer-subtitle` is "Key saved on this
   machine". `DRAWER.spec:102` → `SENTINEL` fails the Codex hint check (`STATE:751`), so B1 gives
   `null`: assert `connection-credential` is **absent**. `DRAWER.spec:298` → subtitle "Saved key
   unreadable". `DRAWER.spec:299` → the row is **absent**; keep the case's never-list at `:303`
   unchanged, and assert the unreadable text once on Overview.
3. The subtitle is empty for the three `INACTIVE_KEY` variants.
4. **Two duplicate absence statements that B9's AS-8 check found, both owned here.** Contract C2
   already covers them, so this is an explicit reminder, not new scope:
   `connection-detail-drawer.component.ts:317-318` renders the api-key subtitle fallback
   "API key · No key saved" in the header directly above the Overview tab, which states the
   absence a second time. C2 maps "api-key, no key" to `null` for M-03, so applying C2 removes it.
   The generic `credentialLabel` fallback at `:336` feeds the designated storage row and is
   governed by contract B2 step 3, through the `[keyAbsent]` binding this batch adds.
   **Do not touch the sibling-key alert at `:107-109`**: it states a key saved on **another**
   connection, which is a different fact, and Q-08 keeps it unchanged.

**Acceptance — page**

4. Contract A3 at `PAGE:543`; `PAGE:1556` "CLI subscription" → "CLI sign-in".
5. `PAGE.spec:593` matches the T-21 change (B3): `•••• 8f21`. `PAGE.spec:640` → the codex-api row
   has **no** `card-subtitle` (C2 `none`), and the other two rows follow LABELS row A4 and AD-06.
   `PAGE.spec:2008` → contains "Pay-as-you-go" and **not** "API key ·".
6. After the page is done, DRAWER.spec and PAGE.spec both pass. The red window is closed.

## 4. Checks per project (`implementation-plan.md:1697-1715`)

| Project | Lane check |
| --- | --- |
| `@ptah-extension/chat` | `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath <changed specs>`; `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`; `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json`; `npx eslint <changed files>` |
| `@ptah-extension/core` | `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/connection-credential-labels.spec.ts`; `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json`; `npx eslint <changed files>` |
| `@ptah-extension/webview-e2e-harness` | `npx eslint <changed files>`; `npx tsc --noEmit --project <harness tsconfig>`. **No e2e run** |
| `ptah-electron-e2e` | `npx eslint apps/ptah-electron-e2e/src/design-preview/settings-providers-cards.shot.ts` |
| `@ptah-extension/ui` | No change, no check |
| onboarding | Only if `ready-settings-step.page.spec.ts` changes: `npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/ready/ready-settings-step.page.spec.ts` |

**Exception during stage T**: B7, B8 and B9 run **no** chat `tsc` project. The orchestrator runs
it at the stage T gate.

### Correction after wave 1: drop `tsconfig.spec.json` from every lane brief

All three wave-1 lanes independently reported a failing
`npx tsc --noEmit --project <project>/tsconfig.spec.json`, with 396 diagnostics for the chat
project and 6 for the harness. **None of them came from a lane's own edits.** The tail is TS2737,
"BigInt literals are not available when targeting lower than ES2020", in
`libs/shared/capability-id-codec`, `libs/shared/messages/attention-identity` and
`libs/worker-protocol/pairing-code.ts`, which no lane touched. The raw `tsconfig.spec.json` pulls
in transitive sources compiled under a different `target`, so it fails on a clean tree as well.
The projects' own Nx `typecheck` targets pass: the harness target returned exit 0 in 2.2 s.

**Consequence.** `tsconfig.spec.json` is removed from the lane check list in §4 and from every
remaining brief. A lane runs `tsconfig.lib.json`, its focused Jest run and `eslint`. The
orchestrator covers spec typing with `npm run verify -- -t typecheck -p <project>` and, for
templates, `npm run verify -- -t typecheck-templates -p ptah-extension-webview`. The **stage T
gate** uses the Nx `typecheck` target instead of the two raw `tsc` invocations that
`implementation-plan.md:1481-1483` names, for the same reason.

Three lanes each spent tool calls diagnosing the same pre-existing condition. Keeping the command
in later briefs would repeat that cost seven more times and would train the lanes to treat a red
type-check as normal.

**Coordinator only, after all lanes finish:**

1. `npm run verify -- --related -p @ptah-extension/chat,@ptah-extension/core`
2. `npm run verify -- -t lint,typecheck -p @ptah-extension/chat,@ptah-extension/core,@ptah-extension/webview-e2e-harness`
3. `npm run verify -- -t typecheck-templates -p ptah-extension-webview` (templates changed)
4. `node scripts/check-home-paths.mjs` on the committed text (R-26 AC1)

Pull-request CI is the full gate.

## 5. What the batches deliberately do not own

| Item | Owner |
| --- | --- |
| New test cases in the shared specs (the §7.5 "Test ownership" table at `implementation-plan.md:1675-1695`) | the `tests` phase, after the last writer of each spec |
| T-23: all callers listed at `parity-inventory.md:386` | the `tests` phase. B5 checks only the onboarding spec |
| T-13 and T-15 full-name regression runs; keep T-12, T-17, T-18 | the `tests` phase |
| AS-2 narrow layout inside a group at the minimum track; R-23 AC3 onboarding "ready" at about 400 px | the `visual-review` phase |
| Visual baselines (T-20) and the harness assertions of B3 | the `visual-review` phase or CI |
| R-24 AC3 bundle size record, from CI logs | the `completion` phase |
| Missing-logo report: Sakana, Requesty, Gemini and Kimi product marks (R-10 AC3) | the `completion` phase |
| Gate 2 Minor 1: the enabled "Save key" stop missing from the DOM-order note at `implementation-plan.md:1107-1110` | the `tests` phase. **No requested fixture starts in that state, so no planned test is wrong**; the note is incomplete, not wrong. The `tests` phase adds the stop to the CKEY.spec DOM-order case |

## 6. Evidence this decomposition relies on, which no batch re-derives

From `baseline-evidence.md`, captured at `45c09c4a64` **before any code of this task landed**:

- `hasSvg` is **false on every one of the eight cards** today, including the three ids that have
  `PROVIDER_BRAND_SLUGS` rows. No provider card renders a brand mark.
- `anthropic` and `codex-api` both show the initials `CA`; `claude-cli` and `openai-codex` both
  show `CS`. Grouping removes the collision, because AD-09 marks the header only.
- The grouped surface must render **5 top-level items**.
- **`status` is non-deterministic** and must be excluded from any before-and-after diff.
- The comparison baseline is the **`*-base.*`** set, never `*-before.*`.
- The JSON inventory proves **icons and grouping**. **Wording needs its own evidence**: the
  `tests` phase assertions plus the drawer screenshots.
