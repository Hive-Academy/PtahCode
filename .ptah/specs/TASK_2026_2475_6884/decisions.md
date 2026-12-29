# Decisions — TASK_2026_2475_6884

| ID | Decision | Evidence | Level |
| --- | --- | --- | --- |
| D1 | Task type DEVOPS (operations pack), depth Partial. | `ptah_route_decide` stage `pre-flight` returned `taskType: null` and `depth: null` with `fallbackCause: timeout`, so the skill table applies. The request is a test of a running system, not a code change. | 1 Evidence |
| D2 | The coordinator runs the test itself. No implementation lane and no CLI lane. | The test needs a human in the loop for every credential entry, and the credential policy forbids any agent from touching secrets. There is no code to write, so a lane would add cost with no deliverable. Gate 0.1 therefore selects `disabled` for this task, and the approval mode is `user`. | 1 Evidence |
| D3 | The build runs under the verify lock; the app launch runs outside the lock. | CLAUDE.md requires heavy commands under the lock. The dev app lives for hours, so it would hold a lock slot for the whole test and block other sessions. A slot older than 120 minutes is taken over automatically, which would make the lock state misleading. | 1 Evidence |
| D4 | `rebuild-native` of the `serve` chain is skipped. | `node_modules` is shared with the primary checkout, where the user's production app runs from the same Electron version. A native rebuild writes into that shared tree. The instruction "do not touch the user's running app" outweighs a step that is a no-op here. Run it only if the dev app fails to boot with a native-module error. | 1 Evidence |
| D5 | No explicit port override for the dev instance. | The MCP HTTP server falls back to another port when the configured one is taken, and it logs the bound port (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-server.handler.ts:145-183`, `libs/backend/platform-core/src/interfaces/mcp-server-status.interface.ts:35-39`). The bound port is read from the dev log after boot and confirmed to differ from 47811 and 47812. | 1 Evidence |
| D6 | The dev app starts with `--remote-debugging-port=47831`. A one-shot Playwright probe attaches over CDP for DOM reads and screenshots. | The `ptah_browser_*` tools start their own Chromium and cannot attach to Electron. The app filters the flag out of the workspace argument (`apps/ptah-electron/src/activation/initial-workspace-arg.spec.ts:7`), so it is safe. The port is local only, and the probe reads narrow selectors only; it never dumps the page. | 1 Evidence |
| D7 | The live parity harness (`provider-parity-live.spec.ts`) is not used. | It launches an isolated profile with a temporary `HOME` (`:161-180`), so it cannot see the credentials that the user enters in the real `Ptah Dev` profile. It is also a paid live probe, which is a user-reserved cost decision. | 1 Evidence |

## Deviations reported to the user

- D3 and D4 deviate from the literal setup instruction ("build and start ... under the verify
  lock", `serve` chain). Both deviations are reported in the status message and in the report.
