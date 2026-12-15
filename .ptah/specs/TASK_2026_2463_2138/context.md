# Context

Follow-up from the Electron visual review of TASK_2026_2458_c54c
(`.ptah/specs/TASK_2026_2458_c54c/visual-review-p1.md` in worktree
`remote-access-p1`, read-only). Two dark-theme defects were found. This task
fixes what is reachable from `main`; one finding is blocked (see below).

## Finding 1 — SERIOUS: ptah-alert info tone fails WCAG AA contrast (FIXED)

Cause: daisyUI's `.alert-info`/`-success`/`-warning`/`-error` paint a
full-opacity tone behind that tone's own `-content` text
(`node_modules/daisyui/dist/full.css:4112-4135`). Recomputed from the
literal `tailwind.config.js` theme sources with `culori` (the library
`base-content-muted.spec.ts` already trusts for this):

| tone    | anubis (dark) before | anubis-light before |
|---------|----------------------|----------------------|
| info    | 2.95:1 FAIL           | 5.08:1 |
| success | 2.64:1 FAIL           | 6.05:1 |
| warning | 6.61:1                | 5.67:1 |
| error   | 3.87:1 FAIL           | 4.12:1 FAIL |

The Glass themes (`ptah-glass`, `ptah-glass-light`) already tint the alert
background instead of a solid fill and were not touched; computed contrast
there is 6.74:1-9.30:1 — no fix needed.

### Decision: fix at the theme level, in `styles.css`, not per call site

About 12 call sites use `ptah-alert`/`alert alert-info` across the app
(`libs/frontend/*`); `libs/frontend/ui/src/lib/foundation/alert.component.ts`
only toggles the class name, it does not own the color. The actual fix is in
`apps/ptah-extension-webview/src/styles.css`: a `.alert.alert-<tone>` rule
(specificity (0,2,0), reliably beats daisyUI's own (0,1,0) rules regardless
of source order) that keeps `base-content` as the text color and tints the
surface with the tone instead of painting it solid:
`color-mix(in oklch, oklch(var(--in)) 16%, oklch(var(--b1)))`. This mirrors
the pattern the `data-glass='on'` alert override already used, and — because
it is relative to `base-content`/`base-100` rather than a hardcoded
tone/content pair — holds by construction on every theme, not only the two
audited here.

Rejected: changing `info`/`success`/`error`/`-content` in
`tailwind.config.js` directly. Those tokens also drive `btn-info`,
`badge-info`, `text-info` etc. elsewhere; changing them would be a much
larger, unreviewed blast radius for a defect scoped to alerts only.

After (computed, same `culori` pairing, pinned by
`apps/ptah-extension-webview/src/app/alert-tone-contrast.spec.ts`, 9/9
passed):

| tone    | anubis (dark) after | anubis-light after |
|---------|----------------------|----------------------|
| info    | 12.60:1 | 13.74:1 |
| success | 12.52:1 | 13.90:1 |
| warning | 12.17:1 | 14.01:1 |
| error   | 12.94:1 | 13.42:1 |

These are computed from the literal theme sources (`culori`'s
`interpolate(..., 'oklch')` + `wcagContrast`), not an axe run — Electron
Playwright axe was not run for this change (no new UI surface exercises
`ptah-alert` directly inside this worktree to drive it against; the existing
`ptah-alert` call sites already live in `main` and the 12-call-site count
and before-values come from the visual review's own axe run against the
remote-access section). Said so explicitly rather than claiming an axe
measurement.

### Independent review (codex CLI, cross-family)

First review round: `REVISE`, 1 defect — the spec recomputed the contrast
formula independently of `styles.css` and still passed with the whole CSS
fix deleted (`code-logic-review.md`). Cascade specificity, the Glass
override's precedence, the `culori` mix direction/hue and the border
rendering were all checked and found correct. Fixed by rewriting the spec
to parse the live `.alert.alert-<tone>` rules out of `styles.css` with
regexes that fail to match (and so fail the suite) if the fix is reverted
or weakened — verified directly by stashing the `styles.css` change and
re-running the spec (failed: "No shared … rule found"), then restoring it
(passed 9/9).

## Finding 2 — MINOR: "Preview" badge glyph renders as a thin bar (BLOCKED)

Cause per the report: `.ra-glyph` in
`remote-access-section.component.css` (~line 33). That file does not exist
on `main` — it is `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-section.component.css`,
part of PR #1792 (`feat/remote-access-p1-transport`), open against
`feat/remote-browser-access`, which is itself unmerged into `main`. This
worktree branched from `main`, so the file is not reachable here.

No shared/common component reproduces the same glyph; `ptahBadge` (the
shared badge directive used elsewhere, e.g. `bots-page.component.ts:227`)
renders plain text, not a single-letter glyph, so this is not a shared-level
defect.

Decision: cannot fix in this worktree. Reported to the parent as a blocker.
Recommend either folding the `.ra-glyph` fix into PR #1792 before merge, or
filing it as a follow-up once `feat/remote-browser-access` lands in `main`.

## CI blocker on PR #1800 — unrelated to this task's change

The `checks` job fails on every push: `node scripts/check-home-paths.mjs
--all` reports 2 hits in
`.claude/skills/typescript-advanced-types/references/details.md:54,96`.
Both flagged lines are `"/users/:id"`, a REST route in example TypeScript
code — not a real home path. Root cause: the macOS-path regex in
`scripts/check-home-paths.mjs` (`(?:${START}|${START}/[A-Za-z])/Users/${SEGMENT}`)
runs with the `gi` (case-insensitive) flag, so it matches lowercase
`/users/...` the same as `/Users/<name>`. A false positive, not a leak.

Not caused by this PR: that skill file was added by `27c5aafe47` ("chore:
track synced skills in the repository"), already on `main` before this
branch existed, and this worktree never touches it
(`git diff main...HEAD -- .claude/skills/...` is empty). It was never
caught before because `.github/workflows/ci.yml`'s `pull_request.paths-ignore`
excludes `.claude/**`, so CI never ran against that commit directly; any
PR that also touches a non-ignored path (as this one does) now inherits the
failure from the repo-wide `--all` scan. Confirmed this is repo-wide, not
specific to this branch: PR #1797 (`feat/plan-limits-visual-redesign`,
unrelated) has the same `checks` job failing right now.

Decision: not fixed here. `scripts/check-home-paths.mjs` is a shared
privacy-guard script; changing its regex is a separate, security-adjacent
fix outside a dark-theme CSS contrast task's scope and file ownership.
Reported to the parent as a blocker the PR cannot clear on its own.

**Parent decision (received):** a separate child session fixes the
home-path guard false positive on branch `fix/home-path-guard-case`. Do
not touch `scripts/check-home-paths.mjs` here. The `checks` job on PR
#1800 stays red until that other branch merges; every other job is this
task's bar for "ready".

**Parent decision (received):** Finding 2 (Preview badge glyph) moves to
P2 of the remote access program. No further action on it in this task.
