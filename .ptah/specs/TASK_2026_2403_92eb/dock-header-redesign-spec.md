# Command dock (voice-first) and rail header redesign, v2 (TASK_2026_2403_92eb)

Scope: the Command dock (bottom of the Command Center page) and the rail header. The tab bar keeps the v1 underline restyle.
Direction: D36 (user-confirmed): voice-first, the orb is the control, text is a small secondary control, one status line.
Behaviours D2, D3, D9, D35 are unchanged. Electron first. No Angular code here.
Prototype: `dock-header-prototype/index.html` (v2). Open it, use the state switchers, the theme and width toggles, "Show groups" and "Reduced motion".
Deep links for review: `index.html#state=speaking&theme=light&typing=1&menu=1&confirm=1&draft=1&narrow=1&h=needs`.

## 1. What changed from v1 and why

| v1 (rejected) | v2 | Why |
|---|---|---|
| Text composer was the centre; Narrate was a large yellow button in the toolbar | The orb is the centre and the only large control; the text field starts collapsed behind a keyboard icon | User: "focused on the text, inspired by main chat, not what I want" |
| Two pills (voice, session), Status, New, mode chip, hints row | One status line under the orb. Status, New and mic mode live in the ⋯ menu. Key hints are tooltips (and shown as plain text in the menu) | Dock was "busy" and "confusing" |
| Narrate primary while typing, Send not visible | While the field is open, **Send** is the only filled button; the orb stays the voice control | One primary per surface; Send must be visible when typing |
| Voice state was a pill, separate from the stage orb | One state model drives both the dock orb and the stage orb | Voice state split from the orb |
| Four stat tiles in the header | One hero tile (state) plus three stat badges | D35/D36 |
| `ptahKbd` primitive proposed for key chips | Dropped. No key chip row, so no new `ui` primitive | Chips are gone |

## 2. Layout

### 2.1 Dock, container over 560 px

```
┌ dock card (surface, radius 14, padding 12) ────────────────────────────────────────┐
│ [⌨]                                                                          [⋯]   │  corner buttons 36 px (ghost icon)
│        caption (right-aligned,        ┌────────┐       [Pause] [Skip] [Mute]       │
│        up to 3 lines)  ─────────────▶ │  ORB   │ ◀──── (only while Ptah speaks)    │
│                                       │ 76 px  │       [■ Stop work] (only while   │
│                                       └────────┘        work runs)                  │
│                                  Ready  Tap or Ctrl+Shift+Space to talk            │  ONE status line, role=status
│ ─ zone (hidden until typing or a draft exists) ─────────────────────────────────── │
│  Draft  "Compare the three providers…"  [Send] [✎] [✕]                             │
│  [ field …………………………………………………………… ] [Send]                                       │
└────────────────────────────────────────────────────────────────────────────────────┘
```

- Grid `1fr auto 1fr`, gap 16, horizontal padding 44 (clears the corner buttons), main row min height 128 px.
- Left column: caption (live words while listening, the sentence while Ptah speaks, `+N` queued). Right column: Pause/Skip/Mute while speaking, Stop work while work runs.
- The three groups stay as concepts and as DOM regions: **Mic** (orb, keyboard, mode in menu), **Voice output** (caption, Pause/Skip/Mute), **Work** (Stop work, confirm). "Show groups" in the prototype outlines them.
- Container query `max-width: 560px`: one column, orb first, then status line, caption, controls. Pause/Skip/Mute lose labels (icon only, tooltip stays). Dock card never exceeds the rail-less stage column.
- Heights: idle dock about 190 px (was 220 to 260 px in v1), typing open adds 52 px.

### 2.2 Rail header, 7.5rem (120 px), width 344 to 450 px

