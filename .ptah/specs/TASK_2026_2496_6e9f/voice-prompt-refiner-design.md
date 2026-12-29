# Voice Prompt Refiner — Architecture Design

Task: TASK_2026_2496_6e9f. Layer 3 of the voice findings, delivered as pull requests L1 to L5.
Host: Electron (`apps/ptah-electron`). Renderer: `apps/ptah-extension-webview`.

This document designs a configurable model role that corrects a dictated prompt before the
Command Center agent receives it. Layers J and K are not designed here.

Revision 2. It carries the user's answers to the former open questions, the findings of the
code-logic review, and two parent decisions on routes and on role-to-key mapping. Section
numbers are stable from revision 1.

---

## 1. Summary of the decisions

| Question | Decision |
| --- | --- |
| Where the model call happens | Seam B only, before `submitDraft` (`command-voice-loop.ts:875`) |
| Which drafts are refined | Spoken drafts only. There is no typed-draft path and no setting for one |
| Where deterministic clean-up happens | Seam A, unchanged, owned by PR J and PR K |
| Draft safety during the call | The submit window opens before the call, and the send identity is captured and re-checked |
| GPU contention route | A CPU-pinned model through Ollama. The model is not chosen in this document. PR L4 benchmarks two sizes and picks one |
| Supported backends, first version | Ollama through its OpenAI-compatible `/v1` endpoint, and custom OpenAI-lane entries. Nothing else |
| Cloud tier | Deferred to PR L5. It needs a separate Anthropic-lane client |
| Model-call transport | A new thin one-shot HTTP client in the OpenAI-compatible shape, not the SDK background runner |
| Latency | 300 ms typical target. A 1.2 s hard cap, accepted by the user, with a raw fallback on expiry |
| Role registry | Extend the existing `BackgroundRole` union in the first phase, with an exhaustive role-to-key mapping |
| Settings surface | One place, the existing Background models surface. The voice panel carries a link only |
| RPC | `voice:refinePrompt` on `VoiceRpcHandlers` |
| Confidence | A number from 0 to 1, floored by a deterministic divergence check. The host enforces the thresholds |
| Hold policy | Every mode holds in the 0.50 to 0.80 band. A held draft never auto-sends |
| Language hint | Auto detect by default. The setting stays so the user can pin a dialect later |
| Failure policy | Submit the raw transcript and record a degradation note |
| GPU priority against the intern | No preemption. The refiner stays on the CPU, so it never takes the device from an intern lane and this design needs no intern cancel path. A GPU-backed entry the user selects waits, is refused with `device-busy`, and falls back to the raw transcript (Doc 2 decision 4, section 9.6 rule 9) |

---

## 2. How layers J and K complement this refiner

Layer J biases the recognizer with a language code and a term list. Layer K extends the local
filter to Arabic. Both are deterministic, free of latency and free of model cost. They ship
first for three reasons.

1. They reduce the work the refiner must do. A product name that the recognizer already hears
   correctly never needs a rewrite.
2. They set the vocabulary that the refiner reuses. The glossary of section 4.2 is the same
   term list that PR J sends to the recognizer and that PR K maps deterministically.
3. They remain the fallback. Every failure path of the refiner returns the text that layers J
   and K already produced, so the user never loses the free improvement.

The refiner never repeats the work of layer K. The refiner receives text that
`filterTranscriptNoise` has already cleaned (`command-voice-loop.ts:731`).

---

## 3. Placement: seam A and seam B

### 3.1 The two seams

Seam A is per clip. The raw transcript arrives at `command-voice-loop.ts:731`, the local filter
runs, and the text enters the draft at `:736-742`. Seam B is per draft. `runFinish` reads the
whole visible text at `command-voice-loop.ts:875` and calls `submitDraft` at `:888`.

### 3.2 Decision

Seam A carries no model call. Seam B carries the single model call.

Justification:

- Cost gating. The findings fix the rule that the rewrite runs only on a draft that is about to
  be sent, and never on an interim clip. A hands-free session produces one clip for every
  700 ms silence gap (`vad.ts:28`), so a per-clip call multiplies the model cost and the latency
  by the clip count.
- Correctness. A false start spans clip boundaries. The example from the findings,
  "سواء هنضيفها... أو", is two clips in hands-free mode. Only the whole draft shows the repair.
- Order safety. Clip results arrive in any order (`narration-draft.ts:1-5`) and a result that
  lands mid-submit is parked (`command-voice-loop.ts:718-719`). A per-clip model call adds a
  second asynchronous stage to that ordering problem for no gain.
- One place to cap. Seam B is a single await inside `runFinish`, so one timeout and one raw
  fallback cover the whole feature.

Seam A keeps one small change. The per-clip raw text is recorded so the user can see what was
heard before any rewrite. See section 5.4.

### 3.3 The insertion point and the concurrency contract

This subsection is the most important part of the design. A model call inside `runFinish` is an
await in the middle of a function that already owns draft identity, mic state and a submit
window. The review found five defects here. All five come from one mistake: treating the
`'sending'` mic state as a freeze. It is not one.

**What `'sending'` does not do.** `runFinish` sets `'sending'` at `command-voice-loop.ts:855`.
That state does not park clips, does not block `cancelDraft` and does not block a second finish.

- A clip that closes during the await reaches `onClip` at `:688`, and `onClip` parks a clip only
  when the submit window is open (`:689`, and `SubmitWindow.park` returns `false` while the
  window is closed, `submit-window.ts:25-29`). The window opens at `:886`, after the former
  refine position. So the clip is reserved and transcribed straight into the draft.
- `cancelDraft` (`:922-951`) does not check `'sending'`. It sets `this.completion = null` at
  `:931` and calls `this.draft.reset()` at `:939`, which bumps the generation
  (`narration-draft.ts:214`). Because `startFinish` dedupes only on `this.completion` (`:813`),
  a new finish can start while the old one is still awaiting.
- `sendCommand` captures `markedTabId`, `voiceGeneration`, the workspace path and `sessionId`
  before its own await and re-checks all four afterwards
  (`command-center-voice.service.ts:483-497`). The refiner must do the same, because its await
  is earlier.

**The contract.** The refine step runs after the blank check at
`command-voice-loop.ts:876-881` and before `submitDraft` at `:888`, in this exact order.

1. **Gate, with no await.** Return immediately and unchanged when the draft is not spoken, when
   a question or an approval is pending, when the role is disabled, or when the raw text exceeds
   its token budget. Section 3.4 and section 5.1 define each gate.
2. **Open the submit window.** Call `this.submitWindow.open()` *before* the refine, not at
   `:886`. `open()` is idempotent (`submit-window.ts:17-22`), so the later call at `:886` is a
   no-op. From this moment a closing clip is parked (`:689`) and a transcript that arrives waits
   on `submitWindow.settled()` (`:719`, `submit-window.ts:32-34`). The draft is now genuinely
   read-only, which is what `SubmitWindow` is documented to mean (`submit-window.ts:3-7`). No
   new mechanism is added. The existing one is used one step earlier.
   Every exit path still closes the window, because `startFinish` calls `releaseParkedClips` in
   its `finally` (`:830`) and that calls `submitWindow.close()` (`:838`).
3. **Capture the identity.** Before the await, record `generation` and `revision` from the
   snapshot, plus `markedTabId`, `sessionId`, the active workspace path and `voiceGeneration`.
   These are the same four identity values `sendCommand` guards
   (`command-center-voice.service.ts:483-486`).
4. **Await the refine**, bounded by section 8.4.
5. **Re-check the identity.** If `generation` changed, return `null` and submit nothing. The
   draft the user is looking at is not the draft that was refined. If `revision`,
   `markedTabId`, `sessionId`, the workspace path or `voiceGeneration` changed, discard the
   refine result and submit the raw text. A changed `revision` means a clip settled or the user
   typed, so the refined text was computed over text that no longer exists.
6. **Apply, hold or discard** by the band of section 5.3.
7. **Retake the snapshot.** `clearAccepted` compares segments and returns `false` on any
   mismatch (`narration-draft.ts:188-209`, comparison at `:69-72`). A refinement changes the
   visible text, so the snapshot taken at `:873` would no longer match and the sent text would
   stay in the draft. The step therefore retakes the snapshot after applying and submits that
   snapshot's text, so the `clearAccepted(snapshot)` call at `:905` still matches.
8. **Submit.** The existing `:886` to `:888` path runs unchanged.

Nothing here adds a new state machine. It reuses `SubmitWindow`, the generation guard that
`runFinish` already applies at `:858`, `:874` and `:895`, and the identity guard that
`sendCommand` already applies.

### 3.4 Spoken drafts only

The refiner runs only on a spoken draft. This is a fixed restriction, not an option. A typed
draft has no transcription errors, so a model call on it spends latency to correct a mistake
that cannot exist. There is no setting for a typed-draft path, no schema field that carries the
draft source, and no test case that exercises one.

`NarrationDraftSnapshot.source` is not sufficient on its own. `settleClip` sets
`this.source = 'voice'` as soon as one clip settles with text (`narration-draft.ts:156`), so a
draft that the user typed and then dictated into reports `'voice'` for the whole text. The gate
is therefore two conditions, both read before any await.

- `snapshot.source === 'voice'`, and
- every visible segment of the snapshot is a settled clip, which means
  `snapshot.segments.every(s => s.kind === 'clip')` over the visible segments.

A draft that mixes typed and spoken text is submitted raw. That is the conservative answer, and
it is cheap: the user who wants the mixed draft refined can clear it and dictate again.

The step also returns unchanged when a question or an approval is pending, because
`submitDraft` routes those to an answer or a refusal without a chat send
(`command-center-voice.service.ts:409-421`). Refining an answer to a pending question spends
latency on text that never reaches an agent.

---

## 4. The context envelope

### 4.1 Shape

The renderer builds the envelope. The backend validates it and bounds it again. This copies the
precedent of `buildStatusContext` (`status-context.ts:4-24`), which is a pure function in the
renderer that produces a bounded block, sanitizes identifiers at `:10-11` and counts what it
dropped at `:17-23`.

```ts
// libs/shared/src/lib/voice/voice-refine.types.ts  (NEW)

/** One prior turn of the session the draft will be sent to, already truncated. */
export interface VoiceRefineTurn {
  readonly role: 'user' | 'agent';
  readonly text: string;
}

export interface VoiceRefineContext {
  /** Glossary terms, exact spelling, no definitions. */
  readonly glossary: readonly string[];
  /** Most recent first. */
  readonly recentTurns: readonly VoiceRefineTurn[];
  /** The nearest thing to a session summary that exists today. See 4.3. */
  readonly sessionNote: string | null;
  /** Session display name. */
  readonly sessionName: string | null;
  /** Linked task id, for example `TASK_2026_2496_6e9f`. */
  readonly taskId: string | null;
  /** BCP-47 primary language plus dialect, or `auto`. */
  readonly language: string;
}
```

There is no draft-source field. Section 3.4 fixes the restriction in the renderer, so the host
never needs to know it.

### 4.2 Each part, its source and its budget

| Part | Budget (tokens) | Where it is read from today | Status |
| --- | --- | --- | --- |
| Instruction and output rules | 180 | — | New, a constant in the prompt file |
| Raw draft text | 220 | `narration-draft.ts:90-101` snapshot `text`, read at `command-voice-loop.ts:875` | Exists |
| Glossary | 120 | Nothing. `transcript-noise.ts` holds no glossary | New |
| Recent session turns | 120 | The marked tab's messages, through `TabManagerService`. See the warning below | Exists, wrong accessor today |
| Session note | 40 | `session-organization.types.ts:226` `todos`, field `inProgress` at `:236` | Exists, partial |
| Session name | 20 | `node.ts:229` `name` | Exists |
| Task id | 10 | `session-organization.types.ts:219` `tasks`, id at `:107-108` | Exists, id only |
| Language and dialect | 10 | Nothing. No language code is sent today (`elevenlabs-client.ts:189-209`, `:192`) | New |
| Output reserve | 100 | — | New |

Total ceiling: 820 tokens. The budget is deliberately small. Section 7 shows that prompt
processing dominates the latency on every route, so the envelope size is the main latency
control the design owns.

**The envelope must read the marked tab, not the active tab.** `ChatStore.messages` and
`ChatStore.currentSession` are the active tab (`chat.store.ts:147-148`, `:190-195`), but the
Command Center sends to `store.markedTabId()` (`command-center-voice.service.ts:483`, re-checked
at `:494`). Reading `ChatStore` would let the refiner receive another session's turns, name and
task while the user looks at a different tab. The builder therefore resolves the marked tab
through `TabManagerService`, which `CommandCenterVoiceService` already injects
(`command-center-voice.service.ts:12`), and falls back to an empty context when no tab is
marked. The marked tab id is also one of the identity values that section 3.3 re-checks after
the await.

The renderer counts characters, not tokens. The conversion rule is four characters for one
token for Latin script and two characters for one token for Arabic script, applied per part.
The backend re-checks every bound, because the renderer is not a trust boundary.

### 4.3 What does not exist yet

- **No narrative session summary.** `ChatSessionSummary` (`node.ts:223-265`) carries `name`,
  `messageCount`, `createdAt`, `lastActivityAt` and `organization`. It carries no summary text.
  The nearest substitute is `SessionTodoProgress.inProgress`, the label of the first in-progress
  todo (`session-organization.types.ts:230-236`, field at `:236`). The design uses that label as
  `sessionNote` and accepts that it is weaker than a summary.
