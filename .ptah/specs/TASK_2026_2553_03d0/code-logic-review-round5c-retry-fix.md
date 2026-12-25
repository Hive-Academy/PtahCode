# Round 5c · Retry only · REVISE

**6/10, high confidence.** Two failures reproduced in memory with mocked dependencies. L = `command-voice-loop.ts`, Q = `tts-playback-queue.ts`.

- **Serious — Retry speaks the wrong reply.** Queue two-sentence A and backend B. Fail synthesis in order A1, B, A2. A1 deletes A’s text, B replaces the pin, then A2 raises a fresh error but Retry speaks B (L:261–271,531–535). Keep A mapped through its last terminal event (L:299–304).
- **Moderate — Muted turns accumulate text until exit.** Two muted replies and one failed turn left three entries with an empty queue. L:719–724,749–750 save before L:431 returns, so no cleanup event follows (L:1540). Save only when submitting the first sentence.

Queue ordering is correct. Active and pending reflect removal before terminal callbacks (Q:118–120,235–250,295–299,347–352). All three reply paths save exactly what they enqueue, including fallback and status (L:565–566,714–724,744–750). The remaining call uses `prompt` (L:446,570).

Supersession correctly wins over mute. After A fails, a newer user send, mute and Retry show the replacement explanation without speaking. Unmuting cannot restore A’s eligibility. For eligible targets, mute or inactivity preserves the error and pin (L:541–558).

Jest passed 134/134. TypeScript reported 14 errors, only the known `command-voice-loop.spec.ts:857` in scope.
