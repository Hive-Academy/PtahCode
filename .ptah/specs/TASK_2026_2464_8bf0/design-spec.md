# Design Specification — Settings › Providers, grouped vendor cards

TASK_2026_2464_8bf0 · `design` phase · 2026-12-13
Surface: Electron renderer, `apps/ptah-extension-webview`, Settings › Providers › Connections.

Every rule below carries a tag: `user-requested`, `project-rule` or `lane-proposed`.
The `lane-proposed` rules are collected again in `## Lane-introduced constraints` so a later
gate can strip any of them without unpicking the rest.

---

## 1. Audience and goals

| Audience | What they come to do | What today blocks them |
| --- | --- | --- |
| Owner of a workstation setting up Ptah | Connect a vendor; see at a glance which of its two connections is ready | Six flat rows repeat the vendor name; the two Claude rows look like two unrelated providers |
| Returning user repairing one connection | Find the broken connection and act on it in one click | The status is readable, but the card face says "API key" four times, so the one fact that changed is buried |
| Onboarding "ready" step (≈400 px) | Confirm a connection without leaving onboarding | Same page, far less width |

Goals, in priority order:

1. `user-requested` One card per vendor, vendor identity in the header, one sub-card per connection.
2. `user-requested` Each fact stated once on a card face.
3. `user-requested` Real brand marks, never a borrowed one.
4. `project-rule` Nothing in `parity-inventory.md` marked `keep` is lost (status spine, sign-in
   gating, drawers, focus order, ARIA).

---

## 2. Current-state evidence

Captured by the `plan` phase in `screens/`, both themes at 1200 / 800 / 560 px, plus
`screens/cards-inventory-before.json`. I opened `providers-cards-dark-1200-before.jpg`,
`providers-cards-light-800-before.jpg`, `providers-cards-light-560-before.jpg`,
`providers-drawer-dark-1200-before.jpg` and `providers-lanes-light-1200-before.jpg`.

| # | Observed | Evidence |
| --- | --- | --- |
| E-1 | Eight flat cards, one per connection, each with the vendor name on its own row. Order: Claude (API), Claude (subscription), Antigravity (API), Antigravity (subscription), Codex (API), Codex (subscription), GitHub Copilot, Kimi Code | `cards-inventory-before.json`; `providers-cards-dark-1200-before.jpg` |
| E-2 | **No card shows a logo.** All eight report `hasSvg: false` and draw a two-letter tile. Claude (API) and Codex (API) both read "CA"; Claude (subscription) and Codex (subscription) both read "CS" | `cards-inventory-before.json`; CARD:210-215 |
| E-3 | In the same screenshot the **Lanes table one section below draws correct marks** for Codex, Antigravity, Grok, Kimi, Claude and Cursor: a small monochrome glyph in `currentColor` immediately before the lane name, no tile, no color fill | `providers-lanes-light-1200-before.jpg` |
| E-4 | On the Claude (API) card face "API key" appears **four times**: provenance "API key · Used by 0", status "Needs API key", action "Add API key", badge "API key". Antigravity (API) and Codex (API) repeat all four | `providers-cards-dark-1200-before.jpg`; task-description §4.2 A1-A4 |
| E-5 | "No key saved" and "No key stored" both ship: the Antigravity (API) card says "No key saved", the Claude (API) drawer says "No key stored" in its subtitle, its block heading and its field placeholder | `providers-cards-dark-1200-before.jpg`; `providers-drawer-dark-1200-before.jpg` |
| E-6 | At 800 px the Settings sidebar stays, so each card is ≈365 px and the card is **already in its narrow layout**: status, action and badge wrap below the provenance line | `providers-cards-light-800-before.jpg`; A-29, CARD:177-187 |
| E-7 | At 560 px the sidebar drops; the card is ≈370 px, so the same narrow layout holds | `providers-cards-light-560-before.jpg` |
| E-8 | Spine: an amber bar on the start edge of a card that needs attention. The dot sits left of the status label. Color is on the dot, spine and badge only; status text is plain `base-content` | `providers-cards-dark-1200-before.jpg`; N-08, CARD:96-97 |

What is wrong, stated as design problems:

- **P-1 Identity is absent.** A two-letter tile is not a logo, and two of four tiles collide. The
  app already solves this one section below (E-3), so the fix is to adopt a treatment the product
  already ships, not to invent one.
- **P-2 The vendor name is the loudest word on six rows and carries no information**, because the
  rows sit adjacent and sorted by vendor. The discriminator — API or Subscription — is the quiet
  part of a parenthesis.
- **P-3 The face has four places that may each state the credential type**, so repetition is the
  default outcome rather than a slip. A layout that keeps four such places will drift back.

---

## 3. Layout and hierarchy

### 3.1 The one structural idea

