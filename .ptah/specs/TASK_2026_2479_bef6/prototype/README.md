# Prototype — Codex (API) runs from its own account home

Task `TASK_2026_2479_bef6` · phase `p2d-design` · for review, not production code.
Specification of record: `../design-spec.md`.

Open `index.html` in any browser, or:

```
file:///home/<user>/projects/PtahCode/.claude-worktrees/feat-codex-api-own-home-605ed41765e1/.ptah/specs/TASK_2026_2479_bef6/prototype/index.html
```

## What it is — and what it is not

**It is a static sample sheet, not a clickable prototype.** Revision 1 of this README implied more than
the page delivers; Gate 1.7 review finding F9 is corrected here. Precisely:

- One authored surface set, cloned by a 15-line script into two theme shells rendered side by side, so
  the light and the dark rendering can never drift. The left column is `ptah-glass` (the app's dark
  default, `apps/ptah-extension-webview/src/index.html:2`), the right is `ptah-glass-light`.
- **No control acts.** Every button is inert markup. Nothing navigates, submits, opens or closes.
- **There is no theme switch and no state switch.** Both themes are on screen at once, which is why no
  theme switch exists; every state is a labelled sample laid out in document order, which is why no
  state switch exists.
- **It shows a named sample of each surface's states, not every state of the specification.** The table
  under "States covered" lists exactly what is on the page, and the paragraph after it lists what is
  not.

Token values are copied literally into the page's own `<style>` block, with the source file and line
in a comment at the top. The prototype carries its own CSS because the app's production CSS purges
classes that never appear in a compiled Angular template — a prototype that imported the app stylesheet
would render unstyled. Every value is copied, none is invented. The page scaffold behind the two shells
uses `base-100` of `ptah-glass` (`#17191d`, `tailwind.config.js:317-358`), so no color on the page comes
from outside the two theme palettes.

Deliberate differences from the real app, stated so a reviewer does not read them as design:

- Fonts: the app uses Inter / JetBrains Mono (`tailwind.config.js:111-115`). The prototype uses the
  system sans and system mono, because no network or local font file may be loaded. Metrics differ
  slightly; the layout does not depend on them.
- Icons: the app uses Lucide (`ChevronRight`, `TriangleAlert`, `Eye`). The prototype uses text
  stand-ins (`›`, `⚠`, `👁`) with the same accessible names.
- `--bcm` (muted text) is written as its literal `oklch()` value from the theme source rather than
  resolved to hex, because that is how the project defines it.
- The prototype is not clickable: no control performs an action. States are laid out in document order
  instead, so every sample is visible at once and none has to be reached through a flow.

## States covered

37 labelled samples per theme shell. This is the complete contents of the page.

| Surface | Samples in the page |
| --- | --- |
| S1 Codex group | both ready · API not set up · API status unknown · migration running (subscription unblocked) |
| S2 Tab bars | `codex-api` with Accounts · `gemini-api` unchanged (three tabs) · `claude-cli` unchanged |
| S3 Accounts view | A no account yet · B ready · C signed out · D ChatGPT sign-in made outside Ptah · **E1 consent recorded · E2 consent never granted · E3 consent withdrawn or marker lost** · I key saved not active · F status unknown · G unavailable (attention spine) · H working · loading · stale (`Out of date` + `Try again`) · first-load error |
| S4 Default Codex row | checking · not checked yet · signed in with ChatGPT · signed in with an API key · **status unknown** · not signed in · not set up |
| S5 Migration | path 1 (saved slot) · **path 2 case 2a** (a key Ptah never stored) · **path 2 case 2b** (replacing a saved key) · **field guidance with a verified ChatGPT sign-in in the Codex (API) home** (Save key raises branch A; Save without activating leaves that sign-in as it is) · **recovery row 3** (slot write failed, old key still saved) · **row 3b** (slot write failed, no key saved: new runs stopped, key entry, and the eligible fresh consent) · **row 4** (activation failed) · **row 4b** (activation unconfirmed) · **saved-slot migration failed at provisioning, access survives** · **store-only save that cleared a marker, with its changed S1 card rendered beside the status** |
| S6 Confirmations | branch A · branch B verified occupant · **branch B unknown occupant** · **branch H, the first activation** · **branch F** · **branch E** · **branch C** · **branch I** · M1 · M2 · X (shared-home sign-out) · branch D · **the withdrawal that has no prompt, with its result sentence** |

Bold entries were added in Gate 1.7 round 1 to close review findings F2, F3, F4, F5, F6 and F7.
Round 2 changed copy only, in four S5 samples: the field guidance (F4, F5), row 3b (F3), the row 4
hint (F7) and the store-only save, which now renders its S1 card (F7). The sample count is unchanged.
Recovery row 2 (marker storage unreadable, then decided by the persisted marker) is specified in
`design-spec.md` §8.3 only and is not rendered.

