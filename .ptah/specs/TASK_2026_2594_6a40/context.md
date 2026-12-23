# Context

Type BUGFIX, depth Minimal. Phases: implement -> review -> completion.

## Problem

In 48 h (2026-12-21 to 2026-12-23) agent-started lanes went 79% to Codex and 16% to Antigravity.
The Antigravity limit state was `unknown` in 87 of 87 stored route snapshots, although its usage
was read successfully. `unknown` costs 5 points in the lane score. The median implement scores
(Codex 88, Antigravity 82) then differ by 6, one point outside the rotation band of 5.

## Cause

`classifyWindow` accepted a reading with no known last reset only from `provider-api`. The
Antigravity CLI reader reports `provider-unofficial` and only the next reset, so each fresh reading
was `not-confirmed`. An idle window (0% used, no reset) had the same result.

## Change

A fresh reading that the provider reports, by a documented source or not, is current when it has a
future reset, or when it is 0% with no reset. Estimated resets, nonzero use with no reset, stale and
aged readings keep their earlier states.

## Not in this task

- `llama code` (Ollama Cloud) lane failures: the lane has no key of its own and no local daemon runs.
- Codex pins, subagent routing and the review-family rule.
