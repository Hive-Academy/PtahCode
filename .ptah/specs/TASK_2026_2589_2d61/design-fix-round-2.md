# Design Fix Round 2 (Final) — `TASK_2026_2589_2d61`

Summary of all Round 2 specification contracts, prototype fixes, strengthened Playwright assertions, mutation proofs, and reviewer script results addressing `design-rereview-1.md`.

## Findings Resolution Table

| Finding / Handoff Item | What Changed | Spec Section | Check That Proves It |
| --- | --- | --- | --- |
| **S5 (Blocking) · Pre-ID start & 8.3 Result Unknown** | Pre-ID start (`remote-pc::wk-preid-99`) now has a real waiting card (`req-preid-1`, `canAlwaysAllow: false`). Stopping/ending a pre-ID start sets `turnState = 'ended-no-id'`, frees capacity once, cancels waiting cards, clears `isBackground`, disables Send permanently, rejects Enter continuations, and offers only `"Start a new chat"`. Added live triggers for late session-ID promotion, 8.3 `"Result unknown. Your draft is saved."` + `"Start again may create a second session."`, and `>100` pre-ID request immediate denial. | `design-spec.md` §8.1 | `prototype/check.cjs` (S5 block across 6 configs) + Mutation Proof `M1_no_id_start_broken` (`exit=1`) + `rereview2589.cjs` (`preid enabled false`). |
| **B1 (Blocking) · Implicit Welcome remote choice & workspace fallback** | Removed `firstConn` preselection from Welcome → `"Open Chat"`; generic new chats always keep `This PC` (`local`) with `"Open a local folder to run on This PC."` `getSendReadiness()` and `sendMessage()` now require an exact match against `m.workspaces` and never substitute `m.workspaces[0]`. | `design-spec.md` §8.2 | `prototype/check.cjs` (Welcome `This PC` check across 6 configs) + Mutation Proof `M2_welcome_target_broken` (`exit=1`) + `rereview2589.cjs` (`welcome local`). |
| **B3 (Blocking + Serious) · Work-gen Stop, Quit `Stop them` pref & 0-work Quit** | Snapshotted `workGen` on `Previous sessions` `list-stop`, `Remove machine` (`ownedSnapshot`), and failed-stop `Retry` (`expectedWorkGen`); `Remove` aborts instead of removing if Stop fails. `openQuitDialog()` now applies saved `"Stop them"` immediately on clean tabs without re-asking (opening partial results if any session fails or is offline/catching up/unknown), and shows a local dirty-draft dialog (`"Quit Ptah with unsent drafts?"`) when owned remote work is `0` (never `"0 sessions ... across 0 machines"`). | `design-spec.md` §8.3 | `prototype/check.cjs` (Paths 4 & 5 across 6 configs) + `extra2589.cjs` (`Quit Ptah with unsent drafts?`) + `rereview2589.cjs` (line 13 confirms no `alertdialog` opens under saved `Stop them`). |
| **B2 (Serious) · Background badge cleared on Stop/idle & notices** | Clearing `sess.isBackground = false` on Stop, permission completion, and question completion; `Previous sessions` displays `"Background"` only when `isBackground && isSessionRunning(s)`. Stopping a background session now posts a `Recent notices` entry. | `design-spec.md` §8.3 | `prototype/check.cjs` (Path 4 `list-stop` asserts `!includes('Background') && includes('Idle')`). |
| **S1 (Serious) · Live pending mode, non-live save & separate save-fail** | Added live `pending` mode state (`Sim pending`) showing both `Requested: ...` and `Last confirmed: ...` while gating Send. Non-live remote tabs save explicit choices immediately for next resume. Separate `pcDefaultSaveFails` announcement never claims `"Updated default"`. | `design-spec.md` §8.4 | `prototype/check.cjs` (Path 6 verifies new-tab default stays `Manual` after `pending`, `refused`, and `unconfirmed`, changing only after confirmation). |
| **S2 (Fixed) · Card interaction parity** | Retained Questions-first ordering, unselected multi-step validation, `Always in session` sibling scoping, and empty-denial fallback. | `design-spec.md` §8.5 | `extra2589.cjs` (2-step question + `Always` sibling + Stop cancellation). |
| **S3 (Serious) · Shared bell/card eligibility & reconnect reconciliation** | Added shared `canAnswerRequest(req)` used by both inline cards and Notification Center; at `0s` (`CronCreate -> Sim 0s`), Notification Center disables `Allow`/`Deny` and shows `"Waiting for remote-pc to confirm"`. Reconnecting resolves pending question timeout. | `design-spec.md` §8.5 | `prototype/check.cjs` (S3 bell disabled check on `req-pq-cron` at `0s`). |
| **S4 (Serious) · §7.5 order before slash hints** | First failing `getSendReadiness(tab)` reason now always takes precedence over the `/` plain-text hint in both `renderComposer` and live `input` updates. Full §7.5 order & `TURN_IN_FLIGHT` / lock recheck contract added to spec. | `design-spec.md` §8.5 | `prototype/check.cjs` + `rereview2589.cjs` (literal `/clear @file` send). |
| **S6 (Serious) · 2.1.4 list Stop, upgrade mode & 9.3 protocol contract** | Enabled current-turn `Stop turn` on `2.1.4` rows in Previous sessions. `simulate-upgrade` now sets worker-reported mode (`ask`) without copying PC default and clears only `is214ReadOnly` restrictions. Documented `9.3` explicitly as a protocol test. | `design-spec.md` §8.6 | `prototype/check.cjs` (Path 5 asserts `list-stop` visible on `2hwa::sess-2hwa-03` in `new-chat-214`). |
| **S7 (Serious) · Haiku unsupported effort, continue confirms & exact 4/4** | Omitted effort completely (`null`) when a model supports zero efforts (Haiku confirms `claude-haiku-4-5` with no `· Medium`). `continue` updates confirmed model/effort. `Turns at once` uses strict `/^\d+$/` validation (`1..1024`). Corrected `connection-recovery` to exact `4 of 4` (`3` known + `1` external). | `design-spec.md` §8.6 | `prototype/check.cjs` (Path 2 Haiku check) + `rereview2589.cjs` (`haiku No effort levels remote-pc ~/repos/2hwa Confirmed: claude-haiku-4-5`). |
| **S8 (Serious) · Filter removed machines & revoke toast accuracy** | Filtered `m.state !== 'removed'` out of `Run on` and Settings capacity links. `confirm-remove-machine` distinguishes confirmed revocation from local-only/unconfirmed revocation. Added exact `12.13` operator recovery contract. | `design-spec.md` §8.3 | `prototype/check.cjs` (Path 7 asserts `remote-pc` absent from `Run on` after removal). |
| **S9 (Serious) · 720px manual expand & new-chat compact Close** | Added `railManualOverride` so clicking Expand at `720px` expands the rail and sets `aria-expanded="true"`. Exposed header `Close tab` on new-chat tabs when collapsed. | `design-spec.md` §8.6 | `prototype/check.cjs` (`720x800` dark & light assert compact new-chat Close and `aria-expanded="true"` on Expand). |
| **S10 (Serious) · Stable post-render focus return** | Stored stable CSS selector `lastTriggerSelector` so `Escape` after `Previous sessions -> Refresh` returns focus to `<button id="rail-prev-sessions-btn">` and `Escape` after `Close tab` returns focus to `<button data-tab-close="...">` (never `BODY`). | `design-spec.md` §8.6 | `prototype/check.cjs` (S10 & Path 4 assertions across 6 configs) + `rereview2589.cjs` (`return <button type="button" id="rail-prev-sessions-btn"`). |
| **M1 (Moderate) · True sRGB contrast check (incl. `oklch` light)** | Replaced regex RGB parser in `check.cjs` with offscreen `<canvas>` sRGB conversion so `anubis-light` `oklch(...)` fills are measured and asserted (`>= 4.5:1` text, `>= 3.0:1` border) in default, hover, and focus states. | `design-spec.md` §8.6 | `prototype/check.cjs` + `extra2589.cjs` (`anubis` 3.56, `anubis-light` 4.09). |
| **M2 (Moderate) · Remote file-drop refusal & simulated labels** | Added `dragover`/`drop` refusal on remote composer (`"Not available for sessions on <machine> yet — file drop is disabled on remote tabs."`) and labelled simulated local actions (`Rename (sim)`, `Refresh (simulated)`, `Retry tunnel cleanup (simulated)`). | `design-spec.md` §8.5 | `prototype/check.cjs` (Path 2 dispatches `DragEvent('drop')` with `File` and asserts refusal toast). |
| **Handoff corrections table (all rows)** | Appended complete normative contracts to `design-spec.md` §8 (ADD-only, zero removals): §4.2 control table by reference, §4.4 guard, `8.3` Result Unknown, `S1` requested/last-confirmed, `9.3` protocol test, `12.5`–`12.7`, `12.9`, `12.10`, `12.13` verbatim text, inventory `22–55`/`76–87` states, and all 6 fixed limits including `>100` pre-ID request immediate denial. | `design-spec.md` §8.1–§8.6 | Verified in `design-spec.md` §8. |

