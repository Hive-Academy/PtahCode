# Backend review fixes

## F1

The budget monitor supplies its peer origin to each direct handoff push, including retries, in `subagent-handoff-delivery.ts:146`. The parent authorized forwarding that argument through `agent-sdk/src/lib/di/register.ts:774`. Other parent callers still default to coordinator origin. The dispatcher applies the same later priority used for host turns by the lifecycle stream pump. Direct pushes bypass that pump, so the dispatcher records the SDK message UUID before writing to the session. The transformer consumes this attribution once and leaves any queued human turn awaiting its own echo. Recent rendered UUIDs suppress duplicate deliveries even when a repeated frame carries its own origin. See `subagent-message-dispatcher.ts:53` and `sdk-message-transformer.ts:366`.

Specs cover delivery and retry attribution, default and explicit dispatcher origins, and a budget report flowing through delivery, dispatcher and transformer with both live and replayed origin-less SDK frames. See `subagent-handoff-delivery.spec.ts`, `subagent-message-dispatcher.spec.ts:316` and `sdk-message-transformer.replay.spec.ts:182`.

## F2

`subagent-registry.service.ts:119` stores registration time on the record keyed by toolCallId. Its private symbol survives a spread clone and disappears with the record during all removal paths, including lazy expiry. Reconciliation at line 932 checks both agentId and taskId, excludes teammates and CLI agents regardless of taskId, and starts the grace period at backgroundStartedAt, falling back to registration and then start time.

`subagent-registry.service.spec.ts:72` covers distinct task IDs, exclusions before and after assigning a task ID, delayed backgrounding, and registration grace after a task ID clone.

## F3

`chat-session.service.ts:2170` sets HANDOFF_WORK_RUNNING only for a busy status. An unknown status returns the existing press Stop instructions. The late query-replacement check still reads the current status and receives its expected text result. `chat-continue-slash-before-resume.spec.ts:342` checks the code for busy work and its absence for both an unavailable live work list and a detached stream.

## F5

`session-turn-state.registry.ts:370` preserves the current task list at generation start while resetting precedence when opening a new turn. If a hook already opened this turn, its level retains precedence. This keeps a level received before generation available when Stop is absent. In an open turn the latest level, including an empty list, wins over Stop at line 404. Its turn ID keeps the precedence scoped to that turn, including during session rekeying. `stop-hook-handler.ts:54` checks the runtime ambient field before passing tasks to hook consumers. The installed SDK declares ambient on level entries but omits it from the Stop summary type.

`session-turn-state.registry.spec.ts:286` covers both Stop arrival orders, duplicate generation starts, pre-generation levels, later turns and alias rekeying. `stop-hook-handler.spec.ts:549` covers ambient filtering.

## Additional reads

Workspace CLAUDE.md, SDK declarations, shared registry and RPC types, lane completion notifier and session spawner, session lifecycle stream pump, manager, session registry, echo identity, lane envelope parser, user-message transformer, budget monitor port, registry store and history registrar and their specs, slash command router, and session handoff RPC work-status provider.

## Check results

All nine requested Jest suites passed, with 360 SDK tests, 37 RPC tests and 13 registry tests (410 total). Each touched library passed its own tsc --noEmit check. ESLint exited 0 with four max-lines warnings in register.ts, sdk-message-transformer.ts, chat-session.service.ts and subagent-registry.service.ts. Logs are in .ptah/tmp/F1-*.log.

## Open items

The auxiliary Ptah diagnostics process exceeded its 1024 MB memory limit. The three requested project-level TypeScript checks completed successfully.