```
┌ header (padding 12, flat) ──────────────────────────────────────┐
│ [A] Ptah                                       (Orchestrator)   │  identity row 24 px
│ ┌───────────────┐ ┌─────┐ ┌───────┐ ┌───────┐                   │  tiles row 64 px, gap 8
│ │ ◌ Working     │ │ 3/5 │ │12m 4s │ │ 48.2k │                   │  grid: 2fr 1fr 1fr 1fr
│ │   3 agents    │ │Agents│ │Elapsed│ │Tokens │                   │
│ └───────────────┘ └─────┘ └───────┘ └───────┘                   │
├ tabs (2.5rem, underline): Live (1) | Work 4 | Stats | Display 2 ─┤
```

Arithmetic: 12 + 24 + 8 + 64 + 12 = 120 = 7.5rem. The height never changes with node kind, state or data. Missing stats are removed and the hero takes the freed width (grid columns follow the count). There are no dashes.

**Hero tile**: 32 px icon tile + state word (0.9375rem/600, state ink) + one short detail (0.6875rem, base-content). Radius 14, border state ink 45%, fill state ink at 8% (light) or 16% (dark) over base-200.
Words (max 10 characters so 125 px holds them): Idle, Starting, Working, Needs you, Done, Failed, Stopped. Details: "3 agents", "1 question", "Ran 6m 8s", "4m ago", "Exit 1, 2m ago".
Icons (lucide): Idle `Circle`, Working `LoaderCircle` (spins unless reduced motion), Needs you `MessageCircleQuestion`, Done `CircleCheck`, Failed `CircleAlert`, Starting `LoaderCircle`, Stopped `Square`.
**Not a button** (status is not a button). The pending question is reached through the dock orb (Needs you) and the Live tab badge.

**Three stat badges and why these three** (each from the existing header, Stats tab or `command-session-stats`: cost, tokens, agents, duration; node stats):

| # | Badge | Value | Why it earns a slot |
|---|---|---|---|
| 1 | Agents (`Users`) | `running/total`, e.g. `3/5`; the badge tints `run` while any run | The first question when work is delegated is "how many are active"; replaces the old Delegated/Running rows. Root only; for a child/lane it is hidden and the slot is freed |
| 2 | Elapsed (`Clock`; "Ran" when finished) | `12m 4s`, tabular | Tells running from stalled; was header row 4 |
| 3 | Tokens (`Hash`) | `48.2k`, `~` prefix and sr-only "estimated" when provisional | The running cost signal that is known for every node kind. Cost is not a fourth badge: it is often missing and costs width; it moves into the badge tooltip and stays in the Stats tab. For a CLI lane or a child that reports cost and not tokens, **Cost** (`Coins`) replaces Tokens |

Rejected as badges: pending requests (already in the hero detail, the dock orb and the Live tab count), files (not in the header data today; would need new plumbing), updated time (hero detail).

Header states:

| State | Hero | Badges |
|---|---|---|
| Root idle | Idle, "4m ago" (idle ink) | Agents 0 (muted). Elapsed absent |
| Root working | Working, "3 agents" (run) | Agents 3/5 (run tint), Elapsed 12m 4s, Tokens 48.2k |
| Waiting for input | Needs you, "1 question" (need) | Agents 0/5, Elapsed, Tokens. Live tab count tinted `need` |
| Child session done | Done, "Ran 6m 8s" (done) | Ran 6m 8s, Tokens 92.4k, Cost $0.31 (three, no Agents) |
| Failed lane | Failed, "Exit 1, 2m ago" (err) | Ran 3m 2s, Tokens 12.1k |
| No session | Idle ink, detail "Select a node on the stage" | none (hero spans the row) |

Identity row: provider mark 20 px (`ptah-provider-mark`; monogram tile if unknown), `h2` label (task line for child, subagent and lane nodes, full text in `title`), kind chip `ptahBadge` outline `xs`.

## 3. The orb (dock) and every state

Size: core 76 px (target well above 44), ring field 112 px. It is a `button` with `aria-keyshortcuts="Control+Shift+Space"` and an `aria-label` that repeats the status ("Listening. Tap again when you are done"). The stage orb (`ptah-command-scene`) gets the same `orbState` and keeps its 3D look; the dock orb is a 2D element so the dock works when the canvas is unavailable.

