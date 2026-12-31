# TASK_2026_2717_2156: microphone modes in the main chat

Part of the 2.2.0 voice work (plan: TASK_2026_2685_0aac, "PR 3 - G23").

## Notes
- The chat voice stage reuses `ptah-voice-mic-controls` and the shared `VoiceSessionLoop`. No second loop. Engine timing and the Command Center stay as they are.
- The chat keeps its own saved mode (`ptah-chat-mic-mode` in `localStorage`), next to the Command Center key. Default: tap.
- A saved mode is only applied when the user turns live voice on. Nothing opens the microphone by itself.
- Leaving the chat view or the tab closes the microphone in every mode. Hands-free pauses listening (the user taps the orb to listen again). Tap and push to talk end the voice session and keep the draft as text. Spoken replies keep playing in hands-free.
- Hands-free: the draft can be cancelled before it is sent (Escape or a Cancel button). The existing Undo toast stays.

- Tap and push to talk leaving during a send: the microphone tracks are stopped, the message still goes out.
- A paired phone stays on tap and shows no mode buttons (the remote client reports the Electron flag).
- A mode change is refused while words are still in transcription or a clip failed, so nothing is deleted.
- Cancel and Escape work during the whole hands-free listening state and keep text the user typed. Undo stays.

## Reviews
Three independent reviews (code-logic-reviewer subagents). All confirmed findings fixed; the last review asked for a fix of the double Cancel and the Undo, which is done.

## Open points
- Words still being spoken at the moment of leaving the tab are not kept (same as turning voice off).
- Real microphone and spoken Arabic/English check by the user.

## Follow-ups (minor findings of the last review, no change now)
The first minor finding (a tap on the orb during a paused send) is fixed: the tap waits for the send and listens when it ended without an error (`ChatVoiceRegistry.startListening`).

- A send that never settles keeps the text field read-only (also when it was not paused). Give the user a way out after a time limit.
- There is no spec for a send that throws after the tab was left in hands-free. The submission count is released in a `finally`.
- A pause that comes before the send starts (while the last words are still being closed) can drop that last clip. This is old engine behavior; the draft is not sent twice and no draft text is lost.
