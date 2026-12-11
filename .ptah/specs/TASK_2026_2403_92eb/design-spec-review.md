Verdict: APPROVED

## Round 1 re-check

1. **Finding 1 (Pending-input boundaries / `submitDraft`) — Resolved**: `§1.5` defines a single `submitDraft(text)` path checking `store.pendingInput()` in order (blank → `answerOrdinaryQuestion` → unsupported question/approval refusal with zero chat sends or voice approvals → `sendCommand`), wired into `§1.1`, `§1.3`, `§2.4`, `§2.9`, `§6`, and prototype (`Approval pending`, `Question pending`).
2. **Finding 2 (`sending` submit failure recovery) — Resolved**: `§1.1`, `§1.2`, `§2.4`, and `§2.9` specify the `sending` failure exit to `idle` / `hands-free-listening` keeping an editable draft, re-enabling Done/Send, releasing `held` speech, focusing the draft, and showing `role="alert"` (`Retry send`) + error toast; verified in `prototype/screenshots/light-send-failed-dock800.png`.
3. **Finding 3 (`silent` in Mic × Voice matrix & Hands-free `sending`) — Resolved**: `§1.2` adds the Capture guard (`silent` / post-Skip / post-Unmute route to `held` while capturing), generalizes `held` → `speaking` across all capture/`sending` exits, and adds stale invalidation from `paused`; `§1.3` adds the `silent` column and splits `hands-free-listening` by speech/`pendingClips`; `§1.1` triggers hands-free `sending` on `draft.text` or `pendingClips > 0` and returns empty drafts to `hands-free-listening` (`§1.4` covers phrase-only drafts).
4. **Finding 4 (Container query target & inline confirm wrapping) — Resolved**: `§2` moves `container: command-dock / inline-size` onto the `command-dock` host with `> 1120px` / `721–1120px` / `≤ 720px` dock-width breakpoints, and `§2.7` keeps `ptah-inline-confirm` wrapping inside `.area-work`; verified with no clipping or overflow in `dark-stop-confirm-dock800.png`, `light-narrating-dock950.png`, and `light-send-failed-dock800.png`.
5. **Finding 5 (`ptah-native-dropdown` replacement & menu keyboard/dismissal) — Resolved**: `§2.8`, `§3`, and `§6` replace deprecated CDK `ptah-dropdown` / `ptah-popover` with `ptah-native-dropdown` (`panelRole="listbox"`) + `ptah-native-option` and specify `ArrowUp`/`ArrowDown`/`Home`/`End`, `Enter`/`Space`, `Esc`, `Tab`, and backdrop dismissal.
6. **Finding 6 (Non-glass divider & focus-ring fallbacks) — Resolved**: `§2` specifies `var(--glass-divider, var(--ptah-border-color))` (and `§2.7` adds `0.875rem` fallback for `--glass-radius-inner`), and `§4` specifies `var(--glass-focus, var(--ptah-focus-ring-color))` with `--ptah-gold-strong` (5.24:1) recorded for `anubis-light`.
7. **Finding 7 (Out-of-order clip slots & `narrationGeneration` guard) — Resolved**: `§1.1` and `§6` specify segment-anchored clip slots keyed by `clipSeq` (preserving capture order and never overwriting user edits) and `narrationGeneration` incremented on Cancel, Esc-cancel, Exit, and mode change to drop late `voice:transcribe` responses.
8. **Finding 8 (Confirm focus restoration, `Enter` scope, IME & live regions) — Resolved**: `§2.7` and `§4` move focus to `Status` synchronously before `ptah-inline-confirm` unmounts and link `detail` via `aria-describedby`; `§3` ignores `event.isComposing` / `keyCode === 229` and restricts background `Enter` to the page host or dock element (excluding `[tabindex]` regions); `§4` adds hands-free start/pause, answer-sent, queued, send-failed, and refusal announcements.
9. **Finding 9 (`voiceState` preservation for `CommandSceneComponent`) — Resolved**: `§6` and `DS16` keep `voiceState` on `CommandCenterStore` as a read-only `computed()` derived from `micState`, `voiceOutputState`, and turn status so `ptah-command-scene` stays unchanged.
10. **Finding 10 (Queued follow-up feedback & `clearDraft` alignment) — Resolved**: `§1.5`, `§2.4`, `§4`, `§5`, and `DS17` define acceptance on `coordinator.send` resolving `true`, clear the draft once on resolution, and show `"Queued as a follow-up. It sends when Ptah is ready."` only when the sender reports a queued flag.

## Lane-introduced constraints

1. **Stop work has no keyboard shortcut and always confirms via `ptah-inline-confirm` with `Keep running` focused first** (`§2.7`, `§3`, `DS6`).
2. **Light themes restrict `warning` (`#f77f00`) to filled buttons and use `state-ink-need` (`#8f5200`) for orange mic ink** (`§4`, `DS10`).
3. **Polite `aria-live` announcements (`role="status"` and `command-caption-strip` announcer) are suppressed while the mic is open**; assertive errors still announce (`§4`, `DS11`).
4. **End-phrase detection adds `"send it"` alongside `"that's all"`**, matched only at clip end in Tap to narrate (`§1.4`, `DS13`).
5. **Cancel discards with a 6-second Undo toast** (`§1.1`, `DS7`).
6. **Held TTS resumes from the start of the interrupted sentence (`playbackMarks`)** (`§1.2`, `DS5`).
7. **Single unified draft composer expanding in place**, replacing mic-mute with output-only `Mute` (`DS1`, `DS3`).
8. **Page-scoped keyboard shortcuts (`Ctrl/Cmd+Shift+Space`, `.`, `S`, `M`) and background-only `Space` hold in PTT** (`§3`, `DS8`, `DS9`).
9. **Deleting `CommandVoiceHudComponent` in favor of `CommandMicControlsComponent` and `CommandVoiceOutputControlsComponent`** (`§6`).
10. **Short PTT tap (< 250 ms with no speech) returns to `idle` with `"Hold to talk."` hint** (`§1.1`).
11. **Round 1 additions**: named `command-dock` container breakpoints `1120px` / `720px` (`§2`, `DS14`); unified `submitDraft` path (`§1.5`, `DS15`); `ptah-native-dropdown` (`listbox`) with custom arrow/Home/End navigation (`§2.8`); `"Answers Ptah's question"` badge and `Retry send` / `Go to the request` error rows (`§2.9`, `§5`); derived `voiceState` `computed()` (`§6`, `DS16`); conditional `"Queued as a follow-up"` toast (`§1.5`, `DS17`).

## Missing lane skills

- `angular-frontend-patterns` was unavailable in the host skills list and `ptah_harness_search_skills` (`ui-ux-designer` was loaded from `C:\Users\<user>\.ptah\plugins\ptah-core\skills\ui-ux-designer\SKILL.md`).
