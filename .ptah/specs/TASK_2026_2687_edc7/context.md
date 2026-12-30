# TASK_2026_2687_edc7 — G28 PR 1a: send hands-free voice by sentence class

Program G28. The plan, the evidence and the reviews are in task TASK_2026_2685_0aac on branch
`feat/voice-two-way`. This file is the binding spec for PR 1a.

Branch `feat/voice-turn-end` starts at the head of PR #2195 (`5aa33e7bf4`,
feat/voice-answer-first-2). When #2195 merges, origin/main is merged in. A new #2195 head that
arrives before then is merged too. The #2195 branch itself is never edited.

## Problem (measured on main)

- Hands-free sends a complete sentence 4.0 s after the user stops: 1300 ms VAD endpoint plus a
  2700 ms continue window (3b9b7b0ff3). An open clause waits 6.5 s.
- 3b9b7b0ff3 raised the wait as a safety margin. The real fix of the Arabic cut-off was the
  Arabic-aware `endsInOpenClause`, which stays. The benefit to keep: a sentence that goes on
  after a short pause must not be cut in two.

## Decisions (parent, 2026-12-29)

- D1: the release core is the wait by class, the retry of the consent read, and no permanent
  mute after one failed read.
- D2 (replaced by D52): snapshot transcription ran for LOCAL speech-to-text only, until the user answered Q1
  (cost). Cloud providers keep the path without snapshots (about 1.8 s). The gate is one
  function, so a later "yes" is a one-line change.
- D3: the default preset is Normal.
- D4: the Fast/Normal/Patient control is its own commit, so it can be taken out. A saved longer
  wait keeps a longer preset.
- D5: words shorter than 250 ms are in 1a only if the filter change lets no noise through.
  Otherwise they move to 1b. Coordinator default: move them to 1b.

- D52 (user, 2026-12-29, replaces D2): early snapshots run for every speech-to-text service,
  cloud included. `snapshotAllowed` stays the one switch. The settings help text says that a
  cloud service gets more requests. The snapshot still uses only an approved provider through
  the consent path.
- D6 (coordinator, after code review finding 4): a first word marks a question without "?"
  only for wh-words: English what how why where who which; Arabic هل ليه لماذا ازاي إزاي
  كيف امتى إمتى متى فين أين اين مين ايه إيه ماذا كام. The Arabic "من" (also "from" or
  "please") and the English do/does/did/is/are/can/could/should/will/would/when need a
  trailing "?" or "؟". Reason: these words often begin statements and requests, and a 0.7 s
  send would cut them in two. Easy to change in `turn-end.ts`.

## Spec

Scope gate: the new behaviour runs only in hands-free mode (Command Center; chat never uses
hands-free). Tap, push-to-talk and chat live voice keep today's path unchanged, and specs prove
this.

### Class waits (`libs/frontend/live-voice/src/lib/engine/turn-end.ts`, pure)

- `classifyDraft(text)` returns `'open' | 'question' | 'statement' | 'none'`. `open` is checked
  first (the existing `endsInOpenClause`, which is Arabic-aware) and overrides every faster
  class.
  - `question`: ends in `?` or `؟`, or starts with a question word. English: what how why when
    where who which can could should is are do does did will would. Arabic (Egyptian and MSA):
    هل ليه لماذا ازاي إزاي كيف امتى إمتى متى فين أين مين من ايه إيه ماذا كام.
  - `statement`: ends in `.`, `!` or `۔`.
  - `none`: anything else. This is common in Arabic STT and is never treated as complete.
- Waits are counted from the START of the pause (the time silence began), not from VAD `end`.

  | Preset | question | statement | none | open-clause hold max |
  |---|---|---|---|---|
  | Fast | 560 | 720 | 1120 | 1500 |
  | Normal (default) | 700 | 900 | 1400 | 2500 |
  | Patient | 1120 | 1440 | 2240 | 4000 |

- A confirmed resume of speech cancels the pending send, and the new speech joins the same
  draft.

### VAD (`vad.ts`)

- Add the transitions `pause` (silence began inside an utterance; carry the pause start time)
  and `resume` (speech is confirmed again after a pause, by the onset rule). `end` and
  `discard` still fire at the hangover as today. Existing transitions do not change for any
  caller.
- In hands-free, the Command Center endpoint becomes 1000 ms, the existing minimum, so the path
  without snapshots sends at about pause + 1.0 s + STT.

### Snapshot transcription (every STT service since D52; `pcm-capture.ts`, loop)

- `PcmCapture.snapshot()` encodes the open utterance's chunks without clearing them. Split the
  WAV encoding out of `finishClip`; the worklet does not change.
- 350 ms after `pause`, if `snapshotAllowed()` is true (every STT service while `CLOUD_STT_SNAPSHOTS` is true; one switch),
  transcribe a snapshot through the same consent path as a clip.
