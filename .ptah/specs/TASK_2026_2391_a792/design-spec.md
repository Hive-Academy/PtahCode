# Design spec — Review run detail: stat-focused visuals

Lib: `libs/frontend/review-runs-ui`. Electron renderer is the priority host. Dark + light themes.

## Principles
1. **Numbers first.** Every quantitative value (duration, tokens, cost, findings, counts,
   confidence) renders as a bold `tabular-nums` figure (`font-semibold`, ≥ `text-base` in rows,
   `text-2xl` in summary tiles) with a small uppercase muted label (`text-[11px] uppercase
   tracking-wider text-base-content-muted`). Labels never sit inline in a `·`-joined sentence.
2. **Icon per metric** (lucide-angular, `size-3.5`/`size-4`, `aria-hidden`):
   duration `Timer`, tokens `Coins`, cost `CircleDollarSign`, runs `Repeat`, lane/model `Cpu`,
   family/verifier `ShieldCheck` (cross-family) / `ShieldAlert` (same-family), findings `Bug`,
   file `FileCode`, confidence `Gauge`, trigger poll `Clock` / manual `Hand`, retry `RotateCw`,
   failure `CircleAlert`, notes `Info`/`CircleCheck`.
3. **Whitespace.** Section gap `mt-8`; section header row = title (`text-ptah-section-title`) +
   right-aligned count/summary chip. Cards `p-4`, rows `px-4 py-3`, inner stacks `gap-3`.
4. **Status by icon + colour + word**, never colour alone. Use existing `ptah-status` /
   `text-state-*` / `surface-*` tokens; no raw hex.
5. **Compact numbers.** Tokens show compact (`1.07M`, `634K`) with the exact value in `title`
   and screen-reader text. Partial/unknown figures keep current `UsageFigure` semantics
   (`≥`, `—`, sr sentence).

## Sections

### A. Coverage notes (inside run summary)
Chips row: each note is a pill (`ptahBadge appearance="soft" size="sm"`) with `CircleCheck`
(state-done ink) for notes that read as healthy (`*-complete`, `*:available`), otherwise `Info`.
Text stays mono, unchanged. Keeps the existing disclosure/count.

### B. Stages — pipeline stepper
```
 (✓)────────(✓)────────────(✓)──────────────(✓)
 Context    Triage         Verification     Publication
 1m 12s     2m 28s         5m 10s           25s          <- text-lg bold
            ⛁ 634K  $ —     ⛁ 1.58M  $ —                  <- icon + bold figure
            ⚙ codex · gpt-6.2-sol   ⚙ antigravity · gemini…  <- mono chip, truncate+title
```
- `<ol>` of steps in a responsive grid (`auto-fit minmax(12rem,1fr)`), a thin connector line
  between status nodes on wide screens; wraps cleanly on narrow.
- Status node = 28px circle with status icon (check / spinner / x / alert / clock), tinted.
- Stage name `text-sm font-semibold`, duration `text-lg font-semibold tabular-nums`.
- Metric row: tokens, cost, runs (only when >1) as icon + bold value pairs.
- Lane line: `Cpu` icon + mono chip `lane · model` (or "lane default"), family as small muted
  suffix.
- Fallback notes, model-substitution, cause, "Ran without a limit check" badges and reason text
  stay, rendered below in a `gap-1.5` stack.

### C. Lenses — dashboard table
Header row (≥ 900px container width) with uppercase labels:
```
 LENS                                   FINDINGS  DURATION          TOKENS   COST
 (✓) correctness-lifecycle                  2     2m 6s  ▇▇▇▇▁▁     1.07M     —
     ⚙ codex · gpt-6.2-sol  🛡 codex → antigravity
 (✓) contracts-callers                      1     4m 32s ▇▇▇▇▇▇     1.63M     —
     ⚙ antigravity · gemini…  🛡 antigravity → antigravity (same family, warn tone)
     [Ran without a limit check]
```
- Implemented as a list of rows (`<ul>`, one `<li>` per lens) using CSS grid columns
  `minmax(0,2.4fr) 5rem minmax(8rem,1.4fr) 6rem 5rem`, dividers `divide-y divide-base-300`
  inside one `surface-2 rounded-box` container; row hover tint.
- Findings column: `text-xl font-bold`; 0 shown muted.
- Duration: bold value + `ptah-meter` (xs) relative to slowest lens (reuse `lensDurationRows`).
- Family line: `ShieldCheck` + "codex → antigravity" (cross-family, ok tone) or `ShieldAlert`
  (same family, warn tone) with sr text "Lane family codex, verifier family antigravity".
