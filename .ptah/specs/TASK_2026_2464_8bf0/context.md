# Context — TASK_2026_2464_8bf0

Redesign the Settings > Providers list in the Electron renderer.

## Request (from the parent session)

Three outcomes the user asked for:

1. **Wording repeats too much.** "API key" repeats on many cards and drawers. Audit all provider
   cards, drawers, key blocks and status lines. Say each thing once. Keep one term per concept.
   An earlier review found "No key saved" next to "No key stored"; one term must win.
2. **Provider icons are wrong or generic.** Use the correct brand logo for each provider through
   the existing icon system. Add no logo from an untrusted source. Use assets already in the
   repository, or official brand marks the repository already licenses. List any missing logo in
   the report.
3. **Group related connections in one card per vendor.** The main card header carries the vendor
   logo and name (for example the Anthropic mark and the name "Claude"). Inside it, one sub-card
   for the API connection and one for the subscription connection. Apply the same grouping to
   Codex and Antigravity. A single-connection provider stays as one card. The sub-card label
   drops the vendor word that the header already carries ("Subscription", "API"), while drawers
   and other stand-alone surfaces keep the full names "Claude (subscription)" and "Claude (API)".

Constraints: Electron first. Keep the status spine, sign-in gating, drawers, keyboard focus order
and `CONNECTION_DISPLAY_NAMES` working. Watch the settings build budget. No agent reads, prints or
copies a real key or token file. No force push. Privacy guard: `scripts/check-home-paths.mjs`.

## Environment

- Worktree: `/home/<user>/projects/PtahCode/.claude-worktrees/feat-providers-grouped-vendor-cards-ed33ce282bdb`
- Branch: `feat/providers-grouped-vendor-cards`, based on `origin/main` at `3cf880c186`
- Session: child session "providers vendor cards" of parent `2bfbbb6d-2f49-4d01-86d1-805a09a48dd8`
- Commit identity: one-time `-c user.name`/`-c user.email` from `git log -1 origin/main`
  (`Abdallah khalil <abdallah.khalil.nada@gmail.com>`)

## Overlap warning

PR #1798 (`fix/gemini-codex-api-cards-visual-followup`) touches the same cards: alignment, key
block and copy. This branch starts from `origin/main` now. Merge `origin/main` again after #1798
lands, or coordinate with the parent.

**Update 2026-12-13T18:10Z.** `git fetch origin` shows #1798 still open. `origin/main` moved to
`bd923c4171` through PR #1801, which changes `CLAUDE.md` only. The branch fast-forwarded to
`bd923c4171`, so the base commit is now that, not `3cf880c186`. PR #1801 makes a visual check
**mandatory** for any task that changes renderer templates, styles or rendering components, and it
removes the need to ask the user for that build. It also states that PNG files under
`.ptah/specs/**` stay git-ignored and must not be force-added, and that curated before-and-after
images belong in a pull-request comment.

## Gate 0.1 — CLI lanes

- Preference source: `ptah_memory_search` returned no hit. Preference unknown, so the
  no-preference default applies.
- Mode: **enabled**. Capable lanes are spawnable.
- Approval mode: **lane-review**. Gates 1, 1.7 and 2 pass on an approving cross-side review.
- Route id: `9f7a48b9-b303-44a4-9e58-2d8902096457` (issued 2026-12-13T15:51:45Z, expired).
- Route id for the remaining eight phases: `2d25c190-970f-4e17-befb-dbc6f29cba00`
  (issued 2026-12-13T18:05:11Z). Lane split: claude for `architecture`, `batch` and `completion`;
  codex for `gate2-review`, `implement` and `tests`; grok for `review` and `visual-review`.
  Warnings carried: `grok` has no usage source and **no fallback** for `visual-review`;
  `review` and `visual-review` rest on cold evidence (n = 2).

`ptah_agent_list` rows at Gate 0.1:

| Lane | Family | Status | Limit state |
| --- | --- | --- | --- |
| codex | codex | installed | confirmed room (Weekly 38%) |
| claude | claude | installed | unknown (limits not tracked) |
| grok | grok | installed | unknown (no usage source) |
| antigravity (Gemini) | antigravity | installed | Gemini Weekly 3%, not confirmed |
| antigravity (Claude/GPT) | antigravity | installed | AT LIMIT |
| kimi | kimi | installed | AT LIMIT (Monthly) |
| llama code | ollama-cloud | available | confirmed room |
| copilot, cursor, opencode, pi | - | not installed | - |

## Early grounding (orchestrator)

Facts found before the plan phase, to seed the inventory:

- `libs/shared/src/lib/providers/connection-display-names.ts` pairs six ids into three vendors:
  `claude-cli` + `anthropic` (Claude), `openai-codex` + `codex-api` (Codex),
  `antigravity-cli` + `gemini-api` (Antigravity).
- `libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.ts` holds `PROVIDER_BRAND_SLUGS`.
  It maps `anthropic`, `claude-cli`, `codex`, `openai-codex`, `antigravity-cli`, `grok`,
  `openrouter`, `ollama`, `kimi`, `z-ai`, `openai`, `github-copilot` and more.
  **It has no entry for `codex-api` or `gemini-api`**, the two API connection ids.
- `provider-brand-art.vendored.ts` already carries art for `anthropic`, `claude`, `codex`,
  `github-copilot`, `cursor`, `antigravity-google`, `opencode`, `grok`, `xai`, `ollama`,
  `openrouter`, `moonshot`, `zdotai`, `lm-studio` and `openai`. Most logos therefore exist in
  the repository; the defect is most likely in the id-to-slug mapping, not in the art.
