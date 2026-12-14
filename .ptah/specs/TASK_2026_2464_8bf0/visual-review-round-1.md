image-read: yes

# Visual Review — Round 1 (`TASK_2026_2464_8bf0`)

**Scope examined:** All 16 `-after.jpg` captures under `.ptah/specs/TASK_2026_2464_8bf0/screens/` (`1200`, `800`, `560` × `dark`/`light` for cards and drawers) and `.ptah/specs/TASK_2026_2464_8bf0/screens-400/` (`400` × `dark`/`light` for cards and drawers), compared strictly against the 12 `-base.jpg` baselines in `screens/`. All `*-before.jpg` files were ignored.

**Residual uncertainty / uncaptured states:**
- Only the `Claude (API)` drawer (`Credentials` tab) is captured; there is **no evidence** for `Overview & Used By`, `Models & Tiers`, or the drawers of `Claude (subscription)`, `Antigravity`, `Codex`, `GitHub Copilot`, or `Kimi Code`.
- `Kimi Code` sits below the vertical fold in the 400 px card captures.
- Static captures show resting states only (no hover, keyboard focus ring, or active-press evidence on card faces or inline actions).
- The 400 px captures show `Settings > Providers` at 400 px width rather than a separate onboarding modal/wizard shell.

---

## 1. AS-2 — Narrow layout inside a group at the minimum track (560 px)

**Verdict:** `fail`

**Images & regions examined:**
- `screens/providers-cards-dark-560-after.jpg` and `screens/providers-cards-light-560-after.jpg` (all 6 paired sub-cards inside `Claude`, `Antigravity`, and `Codex`)
- Compared against `screens/providers-cards-{dark,light}-800-after.jpg` and `screens/providers-cards-{dark,light}-1200-after.jpg`

**Assessment:**
- At **1200 px**, all 6 paired sub-cards render in their two-column horizontal layout (title + provenance left, status + action right).
- At **800 px** (where the Settings left sidebar stays open, squeezing the main column) and **560 px** (sidebar collapsed), the container query triggers the stacked layout on every sub-card.
- On **5 of 6 sub-cards** (`Claude > API`, `Antigravity > API`, `Antigravity > Subscription`, `Codex > API`, `Codex > Subscription`), the stacked layout reads cleanly: no overlap, no truncated text, clear status line directly beneath the title/provenance, and unambiguous ownership inside each sub-card border.
- **Failure on `Claude > Subscription`** (upper-middle region of `providers-cards-dark-560-after.jpg` and `providers-cards-light-560-after.jpg`, and identically at 800 px in `providers-cards-{dark,light}-800-after.jpg`):
  1. **Inverted reading order:** The inline action `Sign in` stacks *between* the provenance line (`CLI sign-in`) and the status/attention line (`△ Main agent · Needs attention · Sign-in required`), unlike every other sub-card (e.g., `Codex > Subscription` reads `ChatGPT sign-in` → `● Sign-in required  Sign in`).
  2. **Broken left alignment:** `Sign in` is visibly indented ~8–10 px to the right of the left text rail (`Subscription`, `CLI sign-in`, `△ Main agent…`), carrying horizontal button padding despite having no visible button border or fill.
  3. **Unclear line ownership/role:** Without button chrome (and with the old `CLI` pill from `-base.jpg` removed), bare indented `Sign in` reads like an orphaned line of metadata wedged between provenance and status rather than an action owned by the status line.

---

## 2. R-23 AC3 — Narrow onboarding width (~400 px)

**Verdict:** `pass`

**Images & regions examined:**
- `screens-400/providers-cards-dark-400-after.jpg` and `screens-400/providers-cards-light-400-after.jpg` (full page, all three group cards `Claude`, `Antigravity`, `Codex`, plus top of `GitHub Copilot`)
- `screens-400/providers-drawer-dark-400-after.jpg` and `screens-400/providers-drawer-light-400-after.jpg` (`Claude (API)` drawer)

**Assessment:**
- All three vendor group cards (`Claude`, `Antigravity`, `Codex`) display their vendor header (SVG mark + vendor name) and both nested sub-cards (`API` and `Subscription`) completely inside the 400 px frame with intact outer and inner borders in both dark and light themes.
- **No horizontal scroll** appears on the page, cards, or drawer, and **no label is cut or truncated**.
- **Scope note:** These captures exercise `Settings > Providers` at 400 px rather than a dedicated onboarding container (no evidence for any separate onboarding wrapper), and `Kimi Code` is scrolled below the vertical fold.
- **Non-blocking polish issues observed at 400 px** (tracked in Section 5 & Findings table): `Claude > Subscription` retains the indented `Sign in` line and wraps its warning row onto two lines leaving a dangling middot (`△ Main agent · Needs attention ·` / `Sign-in required`); the `9 available in catalog` chip wraps with a ~12 px left indent; and the `Claude (API)` drawer wraps its `Models & Tiers` tab onto a second row beneath the active `Credentials` underline.

