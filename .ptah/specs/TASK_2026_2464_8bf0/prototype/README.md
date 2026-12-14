# Prototype — Settings › Providers, grouped vendor cards

Static design prototype for **TASK_2026_2464_8bf0**, built against `../design-spec.md`.
Not product code. Never imported or bundled by the application.

## How to open

Open `index.html` directly in a browser — double-click it, or load its `file://` URL.
No server, no build step, no package install, no network request. All CSS, script and
SVG path data are inline in the single file.

## Controls

The strip above the framed window is reviewer chrome, not part of the design.

| Control | What it does |
| --- | --- |
| **THEME** `dark` / `light` | Switches `data-theme-mode` between the `anubis` and `anubis-light` token sets. |
| **WIDTH** `1200` / `800` / `560` | Resizes the simulated app shell. Drives the spec §6 column widths: 1200 → 765 px card column, 800 → 365 px, 560 → 370 px with the Settings sidebar dropped. |
| **STATE** | Switches the whole grid through the §5.1 matrix: default fixture, `M-01`, `M-03`…`M-13`, plus `Page loading (A-35)`, `Filtered to one sub-card (D-06)` and `focus-visible ring (§5.5)`. Each choice prints its own rule note under the strip. A state that does not apply to a sub-card kind falls back to `M-01` (for example `M-03` applies to API sub-cards only). |
| **OVERLAY** `show tab order` | Numbers every tab stop in DOM order and labels each group header `no tab stop`. |

Below the grid the page also carries four always-visible specimens: the **open drawer
header** (`Claude (API)` stand-alone name), the **filter case** (group header kept with one
sub-card), the **mark treatment** row (real filled marks beside the lucide stroke
fallbacks), and the **accessible names** table (visible label vs. `aria-label`).

## Exact vs. approximated

**Exact — copied from the repository, not invented:**

- Theme colours: `--b1/--b2/--b3/--bc/--bcm`, `--state-ink-*`, `--wa/--su/--er`, copied from
  `apps/ptah-extension-webview/tailwind.config.js` (`anubis` lines 171–232, `anubis-light`
  lines 248–302).
- Shape and spacing: `--ptah-space-*`, `--ptah-card-radius` (12 px), `--ptah-card-radius-inset`
  (8 px), `--ptah-card-padding-sm` (12 px), `--ptah-card-spine-width` (4 px),
  `--ptah-card-spine-pad` (20 px), `--ptah-control-h-xs` (24 px), from
  `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`.
- Brand artwork: every path is `d`-data lifted from
  `libs/frontend/ui/src/lib/native/brand-mark/provider-brand-art.vendored.ts` (anthropic
  CC0-1.0; antigravity-google, github-copilot, moonshot, openrouter MIT; codex brand-use,
  nominative only) and the lucide `Bot`/`Server` stroke fallbacks from
  `libs/frontend/ui/src/lib/native/provider-mark/provider-mark.component.ts` (lucide, ISC).
  **Nothing was downloaded and no outside asset was added.**
- Contrast figures: taken from `design-spec.md` §7.1 as measured there; this prototype did
  not re-measure them.

**Approximated — read these as indicative, not binding:**

- DaisyUI and the Ptah component library are **not** loaded. `ptah-surface-card`,
  `ptahButton`, `ptahBadge` and `ptah-provider-mark` are re-expressed as plain CSS against
  the custom properties above. The recipes match the spec's token values, but this is not
  the real component CSS, so component-level regressions cannot be caught here.
- The `--cta-bg` used for *Connect provider* is a stand-in for the theme's `secondary`.
- The app shell (left rail, Settings sidebar, panel chrome) is a simplified stand-in sized
  to reproduce the spec's card-column widths. It is not the real Settings layout.
- Sample data is invented ("Synthetic Lane", masked keys such as `Key ••••1234`). No real
  API key, token file or credential store was read, printed or copied.

## What the spec asks for that this prototype does not show

- **The 400 px onboarding floor** (§6, `N-06`). The width control stops at 560 px. The
  narrow layout at 560 px is the same one the 400 px case uses, but the 400 px arithmetic
  in §6 is not demonstrated on screen.