- If `resume` comes first, the snapshot result is dropped when it arrives: a late result after
  speech started again must not enter the draft. A newer snapshot supersedes an older one.
- If the class wait expires with a valid snapshot result, the send adopts it. The open utterance
  is discarded (not ended), so there is no second clip and no second call. The VAD is reset, so
  speech after the send starts a fresh utterance and nothing is lost.
- If VAD `end` fires while a valid snapshot is in flight or done, the clip adopts that snapshot
  result instead of a new STT call.
- A failed snapshot falls back to the normal clip path at VAD `end`.
- Snapshots pass the same echo, short-echo, noise and speech-cancel steps as clips
  (`clipOverGroup` is recorded at the snapshot).
- New timers and snapshot requests are cleared on `exit`, `cancelDraft` and a voice-owner
  handover.

### Consent read (`cloud-speech-consent.service.ts`, loop `onSpeechNotApproved`)

- A transient provider-config read failure (`unknown`) is retried once before it fails.
- The session is muted only on a real refusal (`declined`), never on `unknown`. An `unknown`
  shows the error with Retry, and the next sentence tries again.
- A declined consent is never retried. The privacy fence (`expectedProviderId`) stays as it is.

### Command Center wiring (`command-center-voice.service.ts`)

- The engine gets the preset through one setter. In the engine commit, the existing
  `commandCenterSendWaitMs` maps to a preset: ≤ 3000 → Fast, ≤ 5000 → Normal, else Patient.
  The default of 4000 maps to Normal, so the old slider keeps working if the preset commit is
  taken out.

### Commit 2 (separate): Fast / Normal / Patient control

- Replace the "Wait before sending" slider in `voice-config.component.ts` with a 3-option
  segmented control "Hands-free speed" (hint: "How long Ptah waits after you stop talking.").
- Persist a new key. Migrate a stored `commandCenterSendWaitMs` once with the same mapping, so a
  user who chose a longer wait keeps a longer preset.
- Mandatory Electron visual check: both themes and a narrow width.

## Tests (required)

- `turn-end.spec.ts` corpus of 60+ entries: English; Arabic question `؟`; Arabic statement;
  mixed Arabic and English ("عايز أعمل refactor للـ"); no end mark; open clauses, including
  "أنا شايف إن الـ"; and cut fragments with an added full stop.
- Loop timing spec on fake timers with the real `EnergyVad`. Start from
  `.ptah/tmp/g28-timeline.tmp.spec.ts`, a measurement harness to promote into a real spec.
  Cases:
  - question, statement and none send at pause + class wait (local snapshot), or at endpoint +
    STT (cloud);
  - an open clause holds up to the max;
  - a sentence that continues after a 0.5 s pause and after a 0.8 s pause is sent as ONE
    message;
  - a late snapshot result after speech resumed is dropped;
  - a failed snapshot falls back to the clip;
  - with a cloud provider, no snapshot call is made;
  - each new timer and request is cleared on `exit` and `cancelDraft`;
  - tap and push-to-talk are unchanged.
- Consent: a retry on `unknown`, no mute on `unknown`, mute on `declined`, no retry on
  `declined`.

## Status

- 2026-12-29: worktree created; engine lane briefed.
- Engine lane run 1: delivered. Related tests and lint/typecheck passed. Code review REVISE
  (`code-logic-review.md`: 1 blocker, 4 major, 4 minor). Fix run started.
- Fix run 1: all 9 resolved (re-review APPROVE; N1, N2 moderate). Fix run 2: N1, N2 resolved
  (review APPROVE; M1–M3 minor follow-ups: a declined snapshot consent is asked again at VAD
  end; a draft can stay unsent when its last pending clip is cancelled or fails; a noise clip
  during Retry lets the retried text auto-send).
- Checks on the engine commit: `npm run verify -- --related` and `-t lint,typecheck` for
  live-voice, command-center and chat passed. Focused specs 386/386.
- Later commits: 0a7c241969 (M1–M3), 583fc02748 (Fast/Normal/Patient preset), 5ebc902f3a (D52
  cloud snapshots), merge of #2195 head ac1ce5640e, ffbeab964c (a snapshot never asks for
  consent; a declined snapshot's clip is not asked again; unused presetFromSendWaitMs removed).
  Independent review APPROVE for each.
- #2195 follow-ups (parent: they belong to G28, in this PR): 88597a0cc1 one shared rule for an
  authored spoken block (`authoredSpokenDirectives`) in spokenBlocks, replyExcerpt and
  liveOpenings; e58c94fb29 the chat opening effect tracks `backgroundTabsRevision`, so a tab of
  a background workspace hears its opening early. Review APPROVE. Known trade-off: a marker
  after prose on the same line is not spoken (the prompts start each block at a segment start).
- Visual check (Electron, Search & Voice, both themes, 1824/1168/784): the Hands-free speed
  radio group, help text and waits render without overlap.
- Not verified: a real microphone (worklet message delay, sub-threshold trailing words: N4).
