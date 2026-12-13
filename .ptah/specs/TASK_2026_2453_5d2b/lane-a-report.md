# Lane A voice playback

## Files changed

- `libs/frontend/command-center/src/lib/voice/spoken-text.ts`
- `libs/frontend/command-center/src/lib/voice/spoken-text.spec.ts`
- `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts`
- `libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts`
- `libs/frontend/command-center/src/lib/voice/sentence-chunker.spec.ts`
- `libs/frontend/chat-state/src/lib/command-center-persona.ts`
- `libs/frontend/chat-state/src/lib/command-center-persona.spec.ts`

## Behavior

The persona appends a separate exported spoken-format paragraph. Speech and caption selection use the first terminated spoken comment. The loop stores the sanitized reply, queues all chunks in one group, reuses the same text on retry and fails empty audio before Blob creation so playback advances. Tests cover mixed Arabic and English, long replies, malformed comments, filtering, fallback, caption selection, chunk ordering, retry and empty audio.

## Checks

- PASS — `npx prettier --write libs/frontend/command-center/src/lib/voice/spoken-text.ts libs/frontend/command-center/src/lib/voice/spoken-text.spec.ts`
- PASS (69 tests) — `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/voice/spoken-text.spec.ts`
- PASS — `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`
- FAIL (exit 2, 25 diagnostics in 10 files outside Lane A, including ResizeObserverEntry mocks and BigInt target errors) — `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json`
- PASS — `npx eslint libs/frontend/command-center/src/lib/voice/spoken-text.ts libs/frontend/command-center/src/lib/voice/spoken-text.spec.ts`

## Decisions

- Drop URLs, paths, code, tables and identifiers. Keep human-readable Markdown labels. Preserve existing caption table normalization for direct SentenceChunker callers.
- Use 1200 characters as a soft fallback budget. Skip heading-only and non-prose paragraphs. Give headings alongside prose and list items a pause. Keep an entire paragraph when no sentence ends within budget. Status keeps its first complete sentence even over 180 characters.
- A first empty block falls back to written prose. An unterminated spoken opener drops the rest of the message. Internal double hyphens remain until the first closing delimiter. A nonempty block entirely removed by safety filters yields no speech from the written details.
- The supplied Arabic block contains two punctuated sentences. Tests preserve it exactly and cover three sentences separately.
- Updated the sentence-chunker fallback assertion because the old expectation included a table in a later paragraph. No production chunker change was needed. Kept diff and Markdown coverage spanning paragraphs inside explicit blocks.
- Kept the existing chat-state barrel unchanged. The new format constant is exported by the persona module.
- No UI or template edits. No matching CLI skill was exposed for this speech logic task. The local inventory included ui-ux-designer and lacked angular-frontend-patterns.

## Remaining work

The spec type-check remains red outside Lane A. Electron playback was exercised through the mocked audio and RPC harness only. No live host, CI, backend, recap, controller, queue prefetch or other lane changes were made by this lane. Pattern-based filtering cannot identify every possible unmarked code fragment or identifier.

## Review round 1

Updated only `spoken-text.ts` and `spoken-text.spec.ts` for the three review findings. Unclosed comments now hide the whole tail, matching `stripSpokenBlock`. Bare slash pairs survive in both authored and fallback speech unless they have a path prefix, extension or recognized directory segment. Short hex hashes require a digit and a hex letter. Existing UUID and long-ID filters still apply.

All 69 focused tests passed. The spec type-check still fails outside Lane A. Commands and results appear under Checks above.

