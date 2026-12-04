# TASK_2026_2391_6671 live-fix round 2

## Row 21 — Isolated MCP intent store

- `libs/backend/harness-sync/src/lib/sources/mcp-intent-store.ts:340` documents and implements `PTAH_MCP_INTENT_PATH`. A non-blank value wins over the home-directory default and resolves to an absolute path. The store constructor calls that resolver at line 387.
- Construction audit used `ptah_lsp_references` for the class and resolver, then a workspace text search to cover the capped index. The gateway registration uses the default constructor at `libs/backend/cli-agent-runtime/src/lib/di/register.ts:627`. The installer uses it at `libs/backend/cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.ts:223`. Install-scope migration already calls `defaultMcpIntentPath(this.homeDir)` at `libs/backend/rpc-handlers/src/lib/install-scope/install-scope-migration.service.ts:343` and passes the resolved path to the constructor at line 1284. No production caller hardcodes the home file.
- `apps/ptah-electron-e2e/src/specs/lanes/lane-mcp-parity-evidence.spec.ts:113` writes a fresh v2 intent store in scratch. Line 358 passes that path through the launch environment. Lines 321 and 495 read the real file's SHA-256 before launch and after app shutdown, including the case where the file is absent. The previous backup and restore code is removed.
- `libs/backend/harness-sync/src/lib/sources/mcp-intent-store.spec.ts:94` covers a trimmed relative override resolved to an absolute path, writes through the default constructor to that file, and checks the unset and blank fallback. The evidence spec is covered by the e2e TypeScript check and lint.
- The first store-suite run found that the existing `.git` fixture roots were being resolved to `/tmp`, which has a higher-priority `.ptah` marker. The fixture now creates its own `.ptah` marker at line 69. The production root resolver is unchanged.

## Rows 22 and 25 m2 — Antigravity gateway grants

- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts:169` uses the original word-character matcher for both names and titles.
- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts:154` covers canonical underscore gateway names under plan and auto-edit, an execute request with a matching name and title, and denial for `mcp_ptah_lane-x__tool`.

## Rows 23 and 24 — Normalized-name collisions

- `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-list.ts:48` applies a hash suffix to every member of a normalized collision. Both entries keep their upstream routes and the formerly bare name drops out of the route table. The existing exact-name allow rules for renamed hyphenated tools may require re-approval, as recorded in row 24.
- `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.spec.ts:585` proves both normalized tools route to their distinct upstream names in either list order. The sibling-arrival cases at line 609 start with each spelling in turn and verify that the old name returns an unknown-tool error without an additional upstream call.

## Row 25 m1 and m3 — Policy and evidence

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:480` refers to the reporting rules without a positional reference. The corresponding pins are `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts:141` and `libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts:124`.
- `apps/ptah-electron-e2e/src/specs/lanes/lane-mcp-parity-evidence.spec.ts:286` retains only the completion verdict and a reason code alongside the lane identifiers. Provider previews may classify an older envelope in memory. The roster and markdown summary also use codes. The screenshot stays local in `.ptah/tmp/electron-evidence`.
- Live Electron and Playwright were outside this verification round. The static checks cover the updated harness. The live SHA-256 assertion will run with the next opt-in evidence run.

## Decisions

- Existing production call sites already resolve the default store path. The override belongs in that shared resolver, following the database path convention, and the evidence spec sets it only for the launched process. This is reversible by removing the override from the launch environment.
- The evidence spec keeps the prior provider classification behavior by reducing optional preview text to a known code before retaining completion records. The artifact projection is local to the spec and reversible.

## Focused checks

`ptah_get_diagnostics` timed out after 45 seconds with 10 files unchecked. The direct checks below ran sequentially. Raw logs are under `.ptah/tmp/lane-mcp-round2-*.log`.

The first harness-sync run exited 1 with 11 failed and 61 passed. Its tail
showed `Expected: not-recorded` and `Received: McpIntentScopeError: The request
of MCP server "k" changed`. Earlier failures showed both test workspaces
resolving to `/tmp`. The fixture change above addresses that collision.

```sh
npx jest --config libs/backend/harness-sync/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/harness-sync/src/lib/sources/mcp-intent-store.spec.ts
npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.spec.ts
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts
npx tsc --noEmit --project libs/backend/harness-sync/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/harness-sync/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json
npx eslint libs/backend/harness-sync/src/lib/sources/mcp-intent-store.ts libs/backend/harness-sync/src/lib/sources/mcp-intent-store.spec.ts libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-list.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts apps/ptah-electron-e2e/src/specs/lanes/lane-mcp-parity-evidence.spec.ts
```

### Output tails

All four final Jest runs exited 0. Harness-sync reran with the same command
after the fixture correction. The three other Jest commands emitted a
configuration-loading warning and completed their suites.

```text
Harness-sync rerun
Test Suites: 1 passed, 1 total
Tests:       72 passed, 72 total
Time:        3.768 s

ACP runtime
Test Suites: 1 passed, 1 total
Tests:       65 passed, 65 total
Time:        4.423 s

CLI agent runtime
Test Suites: 3 passed, 3 total
Tests:       211 passed, 211 total
Time:        12.406 s

VS Code LM tools
Test Suites: 2 passed, 2 total
Tests:       11 passed, 11 total
Time:        20.752 s
```

All nine TypeScript commands and targeted ESLint exited 0 with empty output
tails.
