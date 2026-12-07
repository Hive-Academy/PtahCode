# Review fix: Finding 3 (silent poll evicting visible read)

Changed `libs/frontend/core/src/lib/services/providers-settings-sections.ts`:
- `SectionStore` gains `visibleInFlight` (counter, set in `createSectionStore`).
- `readSection` silent path is non-owning: no generation bump, no scopeKey rewrite, no loading state. It publishes only if the generation is unchanged since it started, `visibleInFlight === 0` and the workspace is unchanged; failures are swallowed. Visible reads increment/decrement `visibleInFlight` (try/finally) and supersede silent ones via generation.

Specs added in `providers-settings-sections.spec.ts` (4): (a) visible in flight + silent -> visible published; silent outlived by visible discarded; (b) failing silent never clears visible result/error; (c) silent alone publishes without bumping generation.

Checks (logs in .ptah/tmp/rf3-*.log): jest 24/24 pass; tsc --noEmit libs/frontend/core/tsconfig.lib.json exit 0; eslint on both files exit 0.
No git, no other files touched.
