# Implementation plan — Gate 2 revision round 1 · TASK_2026_2464_8bf0

Date: 2026-12-13. Author: architecture revision lane (not the round-0 author).
Input review: `implementation-plan-review.md` (REVISE: 0 blocking, 6 serious, 4 moderate, 1 minor).
Revised file: `implementation-plan.md`, edited in place, now 1426 lines. AD-01 to AD-13 and
CS-1 to CS-8 keep their numbers. All line ranges below are in the **revised** file.

Result: **11 of 11 findings fixed. No finding rejected.** The settled items stay settled: the
group structure, the fixed order, the shared embed, local mark routing, AD-09 (no new slug row,
no exact-table spec change, no Command Center review), DC-1, DC-2 and DC-3.

Precedence used in this round: `task-description.md` wins over the plan, and the plan wins over
`design-spec.md` (`implementation-plan.md:9-10`). No design section was read except the line
numbers that a finding cites.

The header note that points to this record is at `implementation-plan.md:12-14`.

---

## 1. Serious — A single credential cannot implement C2 and D2

**What changed.** CS-7 is no longer a "wording sweep". It is now a specified contract.

- **Rule O** separates intentional omission from "try the next source". The source that owns a
  slot gives a final answer (a string, or `null` for omission). A deleted native string can no
  longer fall through to `LABELS:83,103` or the modality. The table names the owner of each slot
  (native C2, generic C2, native D1, LABELS-owned D1, generic D1, D2).
- **Contract A1** replaces `NativeCardState.credential: string` (`STATE:422`) with structured
  facts `NativeCredential { key, hint, payer }`. A mapping table gives each of today's producer
  strings and lines (`STATE:659-664`, `:743-751`, `:813`, `:820`, `:843-844`, `:857`, `:872`).
  The facts come from inputs that the resolvers already read. There is no state-service change.
  A grep shows `CARD:648` and `OVERVIEW:199` are the only two readers.
- **Contract A2** is the card presenter `nativeCardProvenance`, one row per key fact, mapped to
  M-01, M-03 to M-11. No value contains "saved".
- **Contract A3** specifies the suppression of the generic "saved" sentence. `PAGE:543` passes no
  key-place text, because M-01 C2 forbids "saved" (`task-description.md:506`) and the matrix wins
  over row A1 (`:158`, `:170`). The existing precedence (time, then modality, with AD-08) stays.
  The place stays in D1 (contract C2).
- **Contract B1** is the Overview presenter `nativeOverviewCredential` (masked hint only for
  M-01, M-06 and M-09; omission where the status or D1 states the fact). **Contract B2** covers
  generic Overview rows.
- **Table CS-7-T** gives, for each of M-01 to M-13, the fact in C2, D1, D2 and D3, and marks
  every intentional omission "O".
- Ownership: CS-7b-STATE owns the presenters. CS-7a-2 owns the Overview consumer. CS-7b-CARD
  owns the card consumer.
- Tests: the counted-text helper is defined, with the modality count (R-14 AC2) and the
  blocked-main owner (R-14 AC7). The STATE.spec, CARD.spec and DRAWER.spec contract cases are
  listed, and the M-01 to M-13 case table is in the test ownership section.

**New ranges.**
- CS-7 responsibility: `implementation-plan.md:803-821`
- Rule O: `implementation-plan.md:822-845`
- Contract A (A1 facts, A2 card presenter, A3 suppression, A4 subscription): `implementation-plan.md:846-913`
- Contract B (Overview D2): `implementation-plan.md:914-948`
- Table CS-7-T: `implementation-plan.md:1011-1030`
- Sub-step ownership (CS-7b-STATE, CS-7a-2, CS-7b-CARD, CS-7b-PAGE): `implementation-plan.md:1031-1046`
- CS-7 contract test cases: `implementation-plan.md:1065-1074`
- Counted text, modality count, blocked-main owner (CS-4 case 3): `implementation-plan.md:659-664`
- CS-5 kept-contract exception for `PAGE:543`: `implementation-plan.md:695-697`
- Assumptions AS-7, AS-8: `implementation-plan.md:143-144`
- Trust boundary note for `NativeCredential`: `implementation-plan.md:1126-1129`

## 2. Serious — The drawer requires tab and consent logic

