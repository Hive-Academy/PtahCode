# Task description — Spaces, milestone 1 (GitHub issue 2016)

Source: GitHub issue 2016 "Spaces: run a connected server's full dashboard inside Ptah as an MCP
App" and its comment "Contract additions from building the first app" (8 points). Standard: MCP
Apps specification 2026-01-26. Host: Electron desktop app first. The VS Code extension is out of
scope.

The first app (a private admin dashboard, about 30 screens, right-to-left, Angular) is built
against this contract now. Names, message shapes and versions in the issue and the comment are
fixed. This task does not change them. A point that cannot work is reported to the parent
session.

## Goal of milestone 1

A user connects a sample MCP App server with an app key. The app gets a Space in the sidebar.
The Space opens without a chat, loads pages through `tools/call`, and one button changes a record.
The agent can read the selection and open a page. The agent cannot find or call app-only tools.
The attack pages of TASK_2026_497 are blocked in a real Electron build.

## Acceptance criteria — the six steps of "First milestone"

### Step 1. Connect a sample app with an app key

1. The user adds an app connection: a server URL (Streamable HTTP, `https:`, or `http://127.0.0.1`
   and `http://localhost` for development) and an app key.
2. The key field is masked. The renderer sends the key to the main process once, in the save
   request. The renderer does not keep it in a signal, a store, local storage or a log line.
3. The main process stores the key with the existing secret storage (Electron `safeStorage`
   through `electron-secret-storage.ts`). If OS encryption is not available, the save fails with a
   clear message. The key is not saved in plain text.
4. A later read of the connection record (RPC, settings export, logs, diagnostics) shows only
   "key set" or "key not set". A unit test asserts that the key value is absent from each of these
   outputs.
5. The main process opens the app connection (`initialize`, `tools/list`) with the key in the
   `Authorization` header. The connection is not registered with an agent session, a CLI lane or
   `execute_code`.

### Step 2. The Space appears in the sidebar and opens without a chat

1. Ptah finds Space launch tools: tools on the app connection with
   `_meta["ptah.live/space"].version === 1`, a `manifestTool`, `_meta.ui.resourceUri` and
   `visibility` that contains `"app"`.
2. Each Space gets a sidebar entry with its title (in the Ptah language, with fallback), an icon
   and a count. One click opens it. No chat session starts.
3. Ptah calls the manifest tool when the Space opens, on `ptah/space/menu-changed`, and at most
   once a minute while Ptah runs. Ptah draws the menu from `structuredContent`.
4. A missing `count` shows no badge. It never shows `0`. An unknown Lucide `icon` name gets a
   default icon.
5. Ptah calls the launch tool itself, with `{ path }` (the last path, or `home`). It reads the
   `ui://` resource, renders it in the app frame, and sends `ui/notifications/tool-input` and
   `ui/notifications/tool-result`. The tool result reaches the app unchanged, with all
   app-defined fields in `structuredContent` (contract point 8).
6. Ptah stores the last path of each Space and reopens the Space on it after a restart.
7. Offline server: the Space entry stays, and the page shows a clear message with **Retry**.
   HTTP 401: the page shows "The key was refused" with **Enter a new key**, and a pending app
   request is rejected with `error.data.httpStatus: 401` (contract point 2).

### Step 3. Two pages load through `tools/call`, and one button changes a record

1. The frame calls app-visible tools through the bridge. The main process forwards each call on
   the app connection of that frame only.
2. Ptah never retries a `tools/call` from an app, after a timeout or a lost connection. It
   returns the error to the app (contract point 1). A test proves one upstream request for one
   app request, also on timeout.
3. The sample app loads two pages with data from `tools/call` and has one button that changes a
   record on the sample server. An e2e test clicks the button and asserts the server state.

### Step 4. The agent can read the selection and open the second page

1. The agent session of the open Space gets two Ptah tools: one reads the location and the
   selection, one sends `ptah/space/navigate`. Neither tool changes data on the server.
2. `ptah/space/location-changed` updates the current path. A repeat of the current path is
   ignored (contract point 4).
3. `ptah/space/selection-changed` updates the selection. An empty list clears it.
4. The user sees what is shared: a chip above the composer shows the Space, the path and the
   selection labels. The selection goes to a model only with the user's next message, and only
   while the chip is on. The read tool returns only what the chip shows.
