# B15 follow-up for PR #1746

1. Generic credential and provider assignments now allow newlines and indentation after the separator. Electron tests cover both the generic password and provider-key cases.
2. The shared assignment matcher consumes adjacent shell segments and backslash escapes. It preserves quotes around a single quoted segment and derives the routing host from the decoded word. Electron and permission tests cover mixed quotes, escaped spaces, and a URL split across segments.
3. The shared error scrubber removes the Received payload on lines identifying a provider environment field and consumes matching prefixes of 16 or more characters in other text. Worker and inline spawn paths already call this scrubber. Synthetic tests cover Node abbreviation, both field quote styles, and message and stack output from both spawn paths. Error classification fields retain their existing handling.

## Focused verification

Commands ran sequentially from the worktree root with `NODE_OPTIONS=--max-old-space-size=8192`. The initial Electron run caught two quote-formatting mismatches for compound words. The matcher now preserves quotes only around a single quoted segment.

- 18 tests passed (exit 0). `npx.cmd jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/redact-resolved-env.spec.ts`
- 80 tests passed across two suites (exit 0). `npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/services/diagnostics/log-redaction.spec.ts apps/ptah-electron/src/replay/scenario-sanitizer.spec.ts`
- 33 tests passed across two suites (exit 0). `npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/permission/permission-description.spec.ts libs/backend/agent-sdk/src/lib/helpers/compose-child-env.spec.ts`
- 6 tests passed, 84 outside the name filter (exit 0). `npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.spec.ts -t "spawn failure"`
- Shared type-check passed (exit 0). `npx.cmd tsc --noEmit --project libs/shared/tsconfig.lib.json`
- SDK type-check passed (exit 0). `npx.cmd tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json`
- Electron type-check passed (exit 0). `npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`
- ESLint exited 0. The module-boundaries rule skipped because no cached project graph was available (exit 0). `npx.cmd eslint libs/shared/src/lib/providers/redact-resolved-env.ts libs/shared/src/lib/providers/redact-resolved-env.spec.ts apps/ptah-electron/src/services/diagnostics/log-redaction.ts apps/ptah-electron/src/services/diagnostics/log-redaction.spec.ts libs/backend/agent-sdk/src/lib/permission/permission-description.spec.ts libs/backend/agent-sdk/src/lib/helpers/off-thread-process-spawner.spec.ts`

All requested checks completed. Changes remain in the working tree for coordinator review.