- Badges (model substituted, cause, limit check, fallbacks, reason) under the name.
- Narrow (< 900px container): each row becomes a card: name line, then a 2×2 stat grid with
  uppercase labels. Use a container query (`@container`) or the existing min-width breakpoints.
- The "Weaker evidence · same-family verification" badge moves into the section header row.

### D. Findings summary — stat tiles
```
 ┌ 🐞 TOTAL ┐ ┌ ⛔ CRITICAL ┐ ┌ ⚠ MAJOR ┐ ┌ ℹ MINOR ┐ ┌ 💬 NITPICK ┐
 │   6      │ │     0       │ │   6     │ │   0     │ │    0       │
 └──────────┘ └─────────────┘ └─────────┘ └─────────┘ └────────────┘
 [██████████████████████████ stacked severity bar ███████████████]
 ◉ Open 6     ✓ Accepted 0     ✕ Dismissed 0
 ⓘ Accepted and dismissed marks are kept for this session only. The reply on GitHub is permanent.
```
- Tiles: `ptah-stat` (surface, tile) or `ptah-stat-card` with icon + tone (Critical error,
  Major warning, Minor info, Nitpick neutral). Zero values render muted.
- Stacked bar: `ptah-stacked-bar` if its API fits, else a flex bar with sr summary.
- Triage counts: inline chips with icon + bold number.
- `data-testid="review-findings-total"` keeps the total sentence (e.g. "6 findings") available
  (visible tile label or sr-only) so existing tests and a11y text stay.

### E. Findings toolbar
One `surface-2 rounded-box px-3 py-2` bar: `Filter` icon, three selects (compact, `select-sm`),
sort select + direction button with `ArrowUpNarrowWide`/`ArrowDownWideNarrow` icon (aria-label
unchanged), right-aligned "Showing N of M". No more floating pills.

### F. Finding card
- Left accent border 3px coloured by severity (`border-l-state-err` Critical, `-need` Major,
  info Minor, base-300 Nitpick).
- Header: severity badge, lens chip, confidence = `Gauge` + bold `95%` + tiny meter,
  verification chip with shield icon and human label ("Cross-family verified" /
  "Same-family · weaker") — raw value kept in `title`.
- Title `text-base font-semibold`. Impact: category chip (`functional`) + sentence.
- Location: `FileCode` + mono path button (same aria-label).
- Evidence: each item a code block (`bg-base-300/40 rounded-md font-mono text-xs leading-relaxed`)
  with a location header bar; excerpt in `<pre>`-like whitespace-pre-wrap.
- Actions row separated by `border-t pt-3`, buttons get icons (`Check`, `X`, `Reply`, `Copy`).

### G. Runs list rows
```
 #1642  Fix review queue resteer                 (● Completed)
 Hive-Academy/PtahCode · c88cecf122       🕒 Poll
 ⚠ context: GitHub request failed      ↻ Retry after 16:33
```
- PR number `font-bold`, title truncated; status as pill badge (dot + word) right-aligned on
  the first line; trigger icon + word; failure line with `CircleAlert`; retry with `RotateCw`.
- Row padding `py-3`, selected row keeps `ptahInboxRow` selection styling.

## Parity inventory (no removals)
| Capability | Where today | Backing | Decision | New location | Proof |
|---|---|---|---|---|---|
| Stage label/status/duration | detail/review-stage-card.component.ts | ReviewRun.stages | keep | stepper step | review-stage-card spec |
| Stage usage tokens/cost/runs (`review-stage-usage`) | stage-card | StageRecord.usage | keep | metric row | stage-card spec |
| Lane/model/family line (`review-stage-lane`, `review-stage-family`) | stage-card | review-stage-lane.ts | keep | lane chip | stage-card spec |
| Fallback notes, model substitution, cause + countdown, limit-check badge, reason | stage-card | stage.stop / fallbackNotes | keep | badges stack | stage-card + cause specs |
| Lens cards with verifier family + finding count | detail/review-lane-card.component.ts | stages + findings | keep | lens table row | run-detail spec |
| Same-family weaker badge | review-run-detail.component.ts:63 | findings.verification | keep | lenses header | run-detail spec |
| Findings totals/severity/state summary + session note | findings/review-findings-panel.component.ts | summarizeFindings | keep | stat tiles | findings-panel spec |
| Filters (severity, lens, state, sort, direction) + clear filters | findings-panel | filterAndSortFindings | keep | toolbar | findings-panel spec |
| Finding card content + accept/dismiss/reply/copy prompt + forms + statuses | findings/review-finding-card.component.ts | ReviewFindingsStore | keep | restyled card | finding-card spec |
| Coverage notes | detail/review-run-summary.component.ts | run.coverage | keep | chips | run-summary/run-detail spec |
| Run rows: PR, repo, sha, status, trigger, failure, retry, listbox keyboard | components/review-runs-list.component.ts | store.runs | keep | restyled row | runs-list spec |