- **No task title.** `SessionTaskLinkSummary` (`session-organization.types.ts:107-112`) carries
  `taskId`, `role`, `source` and `createdAt`. It carries no title. The envelope sends the task
  id only. A model gains little from an opaque id, so `taskId` is the first field dropped after
  the session note.
- **No glossary.** The term list of `context.md:173-174` lives in a document. PR K creates the
  deterministic map and PR L1 creates the shared term list that both read.
- **No language setting.** `voice-provider-selector.ts:24-25` selects the provider. No key holds
  the spoken language.

### 4.4 Drop order

The renderer drops parts in this order until the envelope fits.

1. `sessionNote`
2. `taskId`
3. Session turns beyond the most recent three
4. `sessionName`
5. Glossary terms that the user added, beyond the first ten
6. Core glossary terms beyond the first twenty

Never dropped: the raw draft text, the language hint, the instruction. If the raw draft text
alone exceeds its 220-token budget, the refiner does not run at all and the raw text submits.
A long dictation is the case where a rewrite is most expensive and least needed.

### 4.5 Redaction

`buildStatusContext` deliberately excludes work-node labels and provider identifiers, and its
specification pins that exclusion (`status-context.spec.ts:18-32`). The refiner envelope needs
names, so it cannot reuse that function and it must own its own rule.

Rules, applied in the renderer and re-applied in the handler:

- The task id must match `/^[A-Za-z0-9_-]{1,64}$/` or it becomes `null`.
- The session name and the session note are truncated and stripped of control characters.
- Turn text keeps only the first 120 characters of each turn.
- No provider identifier, no credential and no work-node label enters the envelope.

**The turn-text claim is narrowed.** Revision 1 promised that no file path enters the envelope.
That promise cannot be kept for turn text, because a turn is free chat and a 120-character cut
removes nothing in particular. The honest statement is this: turn text is sent verbatim, cut to
120 characters, to a model the user chose. On the default route that model runs on the user's own
machine, so the turn text does not leave it. For any route whose host is not loopback or
private, the handler removes `recentTurns`, `sessionNote`, `sessionName` and `taskId` entirely
before the request. Section 7.5 defines how a non-local host is detected. A path-scrubbing filter
on free chat text is not attempted, because a filter that half works is worse than a rule the
user can reason about.

---

## 5. The output contract

### 5.1 Result shape

```ts
// libs/shared/src/lib/voice/voice-refine.types.ts  (NEW)

export type VoiceRefineOutcome =
  | 'applied'        // the refined text differs from the raw text and cleared every check
  | 'unchanged'      // the model returned the raw text
  | 'disabled'       // the role is off, has no model, or the route is not permitted
  | 'skipped'        // the draft exceeded its token budget
  | 'timeout'        // the hard cap expired
  | 'failed';        // refused, malformed, or rejected by a check

export type VoiceRefineReason =
  | 'not-enabled'
  | 'no-model'
  | 'route-not-permitted'
  | 'warm-up-pending'
  | 'over-budget'
  | 'transport'
  | 'bad-status'
  | 'malformed'
  | 'empty-text'
  | 'low-confidence'
  | 'divergence'
  | 'language-mismatch';

export interface VoiceRefineResult {
  readonly outcome: VoiceRefineOutcome;
  /** The text to submit. Equal to the raw text for every outcome except `applied`. */
  readonly text: string;
  /** 0 to 1, two decimals. Always 0 unless the outcome is `applied` or `unchanged`. */
  readonly confidence: number;
  /** Milliseconds measured around the model call. Absent when no call was made. */
  readonly elapsedMs?: number;
  /** A stable code for the degradation note. Never interpolated. */
  readonly reasonKey?: VoiceRefineReason;
}
```

**The host enforces the thresholds, not the renderer.** The review found the earlier contract
ambiguous: it allowed `outcome: 'applied'` with a confidence of 0.3, which put a sub-threshold
rewrite into `text` and left the discard to whoever read it. The rule is now unambiguous.

- The host returns `outcome: 'applied'` only when the refined text differs from the raw text
  **and** the final confidence is at or above `REFINE_APPLY_MIN`.
- Below that threshold the host returns `outcome: 'failed'`, `text` equal to the raw text,
  `confidence: 0` and `reasonKey: 'low-confidence'`.
- A refined text that is empty or whitespace-only is treated the same way, with
  `reasonKey: 'empty-text'`.
- `outcome: 'unchanged'` means the model returned the raw text. It never holds a send and it
  shows no chip, whatever confidence the model reported. There is nothing for the user to review.

So the invariant in the first code comment holds by construction, and the renderer only has to
decide between applying and holding.

### 5.2 The model response and the confidence value

The model is instructed to return one JSON object and nothing else.

```jsonc
{ "text": "<the corrected prompt>", "confidence": 0.0 }
```

Both fields are required. Any other key is ignored. A response that is not a JSON object, or
that lacks `text` as a string, is `outcome: 'failed'` with `reasonKey: 'malformed'`. The parser
accepts a fenced code block around the object, because small instruct models add one often, and
it rejects anything else. Section 6.5 turns thinking off for models that support it, which is
the other common cause of a non-JSON body.

The model self-report is not trusted on its own. A small quantized model reports high
confidence for a confident hallucination. The host therefore computes the final value.

1. A missing or out-of-range `confidence` becomes 0.5.
2. The host computes a divergence ratio between the raw text and the refined text. The ratio is
   the normalized Levenshtein distance over the longer of the two strings.
3. If the divergence ratio exceeds 0.35, or the word count changes by more than half, the host
   returns `outcome: 'failed'` with `reasonKey: 'divergence'` and confidence 0. A correction is
   not a rewrite. This floor is the main defense against a model that answers the prompt instead
   of correcting it.
4. **Language check.** The host compares the script mix of the raw text and the refined text.
   It counts characters in the Arabic block and characters in the Latin block, and computes each
   as a share of the letters. If either share moves by more than 0.25, the host returns
   `outcome: 'failed'` with `reasonKey: 'language-mismatch'`. This catches a translation, which
   the divergence floor catches only by accident when the two languages happen to differ in
   length.
   Code switching is safe under this rule, because the rule compares the *change* in the mix, not
   the mix itself. A draft that is 70 percent Arabic and 30 percent English stays within 0.25 of
   that mix after a correction of product names, which are Latin in both texts. The threshold is
   deliberately loose for that reason, and the benchmark of section 7.6 counts how often it fires.
5. Otherwise the host returns `min(selfReport, 1 - divergence)` rounded to two decimals.

### 5.3 Bands, thresholds and what the user sees

Two thresholds, both constants in PR L1. They are not settings, because a single implementation
needs no option.

- `REFINE_APPLY_MIN = 0.50`
- `REFINE_AUTOSEND_MIN = 0.80`

| Band | Behavior, every mode |
| --- | --- |
| `confidence >= 0.80` | The refined text replaces the draft text. The draft row shows a "Refined" chip with an Undo control. The send proceeds. |
| `0.50 <= confidence < 0.80` | The refined text replaces the draft text and the send is **held**. The chip and the Undo control are shown with the raw text visible. The next explicit send goes out without a second refine. |
| `confidence < 0.50` | The host already returned `failed`. The raw text submits. A degradation note is recorded. |

**Revision 1 was wrong about tap mode.** It claimed that a tap user "sends deliberately", so no
extra gate was needed. By the time the refine runs, the send is already under way:
`finishDraft` leads straight to `submitDraft` at `:886-888`, the user never sees the refined
text first, and after the send `clearAccepted` empties the draft (`:905`), so neither the raw
text nor the Undo control has anything left to act on. That broke the stated requirement to
confirm before send on low confidence. The hold therefore applies in every mode.

**A held draft must not auto-send.** `SubmitDraftResult` is
`'empty' | 'answered' | 'refused' | 'sent' | 'failed'` (`command-voice-loop.ts:39-40`) and has
no held value. Returning to `hands-free-listening` is not safe either, because the next clip
fires `startFinish(true)` from that state (`:677-682`) and `releaseParkedClips` does the same
(`:842-846`). Three changes close the hole.

1. Add `'held'` to `SubmitDraftResult`.
2. Add a `held` flag on the loop. While it is set, `startFinish(auto)` returns `null`
   immediately for `auto === true`. Only `finishDraft()`, which passes `auto === false`
   (`:804-805`), clears it and proceeds. `releaseParkedClips` already treats a result other than
   `'sent'` or `'empty'` as a draft that waits for the user (`:841-846`), so `'held'` needs no
   change there.
3. The refine step returns early and unchanged when `snapshot.refinement` is already set. The
   second, explicit send must not refine an already refined text, because that would overwrite
   the stored raw text and lose the original transcript.

The hands-free hold matters most because `onCaptureClip` auto-sends with no review window
(`:677-682`), and a wrong rewrite of a delegation instruction reaches a child session that edits
files. `voice.refiner.holdHandsFree` remains, defaulting to `true`. Setting it to `false` drops
the hold for hands-free only. The tap and push-to-talk hold is not configurable.

### 5.4 Undo and the raw text

The undo unit is the draft, because the refinement is computed over the whole visible text at
`command-voice-loop.ts:875`.

**The refinement is an overlay, not a segment rewrite.** Revision 1 routed the refinement
through `edit()`. That was wrong in three ways, all confirmed in source.

- `edit()` diffs by common prefix and suffix and then splices
  (`narration-draft.ts:107-126`), so a refinement that changes a word in the middle rewrites the
  segments around it, and `clearAccepted` then fails to match (`:188-209`). That is defect C2.
- `edit()` collapses clip segments through `replaceRange` and `normalize` (`:122-124`), so a
  per-clip `rawText` recorded at seam A can be destroyed by the refinement itself.
- `settleClip` does not clear any refinement record (`:140-162`), so a clip that settles after
  the refine leaves a stale record, and an Undo would then delete that clip's text.

The model becomes:

```ts
// libs/frontend/command-center/src/lib/model/narration-draft.ts  (MODIFY)

export interface NarrationDraftRefinement {
  /** The visible text before the refinement. */
  readonly rawText: string;
  /** The segments before the refinement, so Undo restores them exactly. */
  readonly rawSegments: readonly DraftSegment[];
  /** The draft revision the refinement was computed over. */
  readonly revision: number;
  readonly confidence: number;
}

// Added to NarrationDraftSnapshot (today narration-draft.ts:24-32)
//   readonly refinement: NarrationDraftRefinement | null;
```

- `applyRefinement(text, confidence)` stores the current segments and visible text in the
  overlay, then replaces the segments with a single `{ kind: 'user', text }` segment. One
  segment keeps `clearAccepted` simple: the accepted snapshot and the live draft hold the same
  single segment, so the prefix match at `:192-205` succeeds.
- `undoRefinement()` restores `rawSegments` and clears the overlay.
- The overlay is cleared by **any** later change, not only a user edit. `edit`, `settleClip`,
  `reserveClip`, `removeClip`, `retryClip`, `clearAccepted` and `reset` all clear it. Clearing
  is the safe direction: a cleared overlay costs the user an Undo control, while a stale overlay
  deletes text.
- Because the submit window is open across the refine (section 3.3, step 2), a clip cannot settle
  during the refine itself. The clearing rule covers the hold, which is the window where a clip
  can arrive.

**Where the raw text survives a clearing change.** The overlay is the undo mechanism, not the
record of what was heard. The record is per clip: the clip segment gains `rawText`, written at
seam A from the already filtered text (`command-voice-loop.ts:737`).

```ts
// Added to the clip arm of DraftSegment (today narration-draft.ts:15-23)
//   readonly rawText: string;
```

Because `applyRefinement` replaces the segments, the pre-refine segments live inside
`rawSegments`, so the per-clip `rawText` survives the refinement and is restored by an Undo. The
draft row shows a read-only "heard" line built from the clip `rawText` values whenever the
overlay is set, so the user can compare without relying on the Undo control. After a send
`clearAccepted` empties the draft and the heard line goes with it, which is correct: the text has
already been sent.

**Undo after a send.** A held draft is reviewed before it goes, so the Undo control covers the
0.50 to 0.80 band. Above 0.80 the send proceeds and the draft is cleared, so there is nothing
left to undo in the draft. For that band PR L2 reuses the existing cancelled-draft pattern: a
toast with `action: 'undo'` and an expiry window, exactly as `cancelDraft` stores `cancelled`
with `UNDO_WINDOW_MS` at `:932-938` and `undoCancel` consumes it at `:954-967`. The refiner
stores the pre-refine text the same way, and the undo restores it into a fresh draft rather than
recalling the sent message. `undoCancel` already refuses while the mic state is `'sending'`
(`:955`), which is the guard this path needs too.

---

## 6. Model choice as a setting

### 6.1 Correction to the task premise

The task brief and `context.md:133-137` state that no one-shot model-call surface exists in the
application. That is not accurate, and the design changes because of it.

Three surfaces exist.

1. **`IBackgroundModelRunner`** (`background-run.types.ts:106-111`). It takes a `prompt`
   (`:30`), an optional `systemPrompt` (`:31`), an `outputSchema` (`:32`), a `maxTurns` (`:37`)
   and a `timeoutMs` (`:38`), and it returns `text` and `json` (`background-run.types.ts:87-88`).
2. **`InternalQueryService.execute`** (`internal-query.service.ts:115`), documented at `:101-114`
   as "Run a one-shot query, waiting for a concurrency slot first". It calls
   `runner.runOneShot` at `:126`.