A vendor group is **one card containing recessed sub-cards**, not a card containing cards.
The group card is the raised plane (`base-200`); each connection sits in a **well** cut into it
(`base-100`, the page's own fill). Nesting therefore reads as *subtraction*, and adding a level
removes weight instead of adding it. Today's flat card is also `base-200` on a `base-100` panel,
so a sub-card is quieter than the card it replaces, not louder.

```
┌─ group card ─ .ptah-card, variant=card, bg base-200, radius 12, pad 12 ───┐
│  ◐ Claude                                                 [header row]   │   40 px row, no tab stop
│  ┌─ sub-card ─ variant=inset, bg base-100, radius 8, pad 12 ───────────┐  │
│  ▌ API                      ● Needs key   Add key                      │  │   spine = this connection
│  ▌ Pay-as-you-go · Used by 0                                           │  │
│  └────────────────────────────────────────────────────────────────────┘  │
│                            ← 8 px gap, no divider, no indent →           │
│  ┌─ sub-card ────────────────────────────────────────────────────────┐   │
│  ▌ Subscription             ● Sign-in required   Sign in   [3 connected] │
│  ▌ CLI sign-in · Used by 3 · Used for: Main agent, Memory curator       │ │
│  └────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────┘
```

### 3.2 Keeping two levels from becoming two levels of noise (`lane-proposed`)

Five explicit choices, with the value and its source:

| Choice | Value | Source | Why it stays quiet |
| --- | --- | --- | --- |
| Group fill | `--ptah-card-bg` = `oklch(var(--b2))` | `ptah-tokens.css:408` | The same fill today's single card already uses |
| Sub-card fill | `--ptah-card-bg-inset` = `oklch(var(--b1))` via `variant="inset"` | `ptah-tokens.css:410`; `surface-card.component.ts:137` | Darker than its parent in dark mode, lighter in light mode — a recess, never a second raised tile |
| Sub-card border | `border="faint"` → `--ptah-card-border-faint` = `color-mix(in oklch, oklch(var(--bc)) 10%, transparent)` | `ptah-tokens.css:413`; `surface-card.component.ts:158` | Half the weight of the group's own `--ptah-card-border` (`b3`), so the inner edge never competes with the outer one |
| Sub-card radius | `--ptah-card-radius-inset` = `0.5rem` inside the group's `0.75rem` | `ptah-tokens.css:419,423` | Concentric; an inner radius equal to the outer one reads as a sticker |
| Indentation | **none** — sub-cards are full-bleed inside the group padding | this spec | An indent would cost 12-16 px of the 400 px floor (N-06) and the fill step already carries the nesting |
| Vertical rhythm | group padding `--ptah-card-padding-sm` = `var(--ptah-space-3)` = 12 px; gap between sub-cards `--ptah-space-2` = 8 px; gap header→first sub-card `--ptah-space-2` = 8 px | `ptah-tokens.css:11-13,424` | Inside the group the gaps are tighter than the 12 px between group cards in the grid, so the group binds visually before the list does |
| Divider between sub-cards | **none** | this spec | The 8 px gap plus two fills already separate them; a rule would be a third separator doing the work of the first two |

Net height cost of grouping, at 1200 px: a group of two is one 40 px header row plus 8 px, i.e.
**+48 px per vendor**, against −3 duplicate vendor names and −1 card border. Three groups cost
≈144 px and remove six repeated vendor words.

### 3.3 The group header (`user-requested` structure, `lane-proposed` values)

One row, 40 px min-height, `items-center`, three slots:

| Slot | Content | Type ramp | Source |
| --- | --- | --- | --- |
| 1 | `ptah-provider-mark` at `size="md"` — a 32 px box holding a 24 px mono glyph in `currentColor`, `aria-hidden` | n/a | `provider-mark.component.ts:86-97`; R-08 AC2; F-06 |
| 2 | Vendor word only: "Claude", "Antigravity", "Codex" | `text-sm font-semibold leading-snug text-base-content` — identical to today's name line | CARD:220; R-02 AC1, AC3 |
| 3 | *(empty)* | — | D-13: **the header carries no status** |

**What the header carries, given it has no status (`project-rule` D-13, R-17 AC2):**
identity only — the mark, the vendor word, and the group's accessible name. Nothing else. A
summary chip ("1 of 2 ready", "2 connections") is explicitly rejected: it would either hide a
blocked connection behind an aggregate or re-state a fact the sub-cards already carry, which is
outcome 1 in reverse. The header is therefore the quietest row in the group, which is also why it
can afford to be the only row carrying the vendor name.

Header gap: `--ptah-gap-inline` = `var(--ptah-space-2)` = 8 px between mark and word
(`ptah-tokens.css:20`), matching the Lanes table's mark-to-name rhythm (E-3).

### 3.4 The sub-card face

Unchanged from today's card face except for the two approved removals and the label. The grid
(`CARD:126-172`) is reused verbatim:

| Region | Today | In a sub-card | Parity row |
| --- | --- | --- | --- |
| Avatar column | initials tile | **removed** — the mark is in the header | A-16, approved |
| Name line | `credentialLabels(id)?.name ?? connection.name` = "Claude (API)" | **"API"** / **"Subscription"** | A-15 (move), R-03 |
| Provenance line | native credential, else source, else last-connected, else modality | unchanged text rules, wording per Audit A | A-17 |
| "Used by N" / "Used for:" | as today | unchanged | A-18, A-19 |
| Auth-modality badge | "API key", "CLI", "ChatGPT" … | **removed on the six paired sub-cards**; single cards keep it | A-20, approved |
| "N connected" badge | Claude CLI only | kept, on the Claude "Subscription" sub-card | A-21 |
| Status dot / warning icon + label | as today | unchanged, **per sub-card** | A-22 |
| One inline repair action | as today | unchanged, **per sub-card** | A-23 |
| Blocked-main line | full-width row | unchanged, full width of the sub-card | A-24 |
| Sibling key hint | third line on a CLI card | unchanged, on the "Subscription" sub-card of Antigravity and Codex | A-25 |
| Scope row | renders only when `scope` is bound (not bound today) | inputs unchanged | A-26 |
| Whole card is a drawer trigger | `data-testid="provider-card-details-trigger"` | unchanged, one per sub-card | A-27, A-30 |
| Tooltip | state copy, provenance, overflow usage | unchanged | A-28 |

Because the avatar column disappears, the sub-card's grid drops to two columns
(`minmax(7rem,1fr) minmax(0,auto)`), returning the 32 px + 8 px the avatar used — which is what
pays for the group's own 12 px padding at the 400 px floor.

**How P-3 is made structurally impossible (`lane-proposed`).** The sub-card face has **three
always-available** authored slots that may name a credential fact — status label (C1),
provenance (C2), inline action (C3) — plus **two conditional full-width rows** that the earlier
revision of this section failed to count:

| Row | When it renders | What it may say | Rule |
| --- | --- | --- | --- |
| **C4 — blocked-main line** (A-24, `S-19`) | only when the selected route is blocked | "Main agent · Needs attention · {status label}" — and while it renders it is the **single owner** of the status label, so C1 shows no second copy | R-14 AC7 |
| **C5 — sibling key hint** (A-25, `K-31`) | only when every `G-19` precondition holds | the saved-key sentence, the method and the full target name; never a key state and never the status label | `G-19`, Q-08 |

Neither conditional row may restate what C1, C2 or C3 already says, and C4 does not *add* a slot
for the label — it *moves* ownership of it. The state matrix M-01…M-13 assigns an owner to each
fact in each state.
The fourth slot that caused E-4, the modality badge, no longer exists on a paired sub-card, and
the vendor word that caused P-2 exists once per group rather than once per connection. The
sub-card label itself states the modality (R-14 AC2), so the former badge has no content left to
carry.

### 3.5 Single-connection card (`user-requested`)

A vendor with one connection keeps **one card, no group header, no sub-card** (R-04). It is
today's card, with two changes:

- the initials tile becomes `ptah-provider-mark` where art exists (A-16, approved);
- the auth-modality badge **stays** (A-20 applies to paired sub-cards only).

A single card therefore keeps its full name on the name line ("GitHub Copilot", "OpenRouter",
"Kimi Code"), because no header above it carries the vendor word.

### 3.6 Grid and page chrome

Unchanged: one `Connections` heading, the "N configured" and "N available in catalog" pills, the
filter field, the "Connect provider" button, then one `ptahCardGrid variant="wide"` holding group
cards and single cards side by side (A-01, A-31…A-37). The grid gap stays as today; a group card
is simply a taller grid item.

---

## 4. Component and token choices

Every value traces to an existing component, token or documented pattern. **No new token, no new
color scale, no new card recipe.**

| Element | Component / class | Resolved value | Source |
| --- | --- | --- | --- |
| Group card | `ptah-surface-card` `variant="card"` `density="compact"` `tone="neutral"` `[spine]="false"` | `.ptah-card` recipe; padding `--ptah-card-padding-sm` = 12 px | `surface-card.component.ts:137-161`; `ptah-card.css:9-22,86` |
| Sub-card | `ptah-surface-card` `variant="inset"` `density="compact"` `border="faint"` `[tone]="cardTone()"` `[spine]="cardSpine()"` | fill `b1`, radius 8 px, padding 12 px | `surface-card.component.ts`; `ptah-tokens.css:410,423` |
| Sub-card padding override | existing `--ptah-card-padding-sm: var(--ptah-space-2)` override already in the card component | 8 px | `provider-connection-card.component.ts:123-125` |
| Status spine | `.ptah-card-spine`, width `--ptah-card-spine-width` = `0.25rem`, offset `--ptah-card-spine-pad` = `1.25rem` | 4 px bar | `ptah-tokens.css:449-450`; `ptah-card.css` |
| Spine tone | `--ptah-card-tone-warning` = `oklch(var(--wa))`, `-success` = `oklch(var(--su))`, `-error` = `oklch(var(--er))`, `-neutral` | per `connectionCardTone()` | `ptah-tokens.css:453-465`; `provider-connection-card.state.ts` |
| Brand mark | `ptah-provider-mark` `size="md"`, `[providerId]`, `[fallback]` | 32 px box, 24 px glyph, `currentColor`, `aria-hidden` | `provider-mark.component.ts:66-98` |
| Status dot | `h-2 w-2 rounded-full` + `dotClass()` (`--state-ink-*`) | 8 px | CARD:284-287; `styles.css:436+`; tailwind.config `--state-ink-*` |
| Warning icon | `lucide-angular AlertTriangle`, `h-3.5 w-3.5`, `text-warning` / `text-state-need` | 14 px | CARD:275-282 |
| Inline action | `ptahButton variant="ghost"`, height `--ptah-control-h-xs` = `1.5rem` | 24 px visual, 32 px hit target via existing `inlineActionClass` | `provider-connection-card.component.ts:150-156`; `ptah-tokens.css:32` |
| Badges | `ptahBadge`, `appearance="outline"` for the modality badge | unchanged | CARD:331-344 |
| Name / sub-card label | `text-sm font-semibold leading-snug text-base-content` | 14 px | CARD:220 |
| Provenance, status, action text | `text-xs leading-snug`, `text-base-content-muted` for provenance, `text-base-content` for status | 12 px — the N-07 floor, not below it | CARD:228,268; N-07 |
| Focus ring | `focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-base-content` | 2 px | CARD:201; N-07, F-17 |
| Group gaps | `--ptah-space-2` = 8 px, `--ptah-space-3` = 12 px | | `ptah-tokens.css:11-13` |

### 4.1 Brand mark per surface (`user-requested`)

Marks render through `ptah-provider-mark`, which resolves `PROVIDER_BRAND_SLUGS` →
`PROVIDER_BRAND_ART`, then `PROVIDER_MARKS`, then the `fallback` lucide glyph
(`provider-mark.component.ts:112-129`). The design needs **no new art** (R-09): the three vendor
marks all exist already.

| Surface | `providerId` passed | Art resolved | Source |
| --- | --- | --- | --- |
| Claude group header | `anthropic` | `PROVIDER_ART_ANTHROPIC` (CC0-1.0) | §6.1; `brand-slugs.ts:75`; vendored art line 19 |
| Antigravity group header | `antigravity-cli` | `antigravity-google` (MIT) | §6.1; `brand-slugs.ts:87` |
| Codex group header | `openai-codex` | `codex` (brand-use, nominative; Q-05 approved) | §6.1; `brand-slugs.ts:102` |
| GitHub Copilot single card | `copilot-cli` | `github-copilot` (MIT) | `brand-slugs.ts:104` |
| Kimi Code single card | `kimi-cli` | `moonshot` (MIT) | `brand-slugs.ts:97` |
| OpenRouter / Z.AI / Ollama / LM Studio single cards | own id | own vendored art | `brand-slugs.ts:92-99` |
| **Sakana** single card | `sakana` | **no entry → lucide `Bot` fallback** | §5 Missing logos; D-04, Q-02 |
| **Requesty** single card | `requesty` | **no entry → lucide `Server` fallback** | §5 Missing logos; D-04, Q-02 |
| Custom entries | entry id | lucide fallback by route kind (`Terminal` for a CLI route, `Server` for an endpoint) | `provider-mark.component.ts:62-64` |

Passing the **subscription** id for the Antigravity and Codex headers (rather than `gemini-api` /
`codex-api`) means the group header resolves correct art **through the existing table**, which is
why R-08 AC4 holds even before `PROVIDER_BRAND_SLUGS` gains the two API ids. Whether the table
also gains `codex-api` and `gemini-api` rows — needed for those ids on *other* surfaces — is an
architecture decision with a seven-file blast radius (`context.md`); this spec does not require it
for the group header.

**Making the fallback read as deliberate (`lane-proposed`).** A fallback glyph is a *stroke*
mark (lucide `Bot` / `Server` / `Terminal`, hand-inlined at `provider-mark.component.ts:28-44`)
while every real mark is a *filled* mark. Side by side the difference is already visible without
any extra styling: outline versus solid, at the same 24 px, in the same `currentColor`. The
design adds **no** tile, dimming or dashed box around the fallback — those would read as "broken"
rather than "no logo". The prototype shows a Sakana card directly beside a Kimi card so a reviewer
can check this contrast judgment.

### 4.2 Why no `ptah-brand-mark`

`ptah-brand-mark` (`brand-mark.component.ts`) draws a **tile** with a `bg-base-200` or white
backdrop and references the full `BRAND_MARKS` table. Two reasons it is not used here:
`N-05`/`R-24 AC2` forbid `BRAND_MARKS` in the eager settings route, and a tiled mark would
reintroduce exactly the boxed-avatar weight that A-16 removes. The Lanes table's untiled
treatment (E-3) is `ptah-provider-mark`, and this design matches it. (`project-rule` + `lane-proposed`.)

---

## 5. Interaction and state map

### 5.1 Sub-card states, driven by the matrix

The card face states, per state, exactly what columns **C1 (status label)**, **C2 (provenance)**
and **C3 (inline action)** of the `task-description.md` §7 state matrix allow — no more. The
design adds no fourth authored slot, so there is nowhere for a duplicate to live.

| Matrix | C1 status label | C2 provenance | C3 action | Spine tone | Dot |
| --- | --- | --- | --- | --- | --- |
| M-01 resolved / connected | "Connected", "Active", "Not checked" | "Key ••••1234 · Pay-as-you-go" (native) or source / last-connected | per S rows (often none) | neutral (no spine) | `--state-ink-done` / `-idle` |
| M-02 optional key, local server | per S rows ("Connected") | **"Local server"** — *no optional-key text*; D1 ("Local server · Optional key saved on this machine") is the one statement of the saved optional key | per S rows (none today) | neutral | `--state-ink-done` |
| M-03 no key | **"Needs key"** | *no key-state text* | **"Add key"** | warning | `--state-ink-need` |
| M-04 key unreadable | "Could not read the saved key." + warning icon | *no key-state text* | **"Retry"** | warning | warning icon, no dot |
| M-05 key status unavailable | "Check unavailable" | "Key status unavailable" | "Retry" | warning | `--state-ink-need` |
| M-06 credential rejected | "Credential rejected" | "Key ••••1234" | "Replace key" | error | `--state-ink-err` |
| M-07 not available on this host | "Not available on this host" | API: *no key-state text* → the line is empty. Paired Subscription: **the sign-in method alone** ("CLI sign-in" / "ChatGPT sign-in"), no key facts, no time. "Used by" hidden on both | none | neutral | `--state-ink-idle` |
| M-08 checking | "Checking…" | as the underlying key state | none | neutral | `--state-ink-run`, pulsing |
| M-09 Codex key not active | "Key not active" | "Key ••••1234" | "Activate key" | warning | `--state-ink-need` |
| M-10 key active in home, not saved in Ptah | "Key active, not saved in Ptah" | the payer only | "Save key" | warning | `--state-ink-need` |
| M-11 Codex active account confirmed | "Using active account" | the payer only | none | neutral | `--state-ink-done` |
| M-12 subscription, signed in | per S rows ("Connected", "Not checked") | **"CLI sign-in"** or **"ChatGPT sign-in"** | per S rows | neutral | `--state-ink-done` / `-idle` |
| M-13 subscription, sign-in required | **credential sign-in:** "Sign-in required" · **provider session:** "Sign-in checked on open" | the sign-in method, no state words | **credential sign-in:** "Sign in" · **provider session:** "Check again" | warning | `--state-ink-need` |

**M-13's branch is chosen by the session type, never by the label (`G-02`, `D-20`).** A connection
whose sign-in Ptah can start (`claude-cli`, `openai-codex`) takes the credential branch; a
provider-session connection Ptah cannot sign into (`antigravity-cli`, `copilot-cli`, `kimi-cli`)
takes the "Sign-in checked on open" / "Check again" branch and keeps the existing
`performExternalAuth(id, 'cli-check')` handler. The component must read the session type from the
connection, not infer it from the status string. **A static prototype cannot establish that
runtime gating**; `prototype/index.html` models the two branches with an explicit `session` field
and renders both (state switch → "M-13 … both repair branches"), which demonstrates the design
but proves nothing about the real predicate. The test phase owns that assertion.

Five consequences worth stating in design terms:

- **R-14 AC6 is a layout requirement, not only a copy one.** With the modality badge gone, the
  only place left for "CLI sign-in" / "ChatGPT sign-in" is the provenance line (C2). The
  provenance line must therefore lead with the sign-in method on every paired "Subscription"
  sub-card, in every state, *before* any last-connected or last-failed time — otherwise a
  timestamped state would silently drop a unique sign-in fact, which is an unapproved removal.
  Pattern: `{method} · {time or source} · Used by {n} · Used for: {names}`.
  **"Every state" includes M-07.** M-07 suppresses *key-state text* and "Used by"; a sign-in
  method is neither. On an unavailable paired Subscription the line therefore collapses to the
  method alone. Rendered proof, with timestamps present in the fixture and every hint withheld:
  `prototype/screenshots/dark-1200-m07-host-unavailable.png` — "CLI sign-in", "CLI sign-in",
  "ChatGPT sign-in" on the three Subscription sub-cards, empty on the three API sub-cards.
- **The blocked main route owns the status label; the cluster then does not repeat it**
  (`S-19`, R-14 AC7). When a sub-card shows the "Main agent · Needs attention · {label}" line,
  that line is the single visible owner of the label: the status cluster keeps the inline action
  and the "N connected" badge but renders no second copy of the label, and the warning icon on
  that line stands in for the status dot. This is exactly what the page does today
  (`screens/providers-cards-dark-1200-before.jpg`, `screens/cards-inventory-before.json`, where
  the Claude CLI card's whole status cell is `"Main agent · Needs attention ·\nSign-in required"`).
  The main-agent attention is announced **once**, inside the trigger's `aria-label` (§5.4, F-04).
- **Matrix rule 6 is visible in the design**: in M-04, M-05 and M-07 no slot shows "No key saved",
  "Needs key" or "Add key". An unreadable key offers **Retry**, never **Add key**.
- **N-08 holds**: color appears on the dot, the warning icon, the spine, the mark and the badges.
  Every status label is `text-base-content`.
- **The sibling key hint is gated, not decorative (`G-19`).** The hint line renders only when all
  of these hold: the API sibling holds a **saved, readable** key; a consumer that is not a system
  CLI lane uses the CLI connection; and, for `openai-codex` only, the sibling's Codex home uses
  the `chatgpt` account, is installed and is not busy (`antigravity-cli` has no home
  precondition). When any one fails there is **no line and no tab stop** — not a shortened line.
  Its sentence is K-31's: the saved-key statement, then the method, then the full target name
  ("A Codex (API) key is saved. Codex (subscription) still uses your ChatGPT sign-in." +
  "Open Codex (API)"). A rejected key (M-06) is still saved and readable, so M-06 does not
  withhold the hint; M-03, M-04, M-05, M-07, M-10 and M-11 do.

### 5.2 Group states

| Group state | Render | Rule |
| --- | --- | --- |
| Both sub-cards visible | header + 2 sub-cards | R-01 |
| **Filter matches one member** | header + **1 sub-card**, group form kept, no layout jump | D-06, R-06 AC5 — the header must not disappear and reappear while the user types |
| Filter matches no member | the whole group card is absent from the grid | A-33 |
| Page loading | the existing skeleton; no group chrome is drawn before data | A-35 |
| Partner genuinely absent (never configured) | header + 1 sub-card — an absent partner is not invented | A-06 |

A group with one sub-card is visually identical to a group with two minus the second well. It is
*not* collapsed into a single card: collapsing would reflow the whole grid on every keystroke.

### 5.3 Keyboard, focus and ARIA (`project-rule` + `lane-proposed` for the group name)

**The group header adds no tab stop** (R-21 AC3). The header is a `div` with a `<p>`, not a
button, not a disclosure, not a link. The group card is **not** interactive: `ptah-surface-card`
is used *without* `interactive` / `clickable` / `selectable`, so no `.ptah-card-activator` button
is created (`surface-card.component.ts:113-123`). Only the sub-cards are interactive.

Full Tab order for a group of two sub-cards, where the first has a repair action and the second
has an action plus a sibling key hint (row F-01, F-02):

The group order is **today's pair order — Claude, Antigravity, Codex** (A-05), with the group
holding the active connection leading the grid. Q-06 fixes the order *inside* a group only; it
never reorders the groups. The example below walks the Codex group, because the sibling key hint
belongs to Codex and Antigravity — **never to Claude**, which has no API sibling hint.

```
… page chrome: catalog hint BUTTON · filter input · Connect provider · [Connect Codex] · [Retry providers] · [Clear filter]
1. Codex group header                                    — NOT a tab stop
2. sub-card "API"      → trigger  (provider-card-details-trigger)
3. sub-card "API"      → inline action ("Add key")
4.                       (scope row — only when `scope` is bound; not bound today)
5. sub-card "Subscription" → trigger
6. sub-card "Subscription" → inline action ("Sign in" — credential branch; "Check again" on a provider session)
7. sub-card "Subscription" → sibling key hint link ("Open Codex (API)") — ONLY when G-19 holds
8.                       (scope row, when a hint shows it comes after the link)
9. Claude group header                                   — NOT a tab stop
10. … same shape, minus row 7: Claude has no sibling key hint …
→ then single cards, in registry order, each: trigger, inline action, [scope row]
```

The catalog hint is a **button** and is the first stop of the Connections section (F-01). The
prototype renders it as a button so the tab-order overlay can prove that leading stop
(`prototype/screenshots/dark-1200-tab-order.png`: 1 = "9 available in catalog", 2 = filter,
3 = Connect provider, then group headers marked "no tab stop"). When `G-19` withholds a hint the
hint adds **no** keyboard stop, because no line is rendered at all.

DOM order is the keyboard order; the design introduces no `tabindex` and no focus trap.

ARIA:

| Element | Attribute | Value |
| --- | --- | --- |
| Group card root | `role="group"` + `aria-labelledby` | points at the header `<p id="provider-group-{vendor}-name">`, so the accessible name is exactly the vendor word (R-22 AC2) |
| Group header mark | `aria-hidden="true"` | from `ptah-provider-mark` itself (R-22 AC3, F-06) |
| Sub-card host | `data-connection-id` | unchanged element, unchanged attribute (A-30, F-14) |
| Sub-card inner `ptah-surface-card` | `data-testid="provider-connection-card"`, `data-state` | unchanged (A-30) |
| Sub-card trigger | `data-testid="provider-card-details-trigger"`, `aria-label` | unchanged element and selector (A-30, F-04) |

`role="group"` is chosen over a list/listitem pairing because F-14 records that the grid has no
list role today; adding one around some grid children and not others would change the announced
structure of the whole Connections section. A named `group` adds the vendor context an
assistive-technology user loses when the sub-card label drops to "API".

### 5.4 Accessible names keep the full connection name (`project-rule` D-10, R-16)

The visible label is "API"; the accessible name stays "Claude (API)". Three places, each from
`CONNECTION_DISPLAY_NAMES` unchanged (N-03, R-05 AC1):

| Place | Accessible name | Mechanism |
| --- | --- | --- |
| Sub-card trigger | `"Claude (API): Needs key. Cannot run without one. Open connection details."` | `aria-label` on the existing trigger button, built from the full name — F-04 unchanged; only the *visible* name line shortens |
| Status | announced as part of the trigger's `aria-label` (it already contains the status and the state copy) | no separate live region is added; the status `<span>` stays plain text inside the card face |
| Inline action | `"Add key for Claude (API)"`, `"Sign in to Claude (subscription)"`, `"Retry reading the saved key for Antigravity (API)"` | `aria-label` on the action button — F-05 unchanged, wording per §4.1.1 (`stored` → `saved`) |
| Sibling hint link | `"Open Codex (API) connection"` | unchanged (F-07, HINT:130-132) |
| "N connected" badge | reads as "3 connected" inside the named group and the named trigger context | unchanged (A-21) |

So the full name is never on screen twice, and never absent from the accessibility tree. The
design requires that the component keep receiving the **full** name as an input and shorten it
only at the point of visible rendering — the short label is a presentation concern, not a data
change.

**The trigger's accessible name says each thing once.** Its shape is fixed at four parts:

```
{full name}: {status, without its trailing period}. {useful consequence}. [{Main agent needs attention.}] Open connection details.
```

- The consequence **does not repeat the connection name or the status** — the name is already
  the prefix and the status is already the second clause. "Claude (API) needs a key to run"
  becomes "Cannot run without one."; "Ptah could not read the saved key for Claude (API)"
  becomes "Cannot run until the saved key is read."
- Unique state detail survives the shortening. M-10 keeps "The key is active in your home
  directory but is not saved in Ptah."; M-11 keeps "Runs on the API account already active in
  Codex."; the provider-session branch of M-13 keeps "Ptah checks this sign-in when the session
  opens."
- M-04's status already ends in a period, so the trailing period is stripped before the
  separator is added — never `key..`.
- A blocked main route adds **"Main agent needs attention."** here, exactly once, because the
  visible label belongs to the C4 line (§3.4, R-14 AC7).
- Separate controls keep their own full names and are unaffected by this shortening:
  "Add key for Claude (API)", "Sign in to Claude (subscription)", "Check again for Antigravity
  (subscription)", "Open Codex (API) connection".

Worked examples, read off the rendered prototype (legend table, both populated captures):

| Card and state | Accessible name |
| --- | --- |
| Claude (API), M-03 | "Claude (API): Needs key. Cannot run without one. Open connection details." |
| Claude (subscription), M-13 + blocked main | "Claude (subscription): Sign-in required. Cannot run until you sign in. Main agent needs attention. Open connection details." |
| Claude (API), M-04 | "Claude (API): Could not read the saved key. Cannot run until the saved key is read. Open connection details." |
| Antigravity (subscription), M-13 provider session | "Antigravity (subscription): Sign-in checked on open. Ptah checks this sign-in when the session opens. Open connection details." |

### 5.5 Hover, focus-visible and pointer

| Interaction | Treatment | Source |
| --- | --- | --- |
| Hover a sub-card | `[&>div]:hover:bg-base-200/70` + `[&>div]:hover:border-base-content/20` — the existing card hover, now moving the well *towards* the group fill | CARD:191 |
| Hover the group card | **none.** The group is not interactive | this spec |
| `focus-visible` on a sub-card trigger | 2 px `outline-base-content`, `-outline-offset-2`, drawn inside the well so it never clips against the group border | CARD:201; N-07 |
| `focus-visible` on an inline action / hint link | the button's own ring, `z-20` above the trigger overlay | CARD:439-440; F-03 |
| Pointer on the group padding | inert — a click between two sub-cards does nothing | consequence of a non-interactive group |

**The focus ring stays where it is, and the spine is not moved (`measured, both themes`).** The
spine and the trigger start at the same x, so the 2 px inset ring covers part of the 4 px spine.
Measured in the rendered prototype: spine `width: 4px`, outline `2px solid` at
`outline-offset: -2px` in **both** themes (dark `rgb(249,115,22)` spine against
`rgb(232,230,225)` ring; light `oklch(0.72 0.18 55)` spine against `oklch(0.236 0.066 313)`
ring). The ring therefore occupies x = 2…4 px and **2 px of the orange stays visible along the
straight outer edge** in both themes — confirmed by eye in
`prototype/screenshots/dark-1200-focus-visible.png` and `light-1200-focus-visible.png`.
Moving the ring clear of the spine would push it outside the well, where it would clip against
the group border — the problem the `-2px` offset exists to solve. The spine is also never the
only carrier of the state (N-08: the dot, the status text and the action all remain fully
visible and unobscured, so SC 1.4.11 and SC 2.4.11 are met without the spine). The ring is kept
unchanged.

---

## 6. Responsive behavior

`N-06` sets a 400 px floor (the onboarding "ready" step). The page itself keeps the Settings
sidebar at 800 px and drops it at 560 px (E-6, E-7).

| Viewport | Sidebar | Card column | Group card behaviour | Sub-card behaviour |
| --- | --- | --- | --- | --- |
| **1200 px** | shown (≈236 px) | ≈765 px | header row + two wells, full width | wide layout: name + provenance left, status cluster right-aligned on row 1 |
| **800 px** | shown | ≈365 px | identical structure — nothing collapses | **already narrow**: the sub-card is below the 26 rem container breakpoint, so status, action and badges wrap to their own row under the provenance line (A-29, CARD:177-187) |
| **560 px** | dropped | ≈370 px | identical structure | same narrow layout as 800 px |
| **400 px** (onboarding) | n/a | ≈370 px minus step chrome | identical structure, no horizontal scroll, header word never truncated | same narrow layout; "Used for:" names clamp to two lines, as today |

**What reflows:** only the sub-card's own status cluster, through the **existing** container query
at `max-width: 25.999rem` (CARD:177-187). Because the sub-card is a container (`:host {
container-type: inline-size }`, CARD:173-175) the breakpoint is measured against the sub-card, not
the viewport — so the group's 12 px padding correctly pushes the sub-card over the threshold
slightly earlier than today's flat card. That is the intended behaviour and needs no new query.

**What does not reflow:** the group header never wraps (mark 32 px + 8 px + one word ≤ 120 px at
`text-sm`), the sub-cards never go side by side, the nesting never flattens, and no sub-card is
hidden at any width. **No new media query and no new container query is introduced** — the design
reuses the one that already exists.

Minimum content width check at 400 px: 370 px card − 2 px group border − 24 px group padding =
344 px of sub-card; − 2 px sub-card border − 24 px sub-card padding = 318 px of content; the name
column's floor is `min-w-[7rem]` = 112 px (CARD:218), leaving 206 px for the wrapped status row.
The 32 px avatar column that today eats into this is gone, so the narrow layout is **less**
cramped than today, not more.

**400 px is now a reproducible case, not a calculation.** The prototype's State switch carries
"400 px onboarding floor + long 'Used for:' list", which sets the shell to 400 px, draws the
onboarding step header ("Step 3 of 4 — Connect a provider") and its footer button, and swaps a
six-name "Used for:" list into the Claude Subscription sub-card. Measured in that state:

| Measure | Value |
| --- | --- |
| Shell | 400 px |
| Card column (grid) | 370 px |
| Sub-card well | 344 px |
| Horizontal overflow, stage | 0 px |
| Horizontal overflow, worst sub-card well | 0 px |
| Provenance line with six consumers | 2 lines, clamped, full string kept in `title` |

Capture: `prototype/screenshots/dark-400-onboarding-long-usage.png`.

**The two-line clamp is a real rule, not a claim.** The provenance line uses
`-webkit-box` + `-webkit-line-clamp: 2` + `overflow: hidden`, and the untruncated string stays
on the element's `title` attribute, which is the measurement path A-19 and the A-28 tooltip
already use. It is the "Used for:" list that overflows in practice, and it is always last on the
line, so the method and the payer are never the text that gets clipped.

---

## 7. Accessibility

Criterion applied: **WCAG 2.2 level AA** — SC 1.4.3 (text ≥ 4.5:1, ≥ 3:1 for ≥ 18.66 px bold),
SC 1.4.11 (non-text UI and graphics ≥ 3:1), SC 2.4.7, SC 2.4.11 (focus not obscured), SC 2.5.8
(target ≥ 24 px). The project states no other standard; its own
`apps/ptah-extension-webview/src/app/base-content-muted.spec.ts` already enforces an AA text
ladder, so AA is the project's working standard.

### 7.1 Contrast table — measured, both themes

Default themes are `anubis` (dark) and `anubis-light`. Values computed from the theme
definitions in `apps/ptah-extension-webview/tailwind.config.js` (anubis at lines 185-230,
anubis-light at 270-300) with an OKLCH → sRGB → WCAG converter; the converter was validated
against the repository's own recorded figures for `--bcm` (6.06 / 5.66 / 5.01 dark, 6.03 / 5.01
light — reproduced exactly). Script: `.ptah/tmp/design/contrast.mjs`.

**Text pairs (SC 1.4.3, target ≥ 4.5:1 at the 12 px / 14 px sizes used here):**

| Foreground | Background | Dark | Light | Verdict |
| --- | --- | --- | --- | --- |
| `base-content` — sub-card label "API", status label | `base-100` (sub-card well) — **new pair** | **14.86:1** | **15.91:1** | Pass |
| `base-content` — vendor word in the group header | `base-200` (group fill) | **13.89:1** | **14.21:1** | Pass |
| `base-content-muted` — provenance, "Used by", "Used for:" | `base-100` (sub-card well) — **new pair** | **6.06:1** | **6.03:1** | Pass |
| `base-content-muted` — any muted text left on the group plane | `base-200` | 5.66:1 | 5.39:1 | Pass |
| `base-content-muted` | `base-300` (hover / raised edge case) | 5.01:1 | 5.01:1 | Pass |

The design **moves the card's text from `base-200` onto `base-100`**, which raises every text
ratio rather than lowering it (dark 13.89 → 14.86 for primary, 5.66 → 6.06 for muted). No text
pair introduced by this design is below AA in either theme.

**Non-text pairs (SC 1.4.11, target ≥ 3:1):**

| Element | Against | Dark | Light | Verdict |
| --- | --- | --- | --- | --- |
| Status dot `--state-ink-need` | `base-100` (sub-card well) | 6.61:1 | 5.83:1 | Pass |
| Status dot `--state-ink-done` | `base-100` | 5.62:1 | 5.71:1 | Pass |
| Status dot `--state-ink-err` | `base-100` | 4.92:1 | 6.12:1 | Pass |
| Status dot `--state-ink-run` | `base-100` | 5.04:1 | 6.07:1 | Pass |
| Status dot `--state-ink-idle` | `base-100` | 7.30:1 | 5.29:1 | Pass |
| Focus outline `base-content` | `base-100` | 14.86:1 | 15.91:1 | Pass |
| Brand mark `currentColor` = `base-content` | `base-200` (group header) | 13.89:1 | 14.21:1 | Pass |
| **Spine `warning`** | `base-100` (sub-card well) | 6.61:1 | **2.46:1** | **Below 3:1 in light** — see below |
| **Spine `success`** | `base-100` | 5.62:1 | **2.36:1** | **Below 3:1 in light** |
| **Spine `error`** | `base-100` | 4.92:1 | **3.57:1** | Pass |
| **Sub-card border** `base-content/10` | `base-200` (group fill) | ≈1.1:1 | ≈1.1:1 | **Below 3:1 — by design** |
| Group card border `base-300` | `base-100` (page) | 1.21:1 | 1.20:1 | Below 3:1 — pre-existing |

**Honest reading of the three sub-3:1 rows.** None of them is the sole carrier of any
information, which is what SC 1.4.11 asks:

- *Spine tone in light theme.* The spine is **pre-existing** (`--ptah-card-tone-*`, used by every
  card in the app today, visible in `providers-cards-light-1200-before.jpg`) and is a redundant
  echo of a status that is always also stated as text next to a dot, with the dot itself at
  5.2-6.1:1. This design does not increase what the spine carries. I am **not** proposing a token
  change: re-tuning `--ptah-card-tone-warning` would repaint every card in the product and is well
  outside this task. Recorded as a pre-existing, product-wide observation in §11.
- *Sub-card border.* Deliberate (§3.2): a sub-card is identified by its label, its status text and
  its own fill, never by its outline. Making the inner border reach 3:1 would make the nesting
  louder than the content, which is the failure mode this design exists to avoid.
- *Group card border.* Unchanged from today's card border.

### 7.2 Size and target floors (`N-07`)

| Floor | Value held | Where |
| --- | --- | --- |
| Text ≥ 12 px | provenance, status, action, badges all `text-xs` = 12 px; labels `text-sm` = 14 px | §4 table |
| Control target ≥ 32 px | inline actions keep the existing `inlineActionClass` (24 px visual box, 32 px target); the sub-card trigger covers the whole well, far above 32 px | CARD:300-327; PAGE.spec:2702 |
| Focus outline 2 px | unchanged | CARD:201 |

### 7.3 Motion and other

Only state the product already animates (the "Checking…" pulsing dot) moves; the design adds no
new animation, so there is no new `prefers-reduced-motion` surface.

---

## 8. Copy and asset dependencies

### 8.1 Copy this design depends on

| Need | Value | Owner |
| --- | --- | --- |
| Group header text | "Claude", "Antigravity", "Codex" — vendor word only | R-02 AC1 |
| Sub-card labels | "API", "Subscription" | R-03 AC1 |
| Absent-key term | "No key saved" everywhere; "No key stored" and "No API key saved" retired | T1, P14 |
| Status for an absent key | "Needs key" (not "Needs API key") | T7, P6 |
| Action for a first key | "Add key" (not "Add API key") | T4, P5 |
| Sign-in method on a paired Subscription sub-card | "CLI sign-in" / "ChatGPT sign-in" | T10, R-14 AC6 |
| Billing on an API sub-card | "Pay-as-you-go" once on the face | T15 |
| Stand-alone surfaces | full names "Claude (API)", "Claude (subscription)" — drawer titles, pickers, "API key usage" rows, sibling hint | R-05, Q-08 |

**"CLI subscription" is retired everywhere, including single cards** (`P8`, `T10`). The term in
the baseline's Claude CLI provenance line ("CLI subscription · Used by 3 · …") is replaced by
**"CLI sign-in"**; no surface keeps the old phrase.

**An identical fallback is suppressed (AC5).** On a single card the modality badge survives
(A-20), so a provenance that would only repeat it adds nothing: when the method text merely
restates the badge ("CLI sign-in" beside a "CLI" badge) the provenance drops it and falls to the
next source. GitHub Copilot, Kimi Code and Synthetic Lane therefore read "Used by 0" with a
"CLI" badge, not "CLI sign-in · Used by 0". A paired Subscription sub-card has **no** badge, so
the method always adds information there and is always shown — the two rules do not collide.

**The drawer header carries the payer, never the key state.** `M-03 D1` assigns no key state to
the drawer subtitle, so the header reads "Claude (API) / Pay-as-you-go". "No key saved." and its
consequence live in the designated body slots: the Overview status row (D2: "Needs key" +
"Add key") and the Credentials block (D3: "No key saved. Claude (API) needs a key to run."). The
prototype's drawer specimen shows the three slots labelled.

**No change to the §4.1.1 approved-term table is proposed.** Every replacement that table names
is compatible with this layout.

### 8.2 Assets

- **No new asset is required and none is generated.** Every mark this design shows already exists
  as TypeScript path data in `provider-brand-art.vendored.ts` under the licences recorded in that
  file's header (R-09).
- **Missing logos, carried to the final report (R-10 AC3):** `sakana` (Sakana / Fugu) and
  `requesty` (Requesty) have no art in `provider-brand-art.vendored.ts` or
  `brand-marks.vendored.ts`. Both keep a non-brand lucide fallback — `Bot` for Sakana,
  `Server` for Requesty — never a borrowed vendor logo.
- Also noted, not defects for this task: no Gemini product mark (the connection is "Antigravity
  (API)" and the Antigravity mark applies), and no Kimi product mark (the Moonshot vendor mark is
  the mark in use).
- No image-generation tool was used. The harness advertises none that could produce a licensed
  vendor logo, and inventing a vendor's logo would be worse than a fallback.

---

## 9. Parity decisions, rows A-15 to A-30

| Row | Capability | This design |
| --- | --- | --- |
| A-15 | Name line | **Moved.** Paired ids: the vendor word is in the group header, the sub-card label is "API" / "Subscription". Single cards keep the full name line. The component keeps receiving the full name; it is shortened only for display, and the `aria-label` keeps the full form (§5.4) |
| A-16 | Initials avatar | **Removed** where vendored art exists (approved Q-07). Replaced by `ptah-provider-mark` in the group header and on the single card. An id without art keeps a non-brand fallback glyph, not initials |
| A-17 | Provenance line | **Kept**, same precedence. Added constraint: on a paired "Subscription" sub-card the sign-in method leads the line in **every** state, M-07 included, and ahead of any timestamp (§5.1, R-14 AC6, L-11). Single cards suppress the method when it only repeats their modality badge (§8.1, AC5) |
| A-18 | "Used by N" / "Used for:" | **Kept**, unchanged, on sub-cards and single cards |
| A-19 | Overflow title | **Kept**, unchanged measurement path |
| A-20 | Auth-modality badge | **Removed on the six paired sub-cards only** (approved Q-04). Single cards keep it. The modality moves to the sub-card label; the sign-in method moves to the provenance line, so no unique fact is lost |
| A-21 | "N connected" badge | **Kept**, on the Claude "Subscription" sub-card |
| A-22 | Dot / warning icon + status label | **Kept per sub-card.** The group header has none (D-13) |
| A-23 | One inline repair action | **Kept per sub-card.** The group header has none |
| A-24 | Blocked-main full-width line | **Kept**, full width of its sub-card, inside the well, and it is the **single owner of the status label while it renders** — the cluster shows no second copy (S-19, R-14 AC7, §3.4 C4) |
| A-25 | Sibling key hint | **Kept** as a conditional row on the Antigravity and Codex "Subscription" sub-cards, with full names (Q-08, §10), and **gated by every `G-19` precondition** — when one fails there is no line and no tab stop (§5.1, §3.4 C5) |
| A-26 | Scope row | **Kept.** Inputs unchanged; still not bound by the page, so still not rendered |
| A-27 | Whole card is a drawer trigger | **Kept per sub-card.** The group card is **not** a trigger and adds no activator button |
| A-28 | Tooltip | **Kept**, unchanged content |
| A-29 | Narrow layout below 26 rem | **Kept**, same container query, now measured against the sub-card (§6) |
| A-30 | Selector elements | **Kept.** `data-connection-id` on the `ptah-provider-connection-card` host, `data-testid="provider-connection-card"` and `data-state` on its inner `ptah-surface-card`, `data-testid="provider-card-details-trigger"` on the trigger. **No attribute moves to the group element**; the group gets only `role`, `aria-labelledby` and a new `data-testid="provider-vendor-group"` of its own |

No row marked `keep` is removed. The only removals are A-16 and A-20, both user-approved.

---

## 10. Decisions

### Q-06 — Order inside a group: **fixed API, then Subscription** (`lane-proposed`)

**Decision.** Inside a group card the sub-card order is always **API first, Subscription second**.
The group-level rule is unchanged: the group containing the active connection still leads the grid.

**Q-06 licenses nothing above the group.** The group sequence stays today's pair order —
**Claude, Antigravity, Codex** — as recorded in A-05 and as captured in the real baseline
(`screens/cards-inventory-before.json`: `anthropic`, `claude-cli`, `gemini-api`,
`antigravity-cli`, `codex-api`, `openai-codex`, then the singles; same order in
`screens/providers-cards-dark-1200-before.jpg`). Reordering the groups would be an unapproved
behaviour change, not a consequence of this decision.

**Options considered.** (a) Keep today's rule — the active connection leads inside its group
(A-05, PAIRS:25-46). (b) Fix the intra-group order.

**Evidence and reasoning.**

1. Today's six cards are *already* in API-then-Subscription order in every pair, in both themes
   at all three widths, even though Claude (subscription) is the main agent and Codex
   (subscription) is Connected (`cards-inventory-before.json`). So choosing (b) changes **nothing
   in the current default fixture** — it removes a reordering that is latent rather than visible.
2. The discriminator shrinks from a 19-character name to a single word. When "Claude (API)" and
   "Claude (subscription)" swap places the vendor word still anchors the eye; when "API" and
   "Subscription" swap inside an identical frame, the only stable landmark is position. Position
   must therefore stop moving.
3. The reorder was a *prominence* signal, and prominence is now carried better elsewhere: the
   active connection has its own spine, dot, status label, and — for a blocked main route — a
   full-width "Main agent · Needs attention" line. Reordering is the weakest of these four and the
   only one that costs stability.
4. It makes the keyboard order deterministic. R-21 AC4 asks for a new test asserting the full Tab
   order across two groups and a single card; with (a) that test's expected sequence depends on
   which connection happens to be active, which is exactly the kind of assertion that gets
   weakened until it proves nothing.
5. R-06 AC6 explicitly permits this, provided the reason and the keyboard-order effect are stated.

**Keyboard-order effect (required by R-06 AC6).** Row F-01's card order becomes: for each group,
the API sub-card's controls then the Subscription sub-card's controls, regardless of which is
active. R-06 AC1's fixture expectation (`anthropic`, `claude-cli`, `gemini-api`,
`antigravity-cli`) is unchanged, because that fixture is already API-first. When the filter hides
one member, the surviving sub-card keeps its own slot and the group keeps its header (D-06).

