# Research seed evidence - TASK_2026_2354_d7a8 (batch D4, research step)

Collected 2026-11-29 (`fetchedAt` = `2026-11-29` for every row). Evidence only; a separate lane encodes it.
Procedure followed: `plan-part-df.md` § "Research procedure (lane-3)"; row schema `seed-source.ts:19-41`,
alias schema `seed-source.ts:45-64` plus `evidenceRef`.

Rules applied (restated):
- Every value comes from a public, dated board row that was read today. No value, date or license is invented.
- `licenseId` is the license the source declares for its data; no board read today declares one, so every row
  is `NOASSERTION`. A repository code license is not a data license and was not used.
- An alias exists only when a public vendor page names the same model (same vendor id/display name, same
  effort where the id encodes one). No fuzzy match, no family-only inference, no "newer version" equivalence.
- Terminal-Bench measures agentic terminal work that ends in a working change, so every row is `implement`.
  No value is copied to `review`, `tests`, `docs`, `research` or `plan`.
- Stale = `asOf` older than 180 days before 2026-11-29, i.e. before 2026-06-02. No shipped row is stale.
- Gaps are recorded, never filled.

Live model lists read first (machine-specific, not for the asset):
- codex: `~/.codex/models_cache.json` (mtime 2026-11-29 16:04) slugs `gpt-6.2-sol`, `gpt-6.2-astra`,
  `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`,
  `gpt-5.6-luna` (+ `gpt-reserve`, `codex-auto-review`). All ten listed slugs support effort `max`.
- antigravity, Kimi Code, opencode, in-process Claude: taken from the brief (not re-read by `agy models` or the
  provider; this lane runs no CLI).

## Sources checked

| Source | URL | Date seen | License | Measures | Used | Why |
| --- | --- | --- | --- | --- | --- | --- |
| Terminal-Bench 4.1 (official) | https://www.tbench.ai/leaderboard | 2026-11-29 | none declared -> NOASSERTION | agentic terminal tasks, resolution rate, per model+harness+effort | yes | official, 54 rows, per-row submission dates 2026-02-19..2026-11-18, exact model+effort labels, harness named |
| Terminal-Bench 4.1 (Snorkel mirror) | https://snorkel.ai/leaderboard/terminal-bench/ | 2026-11-29 | none declared | same board | corroboration only | same 54 rows, same scores and dates; lists GPT-6.1 Terra at rank 16 where tbench.ai shows a tie at 15 |
| SWE-bench Verified (benchleader, old seed source) | https://www.benchleader.com/benchmarks/swe_bench_verified_any | 2026-11-29 (page modified 2026-11-29) | none declared | issue resolution | no | newest row 2026-02-19: all stale; no installed model appears |
| SWE-bench Verified (official) | https://www.swebench.com/verified.html | 2026-11-29 | "All rights reserved", no data license | issue resolution | no | rows load dynamically, none readable; secondary reports (vals.ai) say the benchmark is saturated and no longer run on new releases |
| Aider polyglot | https://aider.chat/docs/leaderboards/ | 2026-11-29 (page updated 2025-11-20) | none declared | code editing | no | newest row 2025-10-03: all stale; no installed model |
| LiveCodeBench | https://livecodebench.github.io/leaderboard.html | 2026-11-29 | none seen | competitive coding | no | rows load dynamically, none readable; task is contest problems, a weak match for `implement` |
| Code Arena WebDev | https://arena.ai/leaderboard/code/webdev | 2026-11-29 (board date Nov 23, 2026) | none declared | human preference on building web apps | no | no per-row date; two views of the page disagree on ranks (Hydrogen 14 vs 15); GPT-6 Sol / Luna / GPT-5.6 rows have no score |
| Terminal-Bench 2.0 (Snorkel, archived) | https://snorkel.ai/leaderboard/terminal-bench-2-0/ | 2026-11-29 | none declared | terminal tasks | no | archived version, superseded by 4.1; rows undated |
| OpenAI model catalogue | https://developers.openai.com/api/docs/models/all | 2026-11-29 | n/a | alias evidence only | alias | lists display name and slug for all ten codex models |
| Antigravity models doc | https://antigravity.google/docs/models?app=cli | 2026-11-29 (undated page) | n/a | alias evidence only | alias | documents CLI id form `gemini-4-neon-xhigh` and Hydrogen's levels low/medium/high/xhigh |
| Kimi Code docs | https://www.kimi.com/code/docs/en/ | 2026-11-29 (undated page) | n/a | alias evidence only | alias | model table: `k3.1-pro` = K3.1 Pro, `k3` = K3, `kimi-for-coding` = K2.8 Preview |
| Vendor/press scores (anthropic.com, vals.ai, mixed-news, smartscope, benchlm) | search results | 2026-11-29 | n/a | mixed | no | vendor-run or third-party claims, disagree with each other; never used as score per procedure step 2 |

## Rows