5. A `navigate` request that Ptah sends before the app sends `ui/notifications/initialized` is
   held and delivered after it (contract point 3). A test covers this.
6. `navigate` passes `highlight` to the app unchanged and returns the app's `{ path }`.

### Step 5. The agent cannot find or call the app-only tools

1. Tests assert that the app key, the app connection and every app-only tool name are absent
   from: the SDK query options of an agent session, the MCP config of each CLI lane,
   `execute_code` namespaces, `tools/list` of the Ptah MCP server, transcripts and log files.
2. The two Space tools do not accept a tool name, so they cannot call an app tool.
3. Tool results from the app connection do not enter a model context. Only the user's shared
   chip can carry data from the app to a model in milestone 1.

### Step 6. The attack pages are blocked

1. `security-evidence.md` records a live run of the 17 attack pages of TASK_2026_497 against a
   real Electron build (phase 1 of this task).
2. After the host exists, the same pages run in the Space frame (the MCP App container), with
   the CSP that the host builds from `_meta.ui.csp`. Each page reports `BLOCKED`. The test lives in
   `apps/ptah-electron-e2e` and runs only its own spec.
3. Bridge tests: a message from another frame or window is dropped, a malformed message gets a
   JSON-RPC error, a message over the size limit is dropped, and a flood over the rate limit is
   refused without a freeze of the shell.

### Cross-cutting criteria

1. Theme and language follow Ptah. Ptah sends `ui/notifications/host-context-changed` with
   `theme` when the theme changes and `locale` when the language changes (contract point 5). The
   Space menu and page area work right-to-left.
2. Ptah sends `ptah/space/visibility-changed` `{ visible }` when the Space frame is hidden or
   shown (contract point 6).
3. The frame CSP uses each host in `_meta.ui.csp.resourceDomains`, font hosts included, and
   allows cross-origin ES module scripts (contract point 7).
4. `ui/initialize` result announces
   `hostCapabilities.experimental["ptah.live/space"] = { version: 1 }`.
5. Each app document has its own origin, separate for each server and connection.
6. Scoped checks pass for each changed project. UI changes have before and after screenshots in
   Electron, light and dark.

## Map of the issue to milestones

"M1" is milestone 1 (this task). "Later" is a follow-up task in the same program.

### Section 1. MCP Apps host

| Issue item | Milestone | Reason |
| --- | --- | --- |
| Render `text/html;profile=mcp-app` in a sandboxed frame | M1 | Step 2 needs it. |
| `ui/initialize`, `ui/notifications/initialized`, `ping` | M1 | Handshake. Step 2 needs it. |
| `tools/call` | M1 | Step 3 needs it. |
| `resources/read` | M1 | Small. An app can read its own `ui://` resources. Same connection rules as `tools/call`. |
| `ui/open-link` | M1 | Small. Sign-in and help pages need it. Only `https:`, through the existing safe external-URL check. |
| `ui/update-model-context` | Later | The M1 shared chip covers the agent path. The host answers "method not found" and does not announce it. M2 uses the same chip to show app-sent context. |
| `ui/resource-teardown` | M1 | Needed to close a Space cleanly on switch and on quit. |
| `ui/notifications/host-context-changed` | M1 | Theme and language (contract point 5). |
| `ui/notifications/tool-input`, `tool-result` | M1 | Step 2.5 needs them. |
| Enforce `_meta.ui.csp` | M1 | `connectDomains` and `resourceDomains` (contract point 7). The first app needs them. |
| `frameDomains` (video player) | Later | Needs a nested-frame rule in the shell frame guard and more attack tests. No M1 step needs it. M1 rejects it and logs one warning. |
| `permissions.clipboardWrite` | Later | No M1 step needs it. M1 denies clipboard write for app frames. |
| `ui/open-link` opens `https:` in the system browser | M1 | Same as the row above. |
| One origin for each server and connection | M1 | Security base of every other item. |

### Section 2. Two connections, two credentials