**Reversibility.** High — one comparator. Tagged `lane-proposed` so Gate 1.7 or Gate 2 can revert
to (a) by restoring the active-leads comparator inside the group, with no layout change.

### Q-08 — The sibling key hint keeps the **full** connection names (`lane-proposed`)

**Decision.** `providerLabel` stays the full connection name ("Codex (API)", "Antigravity (API)").
The hint sentence and the link label both keep it, and the link's accessible name stays
`"Open {full name} connection"` (HINT:130-132). No change to `sibling-key-hint.component.ts` copy
structure.

**Options considered.** (a) Full names. (b) Shorten to the modality word inside a group, matching
the sub-card label.

**Evidence and reasoning.**

1. **(b) creates a genuine ambiguity that (a) does not have.** The hint lives on the
   "Subscription" sub-card and points at the **API sub-card directly above it in the same group**.
   A link reading "Open API" sits 8 px below a card labelled "API" — the user cannot tell whether
   the link opens the thing above it or something else, and in fact it does open the thing above
   it, which makes a short label actively misleading about the navigation's value.
2. **A link label is a stand-alone surface.** The user's own rule is that the sub-card label drops
   the vendor word *because the header carries it*; a link names a target elsewhere in the
   interface and carries its own context. The same rule already keeps full names in drawer titles,
   pickers and the "API key usage" rows (R-05).