3. **`probeCustomProvider`**
   (`libs/backend/rpc-handlers/src/lib/utils/custom-provider-probe.ts:117-221`). It builds a real
   request, selects the builder by `entry.lane` at `:148-151`, posts it through an injectable
   `fetchImpl` at `:156-165`, and sends a single user message with `max_tokens: 64` (`:265`,
   `:274`). It reads only whether a tool call came back (`:197-214`), so it is a one-shot call but
   not a reusable prompt-to-text helper.

`SessionTitleService` indeed calls no model. It only wraps the SDK `renameSession`
(`session-title.service.ts:46-53`, call at `:70`). That observation is correct but it is not
evidence that nothing else does.

### 6.2 Why the refiner does not use the SDK background runner

The background runner is built for minute-scale jobs. The memory curator, its closest consumer,
budgets `CURATOR_BACKGROUND_TIMEOUT_MS = 120_000` (`sdk-internal-query.curator-llm.ts:47`),
`CURATOR_MAX_TURNS = 6` (`:88`) and `CURATOR_MAX_TOOL_EVENTS = 48` (`:48`). The runner also
queues behind a process-wide concurrency gate that the curator, skill synthesis, cron and the
setup wizard all share (`file-settings-keys.ts:249-260`). A voice send with a 1.2 s hard cap
cannot queue behind a memory curation run.

The refiner therefore uses a thin one-shot HTTP client in the shape that
`custom-provider-probe.ts:279-301` already proves. The client sends one system message and one
user message and reads the assistant text. It is the probe generalized from "did a tool call
return" to "what text returned". The probe is left untouched in this task. Unifying the two is a
later refactor and is out of scope here, because a premature shared abstraction over one and a
half call sites is the cost this repository's simplicity rule warns about.

### 6.3 Reuse of the existing provider configuration

The refiner reuses the following, without change.

- **Custom providers.** `CustomProviderEntrySchema` (`provider-registry.ts:412`) and
  `CustomProviderEntry` (`:421`) already carry `id`, `name`, `baseUrl` validated as HTTP or
  HTTPS (`:400-402`), `lane` (`:403`), `authEnvVar` (`:404`), `modelsEndpoint` (`:407`) and
  `defaultTiers` (`:408`). The Unsloth Local entry of `context.md:23-24` is exactly such a
  record. Entries are stored globally under `provider.custom.entries`
  (`custom-provider-store.ts:52`, read at `:102`).
- **Ollama.** It is already a first-class provider entry with
  `baseUrl: 'http://127.0.0.1:11434'` (`local-provider-entry.ts:33-36`) and `isLocal: true`
  (`:40`), and it is marked supported for every background role
  (`background-role-matrix.ts:64`).
- **Role settings keys.** The memory curator uses `memory.curatorProvider` and
  `memory.curatorModel` (`file-settings-keys.ts:215-216`, both defaulting to `''` at `:442-443`).
  Manual enhancement uses `skills.enhancement.provider`, `skills.enhancement.model` and
  `skills.enhancement.timeoutMs` (`file-settings-keys.ts:223-225`, defaults `''`, `'inherit'`
  and `ENHANCE_TIMEOUT_DEFAULT_MS` at `:448-450`). The refiner copies that key shape.

**It does not reuse tier resolution.** `ProviderModelTier` exists
(`rpc-providers.types.ts:23`) and a `haiku` slot is addressable
(`provider-rpc.schema.ts:59`, `config-scope-rpc.handlers.ts:50-55`), but the Ollama entry maps
`haiku` to `qwen3:8b` (`local-provider-entry.ts:47`). An 8B model on CPU will not meet a 1.2 s
cap. A role that silently inherits an 8B model is a trap, so section 6.4 requires an explicit
model and rejects `inherit`.

### 6.4 New configuration

All keys are added to `FILE_BASED_SETTINGS_KEYS` (`file-settings-keys.ts:100`) with defaults in
`FILE_BASED_SETTINGS_DEFAULTS` (`:356`). File-based registration matters. The verified asymmetry
is that `voice.whisperModel` and `voice.ttsVoice` are file-based
(`file-settings-keys.ts:270-271`) while `voice.sttProvider` and `voice.ttsProvider` are not, so
the latter fall through to the generic persist path of
`electron-workspace-provider.ts:231-235`. The refiner keys must be file-based so they survive
like the whisper model. `file-settings-keys.ts:252-256` documents the silent-drop failure mode
for an unregistered key, so this is not a style preference.

| Key | Type | Default | Purpose |
| --- | --- | --- | --- |
| `voice.refiner.enabled` | boolean | `false` | Master switch |
| `voice.refiner.provider` | string | `''` | Provider id. Empty means the role is not configured |
| `voice.refiner.model` | string | `''` | **Explicit model id, required.** `inherit` is rejected |
| `voice.refiner.timeoutMs` | number | `1200` | Hard cap |
| `voice.refiner.language` | string | `'auto'` | Spoken language hint. Shared with PR J |
| `voice.refiner.holdHandsFree` | boolean | `true` | Hold a medium-confidence hands-free send |
| `voice.refiner.glossaryExtra` | string | `''` | User terms, newline separated |

`voice.refiner.allowRemote` is gone. With the cloud tier deferred to PR L5 there is no remote
route to permit, and section 7.5 derives locality from the host instead of from a flag.

**Validation and clamping have a named owner.** Revision 1 said the timeout was "clamped to 300
to 3000" without saying where. There are two owners and both are needed.

1. **Write time.** `SettingsRpcHandlers.registerSet` (`settings-rpc.handlers.ts:93-100`,
   registration at `:121`) is the only write path the renderer uses. PR L1 adds the refiner keys
   to the per-key validation that handler already performs for keys such as
   `compaction.threshold` (`settings-rpc.handlers.spec.ts:291`) and the enhancement and curator
   provider keys (`:361`, `:387`). `voice.refiner.timeoutMs` is rejected outside 300 to 3000.
   `voice.refiner.model` is rejected when it is `inherit`. `voice.refiner.provider` is rejected
   when the entry is not a permitted route under section 6.5.
2. **Read time.** `VoicePromptRefinerService` clamps again when it reads the value, because a
   settings file edited by hand bypasses the handler. A clamp at read time is one line and it
   makes the service total.

The schema of section 8.3 validates the RPC envelope only. It never carries a setting.

Every key in this table is a stored setting. Section 13 decides which surface edits which key.
`voice.refiner.provider`, `voice.refiner.model` and `voice.refiner.timeoutMs` are edited only by
the Background models surface. No field in the table implies a typed-draft path.

`voice.refiner.language` defaults to `auto`. A fixed dialect label such as `ar-EG` would give the
model a stronger hint from the first send, but it would be wrong for every other user and it
would need a migration when the user changes language. The glossary and the session context
already carry the project vocabulary, which is the part the model cannot guess. The setting
stays so the user can pin a dialect later without a code change.

### 6.5 Supported routes, first version

**Decision: the first version supports exactly two routes.** Both speak the OpenAI shape.

1. **Ollama through its OpenAI-compatible endpoint**, `http://127.0.0.1:11434/v1`.
2. **A custom provider entry whose `lane` is `openai`** (`provider-registry.ts:403`), at whatever
   base URL the user configured.

No Anthropic-lane provider and no OAuth subscription is a permitted refiner backend. Three
reasons, in order of weight.

- **Terms of service.** A subscription credential is sold for interactive use. Driving it from an
  automatic rewrite on every voice send is a use the user did not buy and Ptah should not
  arrange on the user's behalf.
- **Transport.** `OneShotTextClient` posts the OpenAI shape. The probe it copies selects its
  builder by `entry.lane` at `custom-provider-probe.ts:148-151`, and the repository models Ollama
  as Anthropic-native with `requiresProxy: false` because "Ollama v0.14.0+ speaks Anthropic
  Messages API natively" (`local-provider-entry.ts:28`). An Anthropic-lane route therefore needs
  a second request builder that the first version does not have.
- **Scope.** One request shape is one set of parse paths, one set of error classifications and
  one set of tests.

Ollama is reached through its `/v1` endpoint rather than its native Anthropic endpoint. The entry
base URL is deliberately not `/v1` (`local-provider-entry.ts:23`), so the client appends `v1` for
this role. The alternative, the native `/api/chat` endpoint, carries richer options but is a
third request shape. Section 7.6 revisits that trade if the OpenAI shape cannot turn thinking off.

**Route permission.** A provider is permitted when it is Ollama, or when it is a custom entry
with `lane === 'openai'`. Anything else returns `outcome: 'disabled'` with
`reasonKey: 'route-not-permitted'`. The check is a pure function in
`libs/shared/src/lib/voice/refiner-routes.ts`, so the settings surface, the write-time validation
and the host service all use one rule.

**Locality.** `isLocal` exists only on built-in entries (`provider-registry.ts:126`,
`local-provider-entry.ts:40`), and a custom entry carries only `baseUrl` (`:400-402`). Locality is
therefore derived from the host of the base URL: a route is local when the host is `127.0.0.1`,
`::1`, `localhost`, or an address in a private range. Everything else is remote. The same pure
function serves section 4.5 and section 7.5. Deriving locality rather than trusting a flag also
means a user who points a custom entry at a remote gateway gets the redaction automatically.

**Key retrieval.** Ollama needs no key: `authType: 'none'` (`local-provider-entry.ts:38`), so the
client sends no `Authorization` header. A custom OpenAI-lane entry may need one. The key is
retrieved the way the probe retrieves it, as a sibling of the entry rather than a field inside it
(`provider-rpc.schema.ts:153-156`), from the same store the probe reads, and it is sent as a
bearer header. The key never enters the envelope, never enters a log and never enters an error
message. When the entry declares a key prefix and no key is stored, the service returns
`outcome: 'disabled'` with `reasonKey: 'route-not-permitted'` rather than sending an
unauthenticated request.

**CPU pinning, keep-alive and thinking.** With 164 MiB of free video memory, Ollama's default
behavior is to attempt the GPU and then fall back, which is slow and unpredictable. The role
therefore pins the model to CPU and keeps it resident. The OpenAI-compatible endpoint does not
accept Ollama's `num_gpu`, `num_thread` and `keep_alive` options, so these are applied outside
the request: the role documents the required `ollama` invocation or environment for the user,
the settings surface shows the required values, and PR L4 verifies them as part of the
benchmark. If the benchmark shows that the OpenAI shape cannot express what the role needs, PR
L4 is the phase that switches this route to the native `/api/chat` endpoint, and it carries the
evidence for doing so. Thinking is turned off through the system prompt and, where the model
supports it, through the documented switch. A thinking model that ignores both returns non-JSON
and is rejected by section 5.2, which is a loud failure rather than a silent one.

**Warm-up.** A cold model load takes seconds, so without a warm-up the first real send of every
session is guaranteed to miss the cap. The role issues one warm-up request when voice starts,
not when the settings page opens, because that is when the user has committed to speaking. The
warm-up sends a two-token prompt with a one-token limit, so its cost is a model load and almost
no compute. It is fire-and-forget and it never blocks the microphone.

If the warm-up fails, **the role reports `outcome: 'disabled'` with
`reasonKey: 'warm-up-pending'` until a warm-up succeeds.** The alternative, letting the first
real call pay the load, was rejected: that call is a real send, the load can exceed the cap by
several seconds, and the user would experience the feature as a stall on exactly the first
sentence of a session. A quiet, honest "not ready yet" is better than a slow first send. The
warm-up retries once when voice starts again, so a daemon that was down recovers without a
restart of Ptah.

---

## 7. GPU contention

### 7.1 Option (a): reuse the Studio model at `127.0.0.1:8888`

Measured facts from `context.md:16-23`: the intern model occupies 10,272 to 10,378 MiB of
12,288 MiB and the measured free video memory was 164 MiB. The model is
`unsloth/Qwen4-35B-A3B-GGUF` at `UD-IQ1_S`, 21.27 GB on disk across two shards.

Consequences.

- No second model fits in video memory. There are 164 MiB free.
- `llama-server` serves requests from a fixed slot pool. A refine request that arrives while the
  intern generates waits for the whole intern response. An intern turn is tens of seconds. A
  1.2 s cap therefore expires on most calls while Ptah works, which is exactly when the user
  dictates.
- Even on an idle server, prompt processing for an 820-token envelope on a 35B mixture-of-experts
  model at a one-bit quantization is the dominant cost, and the decode of roughly 80 output
  tokens follows it.
- The Ptah key is inference-only and Studio forces server-side tools off for it
  (`context.md:28-30`). That is fine for this role, which needs no tools.

Verdict: selectable as an OpenAI-lane custom entry, never a default. The settings surface shows a
warning when the user picks a provider whose base URL matches the provider an active Ptah lane is
also using.

### 7.2 Option (b): a CPU-only model through Ollama

Host memory is 32 GB, with 9 to 10 GiB available after cache reclaim (`context.md:18`). Realistic
model sizes for this budget at a four-bit quantization are 0.4 to 1.4 GB for a 0.5B to 1.7B
instruct model.

Costs.

- Memory. Under 2 GB resident with the model kept warm. This is affordable against 9 to 10 GiB.
- Thread contention. `npm run verify` runs lint and typecheck with two Nx tasks and tests with
  one Nx task and two Jest workers, under a machine-wide counting lock with at most three heavy
  checks (`CLAUDE.md`, "STRICT: Verification commands"). A refiner that takes every core would
  fight those runs. The role therefore requests a bounded thread count, and it is skipped while a
  verification run holds the lock.
