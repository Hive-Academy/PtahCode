# Decisions

All decisions below are evidence-based (ladder step 1); none are user-reserved, so none went to
the user. The parent task brief is the controlling instruction where it conflicts with the
original F1 follow-up proposal (see context.md).

## D1: fence-aware rule for both the stripper and the extractor
Evidence: empirical probe of current regex behavior (see context.md F1) confirms the decoy-wins
bug for extraction and the display-corruption bug for stripping; neither function currently
checks fence boundaries.
Decision: prefer a `<!-- spoken ... -->` match outside any fenced code block (``` or ~~~, 3+
chars); use a fenced match only when no unfenced match exists in the same text. Apply the rule
identically in `stripSpokenBlock` (display) and the `SPOKEN_COMMENT` extraction in
`toSpokenText` (TTS), using one shared fence-span helper so both read the rule the same way.
Rationale: matches the parent brief's explicit requirement ("a spoken marker inside a fence must
still be found and spoken ... while the code itself is never spoken") for the no-outside-match
case, and fixes the decoy-vs-real ambiguity for the multi-match case, without special-casing the
two call sites differently.

## D2: code is never spoken, by reusing existing filters
Evidence: `removeNonProse`/`sanitize` in `spoken-text.ts` already strip fenced/backtick content,
diffs, tool blocks, secrets, and paths from whatever text is captured as "spoken". This already
runs on the captured group content regardless of where that text was found.
Decision: no new secret/code/diff filter is needed; the fence-detection fix only changes *which*
match is captured, not what happens to it afterward. This satisfies "keep secret/code/diff
filters before any cloud TTS request" without duplicating logic.

## D3: "End voice" control placement and gating
Evidence: `command-dock.component.ts` dock-corner-end is labelled "Session and microphone" and
already holds the mic-mode group and `ptah-command-close-session-control`; `store.voiceActive()`
already flips true on first mic capture and false on `CommandVoiceLoop.exit()` (called by
`CommandCenterVoiceService.endVoice()`), so it is already the correct "is voice engaged" signal.
Decision: add the "End voice" icon button to dock-corner-end, after the mic-mode group and
before the close-session divider, shown only while `voiceActive()` is true, wired directly to
`page.voice.endVoice()` from the page template (same direct-call pattern as `toggleOutputMute`,
`pauseListening`). No confirmation dialog: ending voice only stops capture/playback and clears
captions; it keeps history and running agents, the same low-risk class as Pause/Skip/Mute, none
of which confirm.

## D4: no new keyboard shortcut
Evidence: the task brief asks for "keyboard focus" (the control must be reachable and operable
by keyboard), not a new global shortcut; `DockKeyAction`/`aria-keyshortcuts` are an established,
deliberate inventory (dock spec D37) not to extend without a request.
Decision: implement as a plain focusable `<button>` (native tab order, Enter/Space activate);
add no `aria-keyshortcuts` and no entry in `DockKeyAction`.