3. **It costs nothing against outcome 1.** R-14's counting scope explicitly excludes the sibling
   key hint sentence (row K-31), so the vendor word there is not a counted repeat.
4. The link's accessible name must contain the full name regardless (R-16 AC2, F-07). Having the
   visible text and the accessible name agree is better than a short visible label with a long
   hidden one — a mismatch breaks SC 2.5.3 (Label in Name) for voice control.

**Reversibility.** High — one input value. Tagged `lane-proposed`.

### D-A — The group card is not interactive (`lane-proposed`)

Settled from code, not opinion: `ptah-surface-card` only creates its `.ptah-card-activator` button
when `interactive`, `clickable` or `selectable` is set (`surface-card.component.ts:113-123,193`).
Leaving all three unset is what guarantees R-21 AC3 structurally rather than by convention. A
group card with a click target would also have no defensible destination — there is no
"vendor drawer".

### D-B — `role="group"` with `aria-labelledby`, not a list (`lane-proposed`)

Evidence: F-14 records that the grid deliberately has no list role today. Adding `role="list"` to
some grid children only would change how the whole Connections section is announced. `role="group"`
plus `aria-labelledby` gives R-22 AC2 its vendor-word accessible name with no structural side
effect and no tab stop.

### D-C — Group header passes the **subscription** id to the mark (`lane-proposed`)

