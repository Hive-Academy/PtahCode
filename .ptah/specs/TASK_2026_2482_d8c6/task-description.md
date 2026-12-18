# Requirements - TASK_2026_2482

## Context

Today both the Analytics "Plan limits" grid and the stats sidebar / inspector rail render the
*same* `<ptah-plan-limit-card>` component (`libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts:29-237`)
from one `PlanLimitCardVm` (`libs/frontend/ui/src/lib/plan-limits/plan-limit-card.types.ts:64-90`),
only switching a `density` input between `comfortable` (Analytics,
`plan-limits-panel.component.ts:159-167`) and `dense` (rail,
`provider-lane-limit-tile.component.ts:26`). The view model is built by two separate adapters —
`buildProviderLimitCard`/`buildProviderLimitCompact`
(`libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts:616-735`)
and `isUsageOnlyOwner` (same file, `:561-569`, outside that range)
for the Analytics grid, and `providerLimitCardVm` in
`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts` for the
rail — but both read the same shared building blocks: `buildLimitPrimary`/`pickPrimaryRow`
(worst-window selection, `libs/shared/src/lib/utils/plan-limits/limit-primary.ts:75-208`),
`toneForPercent` (status color, `libs/shared/src/lib/utils/plan-limits/limits-view.ts:269-273`,
threshold `NEAR_LIMIT_PERCENT = 90` in `evidence-precedence.ts:11`), and the badge catalogue
including `SOURCE_BADGES` for trust (`libs/shared/src/lib/utils/plan-limits/limit-badges.ts:36-161`).
See `parity-inventory.md` in this folder for the full capability-by-capability map.

The user has already chosen, outside this task, a distinct visual design for each surface:
variation B (ring gauge) for the Analytics grid, and variation C (worst-window headline with a
collapsible "All windows" disclosure) for the rail. Both are read-only HTML mockups plus
rendered screenshots; this task turns the user's already-made design choice, and the four defects
already found in mockup C and the one constraint already found in mockup B, into checkable
acceptance criteria — it does not re-open the choice of which variation goes where.

## Classification

- Type: FEATURE — a redesign of an existing, shipped UI surface with a chosen visual direction;
  no new data, no new RPC.
- Estimate: L — two surfaces, each needing new leaf components (rings/grouped-window layout for
  B; headline + disclosure for C), a shared view-model (`PlanLimitCardVm`, the data contract) that
  stays unchanged in shape — any new component inputs the redesign needs (e.g. a presentation-only
  `layout`/`quiet` flag) are additive to components, not to that contract — new Jest coverage for
  every new component plus the existing worst-window-selection logic, and a mandatory two-theme
  Electron visual check across five data states (at-limit, stale, usage-only, no-source,
  missing-key) at two viewport widths. Not XL: no RPC/contract change, no new backend work, and
  the component boundaries (card anatomy, badge catalogue, tone/selection logic) are already
  proven and reused as-is.
- Priority: not defined here — no scale was supplied by the user or found in the task folder.

## Scope

In scope:

- A new rendering of the Analytics "Plan limits" grid (`plan-limits-panel.component.ts`) in the
  ring-gauge style (variation B), covering every card kind the panel already builds: subscription
  windows, grouped windows, usage-only owners, no-source owners, and the "Without usage readings"
  compact row.
- A new rendering of the stats sidebar / inspector rail (`provider-lane-limit-tile.component.ts`)
  in the worst-window-detail style (variation C), covering every provider shape the rail already
  builds via `ProviderLaneLimitModel.card`.
- Fixing, in the real implementation, the four defects already identified in mockup C and the one
  layout constraint already identified in mockup B (listed as fixed acceptance criteria below,
  each marked "(user-specified)").
- New/updated Jest unit tests for every new or materially changed component, plus dedicated tests
  for the worst-window / primary-metric selection logic (`buildLimitPrimary`/`pickPrimaryRow` in
  `libs/shared/src/lib/utils/plan-limits/limit-primary.ts`) if the redesign touches it.