---

## 3. Sub-card hit target at 560 px

**Verdict:** `fail`

**Images & regions examined:**
- `screens/providers-cards-dark-560-after.jpg` and `screens/providers-cards-light-560-after.jpg` (all 6 paired sub-cards inside `Claude`, `Antigravity`, `Codex`, plus `GitHub Copilot` and `Kimi Code` for comparison)
- Compared with `screens/providers-drawer-{dark,light}-560-after.jpg` (for button styling contrast)

**Assessment:**
- **Clear card area to open the drawer — adequate:** Because status and action stack on the left under the title/provenance at 560 px, the right ~50–65% of every paired sub-card (`Claude > API`, `Antigravity > API`, `Antigravity > Subscription`, `Codex > API`, `Codex > Subscription`) and the right ~75% of the upper rows of `Claude > Subscription` remain open card surface.
- **Sibling control crowding — none:** Each paired sub-card shows at most one inline action control (`Add key`, `Sign in`, or `Retry`), so two sibling buttons never collide.
- **Action cluster vs. card body separability — fail:**
  1. **No button chrome at rest:** Every card action (`Add key`, `Sign in`, `Retry`, `Check again`) renders as flat, borderless, un-filled text in the same ink and weight as adjacent status text. By contrast, `Add key` inside the drawer (`providers-drawer-{dark,light}-560-after.jpg`) has a clear pill border, and on `GitHub Copilot` / `Kimi Code` the non-interactive `CLI` badge has a pill border while the interactive `Check again` control does not.
  2. **Invisible hit-box boundary near horizontal center:** On `Claude > API` (`Add key`), `Antigravity > API` (`Add key`), `Codex > API` (`Retry`), and `Codex > Subscription` (`Sign in`), the bare text action sits ~35–55% across the card width, separated from the drawer-opening status text on its left by only ~16–22 px of blank space and with no visible boundary separating it from the drawer-opening card surface around it.
  3. **Vertically cramped action on `Claude > Subscription`:** Bare `Sign in` sits tightly (~4–6 px vertical gap) between `CLI sign-in` above and `△ Main agent · Needs attention · Sign-in required` below, increasing mis-tap risk between the `Sign in` button and the enclosing card face trigger.

---

## 4. Brand marks

**Verdict:** `pass`

**Images & regions examined:**
- `screens/providers-cards-{dark,light}-{1200,800,560}-after.jpg` (all 3 group headers and both single cards)
- `screens-400/providers-cards-{dark,light}-400-after.jpg` (`Claude`, `Antigravity`, `Codex`, `GitHub Copilot`; `Kimi Code` is below the fold)
- `screens/providers-drawer-{dark,light}-{1200,800,560}-after.jpg` and `screens-400/providers-drawer-{dark,light}-400-after.jpg` (`Claude (API)` drawer header)
- Compared against `-base.jpg` (which showed two-letter monogram tiles `CA`, `CS`, `AA`, `AS`, `GC`, `KC` on every card and drawer)

