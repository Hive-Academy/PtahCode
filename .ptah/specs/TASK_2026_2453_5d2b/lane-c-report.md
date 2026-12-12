# Lane C — spoken metadata on plain-text surfaces

All 440 tests across 10 focused suites passed on the final run. All eight library type-checks and focused lint checks passed. Three frontend spec projects still fail outside the edited files.

## Files changed

- `libs/shared/src/lib/utils/index.ts`
- `libs/shared/src/lib/utils/strip-spoken-block.ts`
- `libs/shared/src/lib/utils/strip-spoken-block.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.ts`
- `libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/stop-failure-hook-handler.ts`
- `libs/backend/agent-sdk/src/lib/helpers/stop-failure-hook-handler.spec.ts`
- `libs/frontend/chat-ui/src/lib/atoms/message-text.ts`
- `libs/frontend/chat-ui/src/lib/atoms/message-text.spec.ts`
- `libs/backend/messaging-gateway/src/lib/stream-coalescer.ts`
- `libs/backend/messaging-gateway/src/lib/stream-coalescer.spec.ts`
- `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts`
- `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.spec.ts`
- `libs/frontend/chat/src/lib/utils/message-summary.utils.ts`
- `libs/frontend/chat/src/lib/utils/message-summary.utils.spec.ts`
- `libs/frontend/machines-ui/src/lib/utils/remote-transcript.ts`
- `libs/frontend/machines-ui/src/lib/utils/remote-transcript.spec.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/execution/execution-node.component.ts`
- `libs/frontend/chat/src/lib/components/organisms/execution/execution-node.streaming-dom.spec.ts`
- `.ptah/specs/TASK_2026_2453_5d2b/decisions.md` (appended audit)
- `.ptah/specs/TASK_2026_2453_5d2b/lane-c-report.md` (this report)

## Helper API

Import `stripSpokenBlock(text: string): string` from `@ptah-extension/shared` via the existing utils barrel. Only the pure function is public. It removes each case-insensitive spoken comment to its first terminator, or to end of input when incomplete. It removes leading blank lines after a match and collapses excess blank lines at removal points, preserving indentation and unrelated whitespace. Input with no match passes through unchanged.

## Audit summary

