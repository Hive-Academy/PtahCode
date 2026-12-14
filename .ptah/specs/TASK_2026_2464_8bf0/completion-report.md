# Completion report — TASK_2026_2464_8bf0

Settings > Providers, grouped vendor cards. Branch `feat/providers-grouped-vendor-cards`.

## 1. Missing brand marks (the user asked for this list)

The icon system has two tables. `PROVIDER_BRAND_SLUGS`
(`libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.ts:74-104`) maps a provider id to a slug.
`PROVIDER_BRAND_ART` (`provider-brand-art.vendored.ts:41`) holds the artwork for that slug. A
provider id that is in neither table shows the initials avatar (design rule AD-07).

### 1.1 Providers with no brand mark

| Provider | Id | What shows today | Why there is no mark |
| --- | --- | --- | --- |
| Sakana (Fugu) | `sakana` | Initials avatar `S` | No vendored artwork and no slug. The repository holds no Sakana mark, and none was added: the task rule allows only art the repository already licenses. |
| Requesty | `requesty` | Initials avatar `R` | Same reason. |

### 1.2 Product marks that are drawn by the vendor mark

These two render a correct and licensed mark, but it is the vendor's mark, not the product's.

| Surface | Mark used | Product mark that is missing |
| --- | --- | --- |
| Antigravity group header and its two sub-cards | `antigravity-google` | A Gemini product mark. The group is the Antigravity vendor, so the Antigravity mark is correct for the header. A Gemini mark would only be needed if a future card names Gemini itself. |
| Kimi Code single card | `moonshot` | A Kimi product mark. Moonshot AI is the vendor of Kimi, so the vendor mark is correct and not wrong art. |

### 1.3 What to do about them

Nothing in this pull request. Adding a logo needs the official brand file and a vendoring run
through `scripts/brand-icons.manifest.json`, with the licence and trademark note that
`provider-marks.data.ts` requires. That is a separate task with its own licence check. Until then
the initials avatar is the designed fallback, and it is correct behavior, not a defect.

## 2. Marks that this task fixed

Before the change every card showed an initials avatar, and four of the eight collided in pairs:
`CA` for both "Claude (API)" and "Codex (API)", `CS` for both "Claude (subscription)" and
"Codex (subscription)". The capture proves the change: `cards-inventory-base.json` has
`hasSvg: false` on all eight cards; `cards-inventory-after.json` has a mark on each of the three
group headers and on both single cards, and the sub-card avatars are `null`, so the collisions are
gone.

| Surface | Mark |
| --- | --- |
| Claude group header, and the Claude (API) drawer | Anthropic |
| Antigravity group header | Antigravity |
| Codex group header | OpenAI Codex product mark |
| GitHub Copilot single card | GitHub Copilot |
| Kimi Code single card | Moonshot |

The independent visual review asked whether Codex should wear the corporate OpenAI mark instead of
the Codex product mark. The user named "OpenAI/Codex", and the card is the Codex connection, so the
product mark stays (decision 37).

## 3. Bundle size (R-24 AC3)

Both figures come from the `checks` job of pull-request CI, which runs
`nx affected -t build --exclude=ptah-docs` and then `npm run gate:eager-closure` over
`dist/apps/ptah-extension-webview/browser-stats.json`. The same build configuration
produced both.

| Build | Commit | Eager inputs | Initial chunk bytes | Production build | CI run |
| --- | --- | --- | --- | --- | --- |
| Before | `dbdb59041b` (pull request #1798, the parent of this branch's base merge `45c09c4a64`) | 2 | 2812 | passed, no budget warning | 49161509040 |
| After | `1c5824debf` | 2 | 2812 | passed in 1 m 3 s, no budget warning | 49210612985 |

The eager-closure figures are identical, so this task adds no eager input and no initial
chunk bytes. The renderer enforces its size limit through the Angular budgets in
`apps/ptah-extension-webview/project.json:63-74`: `initial` warns at 2.5 MB and fails at
4.1 MB, `anyComponentStyle` warns at 10 KB and fails at 20 KB. Both production builds
passed with no budget line in the log, so the initial bundle stayed under the warning
limit on both sides.

**What this record does not contain.** Nx prints the Angular per-chunk size table with its
dynamic output style, so CI does not inline it; the table is therefore not available for
either side. No local production build was made for the base commit, so there is no
per-chunk before-and-after comparison. The evidence above is the gate value and the budget
result, not a per-chunk table.

R-24 AC2 is already verified in source: no file under `libs/frontend/chat/src` or
`apps/ptah-extension-webview/src` names `BRAND_MARKS`. Its one importer is
`brand-mark.component.ts`. `provider-mark.component.ts` imports the small `PROVIDER_BRAND_ART`
subset instead, and names `BRAND_MARKS` only in a comment that forbids it.

## 4. Follow-ups this task did not take

Each item is recorded, not claimed as done.

| Item | Why it stayed out | Evidence |
| --- | --- | --- |
| Four forbidden key-state strings in `libs/frontend/core/src/lib/services/connection-credential-labels.ts:50-57, :78, :100` | They are unreachable fallbacks: every native id resolves its state before the labels are read. The file is shared with other surfaces, so removing rows risks more than it returns. | Code review of record, finding F-4 (`code-review-round-1.md`); decision 40 |
| The Ptah AI CLI agents table still reads "Needs API key" (`libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts:321`) | Settings > Ptah AI is a different surface, outside this task's scope. The approved term table covers the providers surface. Ten spec files in that folder pin the string, so aligning it is its own task. | Decision 44; `settings-orchestration.e2e.spec.ts:553-557` |
| No per-chunk bundle table | Nx does not inline the Angular size table in CI, and no local production build was made for the base commit. | Section 3 |