- Latency. Prompt processing dominates. The 820-token ceiling of section 4.2 exists for this
  reason.

Verdict: the chosen route. This document does not choose the model. Section 7.6 defines the
benchmark that chooses it.

### 7.3 Option (c): a cloud haiku-tier model — deferred

Costs.

- Latency. A network round trip plus time to first token, then roughly 80 output tokens. This is
  usually above the 800 ms target and often near the 1.2 s cap.
- Money. Small per call, real per day for a user who dictates continuously.
- Privacy. The transcript and the session context leave the machine.

**Deferred to PR L5.** Section 6.5 restricts the first version to the OpenAI lane, and a cloud
haiku tier means Anthropic-lane providers or OAuth subscriptions, which have no OpenAI-shape
endpoint and carry a terms-of-service concern for automatic use. Reaching them needs a second
client that speaks the Anthropic lane. The comparison stays in this document because the
reasoning remains useful: it is why a remote route is attractive for a user with no local model,
and it is the measure against which the local route is judged.

A user who runs an OpenAI-lane gateway in front of a cloud model reaches that model today
through a custom entry. That is a remote host, so section 7.5 redacts the envelope and the user
sees the warning. This is a deliberate hole in the restriction, not an oversight: Ptah does not
own the user's gateway, and the honest response is disclosure rather than a block that a base URL
can evade.

### 7.4 Decision and default

**Route: option (b), a CPU-pinned model through Ollama. Model: not chosen in this document.
`voice.refiner.enabled` ships as `false` until the benchmark of section 7.6 reports a winner.**

One-line reason for the route: it is the only option that keeps the transcript on the machine,
leaves the 164 MiB of free video memory untouched, and has a latency the user controls by
choosing the model size.

The model is deliberately left open. Two things decide it and neither can be read from this
repository: the latency of a given model size on this processor, and how well that model corrects
Egyptian Arabic mixed with English. A benchmark measures both. Until it reports, no table in this
document names a default model, and the role stays switched off.

Shipping the role disabled is deliberate. A role that misses its cap on most calls is worse than
no role, because it adds a pause to every send and then submits the raw text anyway.

### 7.5 Privacy

With the cloud tier deferred, **the first version never sends anything off the machine unless the
user points a custom OpenAI-lane entry at a remote host.** On the default route and on the Studio
route the request goes to loopback.

For a route whose host is not loopback or private, as derived in section 6.5, the handler removes
`recentTurns`, `sessionNote`, `sessionName` and `taskId` before the request. What remains is the
glossary, the language hint and the raw draft text. The raw draft text is what the user is about
to send to an agent anyway, so sending it to a refiner adds no new disclosure. The session
context is different, because it includes turns the user may never resend.

The settings surface names the route as local or remote next to the provider, so the user can
see which rule applies without reading a document.

### 7.6 Latency budget, measurement and the model benchmark

| Item | Value |
| --- | --- |
| Target median | 300 ms |
| Target 95th percentile | 800 ms |
| Hard cap | `voice.refiner.timeoutMs`, default 1200 ms |
| On cap expiry | Abort the request, submit the raw text, record `outcome: 'timeout'` |

The user accepts the 1.2 s hard cap as the worst case. The 300 ms typical target is unchanged.
The cap is affordable because a miss costs only the cap and then submits the raw text, which is
the text the user would have sent without this feature.

#### 7.6.1 In-product measurement

`VoiceLatencyMark` is declared at `command-voice-loop.ts:60-63` with
`kind: 'cold-worker' | 'warm'`. Marks are pushed in `onPlaybackState` at `:190-193` and read by
`getLatencyMarks` at `:336-338`, which `CommandCenterVoiceService.getLatencyMarks` re-exports at
`command-center-voice.service.ts:500-502`.

PR L2 extends the union with two kinds.

```ts
// libs/frontend/command-center/src/lib/voice/command-voice-loop.ts  (MODIFY :60-63)
export interface VoiceLatencyMark {
  readonly kind: 'cold-worker' | 'warm' | 'refine' | 'refine-timeout';
  readonly ms: number;
}
```

A `refine` mark is pushed for every completed call. A `refine-timeout` mark is pushed when the cap
expires. Both measure the whole renderer-side step, including the setting read and the envelope
build, so the number is what the user feels rather than what the model spent.

#### 7.6.2 The benchmark that chooses the model

This benchmark is the acceptance of PR L4. It compares two model sizes on latency **and** on
correction quality. Latency alone would pick the smallest model, and quality alone would pick the
largest. The role needs both.

**Candidates.** The tags below are candidate Ollama tags. **Every tag, parameter size and
download size is UNVERIFIED.** No Ollama tag exists anywhere in this repository except the three
in `local-provider-entry.ts:46-50`, so these names come from general knowledge, not from
evidence. The user confirms each tag and size before the run, and corrects any that is wrong.

| Candidate | Parameters | Approximate download | Note | Status |
| --- | --- | --- | --- | --- |
| `qwen3:0.6b` | about 0.6B | about 0.5 GB | Primary small candidate. Thinking-capable, so thinking must be off | UNVERIFIED |
| `qwen3:1.7b` | about 1.7B | about 1.4 GB | Primary large candidate. Thinking-capable, so thinking must be off | UNVERIFIED |
| `qwen2.5:0.5b` | about 0.5B | about 0.4 GB | Alternate small, no thinking mode | UNVERIFIED |
| `qwen2.5:1.5b` | about 1.5B | about 1.0 GB | Alternate large, no thinking mode | UNVERIFIED |
| `llama3.2:1b` | about 1.2B | about 0.8 GB | Alternate middle, weaker Arabic expected | UNVERIFIED |
| `gemma3:1b` | about 1B | about 0.8 GB | Alternate middle | UNVERIFIED |

The Qwen family is listed first because the user already runs a Qwen model as the intern
(`context.md:19`) and because the family documents Arabic support. That is a prior, not a result.

**Keep rule.** The winner is the model that meets a 95th percentile at or below 800 ms **and**
scores the highest term recall, subject to at most one unwanted rewrite and zero language
violations across the fixture. If no candidate meets the latency bound, the role stays disabled
and the user decides whether to widen the cap or drop the feature. If two candidates tie on
recall, the smaller wins.

#### 7.6.3 The fixture

Location: `tools/voice-refine-bench/fixtures/voice-refine-cases.json`, with the harness at
`tools/voice-refine-bench/run.mjs`. `tools/` already hosts benchmark fixtures in this repository,
for example `tools/mcp-bench/questions/`.

Each case:

```jsonc
{
  "id": "unsloth-mishearing-1",
  "language": "ar-EG",
  "raw": "<the spoken utterance as the recognizer produced it>",
  "expectTerms": ["Unsloth"],
  "mustKeep": ["<a span that must survive verbatim>"],
  "noChange": false
}
```

The fixture must cover, at a minimum, the mishearings the user reported:

| Heard | Expected |
| --- | --- |
| "Anaslos", "Anoslos", "Unsupervised" | Unsloth |
| "MCB" | MCP |
| "فتاح", "Bataj" | Ptah |
| "Quinn", "coin" | Qwen |
| stretched fillers such as "آآآ" | removed |

It must also contain Egyptian Arabic mixed with English, and at least six `noChange` cases:
utterances that are already correct, including ones that contain a glossary term used correctly
and ones that contain a word which merely resembles a glossary term. Without those the benchmark
cannot see an over-eager model.

**How the fixture avoids private session text.** The cases are hand-authored, not exported from
a transcript. Each case holds the spoken utterance and nothing else. The rules are explicit and
checkable:

- No absolute path, no repository path, no branch name, no worktree name.
- No session name, no task id, no pull-request number, no URL.
- No person, employer or customer name.
- No credential, token or key, in any form.
- The envelope fields the harness sends are synthetic constants, not real session context. The
  fixture carries no `recentTurns`, no `sessionName` and no `taskId`.
- The user reviews the fixture before it is committed. A case that cannot be written without one
  of the items above is dropped rather than scrubbed, because a scrubbed utterance is no longer
  the utterance that was spoken.

The fixture is committed, because a benchmark whose inputs are not in the repository cannot be
repeated by the next person.

#### 7.6.4 Scoring

The harness reports five numbers per candidate.

1. **Term recall.** For each case, every entry in `expectTerms` must appear verbatim in the
   refined text, case-sensitive for Latin product names. The score is found terms divided by
   expected terms across the fixture.
2. **Unwanted rewrites.** A raw count, never averaged. It is the number of cases where a
   `mustKeep` span no longer appears verbatim, plus the number of `noChange` cases whose refined
   text differs from the raw text at all.
3. **Floor rejections.** The number of cases the divergence floor of section 5.2 rejected.
4. **Language violations.** The number of cases the language check of section 5.2 rejected.
5. **Latency.** The median and the 95th percentile of the host-side call duration over three
   passes of the fixture, discarding the warm-up call.

The harness also records the parse failures, because a model that returns prose rather than JSON
fails before scoring and that fact must be visible rather than folded into a low recall.

#### 7.6.5 Reporting

PR L4 reports, in its body: the confirmed tags and sizes, the five numbers per candidate, the
winner against the keep rule, and the decision on `voice.refiner.enabled`. If the winner meets
the keep rule, that pull request sets the default model and flips the switch. If none does, it
records the numbers, leaves the role disabled and states what would have to change.

### 7.7 Failure paths

| Failure | Outcome and reason | Behavior |
| --- | --- | --- |
| Role switched off | `disabled`, `not-enabled` | No call. Raw text submits |
| No explicit model configured | `disabled`, `no-model` | No call. Raw text submits |
| Route is not local or OpenAI-lane, or a required key is missing | `disabled`, `route-not-permitted` | No call. Raw text submits |
| Warm-up has not succeeded | `disabled`, `warm-up-pending` | No call. Raw text submits |
| Draft exceeds its token budget | `skipped`, `over-budget` | No call. Raw text submits |
| Draft is typed, mixed, or answers a pending question | No result at all | No call. The renderer gate of section 3.4 returns before the RPC |
| Hard cap expires | `timeout` | Abort through `AbortSignal`. Raw text submits |
| Transport error | `failed`, `transport` | Raw text submits |
| Non-2xx status | `failed`, `bad-status` | Raw text submits |
| Body is not the required JSON object | `failed`, `malformed` | Raw text submits |
| Refined text is empty or whitespace | `failed`, `empty-text` | Raw text submits |
| Divergence floor fires | `failed`, `divergence` | Raw text submits |
| Language check fires | `failed`, `language-mismatch` | Raw text submits |
| Confidence below 0.50 | `failed`, `low-confidence` | Raw text submits |
| Identity changed during the await | No result used | Section 3.3, step 5. Raw text submits, or nothing is sent |

Every failure submits the raw transcript and records a degradation note in the style that
`command-voice-loop.ts:714-717` and `:890` already use, with a stable non-interpolated reason key
as `internal-query.service.ts:56-57` requires.

---

## 8. RPC and contracts

### 8.1 Method name and registration

Method: `voice:refinePrompt`.

The `voice:` prefix is already allowlisted at
`libs/backend/vscode-core/src/messaging/rpc-handler.ts:91`, and `isValidMethodName` accepts any
method whose prefix is in that array (`rpc-handler.ts:379-380`, enforced at `:188-193`). The
continuous-integration guard computes the prefix as the text up to and including the first colon
and requires an exact match (`rpc-allowlist.spec.ts:101-106`, `:129-133`). No allowlist change is
needed.

Registration checklist, all four items required:

1. Add the entry to `RpcMethodRegistry` and the key to `RPC_METHOD_ENTRIES` in
   `libs/shared/src/lib/types/rpc.types.ts`. The voice block is at `:2881-2936` and the entry
   flags are near `:4326`. A drift guard at `:4467-4473` fails the build if one is missing.
2. Add `'voice:refinePrompt'` to `VoiceRpcHandlers.METHODS`
   (`libs/backend/rpc-handlers/src/lib/handlers/voice-rpc.handlers.ts:169-184`) and register it
   in `register()` (`:205-270`).
3. Bump the pinned count. `voice-rpc.handlers.spec.ts:249` asserts
   `VoiceRpcHandlers.METHODS.length).toBe(14)`. It becomes 15.
4. Nothing else. Manifest ownership follows automatically, because the manifest entry spreads
   `VoiceRpcHandlers.METHODS`
   (`libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts:576-581`, the entry at `:578`
   and the handler at `:580`). The handler is already registered in the Electron container at
   `apps/ptah-electron/src/di/phase-4-handlers.ts:175`. `rpc-surface.spec.ts:63-65` asserts that
   Electron excludes nothing, so the new method is served with no further work.

Two notes for the implementer.

- The voice handler is **not** registered in `register-shared-rpc-handlers.ts`. That file contains
  no voice reference. Registration is `host-profile/manifest.ts:576-581` plus
  `phase-4-handlers.ts:175`.
- `VoiceRpcHandlers`'s constructor gains an injected refiner service, so the specification harness
  that builds the handler must be updated in the same change
  (`voice-rpc.handlers.ts:186-203` is the constructor the harness mirrors).

### 8.2 TypeScript contracts

