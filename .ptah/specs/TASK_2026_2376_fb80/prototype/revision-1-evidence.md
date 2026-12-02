# Revision 1 evidence (PARTIAL - continuation 3, budget stop)

Scope (coordinator): click-test untested states, ~14 screenshots, contrast table. Items 4-5 (design-spec.md, README.md) belong to the coordinator.

## Defect fixed in index.html
- "Add to selection" (workspace manual entry, `data-act="man-add"`) had no ACT handler, so typed paths/IDs were never added. Added `'man-add': () => FORM.man()` to ACT. Verified: item added, duplicate ignored, Continue enables.

## Click-tested (PASS, via ptah_browser_evaluate in a 1280px headless session)
- Step 1: suggest-fail notice (alias still typeable); alias reuse note for horus/nova ("Continue re-pairs that row; no duplicate is created"); validation on Continue for connected gatsby ("already connected. Open it from Machines instead"), invalid chars, empty; focus returns to the alias field.
- Step 3: hk-unreachable (Retry/Back/Cancel, nothing trusted); hk-rotates (second read differs: "The host key differs from the previous read. Earlier confirmation was cleared."); stale-check notice on edit with Continue disabled.
- Step 4: install-fail (5-step contract with failed row, rollback), install-fail-pending (cleanup card; Retry cleanup / Finish later in Machines / Cancel; "Finish later" opens Machines with new-box selected and the Fix action shows "Retry cleanup"), no-admin (hand-install guidance), Remote profile shows Recommended + Skip for now.
- Step 5: ws-empty (info, Refresh list, no Continue), ws-unavailable (manual path/ID entry; All workspaces not offered), ws-stale (stale banner + Refresh list; pairing then fails "A selected workspace is no longer registered ... Refresh and choose again").
- Step 6: grant-broad (self-revoke succeeded), grant-narrow, grant-broad-revoke-fails (names grant g_41c2, "cleanup failed"), keyring / keyring-basic / keyring-unlocks (Pair disabled; Check keyring again enables Pair only when unlocks; basic stays blocked), ssh-down, worker-down, trust-refused ("Go to Host key step"), incompatible (0.8.2 vs 0.9), bad-code (code error, nothing stored).
- Defect-free minor notes (not fixed): manual-tab sentence wraps "(--ttl 10 / m)" mid-token at 1280; a stale live-region text "Fingerprint matches." persists after a field edit (visual notice is correct).

## Screenshots saved (all viewed, 1280 wide, dark)
add-profile-gate-override-dark, add-workspaces-empty-dark, add-workspaces-unavailable-dark, add-workspaces-stale-dark, add-pair-stale-workspace-dark, add-pair-grant-broad-dark, add-pair-grant-revoke-fails-dark, add-pair-keyring-blocked-dark, add-pair-manual-command-dark, add-hostkey-strict-stale-dark, add-tunnel-pending-cleanup-dark (11 files).

## NOT DONE (Part A done below; only Part B remains)
- Click-test: Machines list states (loading/empty/error/no-match), host-rejects, orion initial trust, edge-01 version mismatch, Readiness retry/copy, sessions panel, approvals, remove-fails, Tab trap, listbox arrow keys.
- Screenshots: Machines states (dark), light shots, real 760 and 400 viewports.
- Contrast table (selected rows, focus ring, control borders, both themes).

## Part A: Machines click-tests and dark 1280 screenshots (continuation 4)
Method: Electron-sized 1280x800 headless browser, dark theme, real click and keyboard events against `index.html`. No defects found in this pass; `index.html` unchanged.

| State | Result |
| --- | --- |
| List loading (no rows), empty (Add machine action), error (Retry returns 8 rows) | Pass |
| Search no-match ("No machines match ...", focus stays in search, clearing restores 8 rows) | Pass |
| Listbox ArrowDown/ArrowUp/Home/End move selection and focus | Pass |
| Orion initial trust ("Initial trust required", Trust host key action) | Pass |
| edge-01 version mismatch (0.8.2 vs 0.9, Retry now) | Pass |
| Readiness Retry checks (button disabled while running, completion announced) and Copy report ("Report copied.") | Pass |
| Sessions panel: open, session view, Stop, list, Return to overview; focus lands on heading | Pass |
| Approvals: first item Allow/Deny actionable, second is Watch only; Deny removes item, focus to Add machine | Pass |
| Change profile, host rejects (vps-ams to Strict): field error on lifetime, focus on field, nothing saved | Pass |
| Remove fails: error + Retry/Cancel, machine stays, focus on Retry; Escape ignored while running | Pass |
| Remove tunnel-line fails: Retry / Remove here, leave the line / Cancel; leave path removes and warns | Pass |
| Alertdialog Tab trap (Tab at last wraps to first, Shift+Tab at first wraps to last) | Pass |
| Add pairing tabs: Arrow wraps between SSH and code tabs; handler filters disabled tabs (source-checked, no disabled state reachable in this flow) | Pass |