Common fields for every row: `sourceId` = `terminal-bench-4.1`, `sourceRef` = `https://www.tbench.ai/leaderboard`,
`licenseId` = `NOASSERTION`, `fetchedAt` = `2026-11-29`, `taskKind` = `implement`,
`note` = `Terminal-Bench 4.1 resolution rate <score>% (rank <r>/54, harness <harness>); label by rank tercile; implement only`.
`sourceRow` is the model cell verbatim as tbench.ai prints it.

| # | sourceRow | benchmarkModel | benchmarkEffort | Harness | Rank | Raw score | asOf | Stale | value |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | GPT-6.2 Astra (max) | GPT-6.2 Astra | max | Codex | 6 | 62.1% ± 2.3 | 2026-11-17 | no | strong |
| 2 | GPT-6.2 Sol (max) | GPT-6.2 Sol | max | Codex | 7 | 61.5% ± 2.8 | 2026-11-17 | no | strong |
| 3 | GPT-6.1 Sol (max) | GPT-6.1 Sol | max | Codex | 9 | 60.9% ± 3.0 | 2026-09-29 | no | strong |
| 4 | GPT-6 Astra (max) | GPT-6 Astra | max | Codex | 10 | 60.3% ± 2.8 | 2026-09-03 | no | strong |
| 5 | GPT-6.1 Terra (max) | GPT-6.1 Terra | max | Codex | 15 (tie; Snorkel: 16) | 53.3% ± 3.1 | 2026-10-26 | no | strong |
| 6 | GPT-6 Sol (max) | GPT-6 Sol | max | Codex | 17 | 50.3% ± 3.2 | 2026-09-22 | no | strong |
| 7 | GPT-5.6 Sol (max) | GPT-5.6 Sol | max | Codex | 23 (tie) | 38.5% ± 3.8 | 2026-06-26 | no (stale from 2026-12-23) | good |
| 8 | GPT-5.6 Terra (max) | GPT-5.6 Terra | max | Codex | 34 | 21.5% ± 3.3 | 2026-06-26 | no (stale from 2026-12-23) | good |
| 9 | GPT-5.6 Luna (max) | GPT-5.6 Luna | max | Codex | 38 | 17.6% ± 2.9 | 2026-06-26 | no (stale from 2026-12-23) | weak |
| 10 | GPT-6 Luna (max) | GPT-6 Luna | max | Codex | 40 | 15.2% ± 2.7 | 2026-09-22 | no | weak |
| 11 | Gemini 4 Hydrogen (high) | Gemini 4 Hydrogen | high | Antigravity CLI | 13 | 56.4% ± 3.0 | 2026-11-12 | no | strong |
| 12 | Kimi K3.1 Pro (max) | Kimi K3.1 Pro | max | Claude Code | 11 | 59.7% ± 4.2 | 2026-10-24 | no | strong |
| 13 | Kimi K3 (max) | Kimi K3 | max | Claude Code | 32 | 23.0% ± 3.7 | 2026-07-16 | no | good |

Rows read but not shipped (no installed target with matching id and effort): Opus 5.5 (max), Claude Code,
65.8%, rank 2, 2026-09-22; Sonnet 5.5 (max), Haiku 5.5 (max), Fable 5.2 (max) and the other non-installed models.
Shipping them would only add `noAlias` counts.

## Aliases