## Real Command Results

### 1. Strengthened `prototype/check.cjs` (6 viewport × theme configs + 17 refreshed screenshots)
Command: `node .ptah/specs/TASK_2026_2589_2d61/prototype/check.cjs --screenshots` (exit `0`)
```text
PASS 1440x900-dark
PASS 1440x900-light
PASS 1024x800-dark
PASS 1024x800-light
PASS 720x800-dark
PASS 720x800-light
Captured 17 screenshots in <repo>/.claude-worktrees/remote-sessions-in-chat/.ptah/specs/TASK_2026_2589_2d61/prototype/screenshots
ALL CHECKS PASSED (6 viewport x theme matrices, 7 end-to-end paths, S5/B1/B2/B3/S1/S3/S6/S7/S8/S9/S10/M1/M2).
```

### 2. Mutation Proofs (Temporarily Breaking Scratch Copies in `.ptah/tmp/`)
Each scratch copy broke one behavior and ran `check.cjs --quick --file <scratch>`; all 3 failed non-zero with the exact expected assertion:
```text
=== M1_no_id_start_broken -> exit=1 ===
Error: ASSERTION FAILED: [1440x900-dark] S5 Send remained enabled on ended pre-ID start!
=== M2_welcome_target_broken -> exit=1 ===
Error: ASSERTION FAILED: [1440x900-dark] Welcome Open Chat implicitly selected remote target: remote-pc
=== M3_running_count_broken -> exit=1 ===
Error: ASSERTION FAILED: [1440x900-dark:initial] Running count mismatch: Expected running=3, header=6, chip=6, visibleActiveCards=3
ALL 3 MUTATION PROOFS FAILED AS EXPECTED.
```