**What changed.**
- **Contract C1** defines a native D1 decision `nativeDrawerSubtitle(native, tab)` that uses
  `activeTabId()` (`DRAWER:242-243`). It replaces the stored/unreadable/none reduction at
  `DRAWER:253-255`. M-04 native shows "Saved key unreadable" only on tabs without a body
  statement (Models & Tiers), and nothing on Overview and Credentials. M-05 shows "Key status
  unavailable" on every tab, with no D2 repeat. M-03, M-07, M-09, M-10 and M-11 are omissions.
- **Contract C2** covers generic D1: M-02 in its three forms, M-04 generic on every tab, M-03 as
  an omission, and claude-cli as "{CLI}". **Contract C3** handles the LABELS-owned D1:
  `openai-codex` without an account renders nothing and never falls back to "OAuth"
  (`DRAWER:314`), by Rule O. **Contract C4** puts the method once in the Authentication mode row.
- **Contract D1** gives the Codex block an explicit branch order. Read-error precedence is kept,
  and a **new M-10 pre-consent branch** comes before the absent-key sentence. M-11 alone keeps
  the active-account and billing claims. The control branches (`CKEY:55-112`) do not change.
  D2 covers the one-sentence Gemini billing message. D3 covers the local view.
- The independence of status and repair routing is now tested as three separate cases:
  unauthenticated provider session ("Sign-in required" with "Check again"), unauthenticated
  non-provider CLI ("Sign-in required" with "Sign in"), and deferred ("Sign-in checked on open").
  The status table wins over the design examples.
- Ownership: CS-7a-1 owns the block, the Overview wording and LABELS. CS-7b-DRAWER owns the
  drawer decisions.
- Tests: R-15 AC4 (three views of `gemini-api` and `codex-api`; M-05; M-02). R-15 AC5 (before
  and after consent, no false absence, read-error precedence, every visible D1 + D3 combination).
  R-15 AC1 (one Gemini billing sentence).

**New ranges.**
- Rule O drawer rows: `implementation-plan.md:831-845`
- Contract C (C1 to C4): `implementation-plan.md:949-983`
- Contract D (Codex consent branches, Gemini billing, local view, sign-in blocks): `implementation-plan.md:984-1010`
- Table CS-7-T (D1, D2, D3 columns): `implementation-plan.md:1011-1030`
- Status and repair routing cases (CS-4 case 2 a-c): `implementation-plan.md:651-658`
- CS-6 hand-off to contracts B and C: `implementation-plan.md:769-775`
- Drawer and block test rows (R-15 AC1, AC4, AC5): `implementation-plan.md:1374-1390`

## 3. Serious — Required copy changes are missing or conditional on an unrelated decision

**What changed.** The three conditional files are now mandatory, and ADVH is added. A required
copy-change table assigns each change to CS-7a-1:
- ADVH :61-62, :203, :234-235 and ADV :60, :62 change to the "saved" term. "Delete" stays where
  the object is the connection.
- CONFIRM :168, :187, :280 change "delete" to "remove" for a key. The home effects and the RPC
  identifiers stay.
- HINT :30 changes to "OpenAI API key" (P10). The design example "A Codex (API) key" is not
  followed. The article problem ("A OpenAI") is fixed by an article inside the copy record.
  HINT :106-110 keeps the full names (Q-08). The K-31 method and the independent C2 method both
  stay.
- T-09 and T-10 are mandatory impact checks, with assertions updated in place. Q-03 still
  limits the wizard.

**New ranges.**
- Required copy-change table and T-09/T-10 rule: `implementation-plan.md:1047-1060`
- CS-7a-1 file list including ADVH: `implementation-plan.md:1033-1037`
- File ownership (ADVH row): `implementation-plan.md:1295-1309`
- Source list, mandatory files including ADVH: `implementation-plan.md:1332-1335`
- Test list, mandatory T-09/T-10: `implementation-plan.md:1352-1354`

## 4. Serious — The method survives on the face but disappears from the tooltip

**What changed.**
- **AD-06 step 6** adds `provenanceTitle = [signInMethod(), subtitle()]` joined once. It replaces
  `subtitle()` in `triggerTitle` (`CARD:659-669`). The method shows once on hover. The "Used for"
  line stays overflow-only. A single card's title does not change.
- **AD-06 steps 3-4** move the method into the box that holds the provenance in each branch of
  the exhaustive `@if/@else` (`CARD:240-264`), with the separator inside the same box. So
  wrapping or an absent subtitle cannot strand a separator outside the clamped
  `used-by-segment`. R-14 AC6 still holds by construction.
