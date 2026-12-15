# Baseline evidence at `45c09c4a64` — TASK_2026_2464_8bf0

Captured by the orchestrator (child session "providers vendor cards 3") after PR #1798 merged, and
**before any code of this task landed**. This file is ground truth for the `batch`, `implement`,
`tests` and `visual-review` phases. Do not re-derive it.

## Why a second baseline exists

The `*-before.*` set was captured at `bd923c4171`, which is **not** the base commit of this task any
more. PR #1798 changed the rendered surface:

- `ptah-tokens.css` deleted `--ptah-card-spine-pad: 1.25rem`, and `ptah-card.css` removed the
  `padding-inline-start: var(--ptah-card-spine-pad)` rule for spined cards. Every provider card
  carries a status spine, so content alignment moved on every card.
- The card copy changed to "No key saved" in four places.

The `*-base.*` set is the true baseline. **Compare the "after" pass against `*-base.*`, never
against `*-before.*`.** The older set is kept, labeled pre-#1798, for history only.

Capture command: the documented one with `PTAH_SHOT_SUFFIX=base`, after
`nx run-many -t build-dev,copy-renderer-dev -p ptah-electron`, both under the verify lock. The
Playwright run passed in 7.9 s and needed no extra display setup.

## The card inventory, all 8 cards, stable across all 6 scenarios

Scenarios captured: dark and light, at 1200, 800 and 560. The four non-status fields below are
**identical in all six**, so they are reliable evidence.

| `id` | `title` | `avatar` | `hasSvg` |
| --- | --- | --- | --- |
| `anthropic` | Claude (API) | `CA` | **false** |
| `claude-cli` | Claude (subscription) | `CS` | **false** |
| `gemini-api` | Antigravity (API) | `AA` | **false** |
| `antigravity-cli` | Antigravity (subscription) | `AS` | **false** |
| `codex-api` | Codex (API) | `CA` | **false** |
| `openai-codex` | Codex (subscription) | `CS` | **false** |
| `copilot-cli` | GitHub Copilot | `GC` | **false** |
| `kimi-cli` | Kimi Code | `KC` | **false** |

Four facts this establishes:

1. **No card renders a brand mark today.** `hasSvg` is false for all eight, including the three ids
   that do have `PROVIDER_BRAND_SLUGS` rows. Request 2 is unmet on this surface in full.
2. **Two pairs of cards show identical initials**: `anthropic` and `codex-api` both show `CA`, and
   `claude-cli` and `openai-codex` both show `CS`. The grouped design removes the collision,
   because AD-09 gives the mark to the vendor header and leaves sub-cards with no mark at all.
3. **The three group pairs and the two singles are confirmed present** in the fixture:
   Claude (`anthropic` + `claude-cli`), Antigravity (`gemini-api` + `antigravity-cli`) and Codex
   (`codex-api` + `openai-codex`), plus `copilot-cli` and `kimi-cli` alone. So the grouped surface
   must show **5 top-level items**: 3 group cards and 2 single cards. That is a testable number.
4. `title` currently carries the vendor word on every paired card. After the change a sub-card
   title must shed it, for example "API" and "Subscription" under a "Claude" header.

## Two limits of this evidence, which the later phases must respect

1. **`status` is host-dependent and drifted on identical code.** Between the 18:55 and the 23:49
   capture, with no code change in between for those fields, `status` moved from "Needs API key" to
   "Check failed" and from "Connected" to "Sign-in required" on five scenarios. The values come
   from live host probes, so **`status` proves nothing in a before-and-after diff. Exclude it.**
   PR #1798 also reworked the auth status plumbing (`effective-route.ts`,
   `codex-account-probe.ts`, `auth-status-cache.ts`, `rpc-auth.types.ts`), so part of the drift may
   be real behavior. Either way it is not this task's evidence.
2. **The harness cannot see a group header yet.** `settings-providers-cards.shot.ts:129-146`
   enumerates connection cards and resolves each `id` through
   `closest('[data-connection-id]')`. A vendor group header is not a connection card, so **the
   header's brand mark would be invisible to the inventory**, and `hasSvg` would stay false for
   every row even after the marks land. The inventory would then prove the sub-card title change
   but not the icon fix, which is the core of request 2.
   **Action for the `batch` phase**: assign one harness addition that captures group headers, with
   the header name and whether the header renders an `svg` mark, as a separate list beside `cards`.
   The harness file is untracked and belongs to this task, so the change is in scope. Without it
   the icon work has no objective proof and the visual review falls back to eye comparison.

## What the inventory does and does not prove

| User request | Provable from the inventory | How |
| --- | --- | --- |
| 2. Correct brand logos | Yes, **after** the harness addition above | `hasSvg` per group header, and the removal of the duplicate `CA` and `CS` initials |
| 3. Vendor grouping | Yes | 8 flat cards become 5 top-level items, and each paired sub-card `title` sheds the vendor word |
| 1. Wording said once | **Only partly** | The inventory captures `title` and `status` only. Drawer, key-block and Overview wording is **not** captured, so the deduplication work needs its own evidence: the focused test assertions of the `tests` phase, plus the drawer screenshots |

The handoff's instruction to "prove the icon and wording changes with the JSON diff" is therefore
accurate for icons and grouping, and **incomplete for wording**. Do not report the wording work as
proven by the JSON diff alone.