Not in the page, and why:

- The account **detail view** (`account-detail-view.component.ts`) — because the Codex path no longer
  reaches it at all. After finding F1 the Codex (API) row has no `Manage` control and the detail branch
  is Claude-guarded (`design-spec.md` §6.3). There is nothing Codex-side to show.
- The **Claude Accounts tab** — unchanged by design (AC-6.12), and its before/after belongs to the
  Electron visual check, not to a static prototype.
- The **legacy (pre-separation) variants** of branches B, C, D, E and I — they are today's shipped
  prompts, unchanged, specified by citation in `design-spec.md` §9.1 rather than redrawn here.
- **Every hover, focus, busy and error transition** — a static page cannot show a transition. The
  busy state is sampled once (S3 H); the rest are specified in `design-spec.md` §11.2.

## The check that was actually run

Rendered with `ptah_browser_navigate` on the `file://` URL above and captured with
`ptah_browser_screenshot`. Headless Chromium.

All five captures were **retaken** in Gate 1.7 round 1 against the revised page, and one was added.
In round 2, `migration-both-themes-1440.jpg` was retaken, because it shows the start of the rebuilt
field guidance, and five captures of the changed samples were added. The other captures show no
changed copy and were not retaken.

| Screenshot | Viewport | What it shows |
| --- | --- | --- |
| `screenshots/both-themes-1440-viewport.jpg` | 1440×1000 | S1, both themes side by side |
| `screenshots/accounts-view-both-themes-1440.jpg` | 1440×1000 | S3 states E1/E2/E3, I, F/G/H and the S4 row states, both themes |
| `screenshots/migration-both-themes-1440.jpg` | 1440×1000 | **retaken in round 2** — S5 path 2 cases 2a and 2b with the revised warning, and the start of the rebuilt field guidance, both themes |
| `screenshots/field-guidance-recovery-both-themes-1440.jpg` | 1440×1000 | **new in round 2** — field guidance with ChatGPT in the Codex (API) home, recovery rows 3, 3b and 4, both themes |
| `screenshots/store-only-card-both-themes-1440.jpg` | 1440×1000 | **new in round 2** — the store-only save with its rendered S1 card, and the start of S6, both themes |
| `screenshots/field-guidance-dark-400.jpg` | 400×1000 | **new in round 2** — field guidance, row 3 and the start of row 3b at the narrow width, dark |
| `screenshots/recovery-3b-light-400.jpg` | 400×1000 | **new in round 2** — rows 3b, 4 and the start of 4b at the narrow width, light |
| `screenshots/store-only-card-light-400.jpg` | 400×1000 | **new in round 2** — the store-only save with its S1 card at the narrow width, light |
| `screenshots/confirmations-both-themes-1440.jpg` | 1440×1000 | **new** — S6 branches H (first activation), F, E, C and I, both themes |
| `screenshots/accounts-view-dark-400.jpg` | 400×1000 | S3 consent states and F/G/H at the narrow width, dark |
| `screenshots/migration-light-400.jpg` | 400×1000 | S5 path 2, both cases, at the narrow width, light |

What the captures established:

1. Both themes render every sample with readable text and distinguishable state dots. No state is
   carried by color alone: every dot sits next to its word, and the three consent states now differ in
   wording, not only in dot color (review F6 — visible in `accounts-view-both-themes-1440.jpg`).
2. At 400px the row grammar wraps as specified: the action cluster drops to a second line inside the
   row and stays right-aligned; no text truncates except the account label, which has a `title`.
3. No horizontal overflow at 400px: a DOM measurement in a 400px frame reports `scrollWidth 385`
   against `clientWidth 385`. At 1440px it reports `1425` against `1425`. The two-column scaffold
   stacks below 1140px so the surfaces are measured at the real viewport width.
4. **The measured contrast failure of `design-spec.md` §11.3 is visible**: in `ptah-glass-light` the
   `warning` border of the migration callout (1.83:1 against `base-200`) is a faint line. The warning
   is still unmistakable because it carries the `⚠ Read this first` badge and a bold lead sentence.
   This is the empirical basis for decision D-D10. No shared token was changed, and the separate audit
   of existing prompts that rely on that border is a follow-up, not part of this design.
5. A DOM check confirms the F1 fix structurally: the rendered page contains **zero** occurrences of a
   `Manage Codex (API)` control, 37 labelled samples in each of the two shells, and no duplicate `id`
   after the per-theme suffixing.