- **CS-4 case 7** tests the title with and without a time, with a count, and with overflow.
  **CS-4 case 8** adds the synthetic M-07 presentation fixture: method once, no key state, no
  usage, also with timestamps. It adds no RPC and no production host state.
- CS-4 case 2 asserts that the method span is inside `used-by-segment`, and that no separator
  renders when nothing follows.

**New ranges.**
- AD-06 steps 3 to 6: `implementation-plan.md:284-312`
- CS-4 new computed `provenanceTitle`: `implementation-plan.md:603-605`
- CS-4 logic changes (`triggerTitle`): `implementation-plan.md:620-622`
- CS-4 case 2 placement and separator: `implementation-plan.md:646-650`
- CS-4 case 7 (hover) and case 8 (synthetic M-07): `implementation-plan.md:676-686`

## 5. Serious — A test would be removed and the reachability assertion would target the wrong slot

**What changed.**
- CS-6 now **keeps the pure initials table at `DRAWER.spec:322-331` unchanged**, including the
  "CS" row. It migrates the rendered `Z_AI` avatar assertions at `DRAWER.spec:225-226` to the
  Z.AI mark. It adds an equivalent initials text and `text-base-content` check on the
  `SOVEREIGNEG` no-art fixture. The paired drawer cases are added as new cases.
- CS-4 case 4 does the same for `CARD.spec:216-219`: the mark for `Z_AI`, plus initials and
  styling on a no-art fixture.
- T-21 is rewritten as a slot move, not a wording edit. The masked hint assertion stays
  (`settings-reachability.table.ts:1602-1604`). `connection-drawer-subtitle` (`DRAWER:85`) gets
  "Key saved on this machine". `connection-credential-storage` must not repeat the place.
  `PAGE.spec:593` and `OVERVIEW.spec:523` change the same way to `•••• 8f21`, with named owners.

**New ranges.**
- CS-6 test migration: `implementation-plan.md:777-789`
- CS-4 case 4 (`CARD.spec:216` migration): `implementation-plan.md:665-670`
- CS-8 T-21 row: `implementation-plan.md:1083`

## 6. Serious — The tests handoff covers only part of the required inventory

**What changed.** The short "new tests" paragraph is replaced by a test ownership table. The
`tests` phase owns it and starts on each spec only after the last writer of that spec. It has
concrete cases for:
- S-35, S-46-49 and F-15
- G-08 and G-18-20, including the absent home and the system-only consumer
- D-08, D-17, D-30, D-33 and D-35-37, including the R-19 AC5 focus assertion
- K-07, K-11 and K-35-37
- F-01, T-25 and R-25 AC3 as one case table: eligible single ids, both drawers of every pair,
  the fallback on both surfaces, and M-01 to M-13 by card, tab and consent state, with R-14 AC1
  and AC2
- R-15 AC1, AC4 and AC5

It also lists the T-13 and T-15 regression runs, T-12, the T-17 and T-18 invariants, and an
owner for all T-23 callers.

**New ranges.**
- Test ownership table and regression list: `implementation-plan.md:1374-1395`
- File ownership row for new test cases: `implementation-plan.md:1309`
- CS-7 contract cases: `implementation-plan.md:1065-1074`

## 7. Moderate — Correct the graph rationale, ownership and readiness conditions

**What changed.**
- **DC-4 is withdrawn.** The design claim compares step 1 with step 5 only, and it is true
  (`design-spec.md:829,834,836`). C-5 is restated as a scheduling fact, not a design conflict.
  The CS-7a/CS-7b split stays, for the real conflicts in steps 2-4. The new reason is written in
  §7.3.
- **The parallel-dispatch blocker is removed.** T-21 and every harness file belong to **CS-8
  only**. The CS-7 verification seam no longer lists T-21. ADVH is assigned to CS-7a-1, and the
  onboarding spec to CS-5.
- §7.3 is a new graph. Wave 1 is CS-1, CS-2, CS-7a-1 and CS-8. Then CS-3, then CS-4 in parallel
  with CS-6, then CS-5 in parallel with CS-6. The CS-7b sub-steps are bound to file pairs:
  CS-7b-CARD runs in parallel with CS-7b-DRAWER, and CS-7b-PAGE runs last.
- **Verification staging:** the plan records that file independence does not mean that checks
  pass independently. `STATE:324` is folded into CS-3. CS-3 starts after CS-7a-1. The final
  C1/C3 string assertions move to CS-7b-CARD. The Overview native row waits for CS-7b-STATE. The
  page integration cases run after CS-7b-DRAWER and CS-7a-2. T-21 is checked only after all of
  its producers.