Evidence: `PROVIDER_BRAND_SLUGS` has rows for `claude-cli` → `claude`, `antigravity-cli` →
`antigravity-google` and `openai-codex` → `codex`, but none for `codex-api` or `gemini-api`
(`brand-slugs.ts:81-104`; `context.md` early grounding). For Claude the spec requires the
**`anthropic`** slug specifically (R-08 AC2), and `anthropic` is itself a provider id in the table,
so the Claude header passes `anthropic`. Antigravity and Codex headers pass their subscription id.
This satisfies R-08 AC4 through the existing table and keeps the group header correct whichever
member the filter shows (R-08 AC5), without requiring the seven-file blast radius of new slug rows.

### D-D — No indentation for sub-cards (`lane-proposed`)

Settled by arithmetic at the N-06 floor (§6): an indent of 12 px would cost 12 px of a 318 px
content budget while the fill inversion already carries the nesting. Reversible in one rule.

---

## 11. Open questions

| # | Question | Status |
| --- | --- | --- |
| O-1 | In light theme the pre-existing card spine tones sit at 2.1-2.5:1 against the card fill (§7.1). This is product-wide and predates the task. Should a separate task re-tune `--ptah-card-tone-warning` / `-success`? | **Not blocking.** The spine is redundant with the status text and dot everywhere it appears. Raised for `future-enhancements.md`, not for this task — changing the token repaints every card in the product |
| O-2 | Should `PROVIDER_BRAND_SLUGS` gain `codex-api` and `gemini-api` rows so those ids resolve art on surfaces *other* than the group header (drawer headers, pickers)? | **Architecture decision, not design.** §4.1 shows the group header does not need it. R-08 AC3 wants the drawer header of a paired connection to show the group mark, which can be done by passing the group's id. Flagged for the `architecture` phase because of the seven-file "known provider" blast radius in `context.md` |