```ts
// libs/shared/src/lib/types/rpc.types.ts  (MODIFY, voice block near :2881-2936)

export interface VoiceRefinePromptParams {
  /** The whole draft text after layer K clean-up. */
  readonly text: string;
  readonly context: VoiceRefineContext;
}

export interface VoiceRefinePromptResult {
  readonly success: boolean;
  readonly data?: VoiceRefineResult;
  readonly error?: string;
}
```

The result follows the `success` plus `data` shape that `voice:transcribe` already uses, which
`command-voice-loop.ts:712` reads as `result.success && result.data?.ok`. The refiner uses
`result.success && result.data` and reads `data.outcome` instead of an `ok` flag, because the
outcome carries more than success or failure.

### 8.3 Schema

```ts
// libs/backend/rpc-handlers/src/lib/handlers/voice-rpc.schema.ts  (MODIFY)

const REFINE_MAX_TEXT = 2000;
const REFINE_MAX_TURNS = 6;
const REFINE_MAX_TURN_TEXT = 200;
const REFINE_MAX_GLOSSARY = 60;

export const VoiceRefinePromptParamsSchema = z.object({
  text: z.string().min(1).max(REFINE_MAX_TEXT),
  context: z.object({
    glossary: z.array(z.string().trim().min(1).max(40)).max(REFINE_MAX_GLOSSARY),
    recentTurns: z
      .array(
        z.object({
          role: z.enum(['user', 'agent']),
          text: z.string().max(REFINE_MAX_TURN_TEXT),
        }),
      )
      .max(REFINE_MAX_TURNS),
    sessionNote: z.string().max(200).nullable(),
    sessionName: z.string().max(120).nullable(),
    taskId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).nullable(),
    language: z.string().max(20),
  }),
});

export type VoiceRefinePromptParamsParsed = z.infer<
  typeof VoiceRefinePromptParamsSchema
>;
```

The bounds follow the style of `voice-rpc.schema.ts:36-48`, which trims, bounds the length and
constrains the character set. The schema carries no draft-source field and no setting.

### 8.4 The end-to-end bound

Revision 1 bounded only the RPC. The review found that the renderer must also read a setting and
build an envelope before the call, so the claim that a disabled role costs nothing was
unsupported.

The step is bounded as follows.

1. **The setting read is not a round trip.** `voice.refiner.enabled` is cached in the renderer
   and refreshed from the settings-changed broadcast that the voice handler already uses, the
   same `webviewManager.broadcastMessage` dependency `VoiceRpcHandlers` holds
   (`voice-rpc.handlers.ts:195-198`). The cache is read synchronously in the gate of section 3.3,
   step 1. When the cache has never been filled, the gate treats the role as disabled and
   triggers a refresh, so a cold renderer costs one skipped refine rather than one stall. This is
   what makes the "byte-identical when disabled" claim in section 15 true: a disabled role costs
   one synchronous boolean read.
2. **The envelope build is synchronous and pure.** It reads signals and returns a value. Its
   budget is counted inside the `refine` latency mark.
3. **The RPC timeout** is `capMs + 200`, passed the way `voice:transcribe` passes its own at
   `command-voice-loop.ts:709-711`. The host owns the real cap, so it wins the race and can
   return a structured `timeout` outcome rather than a transport error.
4. **The renderer's own ceiling.** The whole step, from the gate to the decision, is wrapped so
   that an RPC throw, a `success: false`, a missing `data` and a renderer-side timeout all land in
   one place that submits the raw text. The renderer never lets a refine failure reach the user as
   an error, because the user's send must still go out.

A schema failure returns `{ success: false, error: 'Invalid refine request' }`. A user-visible
failure uses `RpcUserError` from `libs/backend/vscode-core/src/messaging`, in the style of
`config-scope-rpc.handlers.ts:56`. A disabled role is not an error. It returns
`{ success: true, data: { outcome: 'disabled', text, confidence: 0, reasonKey } }`.

### 8.5 Off the chat-session path

The refiner touches no chat session. It does not use `InternalQueryService`, so it does not take
a slot on the process-wide one-shot gate (`file-settings-keys.ts:249-260`). It does not use
`IBackgroundModelRunner`, so it opens no background run owner. It does not call
`session-coordinator.ts` or `submitDraft` itself. It returns text and the existing send path
carries it.

---

## 9. The local model roles registry hook

### 9.1 The registry already exists

A background model role registry is live in this repository.

- `BackgroundRole = 'setup' | 'memory-curator' | 'enhancement'`
  (`background-role-matrix.ts:11`).
- `BackgroundRoleCell` and `BACKGROUND_ROLE_CELLS` map a role to its policy cells
  (`background-role-matrix.ts:13-23`).
- `MatrixCell` carries status, evidence, observation and disclosures
  (`background-role-matrix.ts:34-46`).
- `decideRoleAdmission` decides selectable, saveable and dispatchable per role
  (`background-admission.ts:120-150`).
- The renderer registry is `PROVIDER_CONSUMER_IDS` and `BACKGROUND_ROLE_IDS`
  (`provider-consumer-rows.ts:49-59`), pinned by `provider-consumer-rows.spec.ts:133-134`.
- The settings surface is the "Background models" section of
  `agents-routing-settings.component.ts:133-169`, rendering
  `ptah-provider-consumer-assignments` at `:159-166` with a per-role provider, model and timeout.

The sibling document must extend this registry. It must not create a second one. Two registries
of model roles would disagree within one release.

### 9.2 The minimal shared descriptor

This is the shared contract. The sibling document adopts it unchanged.

```ts
// libs/shared/src/lib/providers/local-model-role.ts  (NEW)

/** The minimal descriptor a local model role needs to be configured and dispatched. */
export interface LocalModelRoleDescriptor {
  /** Stable id. A member of BackgroundRole. */
  readonly id: BackgroundRole;
  /** Settings key prefix. Keys are `<prefix>.provider`, `.model`, `.timeoutMs`, `.enabled`. */
  readonly settingsPrefix: string;
  /** Tier used when the role permits an inherited model. */
  readonly defaultTier: ProviderModelTier;
  /** True when the role rejects `inherit` and requires an explicit model. */
  readonly requiresExplicitModel: boolean;
  /** Hard cap in milliseconds. */
  readonly defaultTimeoutMs: number;
  /** Maximum prompt tokens the role will send, including its context envelope. */
  readonly promptTokenCeiling: number;
  /** False ships the role switched off. */
  readonly defaultEnabled: boolean;
  /** Dispatch transport. `http-one-shot` bypasses the SDK background runner. */
  readonly transport: 'sdk-background' | 'http-one-shot';
}
```

The voice refiner's descriptor:

```ts
export const VOICE_REFINER_ROLE: LocalModelRoleDescriptor = {
  id: 'voice-refiner',
  settingsPrefix: 'voice.refiner',
  defaultTier: 'haiku',
  requiresExplicitModel: true,
  defaultTimeoutMs: 1200,
  promptTokenCeiling: 820,
  defaultEnabled: false,
  transport: 'http-one-shot',
};
```

`transport` is the field that matters most for the sibling document. The intern learning loop is
a minute-scale job and uses `sdk-background`. The voice refiner has a 1.2 s cap and uses
`http-one-shot`. One descriptor covers both because the transport is declared, not assumed.
`requiresExplicitModel` carries the lesson of section 6.3: a role whose cap cannot absorb an
inherited 8B model must be able to say so in the contract rather than in prose.

`id` is typed `BackgroundRole`, not `string`. Revision 1 created this descriptor in the first
phase and extended the union in the last one, so the descriptor would not have type-checked
until the final phase. Section 9.3 resolves that by moving the union change into the first phase,
which is where the user's settings decision needs it anyway.

### 9.3 Extending the union, and the exhaustive mapping

**PR L1 extends the union.** It adds `'voice-refiner'` to `BackgroundRole`
(`background-role-matrix.ts:11`), adds a `'voice-refiner'` cell to `BackgroundRoleCell`
(`:13-17`) and to `BACKGROUND_ROLE_CELLS` (`:19-23`), and adds the provider cells. It then adds
the role to `PROVIDER_CONSUMER_IDS` (`provider-consumer-rows.ts:49-53`) and updates the pinned
assertions at `provider-consumer-rows.spec.ts:133-134`.

Three forces put this first rather than last.

1. The descriptor does not type-check without it.
2. The single settings surface of section 13 lives under Background models, so the registry must
   exist before the surface.
3. Shipping the union in one place makes the exhaustiveness requirement below a single reviewable
   change rather than a late correction.

**The role-to-settings-key mapping must be exhaustive.** `readInheritedRoleModel` is a two-way
ternary today:

```ts
// libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts:300-308
readInheritedRoleModel(role: BackgroundRole, path: string): string {
  if (role === 'setup') return '';
  const [providerKey, modelKey] = role === 'enhancement'
    ? ['skills.enhancement.provider', 'skills.enhancement.model']
    : ['memory.curatorProvider', 'memory.curatorModel'];
  ...
```

Adding `'voice-refiner'` to the union makes that `else` branch read the **memory curator's**
keys, silently and with no type error. A voice refiner configured by the user would resolve the
curator's model, and the curator's configuration would appear to change by itself. This is the
worst class of defect this design can ship: it is silent, it crosses features, and it looks like
a bug in the other feature.

PR L1 therefore replaces the ternary with an exhaustive mapping keyed by role: a
`Record<BackgroundRole, { providerKey: string; modelKey: string } | null>`, or a `switch` whose
default branch asserts `never`. A role added without its keys must fail typecheck.

Acceptance for this requirement: add a role to the union in a scratch branch without adding its
keys, and confirm that `npx tsc --noEmit` fails. Record the result in the pull request body. A
test cannot prove this, because the failure the requirement prevents is a compile-time one.

**Every `BackgroundRole` consumer is in scope for PR L1.** Revision 1 listed only the matrix and
the renderer rows. The full set:

- `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts` — the mapping above
- `libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts`
- `libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/background-pin-save-guard.ts`, whose
  `assertBackgroundPinSaveable` is imported by `settings-rpc.handlers.ts:67`,
  `memory-rpc.handlers.ts:95` and `setup-rpc.handlers.ts:132`
- `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts`, which injects
  `BackgroundEligibilityService` for role decisions (`settings-rpc.handlers.ts:115-116`)
- `libs/shared/src/lib/providers/background-admission.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts` and its specification

Each must be read and handled, not merely compiled. A consumer that compiles because its
`default` branch swallows the new role is exactly the defect this requirement exists to prevent.

---

## 10. Components and the data flow

### 10.1 ASCII diagram

```
 RENDERER  (libs/frontend/command-center, scope:webview / type:feature)
 ┌──────────────────────────────────────────────────────────────────────────┐
 │  pcm-capture.ts:49  ──► vad.ts:28 (700 ms hangover) ──► clip             │
 │        │                                                                 │
 │        ▼  command-voice-loop.ts:676  void this.onClip(clip)              │
 │  ┌─────────────────────────────────────────────────────────────┐         │
 │  │ SEAM A  per clip   command-voice-loop.ts:706-745            │         │
 │  │  rpc 'voice:transcribe' (:709, 30 s)                        │         │
 │  │  filterTranscriptNoise (:731)   <- PR J + PR K own this      │         │
 │  │  draft.settleClip (:737) + clip rawText   <- NEW, small      │         │
 │  └─────────────────────────────────────────────────────────────┘         │
 │        │                                                                 │
 │        ▼  narration-draft.ts:90-101  snapshot.text                       │
 │  ┌─────────────────────────────────────────────────────────────┐         │
 │  │ SEAM B  per draft  command-voice-loop.ts:849-912            │         │
 │  │  :855 settleMic('sending')   (NOT a freeze)                  │         │
 │  │  :875 const text = snapshot.text.trim()                      │         │
 │  │                                                              │         │
 │  │  ── refine step, section 3.3 ──────────────────────────────  │         │
 │  │  1 GATE, no await:                                           │         │
 │  │      spoken-only (3.4) | no pending question/approval         │         │
 │  │      | enabled cache | within token budget                    │         │
 │  │      | snapshot.refinement is null                            │         │
 │  │          │ fails ─────────────────► raw text, no call         │         │
 │  │          ▼ passes                                             │         │
 │  │  2 submitWindow.open()   <<< BEFORE the await                 │         │
 │  │      => a closing clip now parks  (:689, submit-window:25-29) │         │
 │  │      => a transcript waits        (:719, submit-window:32-34) │         │
 │  │  3 capture: generation, revision, markedTabId,                │         │
 │  │             sessionId, workspacePath, voiceGeneration         │         │
 │  │  4 buildRefineEnvelope()  <- MARKED tab, not active tab        │         │
 │  │      reads TabManagerService (marked), VOICE_GLOSSARY,        │         │
 │  │            voice.refiner.* cache                              │         │
 │  │      bounded to 820 tokens, redacted (4.5)                    │         │
 │  │  5 await rpc 'voice:refinePrompt'   timeout = cap + 200 ms    │         │
 │  │  6 RE-CHECK identity:                                         │         │
 │  │      generation changed ──► return null, send NOTHING         │         │
 │  │      any other changed  ──► discard result, send RAW          │         │
 │  │  7 band (5.3):                                                │         │
 │  │      c >= 0.80  ─► applyRefinement + chip + Undo ─► send      │         │
 │  │      0.50..0.79 ─► applyRefinement + chip + Undo ─► HELD      │         │
 │  │                     held flag blocks startFinish(true)        │         │
 │  │      host already returned 'failed' below 0.50 ─► send RAW    │         │
 │  │  8 RETAKE snapshot  (so clearAccepted at :905 matches)        │         │
 │  │  ───────────────────────────────────────────────────────────  │         │
 │  │  :886 submitWindow.open()  (no-op, already open)             │         │
 │  │  :888 submitDraft(retaken.text, source)                      │         │
 │  │  :905 draft.clearAccepted(retaken)                           │         │
 │  │  finally :830 releaseParkedClips -> submitWindow.close()     │         │
 │  └─────────────────────────────────────────────────────────────┘         │
 └──────────────────────────────────────────┬───────────────────────────────┘
                                            │ RPC
 HOST  (Electron main)                      ▼
 ┌──────────────────────────────────────────────────────────────────────────┐
 │  VoiceRpcHandlers  (voice-rpc.handlers.ts:168)       scope:extension      │
 │    'voice:refinePrompt' ──► VoiceRefinePromptParamsSchema (zod, re-bound) │
 │            │                                                              │
 │            ▼                                                              │
 │  VoicePromptRefinerService  (libs/backend/agent-sdk, NEW)                 │
 │    1 read + clamp voice.refiner.* through IWorkspaceProvider              │
 │    2 route permitted?  Ollama or lane==='openai'   else 'disabled'        │
 │    3 explicit model?   else 'disabled' / 'no-model'                       │
 │    4 warm-up succeeded? else 'disabled' / 'warm-up-pending'               │
 │    5 remote host? strip turns, note, name, taskId   (7.5)                 │
 │    6 build prompt, thinking off, JSON-only instruction                    │
 │    7 OneShotTextClient.complete(...)   AbortSignal at timeoutMs           │
 │    8 parse JSON -> clamp confidence -> divergence floor                   │
 │         -> language check -> REFINE_APPLY_MIN                            │
 │         (the HOST decides applied vs failed, not the renderer)            │
 │            │                                                              │
 │            ▼                                                              │
 │  OneShotTextClient  (libs/backend/agent-sdk, NEW, injectable fetchImpl)   │
 │    POST <baseUrl>/v1/chat/completions                                     │
 │    shape proven by custom-provider-probe.ts:279-301, posted at :156-165   │
 │    bearer key for a custom entry only; Ollama authType 'none'             │
 └──────────────────────────────────────────┬───────────────────────────────┘
                                            │ HTTP
                        ┌───────────────────┴────────────────────┐
                        ▼                                        ▼
              ROUTE 1, default                          ROUTE 2, selectable
         Ollama 127.0.0.1:11434/v1                 custom entry, lane 'openai'
         CPU-pinned, keep_alive, thinking off      e.g. Studio 127.0.0.1:8888
         explicit small model, warmed on           (queues behind the intern,
         voice start                                164 MiB free VRAM)
         local-provider-entry.ts:33-40              provider-registry.ts:403
                        │
                        ▼
         DEFERRED to PR L5: cloud haiku tier.
         Needs a second, Anthropic-lane client.
```