Colour language: **gold = you** (listening, transcribing, draft), **blue = Ptah** (speaking, working), orange = needs attention, red = error, neutral = idle. Colour is never the only signal: each state has its own glyph, motion shape and word.

| State | Source (priority, first match wins) | Visual | Glyph | Word (status line) | Tap or Ctrl+Shift+Space |
|---|---|---|---|---|---|
| Error | `voiceError` or send error | Dashed red ring, no motion | `MicOff` | "Microphone blocked. Tap to retry" + alert row with settings link | Retry |
| No voice | provider missing | Dashed orange ring | `MicOff` | "Voice not set up. Tap to open Voice settings" + alert | Open Voice settings |
| Needs you | `pendingInput` set | Solid 3 px orange ring, slow nudge | `MessageCircleQuestion` | "Ptah needs you. 1 question waiting" | Jump to the pending card |
| Listening | mic `narrating`, `ptt-held`, `hands-free-listening` | Two gold ripples; reach and a halo follow the input level (`inputLevel`) | `Mic` | "Listening. Tap again when you are done" | Finish (tap mode) |
| Transcribing | mic closed and `draft.pendingClips > 0`, or `sending` in tap mode | Rotating dashed gold arc; `aria-busy` | `TextCursorInput` | "Transcribing. Turning your words into text" | Disabled (no action) |
| Speaking | output `speaking`, `held`, `paused` | Blue equaliser bars inside the core, two slow outward rings. Held/paused freezes the animation | `AudioLines` (bars replace it) | "Ptah is speaking" / "Voice paused" | Talk: Ptah holds its voice (D3), then listening |
| Working | session `running` or `starting` with no speech | Blue dashed track, one orbiting dot per agent (max 4) | `Activity` | "Working. 3 agents. Tap to add a follow-up" | Dictate a follow-up (never aborts) |
| Idle | otherwise | Hairline ring, 4 s breathing | `Mic` | "Ready. Tap or Ctrl+Shift+Space to talk" | Start listening |
| Draft ready | idle plus non-empty draft | Idle orb; status word in gold | `Mic` | "Draft ready. Send it, or tap to add more" | Narrate more (adds to the draft, D3) |

Transcribing and "draft ready" are not new store states: derive them in a pure `orbStateOf()` (section 6). Speaking while work runs shows the speaking orb; the status detail says "3 agents still working" and Stop work stays visible.
Reduced motion (`prefers-reduced-motion` and the prototype toggle): all animation off; shapes still differ (solid double ring = listening, dashed ring = transcribing, two static rings plus bars = speaking, dots on dashed track = working).

## 4. Dock elements

- **Status line** (`role="status"`, `aria-live="polite"`, the only live region of the dock): bold state word in the state ink plus one muted detail. It replaces the old mic status, session status, voice pill and session pill.
- **Corner buttons**: ⌨ (`Keyboard`, `aria-expanded`, `aria-controls`) toggles the typing zone; ⋯ (`Ellipsis`, `aria-haspopup="menu"`) opens the menu. 36 px ghost icon buttons, tooltips on hover and focus.
- **⋯ menu**: group **Session** ("Ask Ptah for status" `Activity`, "New session" `Plus`), group **Microphone mode** (radio: Tap to narrate `Mic` default, Push to talk `Hand`, Hands-free `AudioLines`). Shortcuts appear as plain muted text on the item, not chips. While listening or transcribing the radios are `aria-disabled` and a note explains why (as today). Esc closes and returns focus to ⋯.
- **Typing zone** (collapsed, no height when closed): textarea (1 row, grows to 4), **Send** (filled primary, the only filled button in the dock). While work runs the placeholder reads "Add a follow-up. It never interrupts the work.", the button reads "Send follow-up" and a hint line says "Sent as a follow-up. Your work keeps running." Enter sends, Shift+Enter adds a line, Esc collapses (the draft is kept and the ⌨ button shows a dot).
- **Draft row** (collapsed field plus non-empty draft): "Draft" tag, one-line preview, **Send** (primary), Edit (opens the field), Discard. Voice and typing write into the same editable draft (D3). Failed clips keep Retry/Remove as today, shown as chips in this zone.
- **Voice output controls**: Pause/Resume, Skip, Mute (`ghost`, icon + label, `aria-pressed` on Mute). **Mute exists only while Ptah speaks** (D35). Muted state is shown in the idle detail ("Ptah's voice is muted") and via Mute pressed while speaking.
- **Stop work**: `outline` danger, only while work runs. Click replaces it with the inline confirm row ("Stop all work? 3 agents stop now. Your last message stays in the chat." [Keep working] [Stop work]); Keep working is focused; Esc keeps working and returns focus to Stop work (D9). Confirm uses `role="alertdialog"` with label and description.
- **Alert row**: `ptah-alert` compact, only for mic error, no voice provider, send failure ("Retry send"), pending question or approval ("Go to the request").

