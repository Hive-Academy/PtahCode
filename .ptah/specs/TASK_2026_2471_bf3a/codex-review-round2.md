# PR #1822 · Round 2 review · c915a449d2

**Verdict — BLOCKED**

1. **Major — An incomplete fenced example can reach speech synthesis.** In `libs/shared/src/lib/utils/spoken-directive-scanner.ts:48–55`, the scanner emits a fenced match even when there is no `-->` anywhere and `allowUnboundedTail` is false. The previous speech regex required a closer. Consider this complete reply, shown with escaped newlines.

   `Ready.\n~~~\n<!-- spoken: password is hunter2!\n~~~`

   By inspection, `libs/frontend/command-center/src/lib/voice/spoken-text.ts:18–24,268–269` takes the incomplete match as its fallback. The captured text ends in `\n~~~`. Removing the fence marker leaves **password is hunter2!** in place of **Ready.** With voice active and unmuted, `command-voice-loop.ts:412–418,157–160` queues this for the configured synthesis provider, potentially a cloud service. This is a new disclosure path even without a second directive.

   Advance past the fence without making an incomplete comment eligible for speech. Either skip that match in speech mode or record completion explicitly and filter in `firstSpokenComment`. Keep complete fenced fallbacks. Add a regression expecting `Ready.` above and another with a later complete fenced fallback. `spoken-directive-scanner.spec.ts:28–42` currently expects two matches even in speech mode. `spoken-text.spec.ts:185–196` uses two **closed** comments and already selects the benign first one under the previous implementation.

## Other findings

- **Minor — Stripping the incomplete match can remove the closing Markdown fence.** `markdown-fence.ts:27,41` places the exclusive end after the closing marker. `spoken-directive-scanner.ts:51–52` includes that line in both the range and content. With no unfenced match, `strip-spoken-block.ts:20–26` removes it. For `~~~\n<!-- spoken: example\n~~~\nAfter.`, the result is `~~~\n\nAfter.`, leaving the following paragraph inside code. Preserve the closing line when hiding an incomplete example, or leave the literal example intact once the fence has closed. Cover the case without a real directive. Both new strip tests at `strip-spoken-block.spec.ts:42–76` have real directives and correctly preserve the example.
- **Minor — Worst-case scanning remains quadratic.** The specific rescan claim holds. `spoken-directive-scanner.ts:28` calls `fenceSpans` once. Line 37 still starts a linear span search for every opener, so one marker in each of N fences visits N(N+1)/2 spans. Line 38 also searches the entire remaining suffix repeatedly for missing closers. A forward span cursor and a cached next closer would bound this work. No timing benchmark was run.

## Remaining claim checks

- **Directive boundaries.** `spoken-directive-scanner.ts:35–47,55` uses half-open spans, accepts a closer ending exactly at the limit, excludes the delimiter from complete captures and resumes at the correct offset. A later unfenced directive wins over an incomplete fenced example. Unfenced openers still cross nested fences to the first literal `-->`, as before. A literal closer inside the example still terminates the outer comment. The scanner spec at lines 5–26 checks exact simple offsets and the nested end. The existing Markdown/diff speech test checks both surrounding sentences survive.
- **End voice.** `command-center-page.controller.ts:161–165` already restores nonempty draft text. `command-voice-loop.ts:1041–1049` clears the send error and only an `undo` toast before awaiting release. A `retry-speech` toast survives. The rejection handler in `command-center-voice.service.ts:514–519` posts its error afterward. No later cleanup clears it. `command-voice-loop.spec.ts:1048–1069` covers failed send, Undo and an actionless notice. Other actions and shutdown rejection were checked in source.
- **Indentation and containers.** `markdown-fence.ts:7–8` allows only spaces in both leading budgets and retains tabs after quote and fence markers. `markdown-fence.spec.ts:74–79` checks both sides of a tab-prefixed false opener. Blockquote support remains. List markers are still absent and explicitly deferred in `follow-ups.md:55–65` as F2.

## Verification

Reviewed the exact diff from `e5d198675c` and all 12 touched files in full. Focused in-band Jest runs passed all 37 shared and 137 Command Center tests across the five requested suites. The additional examples above are source traces. No live TTS call, CI check or workspace-wide verification was performed.