### 3. Reviewer Scripts (`.ptah/tmp/rereview2589.cjs` and `.ptah/tmp/extra2589.cjs`)
- `node .ptah/tmp/extra2589.cjs` exited `0`:
  - `anubis` border contrast `3.56`, `anubis-light` (`oklch`) border contrast `4.09`.
  - Zero-machine draft Quit showed `"Quit Ptah with unsent drafts? 1 tab has an unsent message draft. No remote sessions from this PC are running. Cancel Discard drafts & quit"`.
  - Attachment conflict preserved draft `"Compare auth token expiry rules with our local spec."`.
  - Offline close offered `Leave it running` / `Cancel`.
  - Blank `Other` disabled Submit (`blank true`); 2-step question, `Always in session` Bash sibling, and Stop cancellation of `CronCreate`/`ExitPlanMode` matched.
- `node .ptah/tmp/rereview2589.cjs` confirmed fixes on lines 8–12 (`welcome local`, `trap true`, `return <button type="button" id="rail-prev-sessions-btn"`, `haiku No effort levels remote-pc ~/repos/2hwa Confirmed: claude-haiku-4-5`, `preid enabled false`, zero continuation text on stopped pre-ID start), and then timed out on line 13 waiting for `[role=alertdialog]` specifically because the B3 fix worked — saved `Settings → Quit → Stop them` now stops clean sessions immediately without prompting an `alertdialog`.

## Not Done / Deferred to Implementation & Runtime Testing

- **Live worker, Electron IPC, and protocol `1..2` runtime tests:** Real RPC routing, `9.3` legacy log projection, `4.2`/`4.4` automated zero-local-call tests, `5.11` / `12.14` concurrency/worker-state test matrices, and live `local-pc` ↔ `remote-pc` runs (`A1`–`E`, `A2`) are implementation/test obligations documented in `design-spec.md` §7–§8 and cannot be proven inside a static `file://` HTML prototype.
- **Standalone interactive fixtures for every secondary sub-error:** Secondary error/loading catalog sub-states (`catalogStatus === 'loading' | 'empty'`, `pressureState === 'conn-limit' | 'shutting-down'`, `syncState === 'no-cache' | 'history-unavailable' | 'could-not-open'`, and `lockState === 'not-responding' | 'unavailable'`) are implemented in the prototype's state model and renderers and specified with exact contracts in `design-spec.md` §8, rather than given separate top-level harness presets.