### 10.2 Components

1. **`buildRefineEnvelope`** — a pure function in the renderer. One responsibility: turn marked-tab
   state into a bounded, redacted `VoiceRefineContext`. No Angular, no input and output. Mirrors
   `status-context.ts:4-24`.
2. **Seam B refine step** — a private method on `CommandVoiceLoop`. One responsibility: gate, open
   the window, capture identity, call, re-check, apply or hold, retake the snapshot.
3. **`NarrationDraft` overlay** — additions to the existing pure model. One responsibility: record
   and reverse one refinement without disturbing segment identity.
4. **`VoiceRpcHandlers.refinePrompt`** — one responsibility: validate, re-bound and delegate.
5. **`VoicePromptRefinerService`** — one responsibility: read settings, decide the route, build the
   prompt, call the client, normalize and judge the result. It owns every threshold.
6. **`OneShotTextClient`** — one responsibility: one HTTP request, one assistant text out.
7. **`isRefinerRoutePermitted` and `isLocalHost`** — pure functions in `libs/shared`, used by the
   settings surface, the write-time validation and the host service.
8. **`VOICE_GLOSSARY` and `VOICE_REFINER_ROLE`** — shared constants. No behavior.
9. **The Background models row for the role** — the single settings surface. Section 13.

---

## 11. What exists today versus what is new

### 11.1 Exists

| Fact | Location |
| --- | --- |
| Clip arrives and hands-free auto-sends with no review window | `command-voice-loop.ts:676`, `:677-682` |
| `SubmitDraftResult` has no held value | `command-voice-loop.ts:39-40` |
| Speech-to-text RPC with a 30 s timeout | `command-voice-loop.ts:709-711` |
| Seam A local clean-up, English only | `command-voice-loop.ts:731`, `transcript-noise.ts:85-90` |
| The filler pattern is Latin script only | `transcript-noise.ts:22` |
| The audio-event word list is English only | `transcript-noise.ts:8` |
| End phrases are "that's all" and "send it" only | `transcript-noise.ts:97` |
| A clip parks only while the submit window is open | `command-voice-loop.ts:689`, `submit-window.ts:25-29` |
| The submit window opens at `:886`, after the former refine position | `command-voice-loop.ts:886`, `submit-window.ts:17-22` |
| A transcript that arrives mid-submit waits | `command-voice-loop.ts:718-719`, `submit-window.ts:32-34` |
| Every finish path closes the window | `command-voice-loop.ts:830`, `:838` |
| `startFinish` dedupes only on `completion` | `command-voice-loop.ts:813` |
| `cancelDraft` does not check `'sending'`, clears `completion`, resets the draft | `command-voice-loop.ts:922-951`, `:931`, `:939` |
| `reset` bumps the generation | `narration-draft.ts:214` |
| `releaseParkedClips` auto-sends from `hands-free-listening` | `command-voice-loop.ts:842-846` |
| `finishDraft` passes `auto === false` | `command-voice-loop.ts:804-805` |
| Cancelled-draft undo with an expiry window and an undo toast | `command-voice-loop.ts:932-938`, `:945-950`, `:954-967` |
| `undoCancel` refuses while sending | `command-voice-loop.ts:955` |
| `runFinish` already guards the generation three times | `command-voice-loop.ts:858`, `:874`, `:895` |
| Mic state set to `'sending'` | `command-voice-loop.ts:855` |
| Seam B reads the whole draft | `command-voice-loop.ts:875` |
| `clearAccepted` fails on any segment mismatch | `narration-draft.ts:188-209`, comparison `:69-72` |
| `edit` diffs by prefix and suffix, then splices and normalizes | `narration-draft.ts:107-126`, `:122-124` |
| `settleClip` clears no refinement record and sets `source` to `'voice'` | `narration-draft.ts:140-162`, `:156` |
| Draft segments keep per-clip text | `narration-draft.ts:15-23` |
| Draft snapshot and visible text | `narration-draft.ts:90-101` |
| Submit path and pending-question routing | `command-voice-loop.ts:888`, `command-center-voice.service.ts:403-440`, `:409-421` |
| `sendCommand` captures and re-checks four identity values | `command-center-voice.service.ts:483-497` |
| `ChatStore.messages` and `currentSession` are the ACTIVE tab | `chat.store.ts:147-148`, `:190-195` |
| The Command Center sends to the MARKED tab | `command-center-voice.service.ts:483`, `:494` |
| `TabManagerService` already injected in the voice service | `command-center-voice.service.ts:12` |
| Draft edit surface | `command-center-page.component.html:191`, `command-voice-loop.ts:914-919` |
| Draft composer outputs, where a chip and Undo attach | `command-draft-composer.component.ts:147-157` |
| Latency mark type, push site and reader | `command-voice-loop.ts:60-63`, `:190-193`, `:336-338` |
| Latency marks re-exported to the page | `command-center-voice.service.ts:500-502` |
| Degradation-note style on a voice failure | `command-voice-loop.ts:714-717`, `:890` |
| Stable, non-interpolated degradation codes | `internal-query.service.ts:56-57` |
| Bounded, redacted context block precedent | `status-context.ts:4-24`, specification `:18-32` |
| Session summary fields, including the todo label | `node.ts:223-265`, `session-organization.types.ts:226`, `:230-236` |
| Linked task ids on the session record | `session-organization.types.ts:219`, `:107-112` |
| One-shot model runner interface | `background-run.types.ts:106-111` |
| One-shot query service with a shared concurrency gate | `internal-query.service.ts:115`, `:101-114` |
| Curator timeout, turn and tool budgets | `sdk-internal-query.curator-llm.ts:47`, `:48`, `:88` |
| Curator settings keys | `sdk-internal-query.curator-llm.ts:44-45` |
| A real one-shot HTTP request, with a lane switch | `custom-provider-probe.ts:148-151`, `:156-165`, `:279-301` |
| Background model role union | `background-role-matrix.ts:11` |
| Role cells and admission | `background-role-matrix.ts:19-23`, `background-admission.ts:120-150` |
| The two-way role-to-key ternary that must become exhaustive | `workspace-llm-resolver.ts:300-308` |
| Ollama is Anthropic-native, local, and keyless | `local-provider-entry.ts:23-29`, `:38`, `:40` |
| Ollama's `haiku` tier is an 8B model | `local-provider-entry.ts:47` |
| Custom entry carries `lane` and a validated base URL | `provider-registry.ts:400-403` |
| Custom provider entries stored globally | `custom-provider-store.ts:52`, `:102` |
| API key is a sibling of the entry, never inside it | `provider-rpc.schema.ts:153-156` |
| Role settings key precedent | `file-settings-keys.ts:215-216`, `:223-225`, defaults `:442-443`, `:448-450` |
| File-based voice keys, and the silent-drop warning | `file-settings-keys.ts:270-271`, `:252-256` |
| Settings write RPC and its per-key validation | `settings-rpc.handlers.ts:93-100`, `:121`, `settings-rpc.handlers.spec.ts:291`, `:361`, `:387` |
| Settings handler injects the role eligibility service | `settings-rpc.handlers.ts:115-116` |
| Voice RPC method list, pinned at 14 | `voice-rpc.handlers.ts:169-184`, `voice-rpc.handlers.spec.ts:249` |
| Voice handler constructor, mirrored by the spec harness | `voice-rpc.handlers.ts:186-203` |
| Voice RPC registration, not in the shared register file | `host-profile/manifest.ts:576-581`, `phase-4-handlers.ts:175` |
| `voice:` prefix allowlisted | `rpc-handler.ts:91`, check at `:379-380`, enforced `:188-193` |
| Electron serves the whole RPC surface | `rpc-surface.spec.ts:63-65` |
| Voice settings surface, Electron gated | `search-voice-settings.component.ts:42-43` |
| Search and Voice settings tab | `settings.component.ts:191` |
| Background models settings section | `agents-routing-settings.component.ts:133-169`, `:159-166` |
| Renderer background-role registry, pinned | `provider-consumer-rows.ts:49-59`, `provider-consumer-rows.spec.ts:133-134` |
| Speech-to-text requests carry no language code | `elevenlabs-client.ts:189-209`, `:192` |
| `SessionTitleService` calls no model | `session-title.service.ts:46-53`, `:70` |

### 11.2 New

| Item | Kind |
| --- | --- |
| `VOICE_GLOSSARY` term list | Shared constant |
| `VoiceRefineContext`, `VoiceRefineResult`, `VoiceRefineOutcome`, `VoiceRefineReason` | Shared types |
| `isRefinerRoutePermitted`, `isLocalHost` | Shared pure functions |
| `LocalModelRoleDescriptor`, `VOICE_REFINER_ROLE` | Shared contract for the sibling document |
| `'voice-refiner'` in `BackgroundRole`, the cells and `PROVIDER_CONSUMER_IDS` | Shared and renderer registry, PR L1 |
| Exhaustive role-to-settings-key mapping | Host correction, PR L1 |
| `VoiceRefinePromptParams`, `VoiceRefinePromptResult` | RPC contract |
| `VoiceRefinePromptParamsSchema` | Zod schema |
| `voice:refinePrompt` method and handler | RPC |
| `VoicePromptRefinerService`, including the warm-up | Host service |
| `OneShotTextClient` | Host client |
| Refiner prompt text, JSON-only and thinking-off | Host constant |
| Divergence floor, language check, confidence clamp | Host pure functions |
| `buildRefineEnvelope`, reading the marked tab | Renderer pure function |
| Seam B refine step, window-first, identity-guarded | Renderer behavior |
| `'held'` in `SubmitDraftResult` and the `held` flag | Renderer behavior |
| `NarrationDraftRefinement` overlay, `applyRefinement`, `undoRefinement`, clip `rawText` | Renderer model |
| `'refine'` and `'refine-timeout'` latency mark kinds | Renderer type |
| Seven `voice.refiner.*` settings keys, defaults and write-time validation | Host settings |
| Background models row for the refiner, plus a link from the voice panel | Renderer settings |
| `tools/voice-refine-bench/` harness and fixture | Benchmark |

### 11.3 Does not exist and is not created here

- A narrative session summary. Section 4.3.
- A task title on the session link. Section 4.3.
- Any `llama.cpp` or `llama-server` reference. A repository-wide search found none. A llama.cpp
  server is reached as a custom OpenAI-lane entry with no new code.
- An Anthropic-lane one-shot client. Deferred to PR L5.
- A shared abstraction over `custom-provider-probe.ts` and `OneShotTextClient`. Section 6.2.
- A path-scrubbing filter for free chat text. Section 4.5.

---

## 12. File and library placement

### 12.1 Boundary check