- **Tooltips** (`A-28`) and the **scope row** (`A-26`, not bound today) are not rendered.
- The **drawer** is a static header specimen, not an opening/closing surface.
- **Hover** (`§5.5`) is implemented in CSS but is not captured in any screenshot.
- In the `focus-visible` state the 2 px ring is drawn at `-2 px` offset inside the well and
  therefore **overlaps the warning spine** on the focused sub-card, so the spine is not
  visible while that card has focus. The status dot and status text still carry the state,
  and §7.1 already records the spine as a redundant echo, so this is reported as an
  observation rather than a defect.

## Verification performed

Rendered with the browser tool from the `file://` URL and measured in-page, against the
shipped `index.html`:

| Check | Source | Result |
| --- | --- | --- |
| Group fill `base-200`, sub-card well `base-100` | §3.2 | Pass — `rgb(26,26,32)` / `rgb(19,19,23)` |
| Group radius 12 px, well radius 8 px, group padding 12 px, inter-sub-card gap 8 px, no divider, no indentation | §3.2 | Pass |
| Header 40 px min-height, 32 px mark box, 24 px glyph, 8 px gap, no status in the header, not a button | §3.3 | Pass |
| `role="group"` + `aria-labelledby` resolving to the vendor word; group card has no activator | §5.3 | Pass |
| Visible label `API` while the trigger `aria-label` keeps `Claude (API): …` | §5.4 | Pass |
| Tab order: **catalog hint button** → filter → Connect provider → trigger → inline action → trigger → action → [hint link, only when `G-19` holds], group headers skipped | §5.3, `F-01` | Pass (see `dark-1200-tab-order.png`: stop 1 is the catalog hint button) |
| Column widths 765 / 365 / 370 px; sub-card 739 / 339 / 344 px; wide layout at 1200, narrow at 800 and 560; sidebar dropped at 560; header never wraps; no horizontal overflow | §6 | Pass — matches the spec's own figures |
| Sign-in method leads the provenance line on every paired Subscription sub-card | `R-14 AC6` | Pass in **every** state, `M-07` included (see `dark-1200-m07-host-unavailable.png`), and ahead of a last-connected time (`M-12` with a timestamp) |
| Single cards keep the full name and the modality badge; no paired sub-card carries a modality badge | `A-20`, §3.5 | Pass in every state |
| `M-13` picks its repair from the session type, not the label | `G-02`, `D-20` | Pass — see `dark-1200-m13-repair-branches.png`; the prototype shows both branches but cannot establish the runtime gating |
| The sibling key hint renders only when every `G-19` precondition holds | `G-19`, `K-31` | Pass — withheld by default (no sibling key saved), shown on Codex once a key is saved and a consumer is eligible; each withheld hint names its failing precondition in the legend |

**On the `M-07` claim this README used to make.** An earlier revision recorded `M-07` as a
state where the sign-in method may vanish, citing §5.1. That reading was wrong, and both the
spec row and this prototype were corrected: `M-07` suppresses *key-state text* and "Used by",
and a sign-in method is neither. `R-14 AC6` keeps the method identifiable on a paired
Subscription sub-card **in every state**, so it now stands alone on that line when the host is
unavailable. The subscription *label* is not the method — "Subscription" does not say whether
the sign-in is CLI or ChatGPT.

## Screenshots

All captures were taken from the shipped `index.html` **after** the collision described
below, so the folder is internally consistent. `dark-1200-populated.png` and
`light-1200-populated.png` are full-page; the rest are 1320×1200 viewport captures.

| File | Shows |
| --- | --- |
| `dark-1200-populated.png` / `light-1200-populated.png` | Full page, both themes, wide layout |
| `dark-800-populated.png` / `light-800-populated.png` | Narrow sub-card layout, sidebar still shown |
| `dark-560-populated.png` / `light-560-populated.png` | Sidebar dropped, narrow layout |
| `dark-1200-loading.png` | Skeleton only, no group chrome before data (`A-35`) |
| `dark-1200-filtered-one-subcard.png` | Group header kept with one sub-card (`D-06`, `R-06 AC5`) |
| `dark-1200-m04-key-unreadable.png` | Warning icon, "Retry", never "Add key" (matrix rule 6) |
| `dark-1200-m08-checking.png` | Pulsing run dot, no action, neutral tone |
| `dark-1200-m06-credential-rejected.png` | Error spine and dot, "Replace key" |
| `dark-1200-focus-visible.png` / `light-1200-focus-visible.png` | 2 px ring inside the well (`§5.5`); 2 px of the 4 px spine stays visible in both themes |
| `dark-1200-tab-order.png` | Numbered tab stops; headers marked `no tab stop`; stop 1 is the catalog hint button |
| `dark-1200-m07-host-unavailable.png` | `M-07`: the sign-in method survives alone on each paired Subscription sub-card |
| `dark-1200-m13-repair-branches.png` | `M-13`: "Sign in" for a credential sign-in, "Check again" for a provider session; the eligible sibling hint |
| `dark-400-onboarding-long-usage.png` | 400 px floor with onboarding chrome, six-name "Used for:" list, two-line clamp, no overflow |