## 5. Interaction and keyboard map

| Key | Action |
|---|---|
| Ctrl/Cmd+Shift+Space | Orb action (table in section 3). Same as clicking the orb |
| Space | On the focused orb: same as click |
| Ctrl/Cmd+Shift+. | Pause or resume Ptah's voice |
| Ctrl/Cmd+Shift+S | Skip the reply |
| Ctrl/Cmd+Shift+M | Mute (only effective while Ptah speaks, as before) |
| Enter | In the typing field or draft: send. Shift+Enter: new line |
| Esc | Menu open: close. Confirm open: keep working. Listening: cancel (Undo toast as today). Typing: collapse |
| Arrow Up/Down | Move through menu items |

No new global shortcut is introduced. (Prototype tooltip texts for "Type a message" and "Ask Ptah for status" show no shortcut in the implementation unless the user wants one; the prototype labels them as proposals, see open question 2.)

## 6. Accessibility

- Standard applied: WCAG 2.2 AA (project states no other). Text 4.5:1 (1.4.3), non-text 3:1 (1.4.11), target at least 24 px (2.5.8); our targets: orb 76, corner buttons 36, small buttons 32.
- Roles: dock `role="group"` "Command dock"; status line `role="status"` (single polite live region); orb is a `button`; menu `role="menu"` with `menuitem` and `menuitemradio`; Stop confirm `role="alertdialog"`; alert row `role="alert"`; header hero `role="status"` with label "Working, 3 agents", stat badges `role="group"` with name "Agents: 3 of 5" (value and label read once).
- Every state has a word: the orb never relies on colour. The status line is the text label for the orb.
- Focus order: ⌨, ⋯, orb, caption (not focusable), Pause, Skip, Mute, Stop work (or confirm), typing zone (field, Send), alert action. DOM order matches this; the corner buttons come first so the layout can stay visual only. Focus ring: 2 px base-content, offset 2.
- The caption announcer stays the existing debounced one in `command-caption-strip`; the status line announces only state changes (not every sentence).
- Tooltips show on hover and keyboard focus and carry the shortcut; the accessible name is the label, with `aria-keyshortcuts` where a shortcut exists.
- Menu opened by the pointer or by Enter/Space; focus lands on the first item; Esc and outside click close; focus returns to ⋯.

### Contrast measured (sRGB, computed in the prototype session; state ink on its own tint: dark 16%, light 8%)

