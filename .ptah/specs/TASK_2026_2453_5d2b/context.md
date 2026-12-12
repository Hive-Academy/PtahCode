# Context

Goal: Command Center voice speaks an orchestrator-written spoken block, in full, sanitized, taken from the
final assistant message (not the 280-char notification recap).

Evidence: /home/abdo/projects/PtahCode/.ptah/tmp/voice-playback-truncation-audit.md
Relation: TASK_2026_678 does not exist in this repo; no relatesTo. Sibling branch
`feat/command-center-orchestrator-only` edits `command-center-persona.ts` too.

Lanes (both codex, file-disjoint):
- A (voice lib + persona): spoken-text.ts(+spec), command-voice-loop.ts(+spec), command-center-persona.ts(+spec)
- B (plumbing): message-finalization.service.ts, turn-state-applier.service.ts, tab-manager.service.ts,
  command-center-page.controller.ts and their specs
Review: grok (different family from codex), one round.