- A mandatory manual visual verification step, recorded here as an acceptance item for a later
  phase to execute (this task does not perform it).

Out of scope:

- Choosing a different visual direction for either surface than the one the user already picked —
  that decision was made outside this task and is not reopened here.
- Any change to which providers appear in either list, in any order — tracked separately in open
  PR #1828; do not add, remove, or reorder providers.
- Any RPC, wire-contract, or persisted-id change, or any change to `PlanLimitCardVm`'s own shape
  (the data contract stays exactly as it is). A new, optional, presentation-only input on an
  existing component (e.g. a `layout` or `quiet` flag, as `design-spec.md` already proposes) is
  not a data-contract change and is in scope; only a change to `PlanLimitCardVm`'s own fields
  would be out of scope here, and that would be an architecture decision, not something decided in
  this document.
- Running the mandatory visual check itself (build, screenshots, PR comment) — recorded as an
  acceptance item for the implementation/visual-review phase, not performed by this task.
- Editing either mockup file (`variation-b-ring-gauge.html`, `variation-c-worst-window-detail.html`) —
  they are read-only reference material in a separate worktree.
- Any change to the `#1828` branch (`fix/plan-limits-rail-empty-cards`); this task builds on top
  of it per the branch/PR relationship already recorded in this folder's `context.md`.

## Requirements

### 1. Analytics grid — ring-gauge rendering (variation B)

Requirement: the Analytics "Plan limits" panel renders every card kind it already builds today
using the ring-gauge visual style the user selected, with no card kind dropped or changed to a
kind it was not before.

Acceptance criteria:

1. When a card has one or more subscription windows, the system shall render each window as a
   ring gauge, and for a window with a measured, non-overridden percentage reading (per
   `toneForPercent`/`LimitRowVm.tone`, `limits-view.ts:269-273`) the system shall show that
   percentage exactly once, centered in the ring, with a reset caption below or beside it. When a
   window has no current reading, a neutral/undefined tone, or an owner-level hit/exhaustion
   override (`limits-view.ts:435-471`), the ring shall reflect that state (e.g. an empty/neutral
   ring, the existing stale or at-limit badge) rather than fabricating a percentage figure.
   (user-specified)
2. When a card has more than one pool/group of windows (e.g. "Antigravity Gemini Models" and
   "Claude and GPT"), the system shall render the groups side by side within the card, each
   retaining its own heading. (user-specified)
3. When a provider is usage-only (`PlanLimitCardVm.usageOnly` set, built from local CLI
   accounting or API-key spend), the system shall render it as a quiet, visually distinct dashed
   tile and shall never show a ring or a percentage figure for it. This includes every measured
   usage-only sub-state the view-model already produces — a true usage/spend figure (promoted
   cell or today's cost, `provider-limit-card.view-model.ts:378-397,457-474`), the "spend
   unavailable" state (`:430-439`), and the "no spend recorded" zero-reading state (`:440-451`) —
   each of which shall show its own reason text from the view-model, never a shared generic empty
   message.
4. When a provider has no plan-limit source at all (e.g. Grok: `owner.status ===
   'no-usage-source'`, no local usage, no API spend — distinct from the measured usage-only
   sub-states in 1.3, see parity-inventory.md), the system shall render it as one calm line of
   text, shall never show a percentage for it, and the rendering shall not call any private or
   unofficial billing endpoint to produce that line. When such a no-source owner nonetheless
   carries a live owner-level hit or notice from evidence (e.g. a `stream-event` reading,
   `plan-limits-panel.component.spec.ts:311-328`), the system shall still render that hit/notice on
   the card — a no-source owner is never rendered as if it had no state at all. (user-specified)
5. When a provider's owner exists but carries no usage readings and is not usage-only (today's
   `compacts()`/"Without usage readings" row, built from a real `record.owner` at
   `plan-limits-panel.component.ts:284-288` via `buildProviderLimitCompact`,
   `provider-limit-card.view-model.ts:722-735` — an existing owner without readings, not the
   absence of an owner), the system shall render it in a dedicated "Without usage readings" row
   forwarding whatever action the owner's tile actually computes: "Add key" for a missing API key,
   "Retry" where the tile supplies one, or no action when neither applies — never assuming "Add
   key" for every row in this group. (user-specified)