| Pair | Dark | Light | Need |
|---|---|---|---|
| base-content / base-200 | 14.05 | 14.21 | 4.5 |
| muted text / base-200 (status detail, labels) | 11.70 | 5.39 | 4.5 |
| Hero word, ink on its tint: run, done, need, err, idle | 5.84, 6.57, 6.18, 5.52, 7.61 | 4.85, 4.57, 4.68, 4.83, 4.85 | 4.5 |
| Hero detail, base-content on the tint (all states) | 9.1 to 10.3 | 12.6 to 12.8 | 4.5 |
| Status word, ink on base-200 (run, need, err, "you") | 8.22, 8.74, 7.54, 10.85 | 5.42, 5.21, 5.47, 5.63 | 4.5 |
| Stat badge value / label on its tile (6% fill) | 11.91 / 9.91 | 12.65 / 4.80 | 4.5 |
| Stat label on the run-tinted Agents tile | 8.30 | 4.82 | 4.5 |
| Need count badge, ink on tint | 6.18 | 4.68 | 4.5 |
| Orb glyph and ring, ink on core fill (non-text): run, need, err, "you" | 5.57, 5.88, 5.28, 6.83 | 4.19, 4.06, 4.11, 4.38 | 3.0 |
| Active tab underline ("you" ink) / base-200 | 10.85 | 5.63 | 3.0 |

Reasoning for light theme: state inks are tuned to about 5:1 on base-200, and each loses about 0.5 to 0.9 when placed on its own tint. At 16% tint (the dark value) `done` falls to 4.09 and `need` to 4.18, below 4.5, so the light theme **must use an 8% tint** (`done` 4.57, the minimum). Anywhere the state word sits on a tint (hero tile, confirm row, alert row) uses `--tint` 8% light, 16% dark. Secondary detail text in the hero uses base-content, not muted, because muted on tint would drop to about 4.4 in light. The listening ink in light is a darker gold (`#75570a`, 5.63 on base-200) because the theme's `secondary` is 3.66 and cannot carry text; the implementation derives it from `secondary` darkened, or adds one token `--ptah-state-you` (open question 3). Light-theme muted label on the stat tile is 4.80, within 0.3 of the floor: do not lower the tile fill below 6% base-content.

## 7. Mapping to existing components and primitives

| Element | Existing | Notes |
|---|---|---|
| Dock card | existing dock host surface | unchanged radius/padding |
| Orb | **new** `ptah-command-orb` (command-center lib, not `ui`) | domain widget; uses lucide icons, tokens; no `ui` primitive fits |
| Corner buttons | `ptahIconButton` variant `ghost`, `ptahTooltip` | |
| ⋯ menu | `ptah-native-dropdown` + `ptah-native-option` (as the mode chip uses today) | `panelRole` accepts listbox or null; the menu needs `role="menu"`: pass `null` and set the roles on the content, or add `'menu'` to the union (open question 4) |
| Mic mode radios | `ptah-native-option` with `role="menuitemradio"` | |
| Pause, Skip, Mute | `ptahButton` ghost `size="sm"`, icon + label | existing `command-voice-output-controls` |
| Stop work | `ptahButton` outline danger `size="sm"`; confirm `ptah-inline-confirm tone="danger"` | existing |
| Send, draft Send | `ptahButton variant="primary"` | one filled button |
| Textarea | `textarea[ptahTextarea]` | |
| Alert | `ptah-alert` compact | existing |
| Header hero | header-local markup using tokens (no `ui` equivalent; `ptah-status` is a pill) | `ptah-status` stays for node state elsewhere |
| Stat badges | `ptah-stat layout="tile"` with `tone` (`info` when Agents run), `valueWeight`, `accessibleValue`, small icon | verify 64 px fit; fallback is header-local tile |
| Kind chip, tab counts | `ptahBadge` | |
| Provider mark | `ptah-provider-mark` / `ptah-monogram-tile` | |
| Tabs | existing hand-written `ptah-command-rail-tabs`, underline style | unchanged from v1 spec |

