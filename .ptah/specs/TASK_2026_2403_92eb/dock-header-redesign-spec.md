# Command dock and rail header redesign (TASK_2026_2403_92eb)

Scope: the Command dock (bottom of the Command Center page) and the rail header and tab bar.
Triggered by user feedback after the PR 1 and PR 2 builds. Electron first. No Angular code here.
Prototype: `dock-header-prototype/index.html` (state switcher, dark/light, wide/narrow).

Supersedes: `design-spec.md` §2 (dock layout) and `rail-design-spec.md` §2 (header) and the tab
look in `rail-design-spec.md`. The rail's structure (fixed header, tab bar, one scroll region)
and every approved behaviour stay as they are.

Design system applied: the existing Ptah tokens and `libs/frontend/ui` primitives. No new colour,
radius or type value. Values below trace to `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`
(`--ptah-*`) or to the daisyUI themes `ptah-glass` (dark) and `anubis-light` (light).

## 1. Problems found

Dock, from `visual/dock-dark-focus.png` and the components:

1. Three rows of equal-weight text buttons. There is no primary action and nothing says what to do next.
2. Mic, voice output and work groups are separated only by row, not by purpose. "Ptah voice" has a
   label and a dot meter that say nothing while Ptah is quiet.
3. Disabled controls (Narrate, Pause, Skip, Stop work) are rendered next to live ones with almost the
   same weight. Five dead controls are on screen in the commonest state.
4. The no-provider state is a sentence in the middle of the controls plus a text link.
5. Status is trailing text ("Session idle."). There is no visual for idle, listening, speaking or working.
6. Stop work looks like a checkbox (a square outline with a label), not a destructive button.
7. Keyboard hints are a sentence in the footer, not key chips.
8. The mic is not in the composer, so voice and text feel like two products.

Rail header, from `visual/rail-root-dark-live-1500.png` and `command-rail-header.component.ts`:

1. Four plain text rows with the same weight. "Provider —", "Elapsed —", "Work None delegated" read as a form.
2. Empty values render as a row of dashes (the §2 rule "every row renders for every node").
3. No numbers are visible as numbers. Delegated and running counts are a sentence.
4. The state is a text word with a small icon. Provider is an icon plus text with no brand mark in the header.
5. The tab bar's active tab is a bordered, tinted pill. All four tabs read as buttons, not as a view switch
   (same confusion the user reported for the dock).

## 2. Design principles

1. One primary action per surface, and it follows the situation (Set up voice, Narrate, Done, Send).
2. Show a control only when it can act. A control that cannot act is absent, not dimmed.
3. Group by purpose and keep the groups apart: Voice (state and output), Composer (mic, mode, send), Work (session).
4. State is a pill with a glyph, an icon and a word, never colour alone.
5. Numbers are numbers: stat tiles with tabular figures. Missing data is hidden, never a dash.
6. Compose from shared primitives only; where none exists, say so and propose it (section 6).
7. Status is a pill, not a button; actions are buttons with an icon.

## 3. Area 1: the Command dock

### 3.1 Layout (container over 720px)