6. When a card's headline is built from evidence with no current reading (today's "Last known:"
   rewrite at `provider-limit-card.view-model.ts:648-669`), the system shall show a stale/
   last-known-data notice on that card.
7. When a card's provider is the one selected for chat, the system shall render a visible
   selected-card marker on that card.
8. When an Analytics grid row holds more than one card, the system shall size that row's CSS grid
   track to the height of the tallest card actually placed in it (not a fixed `min-height` applied
   outside grid-row sizing), independent of any other grid row's height; and within each card, the
   system shall wrap its ring set onto additional lines as that card's own available width runs
   out, rather than clipping, compressing, or shrinking any ring to force it onto one line. A card
   never moves to a different grid row to gain height — its own row's track grows to fit it.
   (user-specified — fixes mockup B's "rings need more height" defect without copying the
   mockup's shorter rows)
9. When a card or provider title is long enough to wrap in the ring-gauge layout, the system
   shall wrap it at a word boundary and shall never truncate it mid-word.
10. When no data at all is available for the whole panel (today's loading/error/empty states),
    the system shall keep its existing loading, error, and empty-state behavior unchanged.

### 2. Stats sidebar / inspector rail — worst-window-detail rendering (variation C)

Requirement: the rail renders one row per provider using the worst-window-headline style the
user selected, with the four mockup-C defects already identified corrected in the real
implementation (not copied from the mockup).

Acceptance criteria:

1. When a provider has at least one readable window, the system shall render one headline per
   provider showing the worst window's percentage, a bar, and its reset text — computed by the
   existing worst-window selection logic (`buildLimitPrimary`/`pickPrimaryRow`,
   `limit-primary.ts:75-208`), not a new or different selection rule. When that logic instead
   selects an exhaustion or unknown-state fallback (an owner-level hit with no corroborating
   measure, e.g. headline "— · At limit", `limits-view.spec.ts:892-925`), the headline shall show
   that fallback state as today rather than forcing a fabricated percentage. (user-specified)
2. When a provider has more than one window, the system shall render a collapsible "All windows
   (n)" disclosure where `n` is the TOTAL number of the provider's windows, including the one
   already shown in the headline — not just the windows not yet shown — matching the approved
   mockup (`C:1203-1233` Codex: headline shows the weekly window at 71%, the disclosure reads "All
   windows (2)" and reveals both the 5-hour window and the weekly window again; `C:1576,1628`
   rail: Antigravity's 3-window total across two pools reads "All windows (3)"). Activating the
   disclosure shall reveal every one of the provider's windows, including a repeat of the headline
   window within its own group. How a wholly unreadable window group (`LimitPoolVm.unreadable`,
   `limits-view.ts:151-166`) counts toward `n` is left to the architecture phase; whatever it
   decides, `n` shall count every real window consistently and never silently drop one. (see
   Decisions)
3. When the disclosure is closed, the system shall keep it closed by default and shall not show
   the remaining windows; when a user activates it, the system shall reveal them.
4. When a provider's trust source and freshness are both known, the system shall render them as
   one line of plain text (not chips/badges), and that line shall always come from the real
   `sourceBadge()`/`PlanLimitSource` data (`limit-badges.ts:45-81`), never a hand-written or
   mockup-copied label. For the providers shown in the mockups this resolves to: Codex, Kimi, and
   Claude as "Official" (their readers set `provider-api`: `codex-plan-usage.reader.ts:227`,
   `kimi-cli-usage.source.ts:246`, `claude-plan-usage.reader.ts:359`), and Antigravity as
   "Unofficial" (`antigravity-usage.parser.ts:89` sets `provider-unofficial`). The mockup's own
   hardcoded "Kimi Unofficial" label is wrong and must not be copied — Kimi's real source is
   "Official"; the mockup's "Claude Official" label already matches the real data and was never a
   defect. (user-specified — fixes mockup C's wrong-trust-label defect)
5. When a window has a measured, non-overridden usage percentage of 71% (or any value under
   90%), the system shall render its status tone as "ok" (the existing `toneForPercent` result for
   < `NEAR_LIMIT_PERCENT`, `limits-view.ts:269-273`), and shall never render it in the
   amber/warning tone the mockup incorrectly used for 71%. This tone rule applies only to a
   measured reading that is not overridden by an owner-level hit or exhaustion/unknown-state
   fallback (`limits-view.ts:435-471`): an undefined reading keeps the existing neutral tone, a
   reset-passed window keeps its existing reset-passed semantics, and an owner-level
   hit/exhaustion override keeps its existing precedence over the plain percentage tone.
   (user-specified — fixes mockup C's wrong-threshold-color defect; thresholds: ok < 90%,
   near-limit 90-99%, at-limit 100%)
6. When a provider's worst window is at its limit, the system shall render that row with a
   tinted edge, an icon, and the literal words "At limit" — never color alone.
7. When the rail is rendered at any width within its real supported range (the docked inspector
   is bounded to 300-560px, `inspector-dock-width.ts:7-25,38-48`), the system shall not let any
   row's content (including an "Active: …" or equivalent status line) overflow or be cut off at
   the row's right edge. The rail is never rendered at a 1440px viewport in the real app — that
   width belongs only to mockup C's standalone desktop demo table, not the docked rail — so the
   applicable constraint is the rail's own 300-560px range, not a 1440px page. (user-specified —
   fixes mockup C's 1440px-table overflow defect by applying the no-overflow rule to the real
   rail widths instead)
8. Every applicable row shall always render its status label (e.g. "Healthy"/"OK"/"At limit"),
   positioned visually adjacent to the data it describes within the same row; the label shall
   never be omitted, and never separated from that data by unrelated content. (user-specified —
   fixes mockup C's misaligned-label defect)
9. When a provider is usage-only or has no plan-limit source (the sparse/no-data cases the
   approved mockup actually shows, `C:1126-1127,1469-1487`: an API-key/usage-only tile and
   Grok's no-source line), the system shall render it as a slim, single-line row rather than
   reserving the full multi-line headline-plus-disclosure layout. Whether a provider with exactly
   one measured, readable window also gets this slim treatment is left to the architecture phase
   — the mockup does not demonstrate a single-window subscription provider, so this criterion
   does not extend the slim treatment to that case without further evidence. (see Decisions)
10. When a provider's worst window has no current reading (stale/last-known), the system shall
    show the same last-known-data notice behavior as today, adapted to the new row layout.
11. When a provider has a visible selected-card marker today, the rail's new layout shall keep an
    equivalent, visible marker.

### 3. Cross-cutting rendering constraints (both surfaces)

Requirement: both new renderings share the accessibility, theming, and contract constraints below
regardless of which variation they implement.

Acceptance criteria:

1. When any status is shown (ok/near-limit/at-limit/stale), the system shall always pair it with
   an icon or a text label, and shall never convey it by color alone. (user-specified)
2. When either surface is rendered in the light theme or the dark theme, the system shall meet
   WCAG AA contrast for all text and status-bearing elements in both themes. (user-specified)
3. When styling either surface, the system shall use only design tokens already defined in
   `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`, and shall introduce no new hard-coded hex
   color anywhere in the implementation. (user-specified)
4. When a card or provider title is rendered in either layout where the chosen variation wraps
   titles (ring-gauge card headers; worst-window-detail provider rows), the system shall never
   truncate that title mid-word. (user-specified)
5. When a user operates the "All windows" disclosure (or any other new expand/collapse control)
   with the keyboard, the system shall toggle it on Enter and on Space, and shall keep its
   `aria-expanded` attribute correct for the control's current state at all times.
   (user-specified)
6. When either new rendering is built, the system shall reuse the existing `PlanLimitCardVm` data
   contract unchanged in shape, and shall introduce no RPC, wire-type, persisted-storage, or id
   change. A new, optional, presentation-only input on an existing component (e.g. a `layout` or
   `quiet` flag, such as `design-spec.md` proposes) is not a data-contract change and is allowed.
   **User-authorized exception (2026-12-14, see `decisions.md` #8):** one new OPTIONAL field on
   the view-model-internal `LimitRowVm` (flowing through `PlanLimitCardVm.pools`) is allowed for
   the stale-status fix, provided it is optional (every existing caller, fixture, and spec keeps
   compiling unchanged with no edits), internal to the view model only, and introduces no RPC,
   wire-type, persisted-storage, or id change. No other VM field addition is authorized.
7. When either new rendering is built, the system shall not add, remove, or reorder any provider
   in either list; that question is explicitly out of scope and tracked in PR #1828.
   (user-specified)
8. When either rendering replaces today's row-level detail disclosure (percent/value tooltip,
   history sparkline, pace marker, and reset/age caption — `plan-limit-row.component.ts:124-139,
   157-165,202-219`) with a ring or a headline, the system shall preserve equivalent access to
   that same information somewhere in the new rendering (e.g. a detail popover, tooltip, or the
   "All windows" disclosure); none of history, pace, or estimate/age cues may be silently dropped
   because the architecture phase chooses a different affordance for them.

### 4. Test coverage

Requirement: every new or materially changed component has dedicated Jest coverage, and the
worst-window selection logic the redesign depends on keeps (or gains) direct test coverage, per
the testing instruction in `context.md:27` ("Jest unit tests for new components and worst-window
selection logic").

Acceptance criteria:

1. When a new component is added, or an existing component is materially changed, for either
   surface, the system shall ship (or update) a `.spec.ts` for it covering at least: its rendering
   of each card/row kind listed in Requirements 1 and 2, its
   status-tone-never-color-alone behavior, and its keyboard-operable disclosure (where
   applicable); it shall not duplicate assertions an existing regression test already makes (e.g.
   the owner-level-hit-on-a-no-source-card case already covered by
   `plan-limits-panel.component.spec.ts:311-328`, and the worst-window selection rule already
   covered by `limits-view.spec.ts:675-1017`) — extend or keep that existing test rather than
   re-proving the same behavior in a new one.
2. When the worst-window / primary-metric selection logic (`buildLimitPrimary`/`pickPrimaryRow`)
   is read, extended, or re-exposed for either new rendering, the system shall have (or gain)
   dedicated unit tests asserting its selection rule directly, independent of any rendering
   component — `limits-view.spec.ts:675-1017` already covers the pure function; if the redesign
   adds a new call site or wrapper, that wrapper gets its own direct test rather than relying on
   a component snapshot alone.
3. When existing specs for the two call sites (`plan-limits-panel.component.spec.ts`,
   `provider-lane-limit-tile.component.spec.ts`, and the two view-model specs
   `provider-limit-card.view-model.spec.ts`, `provider-limit-card-vm.spec.ts`) are run after the
   redesign, the system shall keep them passing or shall have them deliberately and visibly
   updated to assert the new rendering's equivalent behavior — no test is silently deleted to
   make a failure disappear.

### 5. Mandatory visual verification (owned by a later phase)

Requirement: before the redesign is reported ready, a later phase (implementation/visual-review,
per this project's CLAUDE.md) captures and reviews Electron screenshots proving the redesign
renders correctly with real-shaped data. This task only records the acceptance item; it does not
perform the capture.

Acceptance criteria:

1. When the redesign is implemented, a later phase shall capture Electron screenshots of the
   Analytics grid at a 1440px viewport and the rail at a 360px viewport, in both the light and
   dark themes, before reporting the PR ready for review. (user-specified)
2. When those screenshots are captured, the data shown shall include at least one card/row in
   each of: at-limit, stale/last-known, usage-only, no-source, and missing-key on an existing
   owner without readings (e.g. Ollama Cloud with a missing key — not the absence of an owner)
   states, so every branch in Requirements 1 and 2 above is visibly exercised. (user-specified)
3. When those screenshots are captured, curated before-and-after images shall be posted in a PR
   comment, and the Electron app used for the capture shall be an isolated instance, never the
   user's own running app. (user-specified)

## Non-functional requirements

- Accessibility: WCAG AA contrast in both light and dark themes (Requirement 3.2); status is
  never conveyed by color alone (Requirement 3.1); the "All windows" disclosure is
  keyboard-operable with correct `aria-expanded` (Requirement 3.5). These come from the user's
  explicit instructions, not an invented threshold.
- Compatibility: no RPC, id, or data-contract change (Requirement 3.6); the provider list is
  unchanged (Requirement 3.7, tracked in PR #1828).

## Stakeholders

| Stakeholder | What they need from this change | How they will judge it |
| ----------- | -------------------------------- | ----------------------- |
| Chat/Analytics end user | A plan-limit card that is scannable at a glance and never misleads them about how close they are to a limit | The ring/headline matches real usage; no 71%-as-amber or wrong-trust-label mistakes reach them |
| Reviewer of the follow-up implementation PR | Acceptance criteria specific enough to check without asking what was meant | Each criterion in this file is independently verifiable against rendered output or a test |
| Owner of PR #1828 | This task does not collide with or duplicate the provider-list fix already in flight | No provider added/removed/reordered by this task; branch relationship honored |
| Accessibility reviewer | Status is never color-only and contrast holds in both themes | Manual/automated contrast check plus a visual scan for icon+text pairing |

## Risks

| Risk | Likelihood | Impact | Mitigation |
| ---- | ---------- | ------ | ---------- |
| The ring-gauge layout's taller rings push Analytics cards into uneven grid rows if the architect reuses the mockup's fixed `min-height` instead of CSS grid row sizing | MEDIUM | MEDIUM | Architecture phase must specify grid-row-based equal-height sizing explicitly (Requirement 1.8); reviewer checks the implementation diff for any `min-height` used outside a grid-row context |
| A developer copies mockup C's amber-71% or wrong-trust-label markup verbatim because it is the easiest path from the screenshot | MEDIUM | HIGH | Requirements 2.4 and 2.5 name the exact real data source (`toneForPercent`, `sourceBadge`) to read instead of hand-coding a color/label; code-logic review checks these two values are wired from the shared helpers, not literals |
| The usage-only sub-states (spend-unavailable, zero-spend, true usage figure) and the no-source branch (today one code path, see parity-inventory.md) get visually merged again in the new ring-gauge rendering, losing the "calm line, never a percentage" distinction the user asked for | MEDIUM | MEDIUM | Requirements 1.3 and 1.4 (revised) state the usage-only sub-states and the no-source case as separate, independently checkable criteria, including the no-source owner's own hit/notice; a reviewer can check Grok specifically renders no ring and no percentage, and that each usage-only sub-state shows its own reason text |

## Open questions

- None blocking — the variation choice, the four mockup-C defects, and the mockup-B height/
  equal-row constraint are all user-specified and restated as fixed acceptance criteria above.
  Whether `PlanLimitCardVm` gains a usage-only-vs-no-source discriminator field is not an open
  question: it is closed (see Decisions) — the VM stays frozen and the distinction is presentation
  routing only.

## Decisions

- **Disclosure count = total windows, including the headline window.** Options considered: (a)
  count only the windows not already shown in the headline ("remaining"), (b) count every window
  the provider has, including the one already shown. Evidence: the approved mockup implements
  (b) — Codex's headline shows its 71% weekly window; the disclosure reads "All windows (2)" and,
  when opened, lists both the 5-hour window and the weekly window again (`C:1203-1233`);
  Antigravity's headline shows only its 100%-at-limit window; the disclosure reads "All windows
  (3)" and lists all three windows across its two pools, including the headline window again
  (`C:1576,1628`). Chosen: (b), encoded in Requirement 2.2. Reversible: this only changes the
  disclosure's `n` computation and label text, not `PlanLimitCardVm` or any RPC, so it can be
  flipped later without touching the data layer.
- **Whether a single measured window also gets the rail's "slim" treatment is deferred to
  architecture.** The approved mockup only demonstrates the slim, single-line treatment for
  usage-only and no-source providers (`C:1126-1127`); it never shows a subscription provider with
  exactly one window, so there is no evidence either way. Requirement 2.9 is narrowed to the
  evidence-backed cases instead of generalized to "one window." Reversible: widening it later is a
  one-criterion, one-component change.
- **How a wholly unreadable window group counts toward the disclosure's `n` is deferred to
  architecture** (Requirement 2.2), since neither the mockup nor the shared evidence settles it;
  `limits-view.ts:151-166` models `LimitPoolVm.unreadable` as one summary line today, which is a
  reasonable default but not the only possible answer. Reversible for the same reason as above.
- **"Claude Official" was never a mockup defect.** The shared evidence
  (`codex-plan-usage.reader.ts:227`, `kimi-cli-usage.source.ts:246`,
  `claude-plan-usage.reader.ts:359` all set `provider-api`) shows Claude's real source is
  "Official," which is exactly what mockup C already renders for it. The mockup's only real wrong
  label is Kimi's hardcoded "Unofficial" (real source is "Official"). Requirement 2.4 now states
  this without contradiction. Reversible: it is a wording correction with no code impact.
- **New `layout`/`quiet` component inputs are presentation-only, not data-contract changes.**
  `design-spec.md` (already in this task folder) proposes these as new optional inputs on
  existing components, with `PlanLimitCardVm` itself unchanged; Requirement 3.6 and the
  Scope/Estimate sections now say this consistently. Reversible: it is a terminology alignment
  with the architecture document already on file, not a new decision about the implementation.
- **`PlanLimitCardVm` never gains a usage-only-vs-no-source discriminator field — frozen, full
  stop; this closes what was an open question in an earlier round.** Options considered: (a) add
  an explicit `kind`/discriminator field to the VM so a renderer can branch on it directly, (b)
  keep the VM's current shape and let each renderer derive the distinction from the owner-evidence
  fields the adapter already reads before it builds the usage-only body. Evidence: the real
  distinction between a usage-only owner and a no-source owner is already made, today, from
  `apiConnection(owner)` and `hasLegacyApiSpend(owner)`
  (`provider-limit-card.view-model.ts:545-569`), `owner.status === 'no-usage-source'`, and
  `owner.localUsage` (`:620-645`) — not from counting empty `cells`, which the adapter also
  produces for the unrelated "spend unavailable" and "zero spend" usage-only sub-states
  (`:378-397,430-450`), so an empty-cells signal cannot tell the two apart. Requirement 3.6 already
  said the VM "stays unchanged in shape," but the Open questions and Handoff sections below still
  left the discriminator-field option open, contradicting it. Chosen: (b) — the VM shape in
  Requirement 3.6 is final, not provisional; the usage-only-vs-no-source distinction is only ever
  a presentation/routing decision, made by reading the existing evidence fields above, never by
  adding a field to `PlanLimitCardVm`. Reversible: a later task could still add a discriminator
  field if a real need appears, but this task does not, and no requirement or parity-inventory row
  proposes it as a live option anymore.

## Handoff

- Next specialist: software-architect
- Why: the shape question — one shared card base vs. two surface-specific component trees, and how
  the usage-only-vs-no-source distinction is routed in presentation (never by adding a field to
  `PlanLimitCardVm`, which stays frozen — see Decisions) — is an architecture decision, not a
  requirements gap; the data, logic, and constraints this task depends on are all already located
  and cited above.
