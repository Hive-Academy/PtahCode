# Decisions

- Preflight: BUGFIX Partial, model source, task confidence0.8631, depth confidence0.8976, fallbackCause null, modelProposal null, overallConfidence0.8631. Routing usage1 request468 input tokens, output0, cost unavailable.
- No plan/design gate needed: bounded internal runtime correction, no surface change. Existing incident report supplies the requirement and reproducible failure. Keep unrelated new provider UI fixes from latest main without editing them.
- Native task metadata fallback after ptah_task_create refused an outside-repository worktree. No host guard bypass or wrong-repository mutation; source writes use the explicit user-authorized native filesystem path.
- Source must be fixed by selected-provider admission while keeping real SDK/runtime failures. Exact implementation is delegated and independently reviewed.

- Implementation narrows the exception to explicit one-shot auth plus the exact legacy Codex native-runtime refusal at error health. Other health errors remain blocked, while real module/CLI launch failures propagate. Regression was red on original source and the focused runner suite passed71 tests after fix. Coordinator related tests passed (see untracked runtime logs); scoped lint/typecheck follows before commit.