| Project | Name | Tags | Evidence |
| --- | --- | --- | --- |
| `libs/shared` | `@ptah-extension/shared` | `scope:shared`, `type:util` | `libs/shared/project.json:2`, `:6` |
| `libs/backend/agent-sdk` | `@ptah-extension/agent-sdk` | `scope:extension`, `type:feature` | `libs/backend/agent-sdk/project.json:2`, `:6` |
| `libs/backend/rpc-handlers` | `@ptah-extension/rpc-handlers` | `scope:extension`, `type:feature` | `libs/backend/rpc-handlers/project.json:2`, `:6` |
| `libs/backend/auth-providers` | `@ptah-extension/auth-providers` | `scope:extension`, `type:feature` | `libs/backend/auth-providers/project.json:6` |
| `libs/backend/platform-core` | `@ptah-extension/platform-core` | `scope:shared`, `type:util` | `libs/backend/platform-core/project.json:2`, `:6` |
| `libs/frontend/command-center` | `@ptah-extension/command-center` | `scope:webview`, `type:feature` | `libs/frontend/command-center/project.json:2`, `:7` |
| `libs/frontend/chat` | `@ptah-extension/chat` | `scope:webview`, `type:feature` | `libs/frontend/chat/project.json:2`, `:7` |

Constraints, from `eslint.config.mjs`:

- `scope:webview` may depend on `scope:shared` and `scope:webview` (`:298-299`).
- `scope:extension` may depend on `scope:shared` and `scope:extension` (`:294-295`).
- `type:feature` may depend on `type:feature`, `type:data-access`, `type:ui`, `type:util` and
  `type:core` (`:381-388`).
- `type:util` may depend only on `type:util` (`:399-400`).
- `@ptah-extension/shared` is listed in `checkDynamicDependenciesExceptions` (`:286`).

Every edge this design needs is allowed. There is no new edge and no cycle:
`command-center` imports `shared`, `rpc-handlers` imports `shared` and `agent-sdk`, `agent-sdk`
imports `shared` and `platform-core`. `shared` imports nothing new, and nothing new in `shared`
imports a `type:feature` library.

### 12.2 Why `agent-sdk` owns the refiner service

The alternative was `libs/backend/voice-providers`. That library owns speech-to-text and
text-to-speech providers, and a text-model client is a different responsibility.
`libs/backend/agent-sdk` already owns every background model role concern: the runner interface
(`background-run.types.ts`), the curator adapter (`curator-llm-adapter/`), the one-shot service
(`internal-query/`) and the eligibility service (`background-eligibility.service.ts`). Placing
the refiner there keeps the role concepts in one place and needs no new cross-library edge.
A new Nx project is not justified by a handful of files.

### 12.3 Paths

**CREATE**

- `libs/shared/src/lib/voice/voice-refine.types.ts`
- `libs/shared/src/lib/voice/prompt-glossary.ts`
- `libs/shared/src/lib/voice/refiner-routes.ts`
- `libs/shared/src/lib/providers/local-model-role.ts`
- `libs/backend/agent-sdk/src/lib/prompt-refiner/voice-prompt-refiner.service.ts`
- `libs/backend/agent-sdk/src/lib/prompt-refiner/one-shot-text-client.ts`
- `libs/backend/agent-sdk/src/lib/prompt-refiner/refine-prompt.ts`
- `libs/backend/agent-sdk/src/lib/prompt-refiner/confidence.ts`
- `libs/backend/agent-sdk/src/lib/prompt-refiner/voice-prompt-refiner.service.spec.ts`
- `libs/backend/agent-sdk/src/lib/prompt-refiner/one-shot-text-client.spec.ts`
- `libs/backend/agent-sdk/src/lib/prompt-refiner/confidence.spec.ts`
- `libs/frontend/command-center/src/lib/voice/refine-context.ts`
- `libs/frontend/command-center/src/lib/voice/refine-context.spec.ts`
- `tools/voice-refine-bench/run.mjs`
- `tools/voice-refine-bench/fixtures/voice-refine-cases.json`

**MODIFY**

Shared and registry, PR L1:

- `libs/shared/src/index.ts`
- `libs/shared/src/lib/types/rpc.types.ts`
- `libs/shared/src/lib/providers/background-role-matrix.ts`
- `libs/shared/src/lib/providers/background-admission.ts`

Host, PR L1:

- `libs/backend/platform-core/src/file-settings-keys.ts` and `file-settings-keys.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/voice-rpc.schema.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/voice-rpc.handlers.ts` and its specification
- `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts` and its specification
- `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts` — the exhaustive mapping
- `libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts`
- `libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/background-pin-save-guard.ts`
- `libs/backend/agent-sdk/src/lib/di/tokens.ts`
- `apps/ptah-electron/src/di/phase-4-handlers.ts`
- `apps/ptah-electron/src/di/expected-resolvable.ts`

Renderer, PR L2:

- `libs/frontend/command-center/src/lib/model/narration-draft.ts` and its specification
- `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts` and its specifications
- `libs/frontend/command-center/src/lib/components/command-draft-composer.component.ts` and `.html`

Renderer, PR L3:

- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts` and its specification
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/agents-routing-settings.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/voice-config.component.ts` — the link only

**REWRITE**

None.

---

## 13. Settings user interface

**Decision: one surface. The refiner's provider, model and time limit live under the existing
Background models surface. The voice panel carries a link and nothing else.**

Reasons, in order:

1. One registry means one settings surface. Section 9 fixes that the refiner is a member of the
   existing `BackgroundRole` registry, and every other member is configured in one place
   (`agents-routing-settings.component.ts:159-166`).
2. Duplicate provider and model pickers in two places drift apart within a release. Two pickers
   mean two validation paths, two admission reads and two save paths over one pair of settings
   keys.
3. The refiner is a background model role like the existing three, not a voice feature. It
   happens to be triggered by voice, as the memory curator happens to be triggered by a turn
   ending.

**Where each control lives.**

| Control | Key | Surface | Default |
| --- | --- | --- | --- |
| Provider | `voice.refiner.provider` | Background models row | Not configured |
| Model | `voice.refiner.model` | Background models row | None. Explicit value required |
| Time limit | `voice.refiner.timeoutMs` | Background models row | 1200 ms |
| Enabled | `voice.refiner.enabled` | Background models row | Off |
| Spoken language | `voice.refiner.language` | Voice panel | Auto detect |
| Hold a hands-free send | `voice.refiner.holdHandsFree` | Voice panel | On |
| Extra glossary terms | `voice.refiner.glossaryExtra` | Voice panel | Empty |

The three voice-panel controls stay there because they have no meaning for another role. A
language hint, a hands-free hold and a dictation glossary describe speech, not a model. The
voice panel shows them under a short line that names the role and links to the Background models
surface for the provider and the model. The link uses the deep-link mechanism the routing
component already exposes through `focusTarget` and `consumerTarget`
(`agents-routing-settings.component.ts:180`, `:190-195`), so the user lands on the refiner row
rather than on the section.

**The provider picker is filtered.** The row offers only Ollama and custom entries whose `lane`
is `openai`, using `isRefinerRoutePermitted` from section 6.5. The filter lives in the row
derivation in `provider-consumer-rows.ts`, which is already the pure place where per-role
admission is decided (`provider-consumer-rows.ts:128-130`). The row shows the route as local or
remote next to the provider, derived from the base URL by `isLocalHost`, and it shows the
remote-route disclosure from section 7.5 when the host is remote. It also shows the required
CPU-pinning and keep-alive values from section 6.5, because those live outside the request.

The voice panel remains Electron-gated, which `search-voice-settings.component.ts:42` already
enforces for everything inside it. Writes go through `settings:set` as the local speech-to-text
panel does (`local-stt-panel.component.ts:470`), with save feedback through
`SettingsSaveFeedbackService` (`voice-config.component.ts:32`).

---

## 14. Test plan

Focused checks only. No workspace-wide run.

| Area | Project | Config | Cases |
| --- | --- | --- | --- |
| Confidence, divergence and language checks | `@ptah-extension/agent-sdk` | `libs/backend/agent-sdk/jest.config.ts` | Clamp, 0.35 divergence floor, word-count floor, script-share check, code switching does not trip it, rounding |
| One-shot client | `@ptah-extension/agent-sdk` | same | Injected `fetchImpl`, abort on cap, non-2xx, malformed body, fenced JSON accepted, no bearer for Ollama, bearer for a keyed custom entry, key never logged |
| Refiner service | `@ptah-extension/agent-sdk` | same | Each `disabled` reason, over budget, timeout, applied, unchanged, sub-threshold returns `failed` with the raw text, remote host strips the context, warm-up pending blocks, warm-up success unblocks |
| Route and locality functions | `@ptah-extension/shared` | `libs/shared/jest.config.ts` | Ollama permitted, `openai` lane permitted, `anthropic` lane refused, loopback and private ranges local, public host remote |
| Glossary and role descriptor | `@ptah-extension/shared` | same | No duplicate terms, descriptor prefix matches the settings keys, `requiresExplicitModel` is honored |
| Role-to-key mapping | `@ptah-extension/auth-providers` | `libs/backend/auth-providers/jest.config.ts` | Each role resolves its own keys, `voice-refiner` never resolves the curator's keys |
| Schema and handler | `@ptah-extension/rpc-handlers` | `libs/backend/rpc-handlers/jest.config.ts` | Method count is 15, schema rejects an oversize envelope, no source field accepted, error shape, disabled is not an error |
| Settings write validation | `@ptah-extension/rpc-handlers` | same | Timeout outside 300 to 3000 rejected, `inherit` model rejected, an Anthropic-lane provider rejected |
| Envelope builder | `@ptah-extension/command-center` | `libs/frontend/command-center/jest.config.ts` | Budget ceiling, drop order, reads the MARKED tab not the active tab, empty when no tab is marked, task-id redaction, control-character stripping, Arabic character ratio |
| Draft overlay | `@ptah-extension/command-center` | same | `applyRefinement` then `clearAccepted` succeeds, `undoRefinement` restores segments and clip `rawText`, a settled clip clears the overlay, `edit` clears the overlay, `reset` clears the overlay |
| Seam B concurrency | `@ptah-extension/command-center` | same | The window is open before the await, a clip that closes during the await is parked and lands in the next draft, a cancel during the await sends nothing, a marked-tab change during the await sends the raw text, a revision change during the await sends the raw text, no double send |
| Seam B behavior | `@ptah-extension/command-center` | same | Applies above 0.80, holds in every mode in the middle band, a held draft is not auto-sent by the next clip, a held draft is not re-refined on the explicit send, `failed` submits the raw text, pushes `refine` and `refine-timeout` marks, makes no call when disabled, makes no call for a typed or mixed draft, makes no call while a question or approval is pending |
| Settings surface | `@ptah-extension/chat` | `libs/frontend/chat/jest.config.ts` | The refiner row renders with a filtered provider list, an Anthropic-lane entry is absent, the local and remote label is correct, the voice panel link targets the refiner row, the three voice controls write their keys |

Lane command, for a lane that owns one file set:

```
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false \
  --runTestsByPath libs/frontend/command-center/src/lib/voice/refine-context.spec.ts
```

Coordinator inner loop, after each batch:

```
npm run verify -- --related -p @ptah-extension/command-center,@ptah-extension/rpc-handlers
npm run verify -- -t lint,typecheck -p @ptah-extension/command-center,@ptah-extension/rpc-handlers
```

The full gate is pull-request continuous integration. PR L2 and PR L3 change renderer templates,
so each needs a visual check in Electron in both themes before it is reported as ready.

---

## 15. Phased delivery

The order changed from revision 1. The registry now lands first, because the descriptor does not
type-check without it (section 9.2) and because the single settings surface sits on it
(section 13). The benchmark now lands last and carries the model choice.

### PR L1 — Role registry and the host path, role disabled

Scope: the `BackgroundRole` union, the exhaustive role-to-key mapping and every other
`BackgroundRole` consumer, the shared types, the glossary, the route and locality functions, the
role descriptor, the settings keys with write-time validation, the RPC schema, the method, the
handler, the refiner service with its warm-up, the one-shot client, the prompt and the confidence
math. No renderer behavior change.

Files: the CREATE list minus `refine-context.ts` and the benchmark, plus the "Shared and
registry" and "Host" MODIFY groups of section 12.3.

Acceptance:

- `voice:refinePrompt` returns `{ outcome: 'disabled', reasonKey: 'not-enabled' }` while the role
  is off, and the correct `reasonKey` for each other disabled case.
- Against a stub endpoint with the role enabled it returns `applied` with a clamped confidence,
  and `failed` with `low-confidence` for a sub-threshold result.
- An Anthropic-lane provider is rejected at write time and at call time.
- `VoiceRpcHandlers.METHODS.length` is 15.
- Adding a role to the union in a scratch branch without adding its keys fails
  `npx tsc --noEmit`. The result is recorded in the pull request body.
- The container smoke test passes.

### PR L2 — Renderer seam B

Scope: the envelope builder, the draft overlay, the seam B step with the window-first ordering
and the identity guard, the `held` result and flag, the bands, the chip, the Undo control and the
heard line, and the latency marks.

Files: `refine-context.ts`, and the "Renderer, PR L2" MODIFY group.

Acceptance:

- Every case in the "Seam B concurrency" and "Seam B behavior" rows of section 14 passes.
- With the role disabled the send path is byte-identical to today, which the cached-setting gate
  of section 8.4 makes true.