Nothing here blocks implementation, and nothing here is user-reserved. No `## Clarifications
Needed` section is required.

---

## 12. Implementation handoff

### 12.1 Component shape

One new presentational component, `ptah-provider-vendor-group`, in
`libs/frontend/chat/src/lib/settings/providers/`:

- Inputs: `vendorLabel: string`, `markProviderId: string`, plus content projection for the
  sub-cards. It owns **no state**, performs **no RPC** (N-13) and reads **no credential**.
- Template: `ptah-surface-card` (non-interactive) → header `div` (mark + `<p id>`) → projected
  sub-cards.
- `ProviderConnectionCardComponent` gains one input, `displayLabel` (or equivalent), used **only**
  for the visible name line; `displayName()` continues to feed every `aria-label`, `title` and
  tooltip. Do not change `CONNECTION_DISPLAY_NAMES` (R-05 AC1, N-03).
- The page (`providers-settings.component.ts`) groups the six paired ids into three groups for
  rendering only — the state service is untouched (A-02).

### 12.2 Style budget (`anyComponentStyle` warning 10 KB, error 20 KB)

The group component's `styles` block should be **under ~0.5 KB**. Everything it needs exists:

| Need | Use | New CSS? |
| --- | --- | --- |
| Fill, border, radius, padding, spine | `ptah-surface-card` inputs (`variant`, `density`, `border`, `tone`, `spine`) | none |
| Header row layout | `flex items-center gap-ptah-inline min-h-[40px]` | none — utilities |
| Sub-card stack | `flex flex-col gap-ptah-inline` (or `space-y-2`) | none — utilities |
| Sub-card well | `variant="inset"` `border="faint"` on the existing card | none |
| Narrow reflow | the container query already in `provider-connection-card.component.ts:177-187` | none |