```
┌ dock card: glass surface, radius 14, padding 12, gap 8 ─────────────────────────────┐
│ STATUS BAR  (min 32px)                                                              │
│  [◉ Listening]  ▂▅▇▅▂           [● Working, 2 agents] [Status] [New] │ [■ Stop work] │
│  voice group (left)             work group (right, only place Stop lives)           │
│ SPEAKING STRIP (40px, only while Ptah speaks or holds queued speech)                │
│  ▂▅▇▅▂  "Ptah is comparing the three providers…"        +2   [Pause][Skip][Mute]    │
│ ALERT (only on a real error)                                                        │
│ ┌ COMPOSER: bordered field, radius 12, padding 8/12 ──────────────────────────────┐ │
│ │ textarea, 2 rows min, grows to 6, then scrolls                                  │ │
│ │ [🎙 Tap to narrate ▾] [↩ Sends as a follow-up]            [ 🎙 Narrate ]          │ │
│ └─────────────────────────────────────────────────────────────────────────────────┘ │
│ HINTS  [Ctrl+Shift+Space] Narrate   [Enter] Send   [Shift][Enter] New line          │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

Heights are minimums; the dock grows with the textarea. The dock is the query container
(`container: command-dock / inline-size`, as today).

Why this works for the feedback:

- The mic is inside the composer toolbar, beside Send, like a modern chat input.
- Pause, Skip and Mute exist only in the speaking strip, which exists only while Ptah speaks.
  Mute stays reachable when quiet through `Ctrl+Shift+M` and, when muted, through a
  `Muted` pill in the status bar (see Open question 3).
- Status and New are ghost icon buttons in the work group. Stop work appears only while work runs.
- The error is an alert above the composer. It is never among the controls.

### 3.2 Primary action rule

Exactly one `variant="primary"` button is on screen in the composer toolbar at a time:

| Situation | Primary | Other toolbar buttons |
|---|---|---|
| No voice provider | Set up voice (settings icon) | none (Send is absent while the field is empty) |
| Idle, ready | Narrate (mic icon) | none |
| Listening | Done (check icon) | Cancel: ghost icon button, X |
| Draft pending | Send (arrow-up icon) | Narrate more: outline icon button |
| Sending | Send, busy and disabled | Narrate more: disabled outline icon button |
| Ptah speaking | Narrate | none (barge-in is allowed; D3 hold and resume) |
| Work running | Narrate | none |
| Error (mic) | Retry microphone | none |

Typing text while no provider is set up makes Send primary and Set up voice an outline button.
The rule is "primary = the most likely next action", implemented as one computed `primaryAction`.

### 3.3 States

Voice pill = `span[ptahBadge]` soft, size sm (20 px), a lucide icon at 14 px (`--ptah-icon-sm`) and a word.
Session pill = `ptah-status` appearance `pill`, size sm.

| State | Voice pill (tone, icon, word) | Composer | Toolbar right | Extras |
|---|---|---|---|---|
| Idle, no voice | warn, `MicOff`, "Voice not set up" | text enabled, placeholder "Type or narrate a message for Ptah" | **Set up voice** primary | Mode chip hidden. Hint line: "Add a speech provider to talk to Ptah. You can still type." |
| Idle, ready | neutral, `Mic`, "Ready" | empty | **Narrate** primary | hints: key chips for Narrate, Send, New line |
| Listening | accent, `Mic`, "Listening" | live draft, border in `secondary`, interim words appended | **Done** primary + Cancel ghost icon | Level bars (5 bars, `secondary`) beside the pill. Mode chip disabled with title "Finish or cancel to change the mode". Hints: Enter Done, Esc Cancel |
| Draft pending | neutral, `PencilLine`, "Draft ready" | editable text | **Send** primary + Narrate more outline icon | Hints: Enter Send, Ctrl+Shift+Space Add more |
| Sending | info, `LoaderCircle` (spin), "Sending" | read-only | Send busy (disabled) | Mic disabled. Hands-free keeps the device open, so the pill stays "Listening" there |
| Ptah speaking | info, `AudioLines`, "Ptah is speaking" (Voice paused: neutral, `Pause`) | unchanged | Narrate primary | Speaking strip: output bars (`run`), the current sentence as a caption (truncated, one line), `+N` queued count badge, Pause/Resume, Skip, Mute ghost buttons with icon and label |
| Work running | neutral, "Ready" (voice is independent of work) | placeholder "Add a follow-up for Ptah. It never interrupts the work." | Narrate primary | Session pill: run ink, "Working, 2 agents". Stop work outline danger button. Composer chip "Sends as a follow-up" (a hint, not a button) |
| Stop confirm | unchanged | unchanged | unchanged | The work group is replaced in place by the inline confirm: "Stop all work?" + **Keep working** (ghost, focused) + **Stop work** (`variant="danger"`). Esc keeps working. Existing `ptah-inline-confirm tone="danger"` |
| Error (mic) | err, `CircleAlert`, "Microphone problem" | text enabled | **Retry microphone** primary | `ptah-alert` tone err, compact, role alert: "Microphone access is blocked. Allow it in system settings, then retry." + link button "Voice settings". Send failure ("Couldn't send your draft") uses the same alert with Retry send as its action |

Failed clips (`Retry`/`Remove` inline today) become chips inside the composer under the textarea:
`ptahBadge` tone err + two xs ghost buttons. Their behaviour is unchanged.

### 3.4 Component mapping (dock)

| Element | Shared primitive (exact) | Notes |
|---|---|---|
| Dock card | existing glass surface (`ptahSurface` / dock host class today) | Radius `--glass-radius-inner` 14 px, padding `--ptah-space-3` |
| Voice state pill | `span[ptahBadge]` tone `neutral` / `accent` / `info` / `warn` / `err`, appearance `soft`, size `sm` + `lucide-angular` icon | Inside an `aria-live="polite"` `role="status"` host. One live region for the dock |
| Session pill | `ptah-status` appearance `pill` (inks run, idle, done, err; glyph shapes keep it colour-independent) | Replaces "Session idle." text |
| Level meter | existing meter markup (`role="meter"`), restyled as 5 bars | Shown only while the mic is open |
| Mic, Send, Done | `button[ptahButton]` `size="md"` (40 px) `variant="primary"` (icon + label), or `ptahIconButton` for icon-only | Only one primary at a time |
| Cancel, Narrate more | `ptahButton` / `ptahIconButton` `variant="ghost"` / `"outline"`, `size="md"` | Square, aria-label and `ptahTooltip` with the shortcut |
| Mode chip | `ptahButton variant="ghost" size="sm"` + `ptah-native-dropdown` (as today) + `ptah-native-option` | Label hidden at narrow widths, icon stays. Icons: `Mic` (tap), `Hand` (push to talk), `AudioLines` (hands-free) |
| Pause, Skip, Mute | `ptahButton variant="ghost" size="sm"` with icon + label | `aria-pressed` on Mute |
| Status, New | `ptahButton variant="ghost" size="sm"` icon (`Activity`, `Plus`) + label, `ptahTooltip` | Label hidden at narrow widths |
| Stop work | `ptahButton variant="outline" tone="danger" size="sm"` icon `Square` + "Stop work" | Existing `ptahTooltip`; confirm button is `variant="danger"` |
| Stop confirm | existing `ptah-inline-confirm tone="danger"` | Cancel is the default focus |
| Alert | `ptah-alert` `compact` tone err | |
| Composer textarea | `textarea[ptahTextarea]`, bare (no own border) inside the composer frame | |
| Key chips | **Missing**. No `ptah` kbd primitive exists (searched `libs/frontend`). Proposal: `kbd[ptahKbd]` plus `ptah-kbd-hint` (keys + label) in `libs/frontend/ui/src/lib/badge/`. Stop-gap: daisyUI `kbd kbd-xs` | Look in the prototype: height 18 px, 1 px border, 2 px bottom border, radius 6, caption type |
| Follow-up hint chip | `span[ptahBadge] appearance="outline" size="xs"` + `Reply` icon | Not interactive |

### 3.5 Tokens (dock)

- Spacing: dock padding `--ptah-space-3` (12 px); gaps `--ptah-space-2` (8); group gap `--ptah-space-4` (16).
- Control heights: `--ptah-control-h-md` (40 px) for composer buttons, `--ptah-control-h-sm` (32 px) for status bar and strip buttons.
- Icons: `--ptah-icon-sm` (14 px) in pills and small buttons, `--ptah-icon-md` (16 px) in md buttons, `--ptah-icon-xs` (12 px) in chevrons and xs pills. No other sizes.
- Type: label role (0.75rem/1rem 500-600) for buttons and pills, body (0.875rem/1.25rem) for the textarea, hint (0.75rem/1rem) for hints, caption (0.6875rem) for kbd.
- Colour: state inks `--ptah-state-info`, `-warn`, `-err`, `-ok` through the Tailwind `text-state-*` classes already used in `command-state-icon.ts`; `secondary` for the listening accent.
- Radius: controls `--ptah-radius-control`, composer 12 px (between control and the 14 px surface), pills `--ptah-radius-pill`.
- Motion: pulse and bars respect `prefers-reduced-motion` (animation off; the word and glyph still change).

### 3.6 Accessibility (dock)

- Contrast measured with WCAG 2.2 AA (1.4.3 text 4.5:1, 1.4.11 non-text 3:1; the project states no other standard). See section 5.
- No state is conveyed by colour alone: every pill has a word and an icon; `ptah-status` adds a glyph shape.
- One polite live region (the voice pill). The caption strip keeps its own debounced announcer (unchanged).
- Mic button: `aria-keyshortcuts="Control+Shift+Space"`; Mic mode chip: `aria-haspopup="listbox"`, `aria-expanded`, locked state explained by title and `aria-describedby`.
- Icon-only buttons (narrow) keep `aria-label` and tooltip. Hit areas stay at least 32 px.
- Stop confirm: `role="alertdialog"` inline, focus lands on "Keep working", Esc keeps working, focus returns to Stop work on cancel.
- Tab order: voice pill, work group, speaking strip, textarea, mode chip, toolbar buttons. The Work group sits before the composer in DOM but visually top-right; Stop work has no shortcut (kept).
- Disabled controls are not used to show state; only Send while sending (with `aria-disabled` and a busy label).

### 3.7 Narrow layout (container 720px or less)

- Status bar wraps: voice pill (left) and session pill + icon buttons (right) stay on one line down to about 360 px; Stop work becomes an icon button (`aria-label` "Stop work").
- Status and New lose their labels (icon only, tooltip). Pause, Skip, Mute in the strip lose their labels.
- The mode chip shows its icon and chevron only. The follow-up chip is hidden (the placeholder already says it).
- Hints show the first hint only.
- The rail stacks under the dock at the same container breakpoint (unchanged).

### 3.8 Behaviours kept

Tap-to-narrate default, push-to-talk, hands-free (D2). Live editable draft; Done, Enter or an end phrase sends. TTS holds and
resumes while narrating (D3). Three independent groups: Mic and mode (composer), Voice output (strip), Work (status bar); Stop work
confirms and sits apart from the mic (D9). Status asks Ptah for an update; New begins a new session; `Ctrl+Shift+Space`,
`Ctrl+Shift+.`, `Ctrl+Shift+S`, `Ctrl+Shift+M` unchanged. A draft sent while work runs is a follow-up, never an abort. No voice
provider offers the way to settings. Failed clips keep Retry and Remove.

## 4. Area 2: the rail header and tab bar

### 4.1 Layout (rail 360 to 450 px)

Fixed height **7.5rem (120 px)**, up from 7rem (+8 px). Justification: the two text rows (provider/elapsed and task/work)
become one 48 px tile row; the identity block keeps two lines. Arithmetic: padding 12 + identity 40 + gap 8 + tiles 48 + padding 12 = 120.
The height never depends on node kind, state or data.

```
┌ header (7.5rem, flat, padding 12) ──────────────────────────────┐
│ ┌──┐ Ptah                                   [◌ Running]          │  h2 24px + state pill 20px
│ │ A│ [✦ Orchestrator] Anthropic                       4s ago     │  caption line 16px
│ └──┘                                                            │
│ ┌────────────┐ ┌────────────┐ ┌────────────┐ ┌────────────┐     │  tiles 48px, equal columns
│ │ 4          │ │ 2 (blue)   │ │ 12m 4s     │ │ ~48.2k     │     │
│ │ 👥 Delegated│ │ ◉ Running  │ │ ⏲ Elapsed  │ │ ¢ Tokens   │     │
│ └────────────┘ └────────────┘ └────────────┘ └────────────┘     │
├ tab bar (2.5rem): Live | Work (4) | Stats | Display (2) ─────────┤
```

- Avatar (32 px, radius control): the provider mark (`ptah-provider-mark size="md"`, monogram tile for unknown providers).
  No provider: the kind icon tile. No session: dashed circle icon, no fill.
- Title row: `h2` (section-title role) with the node label, truncated with a `title`. The state pill is right-aligned.
- Caption line: a kind chip (`ptahBadge` outline xs + kind icon), then one truncating text, then the age at the end.
  Root: the provider name. Child, subagent, CLI lane: the first line of the task (max 160 chars, full text in `title`).
  This keeps the task, which was row 4 before; the provider name moves to the avatar's accessible name and tooltip for non-root nodes.
- Tiles: `ptah-stat` `layout="tile"` (value over label). Label has a 12 px lucide icon. The value uses tabular figures.
  A tile with a running count above zero is tinted `run`; a zero count uses muted text.
- Tile priority and visibility (missing data hides the tile; there are no dashes):
  1. Delegated (root), Elapsed or Ran (all), Running (root), Tokens, Cost (non-root).
  2. Column count = number of visible tiles, at most 4. When the header container is narrower than 352 px, only the first 3 show.
  3. Provisional figures keep the `~` prefix and "estimated" for assistive tech (as in the Stats rows).
- Tokens and Cost come from the same `CommandNodeStatsRow`s that the Stats tab uses (`command-rail-stats-rows.ts`); the header receives the
  list, it does not recompute. Root: Tokens only (cost lives in Stats). Non-root: Tokens and Cost where the record has them.
- Where there are no tiles at all (idle child, no session) the tile slot shows one dashed empty slot with a caption
  ("Details appear when a node is selected" / "Stats appear after the first turn"). The height stays fixed so the tabs never move.

### 4.2 States

| State | Pill (ptah-status) | Caption line | Tiles |
|---|---|---|---|
| Root idle | idle, "Idle" | Orchestrator, Anthropic, 4m ago | Delegated 0, Running 0 (muted) |
| Root running with delegated work | run, "Running" | Orchestrator, Anthropic, 4s ago | Delegated 4, Running 2 (tinted), Elapsed 12m 4s, Tokens ~48.2k |
| Root waiting for input | need, "Waiting for input" | Orchestrator, Anthropic | Delegated 3, Running 0, Elapsed, Tokens |
| Child session | run, "Running" | Child session, task first line | Elapsed, Tokens, Cost |
| Subagent | run, "Running" | Subagent, task first line | Elapsed, Tokens (no cost data) |
| CLI lane | done, "Completed" (or run) | CLI lane, task first line | Ran 6m 8s, Tokens ~92k, Cost ~$0.31 |
| No session | none | "Select a node on the stage to inspect it." | Empty slot caption |

The state mapping reuses `stateLabel()` for the word and maps `CommandWorkState` to `PtahStatus`:
running, starting to `running`; queued, idle, unknown to `queued`; awaiting input to `needs-review` (label "Waiting for input");
completed to `completed`; failed to `failed`; cancelled to `queued` with label "Cancelled". `ptah-status` replaces the lucide state icon in the header
(its glyph shape is the non-colour cue; `stateIcon()` stays for Work rows).

### 4.3 Tab bar

Restyle from the bordered glowing pill to a flat underline tab bar. The tab bar was the second source of "buttons that look alike":
an active pill reads as a pressed button. Underline tabs read as one control that switches views.

- 40 px high, padding-inline `--ptah-space-3`, bottom divider 1 px. Tabs share the width equally.
- Each tab: lucide 14 px icon (`Radio` Live, `ListChecks` Work, `ChartColumn` Stats, `Monitor` Display), the label (label role, 600), and a count badge.
- Active: base-content text and a 2 px `secondary` bar on the divider (radius 2 on the top corners). Inactive: muted text. Hover: 6% tint. No pill, no glow.
- Count badge: `span[ptahBadge count size="xs"]`. Work: tone `info` while anything runs, otherwise `neutral`. Display: `neutral`. No badge at zero.
- Below a 340 px bar width, labels hide except on the active tab. Roving tabindex, arrows, Home/End unchanged.

### 4.4 Component mapping (header)

| Element | Primitive |
|---|---|
| Container | `header` element kept; `container-type: inline-size` for the 4-tile breakpoint |
| Avatar | `ptah-provider-mark` / `ptah-monogram-tile` (as today) inside a 32 px tile |
| Title | `h2`, section-title role (kept, with `aria-describedby` to the kind chip and the state) |
| State pill | `ptah-status` appearance `pill` size `sm` |
| Kind chip | `span[ptahBadge]` appearance `outline` size `xs` + lucide icon |
| Tiles | `ptah-stat` `layout="tile"`. Verify it fits 48 px; if not, add `size="xs"` rather than a new component |
| Empty slot | Plain bordered `div` with hint type; no primitive. `ptah-state-panel density="compact"` is too tall for 48 px, so it is not used here |
| Tabs | Keep the hand-written `ptah-command-rail-tabs` (reason in its header comment) restyled; badges `span[ptahBadge count]` |

### 4.5 Tokens (header)

Spacing 12 / 8 / 4 only. Type: section-title (h2), label (pill), caption (kind chip, tiles label, age), tile value 1rem/1.5rem 600
(section-title size at weight 600 with `tabular-nums`; no new role). Radius: tiles and avatar `--ptah-radius-control`, pills `--ptah-radius-pill`.
Tile fill: `bc` at 6% (8% tint rule below). Icons 12 px in tiles, 14 px in tabs and pills.

### 4.6 Accessibility (header)

- `h2` carries the node label. Its description lists kind and state.
- Each tile is `role="group"` with an accessible name "Delegated: 4", so assistive tech reads "name: value" once (the visible label and value are one unit).
- The avatar is `role="img"` with "Provider: Anthropic". A missing provider has no avatar name (no "unknown").
- State is word plus glyph shape plus colour; no meaning is colour only. The "tinted" running tile also has the word "Running".
- Updated age is visible text; the pill's `title` repeats it.
- No dashes: missing values are not rendered, so there is no "not available" text to announce.

### 4.7 Narrow layout

The rail is 360 to 450 px; stacked (container 720 px or less) it fills the container width, up to about 520 px. Tiles stay equal columns.
The header height and structure do not change. Below 352 px of header width the fourth tile hides.

### 4.8 Behaviours kept

Fixed header, tab bar and a single scroll region; header never scrolls or wraps; node label, kind, state, provider, elapsed and task all remain
visible (task now in the caption line); the root summary of delegated and running counts remains (as tiles); `Live` streaming status stays in the header (D16).

## 5. Contrast measured (WCAG 2.2 AA; both themes)

Token values from `ptah-glass` and `anubis-light`; computed in sRGB against the opaque `base-200` panel. Glass blur is not part of the measure,
so the panel's real alpha must stay at or above the existing glass tokens.

| Pair | Dark | Light | Need |
|---|---|---|---|
| base-content on base-200 | 14.05 | 14.21 | 4.5 |
| base-content-muted on base-200 | 11.70 | 5.39 | 4.5 |
| run ink on base-200 | 8.22 | 5.42 | 4.5 |
| done ink on base-200 | 9.49 | 5.09 | 4.5 |
| need ink on base-200 | 8.74 | 5.21 | 4.5 |
| err ink on base-200 | 7.54 | 5.47 | 4.5 |
| primary-content on primary (Narrate, Send) | 9.88 | 6.84 | 4.5 |
| secondary on base-200 (tab bar, live border; non-text) | 10.85 | 3.66 | 3.0 |
| ink on its own pill tint (dark 16%, light 8%): run / done / need / err | 5.84 / 6.57 / 6.18 / 5.52 | 4.85 / 4.57 / 4.68 / 4.83 | 4.5 |
| muted on neutral pill tint (8%) | 9.33 | 4.61 | 4.5 |
| run value on run tile tint (dark 14%, light 8%) | 6.11 | 4.85 | 4.5 |

Finding: the light theme tint must be 8%, not 14 to 16%, or `done` (4.09) and `need` (4.18) fall below 4.5. The prototype implements this as `--tint`.
The accent (listening) pill keeps its text in base-content in both themes because `secondary` text on light fails (3.66).

## 6. Missing primitives and proposals

| Need | Status | Proposal |
|---|---|---|
| Key chip | Missing | `kbd[ptahKbd]` and `ptah-kbd-hint` (keys + label); put in `badge/`; unit test + a11y spec |
| Stat tile at 48 px | Probably covered by `ptah-stat layout="tile"` | Verify; if too tall, add `size="xs"` to `ptah-stat` |
| Provider brand art in the avatar | `ptah-provider-mark` exists (the prototype uses a letter tile as a stand-in) | None |
| Meter as bars | Existing meter markup in the dock components | Restyle only |

## 7. Code changes per file (for planning)

| File | Change |
|---|---|
| `command-dock.component.ts` | Replace the five-area grid with: status bar, speaking strip, alert, composer, hints. Compute `primaryAction` and the voice pill model from mic, output and provider state. Remove the footer status text. Move keyboard map unchanged |
| `command-draft-composer.component.ts` | Becomes the composer frame: textarea auto-grow (2 to 6 rows), toolbar slot (left: mode chip, follow-up chip; right: buttons), failed-clip chips |
| `command-mic-controls.component.ts` | Becomes toolbar content: the primary mic/Done/Retry/Set up voice button, Cancel, mode chip. Remove the dot meter and the inline error and settings link (the alert in the dock owns them) |
| `command-voice-output-controls.component.ts` | Becomes the speaking strip: rendered only for `speaking`, `held`, `paused` (and queued speech); bars, caption, queue badge, Pause, Skip, Mute. Remove "Ptah voice" label and the always-on meter |
| `command-session-controls.component.ts` | Becomes the work group: session pill, Status and New icon buttons, Stop work only while `turnAbortable`; inline confirm replaces the group |
| `command-caption-strip.component.ts` | No visual change. The strip's sentence may reuse the same caption source |
| `command-rail-header.component.ts` | New template: avatar, title, state pill, caption line, tiles. New inputs: `metrics` (list of `{label, value, provisional, icon}`). Remove `row-*` fixed rows and the dash template. Height 7.5rem |
| `command-node-stats.component.ts` | Unchanged. Its rows are the source for header metrics (shared function in `command-rail-stats-rows.ts`) |
| `command-rail-tabs.component.ts` | Underline styling, tab icons, `ptahBadge count` tones. Remove the pill border and tint |
| `command-center-page.component.ts/.css/.html` | `.rail-header` height `7.5rem`; pass `metrics` into the header; session pill input for the dock |
| `libs/frontend/ui` | Add `ptahKbd` (and spec) |
| specs | Update dock, mic, output, session, header and tabs specs for the new DOM; add a spec for `primaryAction` (one primary per state) and the hidden-when-empty tile rules |

The page-level layout in `command-center-page.component.css` is owned by another agent right now; do not start before it lands.

## 8. Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Header height 7.5rem, not 7rem | stay 7rem with two-row tiles, 7.5rem, 8.5rem | a 48 px tile row replaces two 16 px rows; 120 px is the smallest height that keeps title, caption and a real tile | yes |
| Underline tabs replace the pill | keep pill, underline | user's complaint "buttons that look the same"; underline is the standard view switch | yes |
| Dock voice state uses `ptahBadge` with icon; node/session state uses `ptah-status` | one pill family | `ptah-status` has 5 inks only and cannot say Listening vs Speaking | yes |
| Stop work rests as outline danger, confirm is solid danger | solid at rest | solid red at rest is the loudest object while the user is trying to talk; the confirm step is where the solid danger belongs | yes |
| Task line stays in the header (caption line); provider name for non-root nodes moves to the avatar tooltip | drop task | the task tells what a worker is doing; it was row 4 | yes |
| Idle voice output controls are absent, not disabled | keep disabled | principle 2 and the feedback | yes |

## 9. Open questions for the user

1. The header grows by 8 px (7rem to 7.5rem) so the stat tiles can sit under the title. Is that acceptable, or must it stay at 7rem (then tiles would be 2 only)?
2. Tab bar: approve the underline style that replaces the glowing pill?
3. Mute is visible only while Ptah speaks (and as a "Muted" pill when muted); otherwise it is the shortcut `Ctrl+Shift+M`. Is that enough, or do you want a permanent mute button in the status bar?
