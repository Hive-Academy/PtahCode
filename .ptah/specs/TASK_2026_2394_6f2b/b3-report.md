# B3 Smithery retirement

## Deleted files

- `apps/ptah-docs/src/content/docs/marketplace/smithery.md` — retired Marketplace guide.
- `apps/ptah-docs/public/screenshots/marketplace-smithery.webp` — screenshot for the retired guide.
- `apps/ptah-electron-e2e/src/docs-screenshots/marketplace.shot.ts` — capture spec whose sole test shot the Smithery page.

## Edited files

- `apps/ptah-docs/astro.config.mjs` — removed the sidebar item and added the old-route redirect to the Marketplace overview.
- `apps/ptah-docs/src/content/docs/marketplace/connected-apps.md` — linked to MCP Registry in the next steps.
- `apps/ptah-docs/src/content/docs/marketplace/connectors.md` — documented app setup and browser sign-in, including the direct Google, HubSpot, and Exa connectors.
- `apps/ptah-docs/src/content/docs/marketplace/index.md` — removed the retired source and added a three-sentence upgrade note.
- `apps/ptah-docs/src/content/docs/marketplace/mcp-registry.md` — documented official registry search and pointed readers to Custom URL for direct OAuth connections.
- `apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md` — updated the registry search tool description.
- `apps/ptah-docs/src/content/docs/mcp-and-skills/third-party-mcp.md` — updated the server installation options and registry search behavior.
- `apps/ptah-electron/src/replay/scenario-sanitizer.ts` — removed all four retired RPC names from the default allow-list.
- `apps/ptah-electron-e2e/src/specs/marketplace/marketplace.spec.ts` — removed the retired mount RPC from the allow-list and its explanatory comment.
- `tools/ui-class-audit/baseline.json` — removed the retired component's audit counts.

The replay sanitizer spec has no Smithery-specific cases. Its existing test checks the default allow-list against the shared RPC registry.

## Checks

- Focused Jest run for `scenario-sanitizer.spec.ts` passed all 58 tests with `--runInBand --coverage=false --runTestsByPath`.
- Focused ESLint run on the sanitizer, Marketplace spec, and Astro config exited with zero errors and one existing sanitizer `max-lines` warning. The module-boundaries rule skipped its checks because the project graph cache was unavailable.
- `ptah_get_diagnostics` timed out twice while checking the two changed TypeScript files.
- `tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` exited 2 during concurrent backend changes. The displayed errors came from remaining Smithery imports and RPC registrations in backend libraries, including runtime DI, RPC handlers, the host manifest, settings, and tool registration. Recheck after the backend batch lands.
- `tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json` passed.
- `git diff --check -- apps tools` passed.
- `git grep -i smithery -- apps tools ':!tools/mcp-bench/questions'` returned the four lines listed below. An earlier scan also found a stale CSP comment in `apps/ptah-electron/scripts/copy-renderer.js`. B3 flagged the out-of-scope reference to the coordinator, and a concurrent edit removed it.
- A scoped docs search found only the redirect for the removed guide route and screenshot basename. A scoped Electron search found zero occurrences of the four retired RPC method names.

## Remaining grep matches

| Location | Match and reason |
| --- | --- |
| `apps/ptah-docs/astro.config.mjs:21` | `'/marketplace/smithery': '/marketplace/'` preserves old docs links. |
| `apps/ptah-docs/src/content/docs/marketplace/index.md:40` | The upgrade note explains local cleanup and how to remove connections from the Smithery account. |
| `tools/mcp-bench/baseline/gate-baseline.json:848` | Historical path ending in `smithery-connections.client.ts` is an expected result for the corpus pinned to `7910f34cf`. |
| `tools/mcp-bench/baseline/gate-baseline.json:4369` | Historical symbol `HUBSPOT_SMITHERY` is an expected result for the same pinned corpus. |

## Open questions

None. The two frozen benchmark matches remain by design.