- **IP-1:** there is one coordinator merge for #1798 before the first lane that edits a card,
  key-block or copy file, including CS-7a-1. A second merge, if one is needed, runs only between
  waves.

**New ranges.**
- C-5 row: `implementation-plan.md:158`
- DC-4 row (withdrawn): `implementation-plan.md:172`
- §7.3 graph, file safety, split reason, staging table, IP-1: `implementation-plan.md:1251-1294`
- §7.4 file ownership: `implementation-plan.md:1295-1309`
- CS-3 folded `STATE:324` edit and staged case 2: `implementation-plan.md:569-572`, `:581-584`
- CS-7 seam "T-21 belongs to CS-8 only": `implementation-plan.md:1065-1067`
- Onboarding spec owner: `implementation-plan.md:1164-1166`

## 8. Moderate — The outlet typing guarantee is false and mark inputs need a narrowed value

**What changed.**
- AD-04 removes the false guarantee. Inline context literals are replaced by the typed producer
  `cardSlotContext(connection, subCardLabel): { $implicit: CardSlot }`. It is called inside the
  `connectionGridItems` computed, so the context identity is stable. AD-04 states that the
  link between the producer and the body is not statically checked, because there is no
  `ngTemplateContextGuard`. CS-5 cases 10 and 11 exercise both branches, the forwarding of all
  12 outputs, and focus. The coordinator's `typecheck-templates` run stays.
- Card and drawer marks use `@if (markId(); as id)` and bind `id`, which narrows `string | null`
  for `provider-mark.component.ts:103`.

**New ranges.**
- AD-04 producer typing, static scope, failure behavior: `implementation-plan.md:229-259`
- AD-07 steps 6-7 (`as id` narrowing): `implementation-plan.md:346-356`
- CS-4 template change 4: `implementation-plan.md:612-615`
- CS-5 new members and template contract: `implementation-plan.md:699-725`
- CS-5 cases 10-11: `implementation-plan.md:757-760`
- CS-6 change: `implementation-plan.md:769-775`

## 9. Moderate — The literal equality and fallback contracts need tightening

**What changed.**
- AD-08 now uses literal `===` equality with the final displayed badge, for the final fallback
  only. Trimming and case folding are withdrawn. The plan shows that unequal case can reach the
  comparison (custom modality `'custom'` against the badge `'Custom'`). CS-4 case 5 tests the
  case and whitespace variants.
- **Custom namespace:** custom ids only have to match `/^[a-z0-9][a-z0-9-]*$/`
  (`provider-registry.ts:334`) and avoid built-in ids (`:344-348`;
  `custom-provider-store.ts:265`). The slug aliases `claude`, `codex` and `openai`
  (`brand-slugs.ts:78,81,101`) are not built-in entry ids, so a collision can occur. The custom
  classification is now carried into the decision: `connectionMarkProviderId(id, isCustom)`,
  a card input `isCustom`, and the drawer reads `connection()?.custom`. A collision test uses a
  custom `openai` entry. The mark component stays free of provider exceptions.
- Every new record lookup uses `Object.hasOwn`. Tests use `'constructor'`, `'toString'` and
  `'__proto__'`.
- Table completeness is a tested invariant (labels, mark and method). The AD-02/AD-10 fallback
  is described as a defect guard, not as a conforming paired card.

**New ranges.**
- AD-08 approach and values: `implementation-plan.md:375-397`
- AD-07 steps 1-4 (API-id lookup, custom flag, inherited-property guard): `implementation-plan.md:323-344`
- AD-02 failure behavior (non-conforming fallback): `implementation-plan.md:206-211`
- AD-10 failure behavior: `implementation-plan.md:432-435`
- CS-2 cases 3, 5, 6: `implementation-plan.md:543-557`
- CS-3 new signature and cases 1, 3: `implementation-plan.md:566`, `:579-589`
- CS-4 input `isCustom`, cases 4-5: `implementation-plan.md:603`, `:665-675`
- CS-5 case 12 (collision): `implementation-plan.md:761-762`

## 10. Minor — Correct references, fixture scope and rollback claims

