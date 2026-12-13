# Decisions

1. **Lane preference (Gate 0.1).** No stored preference. A capable lane (`codex` CLI,
   confirmed room) is spawnable; task rules say lanes run yolo. Decision: lanes
   **enabled**. Evidence: `ptah_memory_search` (empty), `ptah_agent_list`. Step 1.

2. **Depth.** Partial. Findings are fully enumerated and scoped by the user; no
   requirements ambiguity exists, so a `plan` document would add no information.
   Step 1.

3. **m6 copy term.** Standardize on "No key saved" (card subtitle wording) across
   all five sites, rather than "No key stored" (drawer header wording). Evidence:
   "No key saved" is already the term used for Gemini, ElevenLabs and the Codex
   API card subtitle — majority usage; "No key stored" exists at only 3 drawer
   sites. Step 1 (evidence).

4. **Batch split.** Backend S1 root-cause fix (new classification signal) runs as
   its own batch so the frontend batch's S1 UI branch has a stable contract to
   target. All other findings (S2, M3, M4, M5, m6, m7, payer check) are independent
   of that contract and run in parallel. Step 1 (evidence; no ambiguity).

5. **Antigravity cross-HOME credential issue.** Task explicitly authorizes filing a
   GitHub issue if none exists. Investigation found no existing open issue for this
   symptom (checked #1543 closed/different, #1598 open/unrelated). The orchestrator
   files the issue directly (external, visible action — not delegated to a lane).
   Step 1 (explicit user authorization already given in the task).

6. **Payer labels.** Task asks to check and report only, not to fix unless the issue
   is trivial. Not in the required-fix list (S1/S2/M3/M4/M5/m6/m7).

7a. **Fix round 1 (codex-lane review, REVISE).** Defects 1 (Blocking) and 2, 3
    (Serious) are fixed in this round per rule 4. Defects 4 and 5 (Moderate) are
    also fixed now rather than deferred: both are regressions introduced by this
    task's own batches (not pre-existing issues), both are local single-file fixes,
    and leaving them would mean claiming S1 and m7 "fixed" while shipping a known
    contradiction (defect 4: card says "saved" and "Needs API key" at once) or a
    keyboard-reachability regression (defect 5). Evidence: `code-logic-review.md`.
    Step 2 (peer: cross-family codex review already ran; no further ambiguity).

7b. **Round 2 scoped re-review (REVISE): defect 2 dangling-symlink gap.** The
    codex lane found `homeConfirmedMissing()` used `statSync`, which follows
    symlinks, so a dangling symlink at the Codex home path was misclassified as
    "confirmed missing". Fixed directly by the orchestrator (bounded post-cap
    correction, agent-lanes §6): switched to `lstatSync`, added a test. Confirmed
    by a second resumed-lane check (round 3).

7c. **Round 2 scoped re-review (REVISE): defect 3 failed-read ambiguity, accepted
    as a residual limitation, not fixed.** A transient failure in the backend's
    `readCodexHome()` (`auth-status-cache.ts`) is indistinguishable, by the time it
    reaches `providers-settings.component.ts`'s `codexHome` computed, from "no
    Codex home entry at all" — both collapse to `null`, which `connection-usage.ts`
    treats as "confirmed complete". Fixing this needs a new backend signal
    (e.g. `codexHomeReadFailed`) threaded through three files across the
    frontend/backend boundary — too large for the one bounded post-cap
    correction the revise cap allows. Blast radius accepted as bounded: at worst
    a transient read failure makes one "Used by" check briefly omit a Codex CLI
    entry; it self-corrects on the next read (TTL cache), no data loss, no
    incorrect data exposure, no security impact. Decision: ship with this
    documented as a known follow-up, named in the PR description. Step 1
    (evidence: the review's own severity framing — "Serious" for the
    S1/S2-visible case, which IS fixed — plus the graceful-degradation analysis
    above for the narrower remaining edge case).

8. **Visual review round 2 (NEEDS_REVISION, 7/10): S2 signedOut gap.** Found and
   fixed directly: `connectionUsage()`'s settled check
   (`connection-usage.ts`, `codexHomeSettled`, was `codexHomeConfirmedMissing`)
   only recognized `homeMissing`, not a signed-out-but-existing Codex home (an
   ordinary state for a new Codex-API user before they authenticate the CLI).
   Widened to mirror `codexOwner`'s own guard; added a test for both settled-
   no-owner cases and kept the genuinely-unresolved cases (`homeAccount:
   'unknown'`, `reason: 'stale'`/`'unknown'`, busy, not installed) incomplete.
   Verified: scoped tsc, eslint, jest all pass. Pushed as commit `ee6e5d4c75`.
   Round 2's other item (M4 busy look, Moderate) was a verification gap, not a
   regression — not fixed because nothing is wrong; source-level CSS is correct
   and theme-agnostic (see `visual-review-round2.md` for the chain of evidence).

7. **m7 real root cause.** The frontend batch found the stray first Tab stop is not
   in the Gemini key block itself but in the shared
   `libs/frontend/ui/src/lib/native/tab-group/native-tab-group.component.ts` (~L119-130):
   its `role="tabpanel"` wrapper always sets `tabindex="0"`, which the WAI-ARIA APG
   tabs pattern reserves for a panel with no focusable content (a panel that does
   have focusable content should use `tabindex="-1"` so focus goes to the content,
   not the wrapper, while the panel stays focusable from script after a keyboard tab
   switch). This affects every tab of every drawer, not only Gemini's, so it is the
   correct general fix for the reported symptom, not scope creep. Decision: fix it
   (Batch 4), scoped to that one component, with its own spec plus a spot check of
   other tab-group consumers. Step 1 (evidence: APG tabs pattern).

8. **GitHub issue filed.** https://github.com/Hive-Academy/PtahCode/issues/1795 —
   "Antigravity CLI may read credentials from outside HOME, leaking real quota into
   isolated profiles." No account names or private paths included.

9. **Round 3 visual review: PASS.** Ran the deferred third Electron visual-review
   round against pushed commit `ee6e5d4c75` (PR #1798). Confirmed live, in both
   themes, that a signed-out-but-existing Codex home no longer breaks the Overview
   tab's "Used by" section, in both the Codex (API) and Antigravity (API) drawers.
   Also caught a live busy-frame screenshot of M4's "Check again" button (bonus;
   not required, M4 was already fixed at the source). 0 Serious or Blocking
   findings remain. See `visual-review-round3.md`. Note: the reviewer found the
   worktree's prior Electron dist build was stale (pre-dated the fix commit) and
   had to rebuild it under the verify lock before the fix was visible live; this
   was a build artifact issue in the review environment, not a code defect.