The [32-row raw-text audit](decisions.md#raw-text-surfaces-audit) names the inspected sources and line numbers.

| Surface | Result |
| --- | --- |
| Successful and failed stops | Strip before the unchanged 280-character limit. Null and empty inputs stay distinct. |
| Child completion, memory queue and episodes | Strip before storage or truncation at each consumer. |
| Chat | Strip in collapsed summaries, raw streaming tail, assistant clipboard and response report text. |
| Remote and gateway | Strip before remote HTML escaping and on cumulative Telegram, Slack and Discord flushes. |
| Lists, search, notifications and export | Session metadata and labels. No dedicated chat Markdown, JSON or transcript download found in the searched code. |
| History, voice, SDK and CLI | Keep full source for replay and voice. Explicit CLI reports and paged process output have separate semantics. |

## Decisions

- Preserve full SDK messages at `stop-hook-handler.ts:83,118` and the failure listener. Consumers need different projections. Memory and completion now strip locally. Scope checking is internal. The existing chat renderer still receives the original reply.
- The incremental open tail is an exception to the assumption that all streaming text is Markdown. Angular interpolates it directly. Only the presentation signal is filtered, with a DOM regression test. Markdown parsing and sanitization are unchanged.
- Preserve user-authored text in clipboard and remote transcripts. Filter gateway buffers at flush time to handle comments spanning chunks. Avoid empty first sends.
- Keep formatting edits local. After running Prettier, removed unrelated reformatting hunks in existing files. No lane A or B code was edited.
- The Angular and UI skills were available. No layout changes or design reference applied. Verification used Angular DOM tests. No Electron or browser session was launched.

## Checks

Ran serially. The table lists exact check invocations in order, including retries. Initial output was bounded. The first standalone streaming Jest invocation exited 1 with only logging in the captured output. Two combined chat reruns passed. The first shared formatting invocation was also followed by a successful focused helper formatting rerun.

| Project | Final Jest | Library tsc | Spec tsc | ESLint |
| --- | ---: | --- | --- | --- |
| shared | 13 | PASS | PASS | PASS |
| agent-sdk | 47 | PASS | PASS | PASS |
| chat-ui | 5 | PASS | FAIL | PASS |
| messaging-gateway | 8 | PASS | PASS | PASS |
| memory-curator | 157 | PASS | PASS | PASS |
| chat | 28 | PASS | FAIL | PASS |
| machines-ui | 9 | PASS | FAIL | PASS |
| cli-agent-runtime | 173 | PASS | PASS | PASS |

Full diagnostic reruns for the three failing projects produced no matches on Lane C files. Examples include chat-ui's agent-avatar.spec regex target and streaming-quotes ApplicationRef.afterTick, chat's resize-handle and agent-card test fixtures, and machines-ui's Promise.withResolvers and shared BigInt target. ESLint warned that the Nx boundary rule had no cached project graph. Other warnings included existing file lengths and an unused session-spawner test variable. Ptah dependency lookups returned a building graph. No workspace verification or Nx commands were run.

| Status | Command |
| --- | --- |
| PASS | `npx prettier --write libs/shared/src/lib/utils/index.ts libs/shared/src/lib/utils/strip-spoken-block.ts libs/shared/src/lib/utils/strip-spoken-block.spec.ts` |
| PASS | `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/strip-spoken-block.spec.ts` |
| PASS | `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` |
| PASS | `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` |
| PASS | `npx eslint libs/shared/src/lib/utils/index.ts libs/shared/src/lib/utils/strip-spoken-block.ts libs/shared/src/lib/utils/strip-spoken-block.spec.ts` |
| PASS | `npx prettier --write libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.ts libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/stop-failure-hook-handler.ts libs/backend/agent-sdk/src/lib/helpers/stop-failure-hook-handler.spec.ts` |
| PASS | `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/stop-failure-hook-handler.spec.ts` |
| PASS | `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` |
| PASS | `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` |
| PASS | `npx eslint libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.ts libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/stop-failure-hook-handler.ts libs/backend/agent-sdk/src/lib/helpers/stop-failure-hook-handler.spec.ts` |
| PASS | `npx prettier --write libs/frontend/chat-ui/src/lib/atoms/message-text.ts libs/frontend/chat-ui/src/lib/atoms/message-text.spec.ts` |
| PASS | `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/atoms/message-text.spec.ts` |
| PASS | `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json` |
| FAIL | `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.spec.json` |
| PASS | `npx eslint libs/frontend/chat-ui/src/lib/atoms/message-text.ts libs/frontend/chat-ui/src/lib/atoms/message-text.spec.ts` |
| PASS | `npx prettier --write libs/backend/messaging-gateway/src/lib/stream-coalescer.ts libs/backend/messaging-gateway/src/lib/stream-coalescer.spec.ts` |
| PASS | `npx jest --config libs/backend/messaging-gateway/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/messaging-gateway/src/lib/stream-coalescer.spec.ts` |
| PASS | `npx tsc --noEmit --project libs/backend/messaging-gateway/tsconfig.lib.json` |
| PASS | `npx tsc --noEmit --project libs/backend/messaging-gateway/tsconfig.spec.json` |
| PASS | `npx eslint libs/backend/messaging-gateway/src/lib/stream-coalescer.ts libs/backend/messaging-gateway/src/lib/stream-coalescer.spec.ts` |
| PASS | `npx prettier --write libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.spec.ts` |
| PASS | `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.spec.ts` |
| PASS | `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` |
| PASS | `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` |
| PASS | `npx eslint libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.spec.ts` |
| PASS | `npx prettier --write libs/frontend/chat/src/lib/utils/message-summary.utils.ts libs/frontend/chat/src/lib/utils/message-summary.utils.spec.ts` |
| PASS | `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/utils/message-summary.utils.spec.ts` |
| PASS | `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` |
| FAIL | `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` |
| PASS | `npx eslint libs/frontend/chat/src/lib/utils/message-summary.utils.ts libs/frontend/chat/src/lib/utils/message-summary.utils.spec.ts` |
| PASS | `npx prettier --write libs/frontend/machines-ui/src/lib/utils/remote-transcript.ts libs/frontend/machines-ui/src/lib/utils/remote-transcript.spec.ts` |
| PASS | `npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/utils/remote-transcript.spec.ts` |
| PASS | `npx tsc --noEmit --project libs/frontend/machines-ui/tsconfig.lib.json` |
| FAIL | `npx tsc --noEmit --project libs/frontend/machines-ui/tsconfig.spec.json` |
| PASS | `npx eslint libs/frontend/machines-ui/src/lib/utils/remote-transcript.ts libs/frontend/machines-ui/src/lib/utils/remote-transcript.spec.ts` |
| PASS | `npx prettier --write libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts` |
| PASS | `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts` |
| PASS | `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` |
| PASS | `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` |
| PASS | `npx eslint libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts` |
| FAIL | `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.spec.json` |
| FAIL | `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` |
| FAIL | `npx tsc --noEmit --project libs/frontend/machines-ui/tsconfig.spec.json` |
| PASS | `npx prettier --write libs/frontend/chat/src/lib/components/organisms/execution/execution-node.component.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.streaming-dom.spec.ts` |
| FAIL | `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/execution/execution-node.streaming-dom.spec.ts` |
| PASS | `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` |
| FAIL | `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` |
| PASS | `npx eslint libs/frontend/chat/src/lib/components/organisms/execution/execution-node.component.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.streaming-dom.spec.ts` |
| PASS | `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/utils/message-summary.utils.spec.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.streaming-dom.spec.ts` |
| PASS | `npx prettier --write libs/shared/src/lib/utils/strip-spoken-block.ts libs/shared/src/lib/utils/strip-spoken-block.spec.ts` |
| PASS | `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/strip-spoken-block.spec.ts` |
| PASS | `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` |
| PASS | `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` |
| PASS | `npx eslint libs/shared/src/lib/utils/index.ts libs/shared/src/lib/utils/strip-spoken-block.ts libs/shared/src/lib/utils/strip-spoken-block.spec.ts` |
| PASS | `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/stop-failure-hook-handler.spec.ts` |
| PASS | `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/atoms/message-text.spec.ts` |
| PASS | `npx jest --config libs/backend/messaging-gateway/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/messaging-gateway/src/lib/stream-coalescer.spec.ts` |
| PASS | `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.spec.ts` |
| PASS | `npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/utils/remote-transcript.spec.ts` |
| PASS | `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.spec.ts` |
| PASS | `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/utils/message-summary.utils.spec.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.streaming-dom.spec.ts` |
| PASS | `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` |
| FAIL | `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` |
| PASS | `npx eslint libs/frontend/chat/src/lib/utils/message-summary.utils.ts libs/frontend/chat/src/lib/utils/message-summary.utils.spec.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.component.ts libs/frontend/chat/src/lib/components/organisms/execution/execution-node.streaming-dom.spec.ts` |

## Proposed follow-ups

- Coordinator can track unrelated spec failures separately at `libs/frontend/chat-ui/src/lib/atoms/agent-avatar/agent-avatar.component.spec.ts:171`, `libs/frontend/chat/src/lib/components/atoms/resize-handle.component.spec.ts:7` and `libs/frontend/machines-ui/src/lib/components/copy-command/copy-command.component.spec.ts:43`.
- Check the end-to-end spoken source and silent caption in the coordinated Electron review at `command-center-page.controller.ts:322,570` and `spoken-text.ts:235,255`. Lanes A and B own those paths.
- If scope classification should use only visible prose, strip before the internal prompt cap at `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:519`. This changes routing input and was left outside the display task.
- The helper recognizes the full keyword. A fragment ending before the keyword is complete remains ambiguous with an ordinary comment. Hiding such prefixes would require buffering until classification.

