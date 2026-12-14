# Context

## Request
Build the approved plan-limit card redesign in the real Ptah Electron app.
- Analytics page "Plan limits" grid: variation B (ring gauge).
- Stats sidebar/inspector rail: variation C (worst-window headline + collapsible "All windows").

Mockups (read-only, in a separate worktree, do not edit):
- B: `.claude-worktrees/plan-limit-card-variations/.ptah/specs/DESIGN_plan-limit-cards/variation-b-ring-gauge.html`
- C: `.claude-worktrees/plan-limit-card-variations/.ptah/specs/DESIGN_plan-limit-cards/variation-c-worst-window-detail.html`
- Rendered screenshots (main checkout): `.ptah/tmp/design-shots/b-ring-gauge-1.png`, `c-worst-window-detail-1.png` (+ `-2` theme-toggled copies).

Full requirements, known mockup defects to avoid, and delivery rules: see the original
`/orchestrate` command arguments (kept in full in the parent session). Key points repeated here
for this task folder:
- Known mockup defects NOT to copy: C's Codex 71% shown amber (real thresholds: ok <90%,
  near-limit 90-99%, at-limit 100%, reuse existing tone logic); C's wrong trust labels (real:
  Codex, Kimi, Claude official; Antigravity unofficial); C's 1440px overflow cutting
  "Active: ..." text; C's misaligned per-row "Healthy" labels. B's rings need more height with
  equal row heights in the Analytics grid, wrapping to new rows, no fixed min-heights outside a
  grid row.
- Status never by color alone. WCAG AA both themes. Project design tokens only, no new hex.
  Titles never truncate mid-word where mockups wrap. Keyboard-operable expand/collapse with
  `aria-expanded`.
- Data contracts, RPC, ids unchanged; reuse existing plan-limit view-model; providers list
  unchanged (open question lives in PR #1828).
- Jest unit tests for new components and worst-window selection logic.
- Mandatory Electron visual check (CLAUDE.md): Analytics grid at 1440px, rail at 360px, both
  themes, isolated profile, before/after, real-shaped data (at-limit, stale, usage-only,
  no-source, missing-key). Curated images in PR comment. Never touch the user's running app.

## Branch / PR relationship
- This branch started from the head of PR #1828 (`fix/plan-limits-rail-empty-cards`), which
  touched the same files (`libs/frontend/ui/src/lib/plan-limits/*`, inspector rail tile).
- #1828 merged into `main` as `9d7898d424`. Per the user's explicit instruction (2026-12-14),
  merged `origin/main` into this branch with a merge commit (`f47167a172`, `--no-ff --no-edit`,
  no rebase, no force push) before building. The merge pulled in only unrelated commits (voice
  fence / command-center) since this branch's base already contained #1828's content.
- The PR for this task opens against `main` with NO stacking note (user override of the
  original "note it stacks on #1828" instruction, since #1828 is already merged).

## Gate 0.1 — CLI lanes
- `ptah_memory_search` for lane preference: no hits (preference unknown).
- `ptah_agent_list`: codex installed, confirmed room (73% weekly, resets in ~4d) — capable,
  spawnable, different model family than Claude (good for cross-family review and parallel
  implementation lanes). antigravity installed, room unconfirmed. kimi AT LIMIT (monthly).
  claude cli installed, limits not tracked.
- Decision: no stored preference + a spawnable capable lane (codex) exists → default **enabled**.
- Approval mode for document gates 1 / 1.7 / 2: **lane-review** (spawnable lane exists, lanes
  enabled) — a cross-side (codex) reviewer's APPROVED passes the gate with a posted notice, no
  user wait, unless the reviewer stays at REVISE past the cap or a removal is proposed.

## Decisions log pointer
See `decisions.md` in this folder for the running decision ledger.

## Status
Task in_progress, blocked at Gate 1.7 pending user decision (2026-12-14).

- Gate 1 (task-description.md + parity-inventory.md): **APPROVED** by codex cross-side review
  after 2 revise rounds. No Blocking/Serious findings. One Minor wording nit left as a follow-up
  (parity-inventory.md still groups "Claude Official" near the erroneous-label note; not
  blocking). See `task-description-review.md` ("Round 2 recheck (final)").
- Gate 1.7 (design-spec.md): **REVISE at the 2-round revise cap**. Per the orchestration skill's
  cap rule, no further automatic revision round runs; every open item is escalated to the user.
  See `design-spec-review.md` ("Round 2 recheck (final)") for the full finding text. Summary:
  - Blocking: a presentation fix for genuinely-empty usage cards also suppresses a true usage
    value some owners still carry (promoted requests/spend/local evidence); the rail host
    component was never actually wired to the new opt-in input (dead code as specified).
  - Blocking: a fix for "stale status can disappear" added a new required `stale` field to the
    shared `LimitRowVm`/`PlanLimitCardVm.pools` type — a data-contract change, which the user's
    explicit requirement freezes. This is `decisions.md` open item #8.
  - Serious (3 items): a per-ring detail button can get an empty accessible label when both reset
    fields are null; the dense-width fix relies on a CSS selector that explicitly excludes dense
    rows, so several places still truncate in the 300-560px rail; the disclosure count can be
    thrown off by fully-missing (not just partially-unreadable) pools, and a provider with zero
    reported windows can get a null primary that the spec does not yet render correctly.
  - 2 Minor items (badge-catalogue export checklist wording, one leftover non-aliased token
    fallback) — non-blocking, can be swept up during implementation/review.
  Decision needed: see `decisions.md` open item #9 (authorize a 3rd revise round vs. fold the
  remaining findings into architecture/implementation with the same reviewer validating the
  resulting code).

Once Gate 1.7 clears: architecture (implementation-plan.md: component boundaries, file list,
batch split) -> document-review -> batch -> implement (lanes/subagents, file-disjoint) -> review
(cross-family code-logic) -> tests (jest) -> visual-review (mandatory Electron check, both
surfaces, both themes) -> completion (push, PR against main, watch CI).