**Vendor-by-vendor verification:**
- **Claude (Anthropic):** Official Anthropic `A\` monogram rendered in the `Claude` group header across all card captures and in the `Claude (API)` drawer header. Crisp, properly scaled, uncropped, high contrast in both dark (white on dark) and light (near-black on light).
- **Antigravity:** Official Antigravity stylized arch/peak mark in the `Antigravity` group header across all card captures. Crisp, properly scaled, uncropped, high contrast in both themes.
- **Codex (OpenAI):** Renders the official **OpenAI Codex product mark** (rounded cloud silhouette with knocked-out `>_` terminal prompt, matching the Lanes table in `-base.jpg`). Crisp, uncropped, legible and high contrast in both dark and light themes at all widths. *Strict note (Minor):* this is OpenAI's **Codex product mark**, not the corporate OpenAI 6-petal Blossom mark; if the corporate OpenAI Blossom was specifically wanted on the vendor header covering both `API` and `Subscription`, swap to the OpenAI Blossom.
- **GitHub Copilot:** Official GitHub Copilot visor/mascot mark in the single card across all card captures. Crisp, properly scaled, uncropped, high contrast in both themes.
- **Kimi Code (Moonshot):** Official Moonshot AI striped-moon disc mark in the single card across `1200`, `800`, and `560` px dark and light captures (`Kimi Code` is below the fold at `400` px). Crisp, properly scaled, uncropped, high contrast in both themes.
- **Other drawers:** No evidence for brand marks inside non-Claude drawers (uncaptured).

---

## 5. Grouping and wording as rendered (cards and drawers)

**Verdict:** `fail`

**Images & regions examined:**
- All 8 `-after.jpg` card captures (`1200`, `800`, `560`, `400` × `dark`/`light`) vs. `-base.jpg`
- All 8 `-after.jpg` drawer captures (`1200`, `800`, `560`, `400` × `dark`/`light`) vs. `-base.jpg`

**What passes:**
- **Grouping & vendor-word shedding:** `Claude`, `Antigravity`, and `Codex` group headers carry the vendor name, and every nested sub-card drops it (`API`, `Subscription`). `GitHub Copilot` and `Kimi Code` remain standalone single cards with their full titles.
- **Drawer header cleanup:** `Claude (API)` drawer retains its standalone full title and removes the redundant `API key · No key saved` header subtitle that appeared in `providers-drawer-*-base.jpg`.
- **Theme & surface contrast:** Group-card-to-sub-card surface nesting, left status spines, status dots, primary `+ Connect provider` CTA, and drawer surfaces all maintain clear readability and contrast in both dark and light themes.

**Defects found:**
1. **Two different terms for one concept + repeated "API" (`Serious`):**
   - `Claude > API` shows **`Needs API key`** while `Antigravity > API` directly below it shows **`Needs key`** for the exact same missing-key state (`providers-cards-{dark,light}-{1200,800,560}-after.jpg`, `screens-400/providers-cards-{dark,light}-400-after.jpg`).
   - `Claude > API` also still repeats `API` inside a sub-card titled `API` (and `key` next to `Add key`). One term (`Needs key`) should win.
2. **Two different terms for one concept inside one drawer (`Moderate`):**
   - In `Claude (API)` drawer → `Credentials` tab (`providers-drawer-{dark,light}-{1200,800,560}-after.jpg`, `screens-400/providers-drawer-{dark,light}-400-after.jpg`), the section heading reads **`Stored API key`** (and the row below reads `Storage`) directly above the input status **`No key saved`** — mixing `stored` and `saved` in two consecutive lines (while also repeating `key` 3× across `Stored API key`, `No key saved`, and `Add key`).
3. **Repeated "CLI" on both single cards (`Moderate`):**
   - `GitHub Copilot` and `Kimi Code` show `CLI sign-in` under the title **and** a trailing bordered `CLI` pill badge (`providers-cards-{dark,light}-{1200,800,560}-after.jpg`). Paired sub-cards dropped their redundant pills, but single cards kept `CLI`. At 400 px (`screens-400/providers-cards-{dark,light}-400-after.jpg`), the redundant `CLI` pill wraps onto an extra 4th row inside `GitHub Copilot`.
4. **Drawer tab bar wraps awkwardly at 400 px (`Moderate`):**
   - In `screens-400/providers-drawer-{dark,light}-400-after.jpg` (top tab strip), `Models & Tiers` wraps onto row 2 while active `Credentials`'s bottom gold underline floats mid-header above `Models & Tiers`, detached from the tab strip's bottom divider.
5. **Triple "sign-in / Sign in" wording on subscription sub-cards (`Minor`):**
   - `Claude > Subscription` (`CLI sign-in` / `Sign-in required` / `Sign in`) and `Codex > Subscription` (`ChatGPT sign-in` / `Sign-in required` / `Sign in`) repeat the phrase three times in one card (`providers-cards-{dark,light}-{1200,800,560}-after.jpg`, `screens-400/providers-cards-{dark,light}-400-after.jpg`).
6. **Wrapped alert line trailing middot at 400 px (`Minor`):**
   - In `screens-400/providers-cards-{dark,light}-400-after.jpg` (`Claude > Subscription`), the wrapped warning line ends line 1 with a dangling middot (`△ Main agent · Needs attention ·`) and wraps `Sign-in required` beneath the `△` icon rather than the text column.
7. **Wrapped catalog count chip indent at 400 px (`Minor`):**
   - In `screens-400/providers-cards-{dark,light}-400-after.jpg` (top header under `Connections`), `9 available in catalog` wraps onto line 2 indented ~12 px right of `Connections` and `Filter connections`.
8. **Missing status spine on `Codex > Subscription` (`Minor`, pre-existing):**
   - `Codex > Subscription` displays red `● Sign-in required` without a red/amber left status spine, unlike `Claude > Subscription` and `Codex > API` (already present in `-base.jpg`).
9. **Uncaptured drawer tabs & other provider drawers:** **No evidence** for `Overview & Used By`, `Models & Tiers`, or any non-Claude drawer.

---

## Findings Summary

| # | Severity | Question | Image File(s) | On-Screen Region | Finding |
| --- | --- | --- | --- | --- | --- |
| 1 | **Serious** | Q1, Q3, Q5 | `providers-cards-{dark,light}-{800,560}-after.jpg`, `screens-400/providers-cards-{dark,light}-400-after.jpg` | `Claude` group → `Subscription` sub-card | Stacked `Sign in` sits indented ~8–10 px off the left rail *above* `△ Main agent · Needs attention · Sign-in required`, inverting status→action order and cramping vertically (~4–6 px) between provenance and alert lines. |
| 2 | **Serious** | Q3 | `providers-cards-{dark,light}-{1200,800,560}-after.jpg`, `screens-400/providers-cards-{dark,light}-400-after.jpg` | All sub-cards & single cards with actions (`Add key`, `Sign in`, `Retry`, `Check again`) | Inline action buttons render as flat, borderless text matching status text (unlike pill-bordered `Add key` in the drawer or the non-interactive `CLI` pill), leaving no visible boundary separating the button hit target from the clickable card face at 560 px. |
| 3 | **Serious** | Q5 | `providers-cards-{dark,light}-{1200,800,560}-after.jpg`, `screens-400/providers-cards-{dark,light}-400-after.jpg` | `Claude > API` vs. `Antigravity > API` status lines | Two terms used for one state (`Needs API key` on Claude vs. `Needs key` on Antigravity), and `Claude > API` repeats `API` inside an `API` sub-card. |
| 4 | **Moderate** | Q5 | `providers-drawer-{dark,light}-{1200,800,560}-after.jpg`, `screens-400/providers-drawer-{dark,light}-400-after.jpg` | `Claude (API)` drawer → `Credentials` tab | Mixes `Stored` (`Stored API key` / `Storage`) with `saved` (`No key saved`) in consecutive lines inside one drawer view; repeats `key` 3× in two rows. |
| 5 | **Moderate** | Q5 | `providers-cards-{dark,light}-{1200,800,560}-after.jpg`, `screens-400/providers-cards-{dark,light}-400-after.jpg` | `GitHub Copilot` & `Kimi Code` single cards | Repeats `CLI` in both `CLI sign-in` subtitle and trailing `CLI` pill badge; pill wraps onto an extra 4th row on `GitHub Copilot` at 400 px. |
| 6 | **Moderate** | Q2, Q5 | `screens-400/providers-drawer-{dark,light}-400-after.jpg` | `Claude (API)` drawer → top tab bar | `Models & Tiers` wraps to row 2 while active `Credentials` underline floats mid-bar above it, detached from the tab divider. |
| 7 | **Minor** | Q4 | `providers-cards-{dark,light}-{1200,800,560}-after.jpg`, `screens-400/providers-cards-{dark,light}-400-after.jpg` | `Codex` group header | Uses the official OpenAI **Codex** product mark (cloud + `>_`) rather than the corporate OpenAI 6-petal Blossom; confirm if vendor-level Blossom is preferred. |
| 8 | **Minor** | Q5 | `providers-cards-{dark,light}-{1200,800,560}-after.jpg`, `screens-400/providers-cards-{dark,light}-400-after.jpg` | `Claude > Subscription` & `Codex > Subscription` | "Sign-in" / "Sign in" appears 3× per card (provenance + status + action). |
| 9 | **Minor** | Q2, Q5 | `screens-400/providers-cards-{dark,light}-400-after.jpg` | `Claude > Subscription` warning row & top `Connections` header | Wrapped warning leaves trailing middot (`Needs attention ·`) and wraps under `△`; wrapped `9 available in catalog` chip indents ~12 px from left rail. |
| 10 | **Minor** | Q5 | `providers-cards-{dark,light}-{1200,800,560}-after.jpg`, `screens-400/providers-cards-{dark,light}-400-after.jpg` | `Codex > Subscription` left edge | Red `● Sign-in required` lacks a left status spine (pre-existing from `-base.jpg`, inconsistent with `Claude > Subscription` and `Codex > API`). |

---

## Overall Verdict

**FAIL — Changes Requested** (0 Blocking, 3 Serious, 3 Moderate, 4 Minor).

Grouping, vendor-word shedding, brand marks, and 400 px overflow containment represent a substantial visual improvement over `-base.jpg` in both dark and light themes. However, the redesign should not ship until the three Serious defects are resolved: (1) give inline card actions visible button affordance/separability from the clickable card face, (2) fix the `Claude > Subscription` stacked layout's left indent and action-above-status ordering at 800/560/400 px, and (3) unify `Needs API key` → `Needs key` on `Claude > API` (alongside unifying `Stored`/`saved` in the drawer and removing the redundant `CLI` pill on single cards).