| Issue item | Milestone | Reason |
| --- | --- | --- |
| App connection owned by the main process, never registered with an agent session, CLI lane or `execute_code` | M1 | Step 5. |
| App key masked, in OS secure storage, never in renderer, frame, logs, transcripts or a model | M1 | Step 1. |
| The frame calls only app-visible tools on its own app connection | M1 | Step 3 and step 5. |
| No app tool result enters a model context unless the app sends it or the user shares it | M1 | Step 4.4 and step 5.3. |

### Section 3. Spaces

| Issue item | Milestone | Reason |
| --- | --- | --- |
| `count` optional, never shown as zero | M1 | Step 2.4. |
| Refresh manifest on open, on `menu-changed`, at most once a minute | M1 | Step 2.3. |
| Unknown Lucide icon gets a default icon | M1 | Step 2.4. |
| Remember the last path for each Space | M1 | Step 2.6. |

### Section 4. Ptah extension messages

| Issue item | Milestone | Reason |
| --- | --- | --- |
| Announce `ptah.live/space` v1 in `ui/initialize` | M1 | The app depends on it to show its full UI. |
| `location-changed`, `selection-changed`, `menu-changed` | M1 | Steps 2 and 4. |
| `navigate` | M1 | Step 4. |
| `save-file` | Later | No M1 step needs it. The host answers "method not found". |
| Paths start with `/`, never URLs | M1 | Validation of every path field. |
| Back and forward buttons use the `location-changed` history | Later | M1 keeps the current path and the de-duplication rule. The buttons come in M2. |
| `save-file` opens the system save dialog | Later | Same as `save-file`. |
| Two agent tools: read location and selection, navigate | M1 | Step 4. |
| Show the user what is shared, send it only with the next message | M1 | Step 4.4. |

### Section 5. Approvals beside the record

| Issue item | Milestone | Reason |
| --- | --- | --- |
| Show an app approval request in the chat with **Open in app** | Later | Needs a server-side approval contract that the issue does not define yet. M1 `navigate` is the base for it. |

### Security work that comes first

| Issue item | Milestone | Reason |
| --- | --- | --- |
| Run the TASK_2026_497 attack pages against a real build | M1, phase 1 | The issue says it comes first. See `security-evidence.md`. |
| One owner for each connection, with `strictMcpConfig: true` | M1 | The app connection has one owner (main process) and is never in an SDK config. The plan states how `strictMcpConfig` applies to the agent session of a Space. |
| Bridge: sender check, shape check, size limit, rate limit | M1 | Step 6.3. |
| Test that the app key and app-only tools are absent from sessions, lanes and logs | M1 | Step 5.1. |
| Document the risk of an agent with shell access on the same computer | M1 | One section in the user documentation and in the threat model. |

### Contract additions (issue comment)

| Point | Milestone | Reason |
| --- | --- | --- |
| 1. Never repeat a tool call | M1 | Step 3.2. |
| 2. Refused key: `error.data.httpStatus: 401` | M1 | Step 2.7. |
| 3. Early `navigate` held, then delivered | M1 | Step 4.5. |
| 4. Repeated `location-changed` ignored | M1 | Step 4.2. |
| 5. `host-context-changed` with `locale` and `theme` | M1 | Cross-cutting 1. |
| 6. `ptah/space/visibility-changed` `{ visible }` | M1 | Cross-cutting 2. Small, and the first app polls. |
| 7. All `resourceDomains` hosts, cross-origin ES modules | M1 | Cross-cutting 3. |
| 8. Full launch result passed unchanged | M1 | Step 2.5. |

### User experience bullets

| Issue item | Milestone | Reason |
| --- | --- | --- |
| Own sidebar entry with icon and count, one click, no chat | M1 | Step 2. |
| Menu from the app list, page gets the remaining space | M1 | Step 2.3. |
| Reopen on the page the user left | M1 | Step 2.6. |
| Agent beside the page knows the page and selection | M1 | Step 4. |
| Agent opens a page and highlights records | M1 | Step 4.6. |
| Light, dark and language follow Ptah | M1 | Cross-cutting 1. |
| Offline server: place stays, clear message, retry | M1 | Step 2.7. |

## Out of scope

Everything under "Not in this issue": a marketplace or installs for other people, agent-drawn
apps (`ptah_surface_update`), the VS Code extension, live events pushed through Ptah. Also out of
scope: `release/electron`, PR 1969 and the files of its open pull requests.
