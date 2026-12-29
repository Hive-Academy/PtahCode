# PtahCode v2.1.5 release notes

<!--
Draft, not published. Reconciled against merged main through #2030 (including
#1974, #1985, #2000, #2005, #2008, #2015, #2017, #2020, #2021, #2022, #2027,
Mobile #2025/#2032/#2035/#2037, Spaces #2023/#2026/#2028/#2031/#2034/#2036/#2038/#2039/#2040/#2041/#2042,
and #2030), then #2043 to #2060, including #2050, #2052 and #2056.
The release workflow writes the Windows notice and the generated PR list.
Put the text below between the two. Start at "Ptah Desktop v2.1.5".
-->

Ptah Desktop v2.1.5. These notes cover changes since v2.1.4.

## Highlights

- Add your own documents or a local repository as knowledge that agents can search. (#1976)
- Set up a project from a new **Project** step. Open a folder, clone a GitHub repository, or create one. (#2011)
- Describe a new project in your own words and work on a living project page. (#1985)
- Start a new project from a blueprint for a common kind of product. (#2017)
- Chat through the Pi coding agent with a model that you connect. (#1974)
- Talk to a chat session with live voice. (#1979)
- See all plan limits on a full-width Analytics page. (#1947, #1941)
- Connect MCP Apps as isolated desktop **Spaces** tabs with OS secure key storage and a dedicated Space chat dock. (#2023, #2038, #2039, #2042)
- Use PtahCode comfortably on phones and tablets through a responsive remote mobile shell, drawer, and compact rail board. (#2025, #2032, #2035, #2037)

## New features

- **Knowledge library.** Add a folder of Markdown or HTML, or a local repository. You review the documents before Ptah stores them. Then turn the base on for a project in **Setup**. (#1976)
- **GitHub in the app.** The **Project** step can install GitHub CLI and sign you in. It shows **Sign out** unless your sign-in is in your system credential store. It can clone or create a repository. (#2011)
- **New Project.** Ptah shows what it understood as facts that you can edit. The project page shows a system map, plan, risks, journeys, data, features and progress. The classic form stays available. (#1973, #1985)
- **Blueprints.** Start from a paid community, a B2B SaaS workspace or an online store. Look at the plan first, then fill the gaps. The content is a draft estimate. (#2017)
- **Build path.** You select Supabase, Convex or a custom application. Ptah does not mark an option as suggested. (#2017)
- **Pi chat.** There is no switch to turn Pi on. It is ready after you save a model for it. The installer is larger. (#1974)
- **Unsloth.** Unsloth Studio is a built-in provider with an API key. (#1974)
- **Live voice.** A microphone button in the chat box turns voice on for one session. Ptah asks before it uses a cloud speech provider. (#1979, #1999)
- **Browser.** A persistent profile of real Chrome, with controls. (#1946)
- **Canvas limit.** You can set the number of running sessions, from 0 to 50. The default is 15. The value 0 means no limit. (#2007)
- **Spaces (desktop app only).** Connect external or local MCP Apps from **Apps → App connections** as dedicated tabs beside **Apps**. App keys stay in OS protected secure storage, frames run under isolated `ptah-space://` origins and strict CSP, and the optional Space chat dock shares only a frozen per-turn snapshot you control while keeping app tools isolated from the model. (#2023, #2026, #2028, #2031, #2034, #2036, #2038, #2039, #2040, #2041, #2042)
- **Responsive mobile remote UI.** Remote browser clients on compact screens get a touch-friendly top bar, slide-out navigation drawer with workspace sessions, compact rail board, and overflow-safe chat cards, composer, and dock. (#2025, #2032, #2035, #2037)
- **Delegate-first mode.** Support delegate-first execution workflows for agent sessions. (#2008)
- **Change the provider of a chat.** Continue a chat with another provider without loss of context. (#2047, #2058)
- **Grok plan limits.** Grok shows its plan limits as cards and bars. A Grok that is not signed in counts as a provider without plan limits. (#2054)
- **Phone layouts.** Touch targets are at least 44 px, and phone screens show one pane at a time. (#2051)
- **Antigravity slash commands.** The command menu of an Antigravity chat shows the agent commands and the command files in `.claude/commands` of the project and of the user. `/compact`, `/usage` and `/clear` run as commands. (#2050)
- **Long Antigravity turns.** The chat shows "Working" with the elapsed time, a tile for a command that runs in the background, and the real duration at the end. A notice shows when a turn makes no progress. (#2052)
- **Send into a running Antigravity turn.** **Send now** puts a queued message into the running turn (Antigravity 1.6.4 or newer). Stop ends the turn and keeps the chat ready for the next message. (#2056)

## Improvements

- **Child sessions** follow the permission mode of their parent, unless you set a mode in the tab of the child. (#2000)
- **Script execution** runs in a separate process, with a Node.js 26 runtime that ships with Ptah. (#1989, #1994, #1995, #2001, #2002, #2013)
- **Voice.** Ptah listens before the orchestrator answers, waits longer for you, and does not pile up spoken replies. (#1940, #1961, #1972)
- **Command Center** uses less graphics power when nothing works. (#1997, #2004)
- **Agent lanes.** Ollama Cloud lanes run without a local Ollama. Ptah reads Antigravity limits and slow limit sources better. (#1991, #1993)
- **Lane routing** records real run results and fallback causes. It follows a lane that you name only when you named it in your latest message. (#1949, #1955, #1958, #1968)
- **Tooltips** draw inside the window. This corrects tooltips that opened at a window corner on Linux with Wayland. (#1978, #2010)
- **Review canvas scrolling.** Improves scroll smoothness on large multi-file diffs under software compositing by removing unguarded sticky backdrop blur and using binary search for active-file tracking. (#2030)

## Bug fixes

- Recalled memories are added to a chat above a score that they can reach. (#1975)
- Memory curation uses less CPU, recovers the backlog of ended sessions, and no longer drops waiting work. (#1960, #1963, #1982)
- Skill synthesis records skill use and no longer deletes valid grades. (#1957, #1967)
- Child sessions no longer send old or double completion signals. (#1953, #1956, #1959)
- A slow provider gets one more wait period before Ptah stops it. (#1970)
- Reviews give every attempt a final state. (#1950, #1952, #1971)
- Adding a remote machine that uses `sudo-rs` works. (#1988)
- Documents with an empty source field no longer show `null` as their source. (#2009)
- On macOS, if you close the window during a clone, a create or a GitHub CLI installation, the next window shows that work. (#2015)
- Secret redaction also covers camelCase names and typed assignments. (#2020)
- Knowledge library: if extraction did not finish, Ptah asks you to prepare the source again before it stores documents, so that only reviewed documents are stored. (#2020)
- The New Project decision window keeps the chosen option when the page refreshes. (#2020)
- Task close-out: all linked sessions are saved in the resume list before memory curation starts. (#2021)
- Remote access keeps remote browser client permissions properly scoped. (#2005)
- The agent browser enforces its network address rules on page loads, page resources, WebSockets, and downloads through a local connection proxy, with an option to use the system proxy when needed. (#2022, #2027)
- Partial or unmocked marketplace RPC payloads no longer stall Angular change detection when removing a marketplace source. (#2030)
- Codex lanes start again after Codex updates itself while Ptah is open. (#2057)
- Pi asks before it changes `.npmrc`, Git hooks, Git attributes or agent settings files. (#2059)
- Secret redaction also covers compound credential names. (#2044)
- A new desktop chat accepts its first message. (#2048)
- The Linux package is smaller, and its metadata is correct. (#2046)
- Ptah reads the header of Markdown command, agent, skill and style files as data only. (#2060)

## Please read

### The database upgrade is one way

This version upgrades the local database from schema 102 to 104. It only adds columns and tables. Ptah tries to make a backup first, but the upgrade continues if the backup fails. Ptah 2.1.4 does not open an upgraded database.

**Before you upgrade, quit Ptah and copy the Ptah state folder.** The folder is `~/.ptah/state`. On Windows, it is `%USERPROFILE%\.ptah\state`.

If you go back to 2.1.4, it may tell you to remove `~/.ptah/state`. **Do not do this.** It deletes your memories and other data. Install 2.1.5 again. Or close Ptah and restore your copy of the state folder.

If you have no copy, look for `ptah.pre-migration-<date>.sqlite` in the state folder, with the date of your upgrade. Close Ptah. Move `ptah.sqlite-wal` and `ptah.sqlite-shm` away, if they exist. Then copy the backup file over `ptah.sqlite`. Changes after the upgrade are not in the backup.

### Git and your GitHub sign-in

If you select **Allow** for Git access, Ptah writes Git credential entries for `github.com` and `gist.github.com` into your global Git settings. They run the GitHub CLI that Ptah uses. Ptah does not undo this.

To undo it, remove only these keys, and only if their value points to that GitHub CLI:

```bash
git config --global --unset-all credential.https://github.com.helper
git config --global --unset-all credential.https://gist.github.com.helper
```

Leave the entries of other Git hosts.

### Child sessions below Full Auto

A child session now follows the limit of its parent. While a child is below Full Auto:

- It can start and resume Claude lanes only.
- It does not load project or local settings. Project skills, commands, agents, hooks and MCP servers are not available.
- It cannot change `.claude`, `.mcp.json`, Git settings or the settings files of other providers.

To remove the limit, change the permission mode in the tab of the child. (#2000)

### A damaged GitHub CLI installation

A crash or a power loss during the installation can damage the private copy of GitHub CLI. Ptah then refuses a new installation. A GitHub CLI that you installed yourself is not affected.

1. Quit Ptah.
2. Delete the folder of the private copy. Your GitHub sign-in is not in it.
   - Windows: `%LOCALAPPDATA%\Ptah\tools\gh`
   - macOS: `~/Library/Application Support/Ptah/tools/gh`
   - Linux: `~/.local/share/ptah/tools/gh`, or `$XDG_DATA_HOME/ptah/tools/gh` if that variable holds an absolute path
3. Start Ptah and install GitHub CLI again.

If Git uses your sign-in through that copy, the Git sign-in fails until you install it again.

### Other notes

- Documents that you imported with an earlier build can still show `null` as their source. A new import of an unchanged file does not correct this. Delete the source, then add it again.
- If you change the Unsloth address, enter the key again.
- If a Pi child session stops while Ptah creates its copy of the repository, start it again with a new branch name.

## Known limits

- Live voice was not tested with a real microphone or a real speech provider.
- New Project rejects a whole agent change if the change touches an item that you set.
- Files that you attach on the New Project start screen are lost if you go to the blueprints.
- With Pi, a message that you send after a refused lower permission level waits for the next turn.
- On Windows arm64, a program that Pi started can continue to run after you close the chat, or after the Pi process stops unexpectedly. If this occurs, close the program in Task Manager.
- A Pi rewind does not undo shell commands. After a rewind or a fork, the **Worked for** time can be too long.
- The full app with Pi chat was not tested on macOS or Windows.

## Platforms and install

- **Windows.** Install from the [Microsoft Store](https://apps.microsoft.com/detail/9N80K3HFX0JT).
- **macOS (Apple Silicon).** Download the `.dmg` or the `.zip`.
- **Linux.** Download the AppImage or the `.deb` package.
