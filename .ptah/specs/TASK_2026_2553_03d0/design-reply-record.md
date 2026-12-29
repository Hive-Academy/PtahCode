# Design — one `ReplyRecord` per reply, replacing the scattered reply state

TASK_2026_2553_03d0, in response to the peer coordinator's approval of the round-6 proposal.
Scope: `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts` and
`tts-playback-queue.ts`. Written before any test or code change, per the peer's work plan.

## What this replaces

Five separate pieces of state are removed entirely:

- `lastReply` / `lastReplyEpoch` — the "plain repeat" fallback. **Removed, not replaced.**
  Checked every caller of `retrySpeech()`: the "Retry speech" button only ever renders when
  `toast.action === 'retry-speech'`
  (`command-center-page.component.html:40`), and the only place that ever sets that action is
  `reportSpeechFailure()` (`command-voice-loop.ts:391`), called only from `onSpeechFailure()`,
  which (in the fixed design below) always either sets a record to `'failed'` first or — after
  the prompt fix below — does not show the button at all. So every reachable click already has a
  `'failed'` record to act on; `lastReply` never fires from the UI. No product behavior depends
  on it.
- `failedReply` (the single pin) — replaced by a record's `status === 'failed'`.
- `pendingReplyText` (`Map<attempt, {text, epoch}>`) — replaced by `replies`
  (`Map<attempt, ReplyRecord>`), which also carries status.
