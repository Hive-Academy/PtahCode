# Context
Source: HANDOFF.md follow-up 8.
- Keys declared but read by nothing: embeddingModel, searchTopK, searchAlpha, coalesceMs,
  codexAutoApprove. Confirm each with `git grep` before removal.
- A removal needs user approval (orchestration rule). List the evidence per key and ask
  before any code change. Check settings export/import and migration of stored user files.

## Cancelled (2026-12-29)

Issue #2167 closed as not planned. Removing the unused keys needs migration work and changes no runtime behavior.

Issue and task sync (goal G7). It can be opened again when there is new evidence.