- `scripts/brand-icons.manifest.json` is the input of `npm run vendor:brand-icons`. It lists the
  `provider` group for `anthropic` and `claude` only, so a new slug needs a manifest entry.
- Surface size: `providers-settings.component.ts` 1953 lines,
  `provider-setup-wizard.component.ts` 2726 lines, `provider-connection-card.state.ts` 968 lines,
  `provider-connection-card.component.ts` 755 lines.

## Before evidence, verified by the orchestrator on the running app

`screens/providers-cards-dark-1200-before.jpg` and `screens/cards-inventory-before.json` confirm
all three user outcomes from the running application, not from source reading alone. The
orchestrator opened both.

**Outcome 2, icons.** Every one of the eight cards reports `hasSvg: false`. Each shows a
two-letter tile instead. Two pairs of initials collide exactly as the `plan` phase predicted:
`anthropic` and `codex-api` both show "CA"; `claude-cli` and `openai-codex` both show "CS". In the
same screenshot, the Lanes table one section below draws correct brand logos for Codex and
Antigravity, so the icon system works on this screen and is simply not wired into these cards.

**Outcome 1, repeated wording.** On the "Claude (API)" card alone, the term "API key" appears four
times: the subtitle "API key · Used by 0", the status "Needs API key", the action "Add API key"
and the badge "API key". The "Antigravity (API)" and "Codex (API)" cards repeat the same four.

**Outcome 3, grouping.** Six flat cards carry three vendors. Each pair is adjacent but unlinked,
and the vendor name repeats on every row: "Claude (API)", "Claude (subscription)",
"Antigravity (API)", "Antigravity (subscription)", "Codex (API)", "Codex (subscription)".

The string "No key saved" is already live on the Antigravity and Codex API cards, which supports
the chosen term over "No key stored".

`cards-inventory-before.json` records the id, title, avatar text, `hasSvg` flag and status text of
every card at each theme and width. The "after" run writes the same file with the `after` suffix,
so the comparison is exact instead of visual.

## Blast radius warnings (from the `plan` lane's closing report)

The `architecture` and `batch` phases must plan for these three effects. They sit outside the
`providers` folder, so a batch that ignores them breaks CI.

1. **A new row in `PROVIDER_BRAND_SLUGS` reaches seven Command Center files.** Each one runs a
   "known provider" check against that table (`command-center-projection.source.ts:21`,
   `command-center-start.component.ts:254`, `command-node-detail.component.ts:153`,
   `command-overlay.component.ts:431`, `command-rail-header.component.ts:354`,
   `command-work-list.component.ts:233`, `scene/sprite-cache.ts:62`). An exact-table test in
   `brand-slugs.spec.ts` also breaks. Adding `codex-api` and `gemini-api` therefore needs that
   test updated and those checks reviewed.
2. **End-to-end selectors find a card by its full name in visible text.** A sub-card that shows
   only "API" or "Subscription" breaks them. The accessible name keeps the full connection name
   (decision D-10), so a selector can move to the accessible name instead of the visible text.
3. **Two parity rows have no test today**: drawer Overview focus order (`D-30`) and full list tab
   order (`F-01`). Both are marked "new test needed" and belong to the `tests` phase.

A smaller correction: the lane's closing report says 201 keep and 9 move; its own final count says
202 keep and 8 move. The file is the record.

## Settings build budget (the repository has no measured size, so the headroom stays unknown)

`apps/ptah-extension-webview/project.json:63-73` holds the only renderer budgets:

| Budget type | Warning | Error |
| --- | --- | --- |
| `initial` | 2.5 MB | 4.1 MB |
| `anyComponentStyle` | 10 KB | 20 KB |

`anyComponentStyle` is the budget this task can break: one new vendor group card component with
large inline styles can pass 10 KB on its own. Keep each new component's `styles` block small and
reuse the existing card styles.

The current headroom needs a build, which CI runs on every push (`.github/workflows/ci.yml` runs
`nx affected` for `build`). Do not run a local build to measure it.

## Visual-review harness (found by the orchestrator, for the `visual-review` phase)

`apps/ptah-electron-e2e/src/design-preview/settings-providers-gate.shot.ts` already captures
Settings > Providers on the real backend with an isolated home and user data. It masks the OS user
name, so no personal path reaches a screenshot.

- Run command (from the repository root, after `build-dev` and `copy-renderer-dev` of
  `ptah-electron`):
  `node scripts/verify.mjs --exec --task providers-gate-shots -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts settings-providers-gate.shot`
- `PTAH_SHOT_DIR` sets the output folder, `PTAH_SHOT_SUFFIX` is `before` or `after`.
- `PTAH_SHOT_THEMES` defaults to `dark,light`; `PTAH_SHOT_WIDTHS` defaults to
  `1824,1440,1168,784,600`. The parent asked for 560, 800 and 1200, so pass
  `PTAH_SHOT_WIDTHS=1200,800,560`.
- Output file name pattern: `providers-<name>-<theme>-<width>-<suffix>.jpg`.
- Screenshot output folder for this task: `.ptah/specs/TASK_2026_2464_8bf0/screens/`.
- The harness runs `build-dev` and `copy-renderer-dev` of `ptah-electron`. CLAUDE.md forbids build
  targets unless the user asks; the parent asked for an Electron visual review, so this build is
  authorized for the `visual-review` phase only.
- The harness centers on the CLI lanes matrix. The `visual-review` phase must confirm that the
  grouped vendor cards are inside the captured region, and extend the shot script if they are not.
</content>
