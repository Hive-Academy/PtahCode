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

## Second defect: an Ollama Cloud lane needed a local daemon

Added on the user's request (2026-12-23). `llama code` had no delivered result in 197 runs. Its
transcripts show ECONNREFUSED. Commit 5f6f0cca48 (2026-07-13) made the main chat and lanes with
their own key connect to ollama.com. A lane with no key of its own still got the daemon placeholder
and `127.0.0.1:11434`. The usage meter already read the main `ollama-cloud` key for such a lane, so
the lane showed confirmed room while it could not run.

`readPtahCliLaneKey` is now the one key rule for the run, the connection test and both model lists.

## Not in this task

- Codex pins, subagent routing and the review-family rule.