The only plausible new rule is a 2-3 line reset so a projected
`ptah-provider-connection-card` fills the group width (`display: block; min-width: 0`), which the
host class `block min-w-0 self-start` (CARD:121) may already cover. **Net new component style for
this design: effectively zero.** `ProviderConnectionCardComponent`'s own `styles` block *shrinks*,
because removing the avatar column removes grid rules at CARD:136-149.

Bundle (R-24 AC2): the group uses `ptah-provider-mark`, which imports only the
`PROVIDER_BRAND_ART` subset, never `BRAND_MARKS` (`provider-mark.component.ts:8-12`). No new
eager import.

### 12.3 Build order suggested for the `batch` phase

1. `ptah-provider-vendor-group` component + its spec (pure presentation, no page wiring).
2. `ProviderConnectionCardComponent`: avatar → removed; `displayLabel` input; badge suppression
   for paired ids; provenance sign-in method ordering (R-14 AC6).
3. Page wiring: grouping, fixed intra-group order (Q-06), group accessible name.
4. Marks on single cards and drawer headers (R-08, R-11).
5. Wording sweep (Audit A / §4.1.1 / state matrix).

Steps 1 and 5 are file-disjoint from each other.

### 12.4 Tests this design makes necessary

- Tab order across two group cards and one single card, asserting the group header is **not** a
  stop (R-21 AC3, AC4; row F-01 has no test today).