`benchmarkEffort` as in the row. Codex slugs carry no effort, so the codex targets set `effort: max` (the row's
effort; every slug supports `max` in `models_cache.json`). Antigravity's id encodes the effort, so its target
omits `effort` (the id is the effort). Kimi targets set `effort: max` (the row's effort).

| sourceId | benchmarkModel | benchmarkEffort | family | model | effort | evidenceRef |
| --- | --- | --- | --- | --- | --- | --- |
| terminal-bench-4.1 | GPT-6.2 Astra | max | codex | gpt-6.2-astra | max | https://developers.openai.com/api/docs/models/gpt-6.2-astra (catalogue: "GPT-6.2 Astra" = gpt-6.2-astra) |
| terminal-bench-4.1 | GPT-6.2 Sol | max | codex | gpt-6.2-sol | max | https://developers.openai.com/api/docs/models/gpt-6.2-sol (page title "GPT-6.2 Sol", id gpt-6.2-sol) |
| terminal-bench-4.1 | GPT-6.1 Sol | max | codex | gpt-6.1-sol | max | https://developers.openai.com/api/docs/models/all ("GPT-6.1 Sol" = gpt-6.1-sol) |
| terminal-bench-4.1 | GPT-6 Astra | max | codex | gpt-6-astra | max | https://developers.openai.com/api/docs/models/all ("GPT-6 Astra" = gpt-6-astra) |
| terminal-bench-4.1 | GPT-6.1 Terra | max | codex | gpt-6.1-terra | max | https://developers.openai.com/api/docs/models/gpt-6.1-terra ("GPT-6.1 Terra" = gpt-6.1-terra) |
| terminal-bench-4.1 | GPT-6 Sol | max | codex | gpt-6-sol | max | https://developers.openai.com/api/docs/models/all ("GPT-6 Sol" = gpt-6-sol) |
| terminal-bench-4.1 | GPT-5.6 Sol | max | codex | gpt-5.6-sol | max | https://developers.openai.com/api/docs/models/all ("GPT-5.6 Sol" = gpt-5.6-sol) |
| terminal-bench-4.1 | GPT-5.6 Terra | max | codex | gpt-5.6-terra | max | https://developers.openai.com/api/docs/models/all ("GPT-5.6 Terra" = gpt-5.6-terra) |
| terminal-bench-4.1 | GPT-5.6 Luna | max | codex | gpt-5.6-luna | max | https://developers.openai.com/api/docs/models/all ("GPT-5.6 Luna" = gpt-5.6-luna) |
| terminal-bench-4.1 | GPT-6 Luna | max | codex | gpt-6-luna | max | https://developers.openai.com/api/docs/models/gpt-6-luna ("GPT-6 Luna" = gpt-6-luna) |
| terminal-bench-4.1 | Gemini 4 Hydrogen | high | antigravity | gemini-4-hydrogen-high | (omit) | https://antigravity.google/docs/models?app=cli (CLI id form `--model gemini-4-neon-xhigh`; Hydrogen levels low/medium/high/xhigh) - see Open questions 1 |
| terminal-bench-4.1 | Kimi K3.1 Pro | max | kimi-code | k3.1-pro | max | https://www.kimi.com/code/docs/en/ (model table: `k3.1-pro` = K3.1 Pro, thinking default max) - see Open questions 2 |
| terminal-bench-4.1 | Kimi K3 | max | kimi-code | k3 | max | https://www.kimi.com/code/docs/en/ (model table: `k3` = K3, efforts low/high/max) - see Open questions 2 |

## Gaps

| family | models | reason | sources checked |
| --- | --- | --- | --- |
| antigravity | claude-opus-5-5-medium | only Opus 5.5 row is effort `max` under Claude Code; no row at `medium` or under Antigravity CLI; effort differs so no alias | tbench.ai 4.1, Snorkel 4.1, Code Arena WebDev (Opus 5.5 Max only) |
| kimi-code | kimi-for-coding (K2.8 Preview), kimi-for-coding-highspeed (K2.7 Code HighSpeed) | no public board row names K2.8 Preview or K2.7 Code HighSpeed | tbench.ai 4.1, Snorkel 4.1, Code Arena WebDev, Kimi Code docs |
| opencode | (provider-dependent) | lane models depend on configured providers; no benchmark row names opencode as harness and no installed id is known | tbench.ai 4.1, Snorkel 4.1 |
| claude (in-process subagents) | opus, sonnet, haiku (tiers) | tiers are not model ids; rows name versions (Opus 5.5, Sonnet 5.5, Haiku 5.5); mapping a tier to a version is family inference (same exclusion as `seed-matrix.ts:18-20`) | tbench.ai 4.1 |
| all families | review, tests, docs, research, plan | no public, dated, row-level board read today measures these kinds | all sources above |

## Label rule

One board, one fetch: Terminal-Bench 4.1 on tbench.ai, 54 ranked rows, fetched 2026-11-29. Rank as printed by
tbench.ai (ties share the rank). Terciles of 54 rows:
- `strong`: rank 1-18
- `good`: rank 19-36
- `weak`: rank 37-54

Applied identically to every row above. The rank is used, not the raw %, because the label must be comparable
within one board and date; the raw score and CI stay in `note`. Where Snorkel ranks a row differently
(GPT-6.1 Terra 15 vs 16) both ranks fall in the same tercile, so the label does not depend on the view.
No label sits on a boundary: the closest are rank 17 (`strong`) and rank 38 (`weak`). The labels map to the
existing scores `SEED_LABEL_SCORE` (`routing-constants.ts:55-57`); no row uses a raw `score` value.

## Open questions

1. Antigravity alias (row 11): the docs show the CLI id form `<model>-<effort>` by the Neon example and list
   `high` for Hydrogen, but no public page spells `gemini-4-hydrogen-high`. Recommendation: keep it, since the
   id form is the vendor's own and the board row ran under Antigravity CLI at `high`; drop it if the encoder
   reads "evidence names the same id" strictly. Confirm with `agy models` on this machine.
2. Kimi aliases (rows 12-13): the brief says the Kimi Code provider serves "the Kimi coding model"; the docs
   say `kimi-for-coding` is K2.8 Preview, which has no row. The `k3.1-pro` / `k3` aliases only match if the
   provider's live catalogue lists those ids (same behaviour as the old `z-ai/glm-5` alias). The Kimi rows
   ran under the Claude Code harness, which is close to the Ptah kimi-code lane (Claude Agent SDK) but not
   identical. Confirm the provider's live model ids.
3. Effort buckets: the codex rows are all at `max`; codex lanes routed at a lower effort get no seed prior.
   Whether the matrix should fall back to `*` is a design question, not an evidence one; the evidence supports
   `max` only.
4. Rows 7-9 (GPT-5.6, asOf 2026-06-26) turn stale on 2026-12-23; regenerate or accept the stale flag.
5. No board declares a data license; all rows are `NOASSERTION`. Whether redistributing the labels in a
   packaged asset needs a stated license is a licensing call for the coordinator.