6. **Round 2 re-check** of the revised page, at 1440×1000 and at 400×1000: zero controls whose text
   contains `Manage`, zero controls whose text starts with `Add`, 74 labelled samples (37 per shell),
   no duplicate `id`, every `label[for]` and `aria-labelledby` resolves to an element, and no
   path-like text. At 1440px `scrollWidth 1425` equals `clientWidth 1425`. At 400px `scrollWidth 385`
   equals `clientWidth 385`, and no element extends past the right edge.

What was **not** checked, and must not be claimed:

- No Electron render. The mandatory Electron visual check in both themes with an isolated profile
  (AC-6.10, NFR-7, `CLAUDE.md` "Mandatory visual checks") belongs to a later phase. Nothing here
  substitutes for it.
- No screen-reader run. The roles, names and focus order in `design-spec.md` §11.1-11.2 are specified
  from the existing components' own behaviour; they were not exercised with assistive technology.
- No project check of any kind was run (`npm run verify`, `nx`, `build`, `serve`, `e2e` are all out of
  this phase's scope).

## Lane-introduced constraints

There are **eight**, and the same eight are listed in `../design-spec.md` under
`## Design-introduced constraints`. (Revision 1 listed six there against eight here — review F9. The
count is reconciled at eight; nothing was added or dropped.) Each is `[lane-proposed]` and needs Gate 1.7
acceptance before implementation. The full reasoning is in `../design-spec.md` under `## Decisions`.

1. `[lane-proposed]` No `Add account` control in the Codex Accounts view (D-D1).
2. `[lane-proposed]` The Codex (API) row carries no write **and no detail view**; `Open credentials`
   routes to the Credentials tab instead (D-D5, revised in round 1 to close finding F1).
3. `[lane-proposed]` No masked key hint in the Accounts list (D-D6).
4. `[lane-proposed]` Fixed vocabulary: "the Codex (API) home" and "the shared Codex home" (D-D9).
5. `[lane-proposed]` Row name `Default Codex account`, avatar letter `C` (D-D3).
6. `[lane-proposed]` A warning block never relies on the warn border alone, in two tiers: a
   loss-bearing warning adds a `warn` badge, a `TriangleAlert` icon and a bold lead sentence; a
   consequence warning keeps the existing title-plus-sentence grammar (D-D10, from the measured 1.83:1).
7. `[lane-proposed]` The migration offer lives in the Credentials tab, not in the Accounts view (D-D7).
8. `[lane-proposed]` `Status unknown` and `Unavailable` are two distinct states with different recovery
   controls (D-D11).

Two further decisions taken in round 1 are **not** on this list, because the approved requirements
already demand them: D-D12 (the first activation is branch H against a new signed-out Codex (API) home,
AC-1.6) and D-D13 (three consent states instead of one, AC-3.8 and AC-3.9). They are `[user-requested]`.

**No project component is banned by this design.** Badges, tooltips and every shared primitive stay
available, and `account-detail-view.component.ts` keeps serving the Claude path exactly as it does
today. Constraint 2 scopes a component to one provider; it bans nothing.

## Project rules this prototype follows

- `[project-rule]` Row, badge, button, form-section and sub-block grammar are copied from
  `libs/frontend/chat/src/lib/settings/providers/accounts/` and `connection-drawer/`; see the class
  table in `../design-spec.md` §3 for the source of each string.
- `[project-rule]` Muted text uses the `--bcm` token, never an alpha of `base-content`
  (`no-alpha-base-content.spec.ts`).
- `[project-rule]` State colors come only from `--state-ink-*` (`state-ink-contrast.spec.ts`).
- `[project-rule]` No file-system path appears in any surface, tooltip, badge or error (NFR-2); no
  account name appears in a path (NFR-3); key material appears only as the existing masked form
  (NFR-1, `codex-connection-confirmation.ts:119-123`).
- `[project-rule]` Spinners carry `motion-reduce` behaviour; the prototype disables its spinner
  animation under `prefers-reduced-motion`.
- `[project-rule]` The Claude Accounts tab and the `gemini-api` drawer are unchanged
  (AC-6.12, AC-8.5, AC-8.6, NFR-8).
- `[user-requested]` Everything in `task-description.md` revision 2 and `decisions.md` D9, D10, D18,
  D19, D23.

## Gate 1.7

This prototype and `../design-spec.md` are the artifacts for Gate 1.7. Implementation starts only
after the gate passes: the cross-side reviewer's `APPROVED` while CLI lanes are installed and enabled
(approval mode `lane-review`, `decisions.md` D5, D22), otherwise the user's explicit `APPROVED`.