## Revision 1 (adopts every item of design-review.md, codex)
R1. Findings summary: `review-findings-total` keeps the complete visible `totalLabel()` sentence
  (incl. "Not reviewed: no lens ran" / "N findings from X of Y lenses (partial review)") as the
  summary heading above the tiles, at all widths. Empty and filtered-empty state panels unchanged.
R2. Family: three variants — cross-family (`ShieldCheck`, ok tone), same-family (`ShieldAlert`,
  warn), missing (`ShieldQuestion`/`CircleHelp`, neutral) that prints the known family and
  "verifier Unavailable" (or lane family Unavailable). Compare only when both known. Every stage
  and lens shows the status **word** beside its icon (all StageRecord statuses incl. partial,
  interrupted, skipped, superseded) via the existing `ptah-status` mapping. The weaker-evidence
  badge stays driven by findings verification and renders even with zero lens rows.
R3. Finding card keeps: per-evidence open button (same aria-label "Open evidence … at line …",
  same output), the `Details` disclosure (failure mode, scenario, optional affected caller,
  suggested diff, fix prompt), Accepted/Dismissed badge, dismiss/reply forms with draft retention,
  disabled states and every role=status/alert line. Only visuals change.
R4. Lenses: wide presentation = native `<table>` (`<th scope="col">` headers, lens name cell as
  `<th scope="row">`); narrow = `<ul>` cards with repeated labels. Only one presentation is
  exposed at a time: the wrapper is a CSS container (`@container` if the renderer Tailwind
  supports container queries — verify in `apps/ptah-extension-webview/tailwind.config.js`;
  otherwise a plain `container-type: inline-size` style plus a small component CSS
  `@container (min-width: 56rem)` rule). Table: `display:none` below 56rem; list:
  `display:none` at ≥56rem. `display:none` removes the inactive one from the a11y tree.
  `data-testid="review-detail-lenses"` sits once on the common wrapper.
R5. Parity additions (keep exactly): `review-detail-stages` on the ordered list, scoped earlier
  lens tries labels, `review-stage-fallback`, cause detail + named countdown, reason `title`
  tooltip; same in lens rows. `review-detail-coverage-notes` stays on the notes list with its
  count. Toolbar keeps the four select labels/IDs, Clear filters, open/copy alerts and copy
  status. Run rows keep "Automatic retries stopped" precedence, failure/progress `title`s,
  `rowLabel`, one button per row with arrow-key focus.
R6. Bindings: tiles use `ptah-stat appearance="surface" layout="tile"` with `label`, `value`,
  projected `[ptahStatIcon]`, chart tones `err/warn/info/neutral`, `valueTone="muted"` for 0.
  Severity bar = `ptah-stacked-bar` (`label`, `segments: {label,value,color}` with CSS vars
  `var(--state-ink-err)` etc.), omitted when total is 0; visible labelled counts remain.
R7. A11y numbers: `ptah-meter size="xs"` only for known durations with max > 0, else a neutral
  placeholder; decorative duplicate bars `aria-hidden`. Compact token/cost text `aria-hidden`
  with the full `UsageFigure.srText` in sr-only; lower-bound/unknown semantics preserved.
  Finding confidence keeps the spoken word "confidence".
R8. Reflow 320–767px: tiles grid `repeat(auto-fit,minmax(min(7.5rem,100%),1fr))`; triage chips,
  toolbar controls, count and actions `flex-wrap`; stepper `minmax(min(12rem,100%),1fr)` with
  connectors only on the same row (draw the connector as a per-step left rule, not across
  breaks); `break-words`/`break-all` for names, notes, paths and excerpts; finding cards keep
  `surface-1`; run status badge may wrap to a second line.
R9. Literal classes: `border-l-[3px]` + `border-l-state-err|border-l-state-need|border-l-info|
  border-l-base-300`; coverage chips `span[ptahBadge] appearance="soft" size="sm"` inside each
  `li`, full note as text, icons `aria-hidden`.

## Constraints for implementation
- Keep every `data-testid`, aria-label, role, output and keyboard behaviour. Tests may change
  only where visible text is restructured; do not weaken assertions.
- Reuse `@ptah-extension/ui` primitives (stat, stat-card, meter, status, badge, stacked-bar)
  and `lucide-angular`; no new dependencies; no new shared-lib API.
- OnPush, signals, standalone; templates compile under `ngc` (typecheck-templates).