- The Claude header renders the `anthropic` mark in all three filter cases (R-08 AC5).
- A group filtered to one member keeps its header (R-06 AC5, D-06).
- Intra-group order is API-then-Subscription whichever connection is active (Q-06).
- A paired "Subscription" sub-card shows its sign-in method in a timestamped state (R-14 AC6).
- Sub-card `aria-label` starts with the full name while the visible label is the short one
  (R-16 AC1).

---

## Lane-introduced constraints

Everything in this list is a lane proposal, not a user instruction and not an existing project
rule. A later gate can strip any entry without unpicking the rest.

| # | Constraint | Where | Strip cost |
| --- | --- | --- | --- |
| L-1 | Sub-cards use `variant="inset"` + `border="faint"` (a recessed well) rather than a second raised card | §3.1, §3.2 | Low — two inputs; the alternative is `variant="card"`, which costs visual weight but breaks nothing |
| L-2 | No indentation for sub-cards (D-D) | §3.2, §10 | Low — one padding rule |
| L-3 | No divider between sub-cards; 8 px gap only | §3.2 | Low |
| L-4 | Group header has no chip, count or summary of any kind | §3.3 | Low — but adding one re-opens D-13 |
| L-5 | **Fixed API-then-Subscription order inside a group** (Q-06) | §10 | Low — restore the active-leads comparator |
| L-6 | Sibling key hint keeps full connection names (Q-08) | §10 | Low — one input value |
| L-7 | Group card is non-interactive, so no activator button exists (D-A) | §5.3, §10 | Low |
| L-8 | `role="group"` + `aria-labelledby` for the group name, not a list role (D-B) | §5.3, §10 | Low |
| L-9 | Group header resolves its mark from the **subscription** provider id, except Claude which uses `anthropic` (D-C) | §4.1, §10 | Medium — the alternative needs new `PROVIDER_BRAND_SLUGS` rows and the seven-file blast radius |
| L-10 | Sakana → lucide `Bot`, Requesty → lucide `Server`; the fallback gets no tile, dimming or dashed frame | §4.1 | Low |
| L-11 | On a paired "Subscription" sub-card the sign-in method leads the provenance line in every state | §5.1 | Low — but removing it risks losing a unique fact (R-14 AC6) |
| L-12 | `ptah-brand-mark` is not used on this surface; `ptah-provider-mark` is | §4.2 | Low — but `BRAND_MARKS` must stay out of the eager route (R-24 AC2, a project rule) |
| L-13 | New `data-testid="provider-vendor-group"` on the group root; no existing selector moves | §9 (A-30) | Low |

## Prototype

`.ptah/specs/TASK_2026_2464_8bf0/prototype/` — self-contained `index.html`, `README.md` and
`screenshots/`. It renders both themes at 1200 / 800 / 560 / **400** px and lets a reviewer
switch each state in §5.1, including the filtered-to-one-sub-card case, the non-brand fallback
beside a real mark, and a drawer header carrying the full stand-alone name.

Revision round 1 added the specimens the review found missing, each reachable from the State
switch: **M-02** (the local-server single "Ollama"), **M-12 with a last-connected time** (the
R-14 AC6 ordering proof), **M-13 showing both repair branches**, **the sibling key hint eligible
and withheld** (and its Codex-home branch), **a different active group** (A-05 order with Codex
leading), and **the 400 px onboarding floor with a long "Used for:" list**. Every withheld hint
names its failing `G-19` precondition in the prototype's legend table, so a reviewer can see why
a line is absent rather than inferring it. `design-revision-round-1.md` records what each fix
changed and which captures were replaced.