No new `@ptah-extension/ui` primitive is required (v1's `ptahKbd` is dropped).

## 8. Code changes per source file (file-disjoint batches)

**Batch A: dock (command-center components)**

| File | Change |
|---|---|
| new `command-orb-state.ts` (+spec) | pure `orbStateOf({micState, micMode, voiceOutputState, sessionStatus, pendingClips, pendingInput, voiceError, provider})` returning the table in section 3 plus the status word/detail strings; one test per row and priority |
| new `command-voice-orb.component.ts` (+spec) | the orb button, rings, bars, satellites, `inputLevel` and `agents` inputs, reduced-motion handling, `aria-label` from state |
| `command-dock.component.ts` | new template: corners, 3-column main grid, status line, alert, confirm, zone. Remove five-area grid, footer status text, two pills. Keep the keyboard handler (add Esc rules in section 5) |
| `command-mic-controls.component.ts` | shrinks to the mode menu content and the orb event wiring; remove the Narrate/Done/Cancel buttons, dot meter and inline error and settings link |
| `command-draft-composer.component.ts` | becomes the collapsed zone: draft row and field; auto-grow 1 to 4 rows; failed-clip chips; `followUp` placeholder and button label |
| `command-voice-output-controls.component.ts` | rendered only for `speaking`, `held`, `paused`; Pause, Skip, Mute; no label or meter |
| `command-session-controls.component.ts` | Stop work and confirm only; Status and New move to the menu (events unchanged) |
| `command-caption-strip.component.ts` | no visual change; its sentence feeds the left column |
| specs | update dock, mic, draft, output, session specs |

**Batch B: rail header and tabs**

| File | Change |
|---|---|
| `command-rail-header.component.ts` (+spec) | new template: identity row, hero, `ptah-stat` badges; new input `metrics` (list of `{key, label, value, provisional, icon, tone}`), max 3; height `7.5rem`; remove fixed `row-*` and dash template |
| `command-rail-stats-rows.ts` (+spec) | add `headerMetrics(node, sessionStats, now)` that picks Agents, Elapsed, Tokens or Cost per node kind with the hide-if-missing rule |
| `command-rail-tabs.component.ts` (+spec) | underline style, tab icons, `ptahBadge` counts (`need` tone on Live while a question waits) |
| `command-center-page.component.ts/.css/.html` | `.rail-header` height `7.5rem`; pass `metrics`; pass `orbState`, `agents` into the dock. Owned by Batch B alone; Batch A does not touch the page files |

**Batch C (optional, scene)**: `scene/command-scene.component.ts` accepts the richer `orbState` for the 3D orb colours. Not needed to ship the dock; its own batch.

Batches A and B touch disjoint files except the page, which only Batch B edits (it also passes the dock inputs). Batch A therefore needs Batch B's page change to wire `orbState`; order: A then B, or B with a stub input.

## 9. Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Dock orb is a 2D widget in the command-center lib, scene orb mirrors it | make the 3D scene orb the control | Scene may be unavailable (`canvasUnavailable`); dock must always work; the store already exposes `voiceState` | yes |
| Gold = you, blue = Ptah | one accent for all voice | Needs to separate "my input" from "Ptah" with two inks; each state also has glyph and motion | yes |
| Hero is not a button | clickable hero to open the question | Status is not a button; the orb and Live tab carry the action | yes |
| Cost is not a header badge | cost as the fourth | Often missing; width; kept in tooltip and Stats | yes |
| Menu shortcuts shown as muted text | none | The menu is the one place a hint costs no space | yes |
| Header height 7.5rem | 7rem | 64 px tile row needs it (arithmetic in 2.2) | yes |

## 10. Open questions for the user

1. Header badges: Agents, Elapsed, Tokens (Cost replaces Tokens when only cost exists). Keep, or prefer Cost always shown?
2. Do you want shortcuts for "Type a message" (the prototype tooltip says Ctrl+Shift+T) and "Ask Ptah for status" (Ctrl+Shift+I)? They are proposals; v1 had no shortcut for either.
3. Light-theme listening ink: derive a darker gold from the theme or add a token `--ptah-state-you`?
4. Should `ptah-native-dropdown` get a `'menu'` panel role (small change in `libs/frontend/ui`) or should the dock set roles on its own content?

## Lane-introduced constraints

- `[lane-proposed]` Typing and draft zone is collapsed by default and the only filled button is Send.
- `[lane-proposed]` Mute exists only while Ptah speaks (from D35, restated).
- `[lane-proposed]` Light tint 8%, dark 16% for any state ink on a tint.
- `[lane-proposed]` Shortcuts for Type and Status (question 2).
