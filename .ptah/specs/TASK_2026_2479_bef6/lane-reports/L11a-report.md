# L11a — API chat MCP isolation

## Files and behavior

- libs/backend/codex-runtime/src/lib/codex-mcp-config.ts uses the lane's buildCodexDisabledMcpServerEntries helper for API chat. The nested mcp_servers table keeps inherited names literal and sets enabled to false. Explicit HTTP tables follow in the same nested object. Mixed nested and dotted keys intermittently lost the Ptah handshake in real-binary tests. Chat without disables keeps dotted overrides. Subscription chat retains its previous config.
- libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts and its spec verify discovery before key access. Incomplete discovery or a discovered ptah fails closed even with a trusted Ptah override. Other names pass through as a frozen disable list unless an explicit HTTP table already replaces them. Fake-child tests inspect thread/start and thread/resume, including a server added before resume.
- libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts and its spec, plus apps/ptah-electron/src/di/codex-runtime-composition.ts and its spec, allow nonempty disable lists and keep refusing missing lists, reserved ptah and explicit stdio.
- libs/backend/codex-runtime/src/lib/codex-env-key.runtime.spec.ts exercises Codex CLI 0.177.3 with a temporary home, synthetic key, loopback Responses and HTTP MCP mocks. The positive control starts an inherited stdio probe with explicit env_vars and records key presence only. With suppression the probe creates no marker on start or resume, Ptah initializes on both, authenticated turns finish and the temporary home scan finds zero literal matches.

## Limits

Discovery supplies names only, so suppression also covers inherited HTTP servers without explicit replacements. The host supplies the discovery result. The low-level config builder alone does not perform discovery and treats an omitted list as empty. Tests use mocked host discovery and separately exercise the runtime builder against real Codex. They do not cover a config change between discovery and open, other Codex versions, Windows, a live host, real credentials or upstream traffic. No Claude, background, lane or L11b files changed.

## Focused checks

Focused Jest passed 320/320 tests across five suites under the verification lock.

| Project | Passed |
| --- | --- |
| codex-runtime MCP config and real binary | 26/26 |
| agent-sdk adapter | 151/151 |
| rpc-handlers host ports | 112/112 |
| ptah-electron composition | 31/31 |

The six-test binary suite passed three consecutive runs with the single nested table. Repeat runs are excluded from totals. Jest emitted a config module warning.

All four project tsconfig.spec.json checks passed with no L11b errors. Ptah diagnostics exceeded its 1024 MB limit. ESLint passed on eight changed TypeScript files with zero errors and four existing warnings (three max-lines, one preserve-caught-error). The module boundary rule skipped because no cached project graph was available. No matching Codex or Jest CLI skill was found.
