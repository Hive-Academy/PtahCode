# Status context fix: prompt channel instead of per-send systemPrompt

## Change

`libs/frontend/chat/src/lib/services/message-sender.service.ts`

- `send()` doc (~:642-645) now describes the new channel.
- chat:start (~:793-804): `systemPrompt` is the persona only
  (`commandCenterPersonaFor(activeTab)`). `prompt` is
  `withCommandCenterStatus(backendPrompt, activeTab, ctx)`. Any first-message preamble stays at
  the front, the reminder goes at the end.
- chat:continue (~:1166-1176): same. `systemPrompt` is the persona only, and `prompt` is
  `withCommandCenterStatus(content, activeTab, ctx)`.
- `withCommandCenterStatus` (~:980-998) replaces `commandCenterSystemPrompt`:
  - It returns the prompt unchanged when the tab is not a Command Center tab, or when the
    context is missing or blank.
  - Otherwise it appends `\n\n<system-reminder>\n${ctx}\n</system-reminder>`.
  - Before that, it rewrites every literal `<system-reminder>` and `</system-reminder>` in the
    context to `<system_reminder>` / `</system_reminder>` (case-insensitive). The block then
    has exactly one closing tag, so the bubble regex strips all of it.
- The optimistic bubble `rawContent` is still the bare `content` on both paths, so the
  session title (`deriveSessionTitle`) and `autoName` still come from the bare text.
- `submitQueuedFollowUp` (~:957) is unchanged. It takes no status context.

## Tests

`libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts`

- :188: on continue, the prompt is `Status` followed by the reminder. `systemPrompt` is the
  persona only. The persisted `rawContent` is `Status`, with no context.
- :208: a status send and a plain send are queued; each keeps its own prompt, and both carry
  the persona-only `systemPrompt`.
- :232: on a first start, the prompt carries the reminder and `options.systemPrompt` is the
  persona only.
- :245: closing and uppercase reminder tags inside the context are neutralized. The prompt has
  only one `</system-reminder>`, and stripping leaves `Status`.
- :259: with `/review`, the prompt still starts with `/review`, and stripping leaves `/review`.
- :269: an ordinary tab with a context gets the bare prompt and no `systemPrompt`. This test
  was already there and still passes.

## Checks (run from the worktree root)

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts libs/frontend/chat/src/lib/services/message-sender.service.spec.ts`
  passed: 2 suites, 117 tests (`.ptah/tmp/sc-jest.log`).
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: exit 0
  (`.ptah/tmp/sc-tsc.log`).
- `npx eslint <the 2 changed files>`: 0 errors, 1 warning. The warning is `max-lines` on
  `message-sender.service.ts`. The file was already over 700 lines (1330 before, 1344 now).
- Additional check, `tsconfig.spec.json`: 391 errors, all in spec files this change did not
  touch (for example `message-sender.service.spec.ts` TS4111 and
  `message-sender.session-identity.spec.ts` TS2352). The changed spec has none
  (`.ptah/tmp/sc-tsc-spec.log`).

## Other readers of the sent prompt text (reported, not changed)

- The live bubble uses the bare `rawContent`. On a history reload, `rawContent` comes from the
  backend transcript and includes the reminder block. `message-bubble.component.ts:406-410`
  strips that block for display.
- Other places use the unstripped `rawContent`:
  - `message-bubble.component.ts:187`: mermaid fallback.
  - `:388`: compaction-continuation `startsWith`. This check is unaffected, because the
    reminder is at the end.
- `chat-view.component.ts:1820-1840` (`buildAnchorHint`, rewind/fork) compares the
  `rawContent` text of user messages:
  - A live, not yet reloaded message is bare. The backend transcript has the reminder.
  - The anchor normally uses `nativeUuid`. The text hint is a fallback, so a mismatch matters
    only when no uuid is present.
  - After a reload, both sides include the reminder and match again.
  - `lane-transcript-messages.ts:124` uses `includes(wanted)`. It is unaffected because the
    reminder is a suffix.
- `tab-manager.service.ts:2416` derives the title from the first user `rawContent`. Sends get
  the bare text. A tab rebuilt from history could include the reminder in its title only if
  this path runs on reload. That was not checked further.
- The copy and edit/resend actions in the bubble were not found to read `rawContent` directly
  in `message-sender`. Not widened.

## Decisions

- Neutralize by rewriting the hyphen to an underscore (`system_reminder`), not with HTML
  entities. The text stays readable for the model and can never match the strip regex.
  Reversible.
- Use `/review` in the slash-command spec, not `/compact`. `/compact` takes the carry-over
  path, which this harness does not mock.
