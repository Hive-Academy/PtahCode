# Batch C renderer console noise

## 4. PostCompact fallback

The capture contains 40 fallback messages starting at line 6. The hook in libs/backend/agent-sdk/src/lib/helpers/compaction-hook-handler.ts:547–571 sends session, cwd, trigger, summary and timestamp only. libs/backend/rpc-handlers/src/lib/handlers/session-lifecycle-notifier.ts:91–107 broadcasts that advisory. Only a separate SDK compact_boundary supplies stream metrics via libs/backend/agent-sdk/src/lib/message-transform/system-message.transformer.ts:81–89,131–166. The backend explicitly anticipates a missing boundary in helpers/compaction-boundary-generation-registry.ts:13–18.

In chat-store/compaction-lifecycle.service.ts:615–624,661–693 the advisory resolves the lifecycle key and skips completed generations. A boundary cancels a pending timer or merges late metrics for the same generation at lines 375–395. The 250 ms wait and ownership checks in compaction-advisory-correlator.service.ts:60,199–225 remain intact. Only the reload message moved to console.debug at line 219. The lifecycle spec checks the debug level, one reload and late merge. The capture lacks session data to distinguish late from missing boundaries for individual events.

## 5. Expected session states

Capture lines 69, 267 and 269 show unbound events. Tab ownership can end before callbacks arrive. Surface-only workflows already bypass tab handling (turn-end-handler.service.ts:76–88). Kept that distinction and all existing routing. Changed only the requested messages to console.debug in chat-store/session-stats-aggregator.service.ts:276, compaction-lifecycle.service.ts:626, turn-end-handler.service.ts:115,220,264 and chat-lifecycle.service.ts:130. An actual orphaned event now needs debug output to diagnose. Compaction start and failure warnings remain.

The coordinator encounters an existing claim at session-auto-handoff-coordinator.service.ts:228–246,410–411. Its shared skip logger at 342–350 selects debug only for already claimed (18 capture entries starting at line 8). Tests check debug and absence of the previous level, plus info for another skip reason.

## 6. Artifact replies

Capture line 218 shows one rejected result. libs/shared/src/mcp-apps-contracts/artifact.types.ts:2–19 and artifact.schemas.ts:54–68 distinguish a full publish result with savedPath from a path-free record. libs/backend/platform-electron/src/artifacts/electron-artifact-store.ts:134–156 returns the full result. libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/artifact-tool-handlers.ts:51–76 sends the record in artifact:published and returns only id, revision, title, viewerUrl, note and hint in tool text. The transcript parses this text in services/artifacts/published-artifact.ts:55–79 and passes it to the store via components/organisms/transcript/transcript-turn-artifacts.ts:147.

artifact.store.ts:90–113 previously required the full result. It now validates both shared shapes and the strict public reply using the shared field constraints, discarding savedPath. Tests cover all three, malformed data and an invalid viewer URL. A valid short reply resolves by id and returns null without warning until a host record exists. With no notification or list record, a short historical reply alone cannot restore session or creation metadata.

## 7. Frame visibility

The previous observer checked duration and spacing only. Capture line 4 illustrates a report but contains no visibility data. renderer-frame-monitor.service.ts:129–139,165–172 uses injected DOCUMENT, skips hidden callbacks and entries starting before the latest visible transition, and unregisters the listener on destruction. Filtering happens before throttle accounting. The spec exercises both observer types including a visible long frame after discarded entries. No live Electron replay was performed.

## Decisions

Kept the existing compaction timeout because the backend explicitly supports advisory-only completion. Kept artifact handling in the renderer because the host intentionally excludes savedPath from tool text (artifact-tools.spec.ts:51–58). Reusing host metadata avoids guessing the owning tab. Both changes are local and reversible.

## Files changed

- libs/frontend/chat/src/lib/services/chat-store/compaction-advisory-correlator.service.ts
- libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.ts
- libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.spec.ts
- libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.ts
- libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.spec.ts
- libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.ts
- libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.spec.ts
- libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.ts
- libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.spec.ts
- libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts
- libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.spec.ts
- libs/frontend/chat/src/lib/services/artifact.store.ts
- libs/frontend/chat/src/lib/services/artifact.store.spec.ts
- libs/frontend/core/src/lib/services/renderer-frame-monitor.service.ts
- libs/frontend/core/src/lib/services/renderer-frame-monitor.service.spec.ts

Only these files and this report changed in this lane.

## Focused verification

Ran sequentially under `node scripts/verify.mjs --exec --task lane-c --` per CLAUDE.md:33–34.

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.spec.ts libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.spec.ts libs/frontend/chat/src/lib/services/artifact.store.spec.ts` passed 258 tests across six suites.
- `npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/renderer-frame-monitor.service.spec.ts` passed eight tests.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` passed.
- `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` passed.
- `npx eslint libs/frontend/chat/src/lib/services/chat-store/compaction-advisory-correlator.service.ts libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.ts libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.ts libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.ts libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.ts libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.spec.ts libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.spec.ts libs/frontend/chat/src/lib/services/artifact.store.ts libs/frontend/chat/src/lib/services/artifact.store.spec.ts libs/frontend/core/src/lib/services/renderer-frame-monitor.service.ts libs/frontend/core/src/lib/services/renderer-frame-monitor.service.spec.ts` exited 0. ESLint skipped @nx/enforce-module-boundaries because no cached project graph was available.
- `ptah_get_diagnostics` reported 497 errors, including 404 omitted sibling diagnostics. All 93 locations in the write set were checked against pre-edit source and point to unchanged lines in chat-lifecycle (10), compaction-lifecycle (66), session-stats-aggregator (3) and turn-end-handler (14) specs, including string fixtures for branded TabId. No production file diagnostics were reported in the write set. The focused library checks exclude specs.
