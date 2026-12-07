# Rail B2 — Subagent lane read-only mode

## Files
- MODIFIED `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.ts` — added `readonly readOnly = input(false);`; the `<ptah-subagent-lane-composer>` block is wrapped in `@if (!readOnly())`. Handlers, lane body (`#laneBody`, `data-testid="lane-scroll"`) and host classes unchanged. Default `false` preserves all existing callers.
- MODIFIED `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.spec.ts` — new `describe('readOnly')`: composer rendered by default; with `readOnly=true` composer absent, `lane-scroll` still present with `overflow-y-auto flex-1 min-h-0` and still hosts `ptah-lane-transcript`.

## Checks
- `npx eslint <both files>` — exit 0; 0 errors, 9 warnings (pre-existing `no-non-null-assertion` in older spec tests, none on new lines).
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — exit 0, 0 errors.
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath subagent-lane.component.spec.ts subagent-lane-composer.component.spec.ts` — 2 suites, 54 tests passed.
- Not run (per brief): `npm run verify`, nx targets, `typecheck-templates` (template compile is covered by CI renderer build).

## Plan deviations
None.
