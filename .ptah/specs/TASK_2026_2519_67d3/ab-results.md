# Dev A/B results — TASK_2026_2519_67d3 (2026-12-17)

## Setup

- Builds (Ptah Dev, `nx build-dev`): **base** = `379f48139a` (before #1885, so no Phases B, C, D);
  **main** = `57958d3c91` (Phases A–D); **branch** = this PR at `6131bf91de`
  (the later fix `40e7e00390` changes telemetry only, no prompt text).
- Harness: Playwright `_electron` probe (not committed), isolated HOME and app profile per run, the
  real Claude login, Claude Haiku, yolo autopilot, one new chat tab per prompt.
- Fixtures: a shallow clone of PtahCode (`main`) and of Hive-Academy/roocode-generator, each with
  seeded bugs. One run per prompt and build. The runs are sequential; parallel dev instances lost
  the Ptah MCP server, and those results were discarded.
- Prompts: P1 question, P2 bounded fix, P3 long inventory (one Read per file, 68–84 tool calls),
  P4 child session with a two-item "Parent here" fix.
- Limits: one run each (directional only); the isolated HOME has no memory store, so the memory
  snapshot cut is not exercised; PtahCode P1 expected 0.1, but the seeded fixture had 0.01, so its
  answer check fails for every build in the same way.

## Task success (seeded checks)

| Fixture | Prompt | base | main | branch |
| --- | --- | --- | --- | --- |
| roocode | P1 / P2 / P3 / P4 | pass / pass / pass / pass | pass / pass / pass / pass | pass / pass / pass / pass |
| PtahCode | P2 / P3 / P4 | pass / pass / pass | pass / pass / pass | pass / pass / pass |

No loss of task success in main or branch.

## 60-call notice (Phase D)

| Fixture | P3 tool calls (base / main / branch) | Notice (base / main / branch) |
| --- | --- | --- |
| roocode | 82 / 82 / 83 | no / yes / yes |
| PtahCode | 69 / 68 / 68 | no / yes / yes |

## Cost per prompt (main thread: first-call context; weighted k-tokens)

| Fixture | Prompt | base | main | branch |
| --- | --- | --- | --- | --- |
| PtahCode | P1 first call | 40,171 | 39,989 | 40,068 |
| PtahCode | P3 weighted | 640k | 624k | 516k |
| PtahCode | P4 child first call | 48,739 | 48,818 | 48,619 |
| roocode | P3 weighted | 410k | 335k | 352k |
| roocode | P4 child weighted | 89k | 52k | 46k |

The prompt cuts (~275 o200k tokens) are inside run-to-run noise on the first call, except the
child contract (−199 tokens on the child's first call). Weighted totals move with the agent's path
more than with the build; single runs cannot separate the two.

## Telemetry end to end

One branch run with the profile kept wrote one row to `session_first_call_metrics` in the dev
`sessions-dev.sqlite`, integers only: core 8,509, ui 566, symbols 1,401, host system 9,077 chars;
first response input 2, cache write 4,646, cache read 25,664 tokens. The profile was deleted after
the check.