**Capture currency.** Every file above was re-captured in revision round 1 except
`dark-1200-loading.png`, which is the skeleton specimen and is unaffected by the round's
changes (no group chrome is drawn before data). The folder is internally consistent: no
capture predates the current `index.html`.

## Build history — two builders wrote this folder

Worth knowing for anyone reading the git history, which shows two screenshot naming schemes.

A background builder spawned by the previous designer's session outlived that session and
kept writing `index.html` while a second designer was separately assigned the same
deliverable. Both produced a complete prototype. The surviving file is **the background
builder's**, kept because it is the more complete of the two: it covers the `M-01`…`M-13`
matrix with per-state rule notes, the tab-order overlay, and the drawer, filter, mark and
accessible-name specimens. **That coverage was not complete when the review ran**: `M-02`
(optional key, local server) had no row and no card, and there was no timestamped fixture.
Revision round 1 added the `M-02` state, a local-server single ("Ollama"), a last-connected
fixture on two Subscription sub-cards and the `M-12`-with-timestamp state, so the matrix rows
the card face can express are now all reachable from the State switch.
The second designer's version was discarded rather than merged,
its stale `prototype-*` and duplicate `dark-*`/`light-*` captures were deleted, and the whole
screenshot matrix above was re-captured from the file that ships. No screenshot in this
folder came from the discarded HTML.

## Rules introduced by this prototype

Tagged per the task's convention. `project-rule` and `user-requested` items are carried from
`design-spec.md` and `task-description.md`; they are not new here.

- `user-requested` — group header is mark + vendor word; single-connection cards keep their
  full name and badge.
- `lane-proposed` — **`L-5`**, the fixed `API`-then-`Subscription` order inside a group. This
  is **not** `user-requested`: the user approved grouping, not the intra-group sequence. It is
  Q-06 in `design-spec.md` §10 and is one of the items Gate 1.7 accepts or rejects. Q-06 covers
  the order *within* a group only; the group sequence stays today's pair order (`A-05`).
- `project-rule` — `D-13` the header carries no status; `D-10`/`R-16` accessible names keep the
  full connection name; `N-05`/`R-24 AC2` forbid `BRAND_MARKS` on the eager settings route;
  `N-07` 12 px text floor and 2 px focus ring; `A-35` no group chrome before data.

### Lane-introduced constraints

These are the `lane-proposed` decisions from `design-spec.md`, reproduced in-page under
"Lane-introduced constraints visible in this prototype". They are the items Gate 1.7 should
accept or reject; the prototype introduces **no further lane-proposed rule of its own**.

- **L-1** sub-cards are a recessed well (`inset` + faint border), not a second raised card.
- **L-2** no indentation for sub-cards.
- **L-3** no divider between sub-cards; 8 px gap only.
- **L-4** the group header carries no chip, count or summary.
- **L-5** fixed API-then-Subscription order inside a group.
- **L-6** the sibling key hint keeps full connection names.
- **L-7** the group card is non-interactive — no activator button, no tab stop.
- **L-8** `role="group"` + `aria-labelledby`, not a list role.
- **L-9** the header mark resolves from the subscription id (Claude uses `anthropic`).
- **L-10** the fallback glyph gets no tile, dimming or dashed frame.
- **L-11** the sign-in method leads the provenance line on a paired Subscription sub-card in
  every state.
- **L-12** `ptah-provider-mark`, never `ptah-brand-mark`.
- **L-13** new `data-testid="provider-vendor-group"` on the group root; no existing selector
  moves.

## Parity

The card-face regions, removals and retentions map to the `A-*` parity rows in
`../parity-inventory.md` via `design-spec.md` §3.4. The two approved removals shown here are
the avatar tile (`A-16`) and the auth-modality badge on paired sub-cards (`A-20`); everything
else on the face is carried over unchanged.