Observations, not fixed (outside defect scope): after a failed tunnel-key install the focus falls to the page body because the pressed button is replaced; stale live-region text ("Report copied. Denied.") remains in the page until the next announcement.

Screenshots (dark, 1280, in `screenshots/`): machines-populated-hostkey-changed-dark, machines-change-profile-draft-dark (vps-ams to Strict), machines-blocked-after-apply-dark, machines-fix-cleanup-pending-dark, machines-enrolled-not-hardened-dark, machines-migration-horus-verified-dark, machines-remove-recovery-dark. Each viewed once.

Remaining for Part B: light theme shots, 760 and 400 viewports, contrast table.

## Part B

### Fixes in index.html
1. Focus after a failed tunnel-key install: Add flow now sets focus to "Retry install" (`#a-tk-install`), or "Retry cleanup" (`#a-tk-cleanup`) when cleanup is pending. The Machines Fix panel does the same (`#fx-tk` / `#fx-cleanup`). Verified in a browser: after the failure, `activeElement` is "Retry install".
2. Live region: `live()` now clears the text, announces after 30 ms, and clears again after 4 s. Verified: "Key install failed." is present at once and the region is empty 4.4 s later. No new classes, so no tailwind rebuild.

### Screenshots (each viewed once, in `screenshots/`)
- Light 1280: add-pair-grant-light, machines-change-profile-light (vps-ams draft to Strict), machines-fix-keyring-light (lab-strict).
- Real 760 (dark): add-hostkey-760-dark, machines-detail-760-dark. The step bar wraps in one row and the detail stacks below the approvals card. No overflow.
- Real 400: add-pair-400-dark, machines-list-400-dark, machines-detail-400-light (with the "All machines" return button), add-workspaces-400-light. No horizontal scroll. The tablist wraps to two rows.
- Cosmetic note, not fixed (outside the two-fix scope): in the Approvals card at 400px the second row's text sits in a narrow column and `npm test` breaks mid-token ("n pm test"). Suggested fix for the implementation: let the approval row stack (text above, actions below) under 480 px and use `whitespace-nowrap` on inline code.

### Contrast (computed colors; oklch resolved via canvas; WCAG 2.x ratio)
Selected list row background = base-300 (light rgb 230,226,223; dark rgb 36,36,48). Criteria: non-text >= 3:1, text >= 4.5:1.

| Pair | Light ratio | Dark ratio | Criterion | Result |
| --- | --- | --- | --- | --- |
| Glyph done (state-done) on base-300 | 4.73 | 4.65 | >= 3 | pass / pass |
| Glyph need (state-need) on base-300 | 4.83 | 5.47 | >= 3 | pass / pass |
| Glyph err (state-err) on base-300 | 5.07 | 4.07 | >= 3 | pass / pass |
| Glyph run (state-run) on base-300 | 5.03 | 4.17 | >= 3 | pass / pass |
| Label base-content on base-300 | 13.18 | 12.29 | >= 4.5 | pass / pass |
| Muted text on base-300 | 5.00 | 5.00 | >= 4.5 | pass / pass |
| Focus ring on base-100 | 1.40 | 3.59 | >= 3 | FAIL / pass |
| Focus ring on base-200 | 1.25 | 3.35 | >= 3 | FAIL / pass |
| Control border (input) on base-100 | 4.29 | 4.58 | >= 3 | pass / pass |

Failure: the light-theme focus ring (`--ptah-focus-ring-color` = oklch(85% 0.138 181), a light teal) is 1.40:1 on base-100. Proposed token tuning, not a component change: set the light-theme `--ptah-focus-ring-color` to `oklch(48% 0.11 181)`. It measures 5.57:1 on base-100 (and stays above 3:1 on base-200 and base-300). The dark ring (blue, 3.35 to 3.59) passes and stays as is. Note the selected row's teal `border-primary` in light is decorative only; the selection is also carried by the bg-base-300 fill and `aria-selected`, so it needs no change.

Verdict: prototype ready for review, with one contrast token tuning to carry into design-spec (light focus ring).