**What changed.**
- The `decisions.md` snapshot is now 158 lines. The plan cites rows by ID plus the round-1 line.
  Q-01 to Q-05 are at :148-152, Q-07 at :154, and the design rows Q-06 and Q-08 at :130-131.
  Q-02 is marked as an **evidence decision**, including in DC-1. The Gate 1.7 precedent is at
  :91-94, G-19 at :101-104, and the focus assertion at :108-110. Note: the reviewer's offsets
  (:111-117, :54-73) came from a 121-line snapshot. The file has grown since, so this round
  cites the current lines.
- E-24 is limited to this caller. `CARD:736` can prefer `cliName()`. The page does not bind it,
  and CS-4 case 2 verifies R-16 AC2 on "Check again".
- AD-04 now says **12** outputs (`PAGE:554`, `:571-581`).
- E-37 separates imports (wizard :53, consumer :27) from uses (:347, :521, :223-229).
- E-39 records that the auth and local flags agree, and that `requiresProxy` differs.
- AD-03 uses `.flat()` with the group comparator kept. `PAIRS.spec:43,58` change and `:93`
  stays. `PAGE.spec:2136-2141` stays, `:2146-2150` changes to
  `['gemini-api', 'antigravity-cli', 'first']`, and `:2153` stays.
- §5.4 rollback now names the full impact of reversing AD-12 (helper, three inline sites, the
  visible-label contract) and L-1 (bindings, trigger radius, tests).

**New ranges.**
- §1.1 decisions row: `implementation-plan.md:25`
- §1.2 Q rows: `implementation-plan.md:42-49`
- E-24, E-37, E-39: `implementation-plan.md:110`, `:123`, `:125`
- DC-1 (Q-02 evidence decision): `implementation-plan.md:169`
- AD-03: `implementation-plan.md:213-228`
- AD-04, 12 outputs: `implementation-plan.md:253`
- AD-07 precedent `decisions.md:91-94`: `implementation-plan.md:357`
- CS-2 case 2: `implementation-plan.md:540-542`
- Test table citations `decisions.md:101-104`, `:108-110`: `implementation-plan.md:1383-1384`
- §5.4 rollback: `implementation-plan.md:1134-1144`

## 11. Moderate — The cited keyboard example cannot be one fixture

**What changed.** CS-5 case 8 now uses two runs. Run 1 is a readable-key `codex-api` with a
qualifying ChatGPT home and consumer, so the hint stop exists. In run 1, "Add key" comes from
`gemini-api` in M-03. Run 2 is `codex-api` with no key: it shows "Add key", and the test asserts
no hint element and no hint tab stop. Group headers stay inert. Scope-only variations stay at
card level, because the page does not bind scope. §6.4 now says the order is the order of
**eligible** stops and explains why one fixture cannot hold both Codex stops.

**New ranges.**
- CS-5 case 8: `implementation-plan.md:744-756`
- §6.4 keyboard contract: `implementation-plan.md:1218-1227`

---

## Settled items kept, with the one added condition

- **AD-09** stays as it is. The Gate 2 condition is written into AD-09 and AD-02: the group item
  and both drawers resolve through the original `CONNECTION_PAIRS` tuple with the **API id as the
  lookup key**, never through the first visible id. CS-2 case 5 tests a group filtered to its
  subscription member. Ranges: `implementation-plan.md:404-411` (AD-09 condition and scope),
  `:201-205` (AD-02 group mark lookup), `:323-326` (AD-07 step 1), `:546-550` (CS-2 case 5).
  There is no new `PROVIDER_BRAND_SLUGS` row, no `brand-slugs.spec.ts` change and no Command
  Center review.
- **DC-1, DC-2, DC-3** are unchanged. DC-2's AD-08 is narrowed to literal equality (finding 9).

## Open assumptions introduced in this round

- **AS-7** (`implementation-plan.md:143`): `host-unsupported` uses an existing credential
  constant, and Gemini's default credential branch runs only with a saved key. CS-7b-STATE
  checks this before it edits.
- **AS-8** (`implementation-plan.md:144`): the generic "status states the absent key" decision
  can read the status kind from the Overview status line. CS-7b-DRAWER or CS-7a-2 checks this.

Both are written as assumptions, not as verified contracts. Each has a named check and owner
(`implementation-plan.md:1423`).

## Process notes

- No source, spec or test file was edited. No `npm run verify`, `nx`, build, test or git command
  was run. Read-only `grep` and file reads only.
- `design-spec.md` and `parity-inventory.md` were not read. Where a finding cited their lines,
  the plan cites the reviewer's line numbers as given.
- No credential or token file was read.
