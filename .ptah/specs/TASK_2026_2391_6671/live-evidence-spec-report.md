# Live Electron MCP parity evidence spec

Wrote one opt-in serial Playwright test on `fix/lane-mcp-parity` for PR #1644. Live Electron, Playwright, Nx, and the build steps were left unrun. CLI parity and live restoration remain unverified.

## Files

- `apps/ptah-electron-e2e/src/specs/lanes/lane-mcp-parity-evidence.spec.ts` launches the built app in a scratch workspace with isolated settings and both SQLite databases. It asks Claude to list available CLIs, spawn the exact audit tasks in parallel, and generate the main-session reference. It matches the recorded spawn IDs to host completion envelopes, validates every audit JSON, and prints missing and extra host tools on parity failures.
- `apps/ptah-electron-e2e/src/support/parity-echo-mcp-server.mjs` serves the two fixture tools over newline-delimited MCP stdio. The large schema includes 32 described fields, a nested object, an array of objects, a tuple, and a nullable array. The server validates the minimum valid arguments before returning `big-ok`.
- A live run writes `.ptah/tmp/electron-evidence/lane-mcp-parity.md` and a linked run directory with the audit files, roster, host completion verdicts, screenshot, and an authentication audit when needed. App logs are kept in the Playwright test output directory.

## How to run

Run from the root of the branch worktree. The repo's `apps/ptah-electron-e2e/playwright.config.ts` discovers the spec under `src/specs`. The grep expression matches its `@evidence lane MCP parity` suite title.

```sh
npx nx build-dev ptah-electron
npx nx copy-renderer-dev ptah-electron
node scripts/copy-wasm.js dist/apps/ptah-electron
PTAH_EVIDENCE=1 npx playwright test -c apps/ptah-electron-e2e/playwright.config.ts --grep "lane MCP parity"
```

The live run spends real Claude and CLI tokens and uses the user's existing vendor logins. The temporary Electron profile uses Full Auto for the parent permission ceiling. Grok, Cursor, and OpenCode use that mode because their adapters currently require it to write files. The other lanes request Auto-edit. Context7 is fetched and started via `npx`.

## Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json` | Exit 0 |
| `npx eslint` on the new spec and fixture | Exit 0 |
| `node --check` on the fixture | Exit 0 |
| Scoped Ptah diagnostics | Zero errors and warnings reported |
| Five-line MCP stdio smoke | Exit 0. The initialized notification emitted no response. |

Smoke responses are reproduced below with the `tools/list` schemas summarized by serialized UTF-8 size.

```jsonl
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"parity-echo","version":"1.0.0"}}}
{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"echo","inputSchemaBytes":106},{"name":"big_schema","inputSchemaBytes":6889}]}}
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"parity-echo:smoke"}]}}
{"jsonrpc":"2.0","id":4,"result":{"content":[{"type":"text","text":"big-ok"}]}}
```

## Decisions

| Decision | Options and evidence | Reversible |
| --- | --- | --- |
| Write the v2 disk shape directly | The direct `McpIntentStore` import typechecked, but ESLint rejected a backend dependency from `scope:e2e`. The fallback mirrors the workspace bucket, preserves existing v2 entries, and mirrors the store's retirement of v1 entries for the temporary write. The buckets have no approval field and target VS Code so Electron consumes them through the gateway. | Yes. The test restores and checks the original bytes or the file's prior absence. |
| Use the host's completion outbox | File existence alone can precede a lane ending. The real `agent:listParentDeliveries` RPC exposes terminal completion envelopes and the host's deliverable verdict. | Yes |
| Use main Claude when Codex is explicitly unavailable | Codex is the CLI baseline when present and is compared to main Claude. The summary marks Codex comparisons as skipped when it is unavailable and still compares participating lanes to the main reference. The main-session instruction counts are recorded, while the one-copy assertions apply to lanes. | Yes |
| Use isolated file settings and a native Claude parent | Electron routes its auth and autopilot keys through `PTAH_SETTINGS_DIR`. The test seeds held CLI preferences in a temporary settings directory and sets the settings there. It inherits the vendor home directories. | Yes |

## Open risks

- Each CLI and Claude self-report their visible names and instruction counts. Tool discovery, prompt interpretation, and model output can vary. The test checks the self-reports against the reference and pairs each lane with an independent host completion envelope.
- Disabled, uninstalled, and explicitly signed-out lanes are skipped with reasons. An enabled Copilot lane may still expose the deferred MCP transport gap. Network failures, rate limits, and unsupported CLI versions can fail the live run.
- The intent file is shared with other Ptah processes. Run without concurrent intent edits. A hard kill can prevent cleanup. If the original existed, the private `mcp-installed.json.backup` in the `ptah-lane-mcp-parity-*` temp directory holds the original bytes until restoration succeeds.