- `synthFailedIds` (`Set<number>`, sentence ids) — **removed, not replaced.** The queue
  (`tts-playback-queue.ts`) already knows, at the point it calls `onFailure`, whether the
  failure happened during synthesis (`resolveEntry`'s catch) or during playback (`fail()`).
  Passing that stage straight through the callback needs no bookkeeping structure, so there is
  nothing left that could leak. This also fixes round-6 finding 4 below, since a `'prompt'`-key
  failure has no record to tag either, and would otherwise have had no way to classify its own
  failure under a record-keyed scheme.

## The record

```ts
interface ReplyRecord {
  text: string;
  epoch: number;
  status: 'active' | 'failed' | 'retrying';
  failedAt: number; // monotonic; 0 until the record first becomes 'failed'
}
private readonly replies = new Map<number, ReplyRecord>(); // keyed by the record's CURRENT attempt id
private nextFailureSeq = 0;
```

Only `'reply'` and `'reply:retry'` group keys ever get a record. A `'prompt'` failure
(`onPendingPrompt` → `speakStatus(text, 'prompt')`) never did and still never does.

**Correction found while writing the tests, not during design:** "the most recent failure owns
Retry" means the most recent failure *event* in time, not the highest attempt id. `MAX_IN_FLIGHT`
(2) lets two different replies' sentences fail out of their own creation order, so comparing
`attempt` numbers can pick the wrong one. `failedAt` is a counter bumped every time a record
becomes `'failed'`; selection compares `failedAt`, not `attempt`.

## State table

| State | Event | Next state | What is heard |
| --- | --- | --- | --- |
| none (no record for this attempt) | A reply/status message is submitted, chunking yields ≥1 sentence, voice active and unmuted | **active** | Sentences enqueue and play in submission order once synthesized |
| none | Submitted, but chunking yields 0 sentences, or voice inactive/muted | none — no record created | Nothing (unchanged from today's `enqueueSpoken` no-op; fixes round-6 finding 2, since the record now can only ever be created together with an actual enqueue) |
| active | Any sentence of this attempt fails (synthesis or playback) | **failed** | The error toast shows "Retry speech"; nothing further of this attempt plays |
| active | Every sentence of this attempt reaches a terminal event (natural end, Skip, Stop, mute, or supersession) with no failure seen for this attempt | none — record deleted | Whatever already played; nothing more for this attempt |
| failed | Retry clicked, this record has the highest `failedAt` among `'failed'` records at the live epoch, voice active and unmuted, and no record of this epoch is `'retrying'` | **retrying** | Error clears; the same text resynthesizes under a new attempt, under key `'reply:retry'` |
| failed | Retry clicked, but voice inactive or muted | failed (unchanged) | Nothing; the pin is not consumed (round 5b #2, unchanged) |
| failed | A newer **user** send is confirmed (`armTypedTurn`, `origin: 'user'`) and this record's epoch is at or below the epoch that send superseded | none — record deleted | Nothing; Retry no longer offers this reply (round-6 finding 3's exit-time version of this rule; extended here to fire the moment supersession happens, not only at `exit()`) |
| failed | `exit()` | none — whole map cleared | Nothing |
| retrying | Retry clicked (on any record) | unchanged | Nothing; Retry is disabled while any record of the live epoch is `'retrying'` — no fallback (round-6 finding 1) |
| retrying | This attempt's sentences all end with no further failure | none — record deleted | The retried reply is heard |
| retrying | This attempt itself fails | **failed** (same record, re-keyed under the new attempt) | Error toast again; Retry becomes available for this same reply |
| retrying | Skip/Stop/mute/a newer user send discards it before it resolves | none — record deleted | Nothing further for this attempt |

Selection rule for Retry (replaces `failedReply ?? lastReply` entirely): among records whose
`epoch` equals the live `'reply'` epoch, if any is `'retrying'`, there is no target (disabled,
no fallback). Otherwise the target is the `status === 'failed'` record with the highest
`failedAt`, or none.

Removal rule (round-6 finding 3, generalized): a record leaves the map immediately once nothing
of its current attempt remains in the queue (`!playback.hasAttempt(attempt)`), **unless** its
`status` is `'failed'`, in which case it stays until it is retried to success, retried to a new
failure (re-keyed in place), superseded by a newer user send, or the loop exits. The map cannot
grow unboundedly in a long session: every record is either terminal-deleted on its own queue
event or swept on the next user send.

## Other two approved fixes, independent of the record

- **Finding 5 (stale play before the second invalidation).** `armTypedTurn`'s `'user'` branch
  already computes both invalidation thresholds before issuing either `invalidate()` call; the
  fix is to raise both `staleThrough` thresholds first, then call `discard()`/`pump()` once,
  exactly as `TtsPlaybackQueue.skipAll()` already does for Stop
  (`tts-playback-queue.ts:197-214`). No record involved.
- **Finding 4 (prompt failure borrowing the Retry button).** `onSpeechFailure` only ever showed
  the `'retry-speech'` toast action unconditionally, regardless of the failing sentence's group
  key. Gate it on `key === 'reply' || key === 'reply:retry'` (i.e., only when there is a record
  for Retry to act on). A `'prompt'` failure still reports the error, just without an action that
  has nothing correct to do.

## Call-site changes (mechanical, from the table above)

- `onTurnBoundary`, `abandonTurn`: replace `rememberReplyText(...)` + `enqueueSpoken(...)` with
  one `submitReply(text, group, 'active', origin)` that chunks first and only creates a record
  and enqueues when chunking yields ≥1 sentence.
- `retrySpeech`: selection per the table; on a valid target, `submitReply(target.text,
  nextGroup('reply:retry'), 'retrying', null, /* replace */ target.attempt)` — `replace` deletes
  the old attempt key as part of re-keying to the new one.
- `onSpeechFailure(sentence, stage)`: takes the stage from the queue now; sets the record (if
  one exists for `sentence.group.attempt` and the key is reply-like) to `'failed'`; gates the
  toast's retry action on the same key check.
- `onPlaybackState`'s terminal branch: on `!playback.hasAttempt(attempt)`, delete the record
  unless its status is `'failed'`.
- `armTypedTurn`'s `'user'` branch: after raising both thresholds, sweep `replies` for
  `status === 'failed' && epoch <= previous` and delete them, in addition to the existing
  invalidate calls (which already clean up non-`'failed'` records via the normal discarded path).
- `exit()`: `this.replies.clear()` replaces the two old clears.
- `tts-playback-queue.ts`: `PlaybackFailure` gains a `stage: 'synthesis' | 'playback'` parameter,
  set at its two call sites (`resolveEntry`'s catch, `fail()`); `synthesize()` in
  `command-voice-loop.ts` drops its own bookkeeping and just rethrows.

Everything already covered by rounds 1–5c (Skip/Stop scoping, epoch-based supersession, the
muted-click pin guard, the empty-fallback-sentence pin, the backend-vs-user origin rule) is
unchanged in behavior; only its storage changes.
