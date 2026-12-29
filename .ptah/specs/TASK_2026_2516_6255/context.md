# TASK_2026_2516_6255 — Audit the context at session start

Program: TASK_2026_2484_b68b (item 4 of Phase D scope, follow-up item 2).

## Goal

Measure what fills the first API call of a Ptah Claude session (about 38k–55k tokens), part
by part, and propose reductions with an estimated saving each. Measure first.

## Measured so far (orchestrator, 2026-12-17)

First main-thread API call per session, Claude transcripts under `~/.claude/projects/*PtahCode*`,
context = input + cache read + cache write:

| Day | Kind | n | median | max |
| --- | --- | --- | --- | --- |
| 12-14 | main | 34 | 45958 | 55518 |
| 12-14 | child | 9 | 51160 | 53704 |
| 12-16 | main | 10 | 41465 | 52353 |
| 12-16 | child | 20 | 45122 | 50730 |
| 12-17 | main | 4 | 43490 | 53143 |
| 12-17 | child | 15 | 43109 | 51685 |

The first call also holds the first user prompt, so the floor without the prompt is lower.

## Gate 0.1

- Preference: user request "with our gemini, codex and other cli agents" (explicit). Lanes `enabled`.
- Approval mode: `lane-review`.
- Lanes spawnable: codex (confirmed room, weekly 23%), antigravity Gemini (38%, unconfirmed),
  grok, llama code (Ollama), unsloth intern. kimi at limit. claude lane disabled.
- Measurement lane: codex. Cross-side review of the report: antigravity Gemini.
