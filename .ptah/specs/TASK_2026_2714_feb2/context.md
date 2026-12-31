# Context: invalid ptah-ui blocks (issue 2188)

## Plan
1. Hint: say that ptah-ui is a line format, not JSON, with a two-line sample; skill sentence only for non-Codex.
2. Parser: accept harmless tone synonyms (warning, success, information); one clear JSON message.
3. Reader: a failed block shows one plain line and the source collapsed (native details).
4. Agent feedback: on `turnEnded`, parse ptah-ui fences of the final assistant text with the shared
   parser; put one short reminder in `NextTurnReminderQueue` (drained on the next UserPromptSubmit).
5. Numbered lists: restore `list-style-type: decimal` for `.prose-list-card ol` (checked in the lane).

## Notes
- Existing mechanism for step 4: `NextTurnReminderQueue` + `SdkAdapterEvents.onTurnEnded`.
- Start state: a first partial lane change (steps 1 to 3 and a CSS rule) was taken over and reviewed.

## Status
- Steps 1 to 5 implemented. Review by a separate reviewer: approve, minor findings only.
- Fixed after review: the JSON reason no longer repeats "not JSON" in the agent line.
- Golden system-prompt fixture regenerated for the new hint.
- Known limits: Codex sessions get no feedback (no UserPromptSubmit hook); a held reminder slot skips the feedback.
