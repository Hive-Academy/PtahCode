# G7e · TASK_2026_2443_4054 · GitHub #1732

## Outcome

All 154 tests passed. Existing SQL and repository guards passed the new cases, so no production files changed.

## Changed files

- `libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.spec.ts` checks that conflicting provider and billing hints on duplicate steps produce one native event identity. The collector emits unpriced family usage without an owner or billing mode. The serialized collection result excludes the sentinel.
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts` exercises family replay against Gemini API and Antigravity CLI live rows in both arrival orders, including lanes with no native thread ID. It checks distinct threads and coverage windows. The D-34 case writes a Gemini API turn twice through SqliteSessionUsageSink and reads one stored antigravity row with estimated cost, 300 micro-USD and 50 cached tokens. Codex checkpoint tests cover run-ID matching, both explicit cost bases, both arrival orders and a revised replay.
- `.ptah/specs/TASK_2026_2443_4054/report-G7e.md` records this handoff.

## Focused checks

- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts` — exit 0, 1 suite passed, 137/137 tests passed, 0 snapshots, 4.345 s.
- `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.spec.ts` — exit 0, 1 suite passed, 17/17 tests passed, 0 snapshots, 6.33 s.
- `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json` — exit 0, no diagnostics.
- `npx eslint libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts` — exit 0, 0 errors, 0 warnings.

## Open issues and scope

No G7e blocker. Raw codex-api mapping to openai-codex is scheduled in C5d (implementation plan line 264). The Codex tests here begin at the canonical checkpoint family and raw codex replay. C5d should verify the raw API alias once added to the shared map. No duplicate alias was added to SQLite.

No live provider, credential store or external account access. No changes to parallel lanes. The brief specifies no required skills.