- A visual check in Electron in both themes shows the chip, the heard line and the Undo control.

### PR L3 — The single settings surface

Scope: the refiner row under Background models with the filtered provider list and the route
label, and the link plus the three voice-specific controls in the voice panel.

Files: the "Renderer, PR L3" MODIFY group.

Acceptance: the user configures provider, model and time limit in one place, an Anthropic-lane
entry cannot be selected, the route label is correct for a loopback and for a public host, and
the voice panel link lands on the refiner row. A visual check in both themes is included.

### PR L4 — Benchmark, model choice and the default

Scope: the `tools/voice-refine-bench/` harness and fixture, the confirmed Ollama tags, the CPU
pinning and keep-alive verification, and the decision on the default model and the switch. If the
OpenAI shape cannot express what the role needs, this phase switches the Ollama route to the
native `/api/chat` endpoint and carries the evidence.

Files: `tools/voice-refine-bench/run.mjs`, `tools/voice-refine-bench/fixtures/voice-refine-cases.json`,
and, only if the benchmark requires it, `one-shot-text-client.ts` and
`file-settings-keys.ts` for the default model.

Acceptance: section 7.6.5. The pull request body reports the confirmed tags and sizes, the five
numbers per candidate, the winner against the keep rule, and the decision on
`voice.refiner.enabled`. The fixture is reviewed by the user against the privacy rules of
section 7.6.3 before the merge.

### PR L5 — Anthropic-lane client for the cloud tier, optional and deferred

Scope: a second request builder and response parser for the Anthropic lane, the terms-of-service
disclosure for a subscription credential, and the route permission widened accordingly.

Acceptance: deferred. This phase starts only if the user asks for a cloud route after PR L4.

**Order.** PR J and PR K ship first. Then L1, L2, L3, L4. L5 is optional and last. L1 and L2 both
touch `rpc.types.ts` and the shared barrel, so they are sequential. L3 depends on L1 for the
registry. L4 depends on L3 for the configuration surface.

---

## 16. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| No candidate meets 800 ms at the 95th percentile | The feature cannot ship enabled | PR L4 reports and leaves the role disabled. The cap always falls back to the raw text |
| The user selects the Studio endpoint and every send stalls behind the intern | Voice becomes unusable while Ptah works | Hard cap with raw fallback. A warning on the row. Never a default |
| A small model rewrites instead of correcting | A wrong instruction reaches a child session that edits files | The divergence floor, the language check, the host-enforced threshold, the hold in every mode, the visible heard line and the Undo control |
| A model returns prose or a thinking block | Every call fails | JSON-only instruction, thinking off, a strict parser, `malformed` with a raw fallback, and a parse-failure count in the benchmark |
| The model follows the dictated text as an instruction | Prompt injection through the user's own voice | The system prompt states that the user text is data. The divergence floor rejects a response that is not a correction |
| A clip settles during the refine | Garbled or deleted text | The submit window opens before the await, so the clip parks. Section 3.3, step 2 |
| A cancel or a tab change during the refine | A cancelled draft is sent, or sent to the wrong session | Identity captured and re-checked. Section 3.3, steps 3 and 5 |
| The draft is not cleared after a send | Hands-free resends the sent text | The snapshot is retaken after applying. Section 3.3, step 7 |
| A held draft auto-sends | The hold is defeated by the next utterance | The `held` flag blocks `startFinish(true)`. Section 5.3 |
| A new role silently reads the curator's keys | A cross-feature defect that looks like a bug elsewhere | The exhaustive mapping and the typecheck acceptance of PR L1. Section 9.3 |
| A cold model load on the first send | A guaranteed cap miss on the first sentence | The warm-up on voice start, and `warm-up-pending` until it succeeds. Section 6.5 |
| An inherited 8B model | The cap is missed on every call | `requiresExplicitModel`, and `inherit` rejected at write time and read time |
| Thread contention with verification runs | A slow refine during `npm run verify` | A bounded thread count and a skip while the verify lock is held |
| Arabic token budgets are wrong | The envelope overflows or truncates too early | A per-script ratio, a backend re-bound, and Arabic cases in the specifications |
| The benchmark fixture carries private text | Private session text enters the repository | The hand-authored rule, the explicit exclusion list, synthetic envelope fields, and the user's review before merge |
| The `voice.refiner.*` keys are not registered as file-based | Settings silently dropped, the documented failure mode at `file-settings-keys.ts:252-256` | PR L1 adds the keys and a defaults assertion in `file-settings-keys.spec.ts` |
| The method count assertion is missed | Continuous integration fails late | PR L1 changes `voice-rpc.handlers.spec.ts:249` in the same commit |
| The voice handler constructor changes and the spec harness does not | The handler specification fails to build | PR L1 updates the harness alongside the constructor |
| A user points an OpenAI-lane entry at a remote host | Session context could leave the machine | Locality derived from the host, automatic redaction, and a visible route label |

---

## 17. Decisions

| Decision | Options considered | Evidence | Reversible |
| --- | --- | --- | --- |
| Seam B carries the model call, seam A carries none | Per clip, per draft, both | `command-voice-loop.ts:676-682`, `:875`, `vad.ts:28`, cost gating in `context.md:166-167` | Yes |
| The submit window opens before the refine | Rely on `'sending'`, add a new lock, open the existing window earlier | `'sending'` set at `:855` parks nothing. `park` returns false while closed (`submit-window.ts:25-29`). `open` is idempotent (`:17-22`). Every path closes it (`:830`, `:838`) | Yes |
| The send identity is captured and re-checked | Trust the generation guard, capture everything | `cancelDraft` clears `completion` and resets without checking `'sending'` (`:922-951`). `sendCommand` already guards four values (`command-center-voice.service.ts:483-497`) | Yes |
| The snapshot is retaken after applying | Keep the pre-refine snapshot | `clearAccepted` fails on any segment mismatch (`narration-draft.ts:188-209`) | Yes |
| The refinement is an overlay with stored segments | Route through `edit()`, store text only | `edit` splices by prefix and suffix and collapses clips (`narration-draft.ts:107-126`, `:122-124`). `settleClip` clears no record (`:140-162`) | Yes |
| Every mode holds in the 0.50 to 0.80 band | Hold hands-free only, hold every mode | `finishDraft` leads straight to `submitDraft` (`:886-888`) and `clearAccepted` empties the draft (`:905`), so a tap user never sees the rewrite before it is sent | Yes |
| `'held'` is added to `SubmitDraftResult` with a blocking flag | Reuse `refused`, add `held` | `SubmitDraftResult` has no held value (`:39-40`). `hands-free-listening` auto-sends from `:677-682` and `:842-846` | Yes |
| Spoken drafts only, and no typed-draft setting | Refine typed drafts too, add a setting | `settleClip` sets `source` to `'voice'` on the first clip (`narration-draft.ts:156`), so a mixed draft must also be excluded. A typed draft has no transcription errors | Yes |
| The 1.2 s hard cap is accepted, with a 300 ms typical target | A tighter cap, a looser cap | The user accepted it. A miss costs only the cap and then submits the raw text | Yes |
| The host enforces the thresholds | Renderer decides, host decides | An `applied` result with confidence 0.3 would otherwise carry a sub-threshold rewrite in `text` | Yes |
| Route is a CPU-pinned model through Ollama | Studio reuse, CPU model, cloud haiku | 164 MiB free video memory (`context.md:16-17`), `local-provider-entry.ts:33-40`, `background-role-matrix.ts:64` | Yes, a setting |
| The model is not chosen in this document | Pick one now, benchmark first | Neither latency on this processor nor Arabic correction quality can be read from this repository | Yes |
| First version supports local and OpenAI-lane routes only | Add the Anthropic lane now, defer it | A subscription credential is sold for interactive use, so automatic per-send rewriting is a use the user did not buy. The probe selects its builder by lane (`custom-provider-probe.ts:148-151`) and Ollama is modelled Anthropic-native (`local-provider-entry.ts:28`), so the Anthropic lane needs a second builder | Yes, PR L5 |
| An explicit model is required, `inherit` is rejected | Allow `inherit` with a tier | Ollama maps `haiku` to `qwen3:8b` (`local-provider-entry.ts:47`), which cannot meet the cap on CPU | Yes |
| Locality is derived from the host, not a flag | An `allowRemote` setting, derive from `isLocal`, derive from the host | `isLocal` exists only on built-in entries (`provider-registry.ts:126`). A custom entry carries only `baseUrl` (`:400-402`) | Yes |
| The warm-up gates the role until it succeeds | Let the first call pay the load, gate until warm | A cold load exceeds the cap by seconds, so the first sentence of every session would stall. A quiet "not ready" is better than a slow first send | Yes |
| The role-to-settings-key mapping is exhaustive | Keep the ternary, add a case, make it exhaustive | `workspace-llm-resolver.ts:300-308` sends any unmatched role to the memory curator's keys, silently and with no type error | No, and that is the point |
| The union lands in the first phase | Union last, union first | `VOICE_REFINER_ROLE.id` is typed `BackgroundRole`, and the settings surface of section 13 needs the registry | Yes |
| One settings surface, under Background models | Voice panel only, both, Background models only | One registry means one surface. Two pickers over one pair of keys drift apart. The refiner is a background model role like the existing three | Yes |
| The envelope reads the marked tab | Active tab, marked tab | `ChatStore` is the active tab (`chat.store.ts:147-148`, `:190-195`) but sends go to `markedTabId` (`command-center-voice.service.ts:483`, `:494`) | Yes |
| The envelope is built in the renderer | Backend builds it, renderer builds it | `status-context.ts:4-24` precedent. The renderer holds the state | Yes |
| The path claim is narrowed, not enforced by a filter | Scrub paths, narrow the claim | A 120-character cut removes nothing in particular from free chat text. A filter that half works is worse than a rule the user can reason about | Yes |
| A language check is added beside the divergence floor | Divergence only, add a script check | The divergence floor catches a translation only when the two languages differ in length | Yes |
| The clamp has two named owners | Handler only, service only, both | A settings file edited by hand bypasses `settings:set` (`settings-rpc.handlers.ts:93-100`) | Yes |
| The language hint defaults to auto detect | Pin `ar-EG`, auto detect | A fixed label is wrong for every other user and needs a migration. The glossary carries the vocabulary the model cannot guess | Yes |
| A thin one-shot HTTP client, not the SDK background runner | `IBackgroundModelRunner`, `InternalQueryService`, new client | `sdk-internal-query.curator-llm.ts:47`, `:88`, the shared gate at `file-settings-keys.ts:249-260`, the probe at `custom-provider-probe.ts:156-165` | Yes |
| The refiner lives in `libs/backend/agent-sdk` | `voice-providers`, `agent-sdk`, a new library | Role concepts already live in `agent-sdk`. No new Nx edge. `eslint.config.mjs:294-295`, `:381-388` | Yes |
| `voice:refinePrompt` on `VoiceRpcHandlers` | A new handler class, the existing voice class | `voice:` is allowlisted at `rpc-handler.ts:91`. The class already owns 14 voice methods | Yes |
| The envelope needs its own redaction rule | Reuse `buildStatusContext` | That function excludes names by design and its specification pins the exclusion (`status-context.spec.ts:18-32`) | Yes |
| The undo unit is the draft, not the clip | Per clip, per draft | The refinement is computed over `snapshot.text` at `command-voice-loop.ts:875` | Yes |

---

## 18. Open questions for the user

None remain. The five questions of revision 1 are answered and recorded in section 17: the model
is chosen by the benchmark of section 7.6 rather than in this document, the 1.2 s hard cap is
accepted, the refiner runs on spoken drafts only, the language hint defaults to auto detect, and
the settings controls live in one place under Background models.

Two items need the user's confirmation during delivery rather than before it. Neither blocks the
design.

1. The Ollama model tags, parameter sizes and download sizes in section 7.6.2 are marked
   UNVERIFIED. The user confirms them at the start of PR L4.
2. The benchmark fixture is reviewed by the user against the privacy rules of section 7.6.3
   before PR L4 merges.

---

## 19. Handoff notes

- Recommended executors: `backend-developer` for PR L1, `frontend-developer` for PR L2 and PR L3,
  `senior-tester` for the PR L4 harness, with the coordinator running the benchmark because it
  needs a live Ollama daemon.
- Complexity: HIGH, raised from MEDIUM. The concurrency contract of section 3.3 and the exhaustive
  mapping of section 9.3 both touch code that other features depend on.
- Parallel-safe work: within PR L1, the `agent-sdk` prompt-refiner files and the `rpc-handlers`
  files are file-disjoint once the shared types land. The `BackgroundRole` consumer changes are
  not: they must be read and handled as one reviewable set. PR L2 and PR L3 both touch renderer
  files and are sequential.
- Verification points to confirm before merge: the method count at
  `voice-rpc.handlers.spec.ts:249`, the voice handler spec harness against the new constructor
  (`voice-rpc.handlers.ts:186-203`), the defaults assertion in
  `libs/backend/platform-core/src/file-settings-keys.spec.ts`, the pinned registry assertions at
  `provider-consumer-rows.spec.ts:133-134`, the container smoke test through
  `apps/ptah-electron/src/di/expected-resolvable.ts`, the drift guard at
  `libs/shared/src/lib/types/rpc.types.ts:4467-4473`, and the scratch-branch typecheck proof for
  the exhaustive mapping.
- Nothing in this document authorizes a commit, a push or a pull request. The coordinating session
  owns those.
