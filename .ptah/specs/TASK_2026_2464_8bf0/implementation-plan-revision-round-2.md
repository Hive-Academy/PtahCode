# Implementation plan — Gate 2 revision round 2 (restarted) · TASK_2026_2464_8bf0

Date: 2026-12-14. Author: architecture revision lane, round 2, restarted after PR #1798 merged.
This is the last round that the cap allows.
Input review: `implementation-plan-review-round-1.md` (REVISE: 7 closed, 4 partly open, 5 new
defects). Revised files: `implementation-plan.md` (edited in place, now 1,731 lines) and four rows
of `parity-inventory.md` (N-2 only). Base: `45c09c4a64` (the merge of PR #1798).

Status: COMPLETE. Every open item has a remedy and a plan line range. No item goes to the user.

## Source facts confirmed in this round (merged code at `45c09c4a64`)

The stopped lane's facts are kept here, with each line number corrected to the merged code.

**Line shift in `provider-connection-card.state.ts` (STATE)**, from
`git diff bd923c4171 45c09c4a64`: old lines 1-738 do not move; old 739-829 move by +8 (hunk
`@@ -736,6 +736,14 @@`); old 830 and later move by +33 (hunk `@@ -827,6 +835,31 @@`). The restart
brief said "+33 after 860". That is not correct: the 25 inserted lines are new 838-862, so an old
line from 830 to 860 also moves by +33 (for example old `:838` → `:871`).

- `STATE:805` (old `:797`): the branch `!input.hostSupported` (`host-unsupported`) passes the
  literal `'—'` as its credential. It is the only branch that passes `'—'` as a credential.
- `STATE:806-816` (old `:798-807`): `activating` passes `saved ? key : stored` at `:814`, so a saved
  key is the bare `API key {hint}` with no suffix.
- `STATE:940-947` (old `:907-914`): a missing key gives `home-signed-out` or `needs-key`, both with
  `looks['needs-key']` (status "Needs API key", `STATE:469-475`). The blocked-main prefix keeps the
  look text (`STATE:689-691`).
- `STATE:949-958` (old `:916-925`): `INACTIVE_KEY` with `${key} · not active` for saved
  `home-signed-out`, `home-other-account` and `key-inactive`.
- `STATE:898-907` (old `:865-874`): `activation-failed` uses the `check-failed` look, not
  `INACTIVE_KEY`.
- `STATE:926-937` (old `:893-904`): `api-active-unsaved` spreads `looks['needs-key']` (`:930`) and
  replaces `statusText`.
- `STATE:363-364`, `:584-588`, `:655-664` (did not move): Gemini has four key states. Each
  non-saved state and `!hostSupported` exits before the default credential branch.
- **New:** `STATE:743-745` `isCodexHomeMissing`; `STATE:852-862` the `home-missing` branch
  (see N-1). Its credential is `stored` (`:859`). Its `'—'` (`:860`) is the **last check**
  (`nativeCard` parameter `lastCheck`, `STATE:683`), not the credential.
- `OVERVIEW` did not change in the merge (not in `git diff --stat`). `OVERVIEW:322`: `nativeLine` is
  `null` when `status() === 'check-failed'`; the native row at `OVERVIEW:196-200` still reads
  `nativeState()`. `OVERVIEW:93-111`: a failed check record replaces "Needs API key" (`:49`) with
  "Check failed" or "Not verified". `OVERVIEW:300`: `credentialLabel = input.required<string>()`.
- `DRAWER` lines did not move (two in-place edits at `:312`, `:330`). `DRAWER:107-111`: the drawer
  passes the raw `status()` and `lastCheck()`.
- `CKEY` (key block): `:71-80` the save warning describes future billing; `:97-98` "Save key";
  `:162-163` (old `:160-161`) the key field opens by itself for a missing key; `:106-108` (old
  `:104-106`) "Use active account"; `:110-112` (old `:108-110`) the after-consent controls;
  `:103-105` Cancel now inside `@if (canCancel())`; `:166-167` `canCancel`; `:69` retry `[busy]`.
  `GKEY:81-82`, `:135` did not move.
- `CONFIRM` (`codex-connection-confirmation.ts`): three comment lines added at `:73-75`;
  `:76-77` sends `homeMissing` down the store-only path of `unknown`. The copy lines of the
  required copy table moved: old `:168`, `:187`, `:280` → `:171`, `:190`, `:283`.
- `PAGE`: `:541-544` did not move; old `:1552` "CLI subscription" → `:1556`.
- `button-host.ts:47-60`, `:66-74`: the `busy` input blocks clicks and sets `aria-disabled` and
  `aria-busy`. It does not set the native `disabled` attribute.
- `rpc-auth.types.ts:108`, `:117`: `homeAccount: 'homeMissing'` and `reason: 'home-missing'`
  exist in the shared type.
- **Readers of `NativeCardState.credential` (re-resolved):** production `CARD:648` and
  `OVERVIEW:199`. Tests: `STATE.spec` has **20** literal lines now (`:340`, `:365`, `:434`, `:502`,
  `:515`, `:528`, `:703`, `:719`, `:730`, `:762`, `:778`, `:802`, `:816`, `:832`, `:847`, `:862`,
  `:941`, `:970`, `:982`, `:995`); `DRAWER.spec:148`. Six more rendered-text assertions depend on
  today's string: `DRAWER.spec:102`, `:298-299`, `OVERVIEW.spec:735`, `CARD.spec:1006`,
  `PAGE.spec:640`, `:2008`. All six were read at `45c09c4a64` and did not move. Total: **27 test
  sites**, plus two `home-missing` fixtures (`STATE.spec:899`, `:912`) that inherit the string
  from `add` (`:719`).

Tool note: host permission requests for `ptah_inspect`, `ptah_grep`, `ptah_code_search_symbols` and
most `git` commands timed out in this round. This lane used the native Read tool, a read-only
shell `grep`, and one read-only `git diff` of the seven source files that succeeded.

## Finding 1 (Serious) — complete A1, and use the visible status for B1

- **Remedy.** Contract A1 maps every Codex producer form: the `!input.hostSupported` branch
  (`STATE:805`) → `{ key: 'hidden', hint: null, payer: false }`, **keyed on the producing branch,
  not on the literal `'—'`**; the bare saved key during `activating` (`STATE:806-816`) →
  `saved`, payer false; `… · not active` (`STATE:949-958`) → `saved`, payer false,
  `inactive: true`; and the new `home-missing` branch (`STATE:852-862`) → the `stored` mapping
  (N-1). CS-7b-STATE exposes `statusStatesKeyAbsence`, set from the look
  (`NATIVE_STATE_LOOKS['needs-key']` only). B1 and CS-7a-2 apply the absence fact only when the
  native line shows (`nativeLineShown`). AS-7 is a verified contract (E-47). AS-8 stays an
  assumption, with CS-7a-2 as its checking owner, deciding from the **effective** status after
  overrides (`overviewStatusStatesKeyAbsence`).
- **The two-producer premise of the brief.** The brief said `host-unsupported` and `home-missing`
  both produce the credential `'—'`. The merged code shows one producer only (`STATE:805`):
  `home-missing` passes `stored` (`STATE:859`). A1 still keys the `hidden` mapping on the branch,
  because `'—'` is also a last-check value (`STATE:815`, `:829`, `:860`, `:946`).
- **Already present from the stopped lane:** the `'—'`, `activating` and `not active` rows,
  the absence flag, the `nativeLineShown` rule, AS-7 as E-47, AS-8 tightened, B2 step 1 (CS-7a-1
  relaxes `credentialLabel`). **Added in this round:** the branch key for `hidden`, the
  `home-missing` row and its absence-flag result, and every STATE line re-resolved.
- **Plan lines:** E-47 and E-50 `implementation-plan.md:141-142`; AS-7 and AS-8 `:155-156`;
  contract A1 `:865-947` (table `:890-904`, verified note `:911-917`, absence flag `:920-938`,
  pinned branches `:939-947`); A2 `hidden` row in `:948-962`; B1 `:979-1004`; B2 and the generic
  absence decision `:1006-1042`.

## Finding 2 (Serious) — match the subtitle to the state that shows

- **Remedy.** C1 reads `credential.inactive`, which the producer sets only for `INACTIVE_KEY`
  (`STATE:949-958`). So all three saved variants (`home-signed-out`, `home-other-account`,
  `key-inactive`) get D1 `null`, and the missing-key `home-signed-out` (`STATE:940-947`) has the
  key fact `none`. STATE.spec pins C2, C16 and C18; DRAWER.spec asserts the empty subtitle for the
  three variants on every tab. For M-04, B1 makes the Overview credential row "Saved key
  unreadable" the **one visible owner** of the cause when a failed route or check displaces the
  native line (`OVERVIEW:322`); D1 stays empty on Overview. The R-15 AC4 three-tab assertion
  includes that case.
- **Already present from the stopped lane:** all of the above. **Added in this round:** the
  `home-missing` branches in the C1 `saved` and `none` rows, and the re-resolved STATE ranges.
- **Plan lines:** contract C1 `implementation-plan.md:1044-1059`; B1 `unreadable` row in
  `:979-1004`; round-2 test cases `:1240-1255`; R-15 AC4 `:1688`.

## Finding 5 (Serious) — explicit migration contracts for every assertion site

- **Remedy.** A site table in §7.5 lists all **27** test sites with one owner each: STATE.spec 20
  lines and two inherited fixtures → CS-7b-STATE (contract T-02); `DRAWER.spec:148`, `:102`,
  `:298-299` → CS-7b-DRAWER (contract T-04); `OVERVIEW.spec:735` → CS-7a-2; `CARD.spec:1006` →
  CS-7b-CARD; `PAGE.spec:640`, `:2008` → CS-7b-PAGE. T-02 keeps every fixture, replaces each
  string in place with key, masked hint and payer facts, and keeps every rejection, inactivity and
  external-account distinction in its own field or block. T-04 asserts literal rendered text,
  never `native.credential`. One writer per spec. No assertion disappears.
- **Count.** The brief counted 26 (19 + 1 + 6). The merge added one literal STATE.spec line
  (`:941`, `home-missing` with a saved key), so the count is 27. The old STATE.spec lines `:918`,
  `:930`, `:943` moved to `:970`, `:982`, `:995`, and the blocked-main loop moved from `:896-908`
  to `:948-960`.
- **Already present from the stopped lane:** the T-02 and T-04 tables, the "other rendered
  assertions" paragraph and their owners. **Added in this round:** the site and owner table with
  the corrected count, three new T-02 rows (`:899`, `:912`, `:941`), the re-resolved lines, and
  the T-04 never-list note.
- **Plan lines:** verification seam `implementation-plan.md:1228-1255`; A1 test migration
  `:1594-1674` (site table `:1600-1612`, T-02 `:1614-1654`, T-04 `:1655-1667`, other rendered
  assertions `:1668-1673`); file ownership `:1515-1530`.

## Finding 7 (Moderate) — stage the type change

- **Remedy.** Stage T: CS-7b-STATE starts only after CS-4, CS-5 and CS-6 finish their checks.
  CS-7b-CARD (reader `CARD:648`) and CS-7a-2 (reader `OVERVIEW:199`) follow in parallel. A joint
  stage T gate (STATE.spec, CARD.spec, OVERVIEW.spec and both chat `tsc` projects) runs before
  CS-7b-DRAWER. DRAWER.spec and PAGE.spec are deferred until their owners finish. CS-7b-CARD is a
  listed predecessor of CS-7b-PAGE.
- **Already present from the stopped lane:** all of the above. **Added in this round:** the
  20-line count and the note that the six rendered-text sites fail when their producer's text
  changes; IP-1 marked done.
- **Plan lines:** graph `implementation-plan.md:1443-1458`; stage T `:1467-1488`; verification
  staging table `:1497-1506`; split bullets `:1173-1205`.

## Moderate defect A — the combined D1 + D3 consent assertion

- **Remedy.** CKEY.spec keeps only the block-alone cases (its fixture mounts only the block,
  `CKEY.spec:68-89`). The combined D1 + D3 cases are in DRAWER.spec with the real
  `CodexApiKeyBlockComponent` rendered. The pre-consent billing negative covers only the status
  block `codex-api-key-status` (`CKEY:34-54`) and only current-account claims. The save warning
  (`CKEY:71-80`) describes future billing and stays outside the negative.
- **Already present from the stopped lane:** the split and the scoped negative. **Added in this
  round:** the re-resolved CKEY.spec ranges (`:68-89`, providers `:72-82`), the `home-missing`
  pairs, the Cancel facts, and the same billing scope stated for the combined case.
- **Plan lines:** R-15 AC5 `implementation-plan.md:1689`.

## Moderate defect B — "Add key" on the card, "Save key" in the drawer

- **Remedy.** Table CS-7-T M-03 names "Add key" as the **card** stop (`CARD:706-708`) and the
  native drawer control as the key field, opened by itself, with "Save key" (`CKEY:97-98`,
  `:162-163`; `GKEY:81-82`, `:135`). The drawer shows no "Add key".
- **Already present from the stopped lane:** yes. **Added in this round:** the re-resolved CKEY
  lines and the "no Cancel with an empty draft" fact in the same cell.
- **Plan lines:** contract D controls `implementation-plan.md:1094-1098`; CS-7-T M-03 row in
  `:1136-1154`.

## N-1 — the fourteenth Codex state, `home-missing`

- **Remedy.** No new M row. Table CS-7-T "N-1 mapping" maps both branches onto existing rows:
  - no saved key → **M-03**: the same state, look and credential as `STATE:940-947`;
    `statusStatesKeyAbsence` true; C2, D1 and D2 omitted while the native line shows; D3 step 5;
  - saved key → **M-01**: the status "Not checked" states no key fact
    (`task-description.md:506`); C2 `Key {hint}` without the payer, because `stored` has no payer
    (`STATE:754`), as for the other `stored` producers; D1 "Key saved on this machine"; D2 the
    masked hint; D3 step 2 with "Not active".
- Both branches keep the real "Used by" count (`STATE:853`), and `blockedMain` follows
  `isDriver` (`STATE:861`).
- **Contract A1:** the `'—'` mapping is keyed on the `!input.hostSupported` branch. `home-missing`
  does not produce the credential `'—'` (see finding 1).
- **CONFIRM consequence for CS-7a-1.** `homeMissing` takes the store-only save path with no
  prompt and gets no activate or consent choice (`CONFIRM:76-77`, `:94-97`; `CKEY:267`). The
  CS-7a-1 status copy rows do not change: contract D1 step 5 without a key and step 2 with a
  saved key. One copy row is added: the warning switch (`CKEY:73-78`) has no `homeMissing` case,
  but "You confirm before anything changes." (`CKEY:79`) still renders for it, although no
  confirmation follows. CS-7a-1 hides that sentence for `homeMissing` as for `unknown`. It adds no
  new sentence, because no requirement row gives copy for a missing home.
- **Already present from the stopped lane:** nothing (the stopped lane predates the merge).
- **Plan lines:** E-50 `implementation-plan.md:142`; A1 row in `:890-904`; absence flag
  `:920-938`; pinned branches `:939-947`; B1 `:979-1004`; C1 `:1044-1059`; contract D control
  facts `:1100-1126`; N-1 mapping `:1156-1171`; CKEY copy row in `:1206-1222`; T-02 rows in
  `:1614-1654`; R-15 AC5 `:1689`; §7.7 row `:1726`.

## N-2 — the term "No key saved" is already in `main`

- **Verified in the merged code:** `LABELS:50` (`API_KEY_SUBTITLES.none`), `DRAWER:312` (the
  `api-key` case of the kind switch), `DRAWER:330` (the `default` case of `credentialLabel`),
  and `CREDS:310` (`credentials-key-mask`) all print "No key saved". Their specs assert it
  (`CREDS.spec:141`, `:202`).
- **Remedy.** These edits are removed from CS-7a-1, with an explicit "out of scope since #1798"
  note so that no lane applies them again. CS-7b-DRAWER still applies contracts C2 and B2 at
  `DRAWER:312` and `:330` (`null` for an absent key), which is a structural change, not a term
  edit. Plan text that said the drawer falls through to "No key stored" now says "No key saved"
  (Rule O and the DRAWER.spec negative). The copy table states that the two terms no longer
  disagree in `main`.
- **Parity rows corrected (only these):** K-02 (`parity-inventory.md:282`), T-04 (`:365`), T-06
  (`:367`) and T-25 (`:385`). A `grep` for "No key stored", `LABELS:50`, `DRAWER:312`,
  `DRAWER:330` and `CREDS:310` found these rows. T-02 (`:363`) already says "No key saved" and
  needed no change.
- **Already present from the stopped lane:** nothing.
- **Plan lines:** header `implementation-plan.md:19-22`; E-50 `:142`; Rule O `:839-861`; CS-7a-1
  split bullet in `:1173-1205`; copy table note `:1218-1219`; verification seam in `:1228-1255`;
  T-04 never-list row in `:1655-1667`; §7.7 row `:1727`.

## N-3 — the Codex key block's Cancel is conditional

- **Verified:** Cancel renders only when `canCancel()` = `replacing() || keyDraft().trim() ||
  keyVisible()` (`CKEY:103-105`, `:166-167`); `replacing` is `protected` (`:161`); the retry binds
  `[busy]` (`:69`), which keeps it focusable while busy (`button-host.ts:47-60`, `:66-74`).
- **CS-5 case 8.** Neither run expects a Cancel stop. Both runs list the Connections section with
  the drawer closed, and the key block renders only in the drawer. If a run opened the drawer,
  Run 1 (saved key, not replacing) has no key field, and Run 2 (field open by itself, empty draft,
  hidden key) has no Cancel.
- **Keyboard contract.** §6.4 gains a bullet for the drawer key block: no Cancel entry in the
  focus list of the M-03 form until the user types or shows the key; the busy retry stays a stop,
  and tests assert `aria-disabled="true"` and `aria-busy="true"`, never `disabled`. Contract D
  lists the stops of the M-03 form in DOM order. The R-15 AC5 cases (CKEY.spec M-10 and the
  DRAWER.spec M-03 pair) assert that Cancel is absent with an empty draft and renders after typing.
- **Already present from the stopped lane:** nothing.
- **Plan lines:** E-50 `implementation-plan.md:142`; CS-5 case 8 `:756-771`; contract D control
  facts `:1100-1126`; CS-7-T M-03 row in `:1136-1154`; §6.4 `:1400-1420`; R-15 AC5 `:1689`;
  §7.7 row `:1728`.

## Merge impact of PR #1798

PR #1798 (`bd923c4171` → `45c09c4a64`) changed 46 files. The changes that touch this plan:

| Change | Files | Plan or parity correction |
| --- | --- | --- |
| New `home-missing` Codex state | STATE `:743-745`, `:852-862`; STATE.spec `:895-946` (three fixtures); `rpc-auth.types.ts:108`, `:117` | E-50; A1, B1, C1 rows; N-1 mapping; T-02 rows `:899`, `:912`, `:941`; count 26 → 27 |
| `homeMissing` takes the store-only save path | CONFIRM `:73-77` | Contract D control facts; new CKEY `:79` copy row for CS-7a-1; CONFIRM copy lines `:171`, `:190`, `:283` |
| "No key stored" → "No key saved" in four places | LABELS `:50`; DRAWER `:312`, `:330`; CREDS `:310` (+ specs) | Removed from CS-7a-1; Rule O, seam and copy-table text; parity K-02, T-04, T-06, T-25 |
| Conditional Cancel, `[busy]` retry, `protected replacing` | CKEY `:69`, `:103-105`, `:161`, `:166-167` (+ CKEY.spec) | §6.4 bullet; contract D control facts; CS-5 case 8 note; R-15 AC5 |
| Line shifts | STATE (+8 / +33), CKEY (+2 / +6), CONFIRM (+3), PAGE (+4 after `:544`), STATE.spec (+52 after `:894`) | Every STATE, CKEY, CONFIRM, PAGE and STATE.spec citation re-resolved; IP-1 marked done |
| Gemini key block style classes | GKEY `:69`, `:74` (no line shift) | None |

The OVERVIEW, CARD, OVERVIEW.spec, CARD.spec and PAGE.spec files did not change in the merge,
so their citations stand.

## What stays settled

Not reopened: the group structure, the fixed intra-group order, the shared onboarding embed,
local mark routing, AD-09 with its no-new-slug-row scope, DC-1, DC-2, DC-3, and findings 3, 4, 6,
8, 9, 10 and 11. No AD or CS number changed.

## Residual assumptions and owners

- **AS-8** (residual): no other Overview element states an absent key. Owner: CS-7a-2, before its
  edit, with both "effective status" outcomes tested.
- **AS-3**: the implement lane opens each spec before it edits it, because line numbers can move
  again if `main` moves before dispatch. IP-1 says the coordinator re-checks the STATE, CKEY and
  CONFIRM ranges after any later merge.
