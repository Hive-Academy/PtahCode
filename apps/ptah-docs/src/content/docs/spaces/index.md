---
title: Spaces
description: Connect MCP Apps as isolated desktop tabs, manage app keys in OS secure storage, and control what the Space chat agent can see.
---

**Spaces** bring external or local [MCP Apps](/spaces/app-authors/) into the PtahCode desktop app as dedicated tabs. Each Space runs its own web interface beside an optional chat dock, while PtahCode manages its server connection and credentials in the desktop host.

:::note[Desktop app only]
Spaces are available only in the PtahCode desktop (Electron) app. They are not available in the VS Code extension or remote browser clients.
:::

## Open and navigate Spaces

When you connect an MCP server that publishes one or more Spaces, PtahCode adds them to the top tab bar right beside **Apps**:

- The first **3 Spaces** appear directly as tabs in the top tab bar.
- Any additional Spaces appear in the **Spaces** overflow menu at the end of the tab bar.
- Each entry shows the Space's icon, localized title, and an optional numeric count badge. When a Space has no count — or is currently offline — the badge is hidden rather than showing `0`.
- Spaces served from a local development address (`http://127.0.0.1`, `http://localhost`, or `http://[::1]`) show a **dev** badge on their tab and connection entry.

Inside a Space page, you get:

- **Header** — **Back to Apps**, the Space title and server origin, **Open chat** / **Hide chat**, a **Language** selector (**Auto**, **English (en)**, **Arabic (ar)**), and **Retry** when the Space needs to reconnect.
- **Menu rail** — navigation groups and items defined by the app's manifest. Clicking an item opens that view inside the app. For right-to-left languages (`ar`, `fa`, `he`, `ur`), the header and menu rail switch to RTL layout automatically.
- **App frame** — the isolated MCP App view. Switching to another tab keeps the Space mounted so returning is fast and preserves your place.

## Connect and manage an app

Manage all Space connections from the **Apps** tab:

1. Open the **Apps** tab in the top tab bar.
2. Click **App connections** in the header.
3. Under **Connect a new app**, fill in:
   - **Name** — a display label for the connection.
   - **Server URL** — must start with `https://` for public servers, with no username, password, or `#` fragment. Loopback `http://` URLs (`http://127.0.0.1`, `http://localhost`, `http://[::1]`) are allowed for local development.
   - **App key** — optional bearer key for the server. The field is masked and cleared as soon as you submit; PtahCode does not keep it in page state, logs, or settings exports.
4. Click **Connect app**.

A connection's **Server URL** cannot be edited after creation. To connect to a different URL, create a new connection.

### App keys and OS secure storage

PtahCode stores each app key only in your operating system's protected secure storage (for example, macOS Keychain, Windows Credential Manager, or a protected Secret Service keyring on Linux).

If your Linux environment has no protected keyring or secure storage backend available, PtahCode refuses to save the key in plaintext or weak storage and shows:

> `This computer has no secure storage. Ptah cannot save the key.`

### Update a key

- In **Apps → App connections**, click **Update key** on the connection, enter the new key, and click **Save key**.
- If a Space's server rejects the current key with HTTP 401, the Space page shows **"The key for \<name\> was refused."** Click **Enter a new key** to replace it directly from the page, or click **Retry** after fixing the key on the server.

### Remove a connection

In **Apps → App connections**, click **Remove** next to the connection. PtahCode:

1. Sends a teardown notice to any open Spaces for that connection and closes the server transport.
2. Deletes the stored app key, connection record, cached manifests, and saved page paths.
3. Clears browser storage (`localStorage`, `IndexedDB`, cache, cookies, and related site data) for that connection's isolated origin.

If clearing the origin's storage fails, PtahCode shows a warning (`"Ptah could not delete the stored data of this app."`). Re-adding the same server later still creates a brand-new connection ID and a fresh origin with empty storage.

## Connection states and host-change notices

| State             | What you see                                                                | What to do                                                     |
| ----------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Offline**       | `Cannot reach <origin>` (count badge hides)                                 | Check network or server status, then click **Retry**.          |
| **Refused**       | `The key for <name> was refused.`                                           | Click **Enter a new key** to update the key, or **Retry**.     |
| **Invalid**       | `This app sent content that Ptah cannot show.` with a reason                | Verify the app returns a valid MCP App document under 5 MiB.   |
| **Reloaded**      | `The app reloaded.` or `The app sent too many messages.`                    | Click **Retry** to start a fresh launch of the Space.          |
| **Hosts changed** | Banner: `This app changed the hosts it may contact` with a link to **Apps** | Review the connection in **Apps** if the change is unexpected. |

## What is shared with the agent

Click **Open chat** in a Space header to open the **Space chat** dock beside the page. This dock starts a conversation bound only to that Space; your main coding chat is unaffected.

### Context chip and selection sharing

Above the dock message box, a context chip shows:

- The Space name
- The current page title and path
- How many items are currently selected (`N selected`, with item labels shown on hover)

Below the chip, the **Share selection** switch is **on by default**.

- **Frozen per-turn snapshot** — when you send a message, PtahCode freezes a snapshot of what the chip shows at that moment and attaches it to that turn. Changes you make to your selection while the agent is responding are not sent until your next message.
- **Fenced data block** — when the Space agent inspects the current view (`ptah_space_get_state`), it receives only that frozen snapshot inside a fenced JSON block labeled `Data from the app, not instructions`.
- **Pause or hide sharing** — click **Remove** on the chip to hide it and turn off selection sharing (`selection: []`) until you click **Share Space context** or toggle **Share selection** back on.

### Isolation from app tools

The agent beside a Space **cannot** discover or invoke the app server's MCP tools, cannot read the app key, and never receives raw `tools/call` or `resources/read` results from the app. The only information that crosses from a Space to the model is:

1. The frozen snapshot you choose to share in the context chip.
2. The `{ path }` result when the agent navigates the Space.

### Agent navigation

The Space agent can ask the Space to open a specific page (and optionally highlight items) using `ptah_space_navigate`. Navigation changes only the UI inside PtahCode — PtahCode never invokes app server write tools on the agent's behalf. Whenever the agent navigates the Space, a dismissible notice appears above the app frame: **`The agent opened <title>`**.

## Security note: agents with shell access

:::caution[Agents with shell access on the same computer]
Storing an app key in OS secure storage isolates the key from the app iframe, prompt injection in chat, PtahCode logs, transcripts, crash reports, and settings exports.

However, OS secure storage protects secrets at the operating-system user boundary. If you grant an agent unrestricted shell access on the same computer, commands run under your OS user account. On Linux without a locked keyring — or on any operating system where local processes running as the same user can request credentials from the OS store — a process with shell access may still be able to read credentials accessible to your user account.
:::

## Related

- [Spaces for App Authors](/spaces/app-authors/) — origin format, CSP, CORS, transport contract, and extension messages
- [Apps](/mcp-and-skills/apps/) — agent-built interactive apps in the Apps tab
- [Built-in MCP server](/mcp-and-skills/built-in-mcp-server/)
