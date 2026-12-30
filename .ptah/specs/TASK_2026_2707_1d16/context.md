# Open chat work methods for paired devices

## Goal

A paired device can do the daily chat work of the desktop app: Git, saving a
file in the editor, rewinding a session, and updating the code index. The
desktop app does not change. The read-only viewers keep their file rules.

## Methods

23 methods moved from desktop-only to shared:

- `file:saveContent`
- `session:rewindFiles`
- `git:stage`, `git:unstage`, `git:discard`, `git:applyHunks`, `git:commit`,
  `git:checkout`, `git:fetch`, `git:pull`, `git:push`, `git:stashApply`,
  `git:stashPop`, `git:stashDrop`, `git:operationContinue`,
  `git:operationAbort`, `git:addWorktree`, `git:removeWorktree`
- `indexing:start`, `indexing:resume`, `indexing:setPipelineEnabled`,
  `indexing:dismissStale`, `indexing:acknowledgeDisclosure`

A spec also keeps every `memory:*`, `mem:*` and `corpus:*` method open.

## Decisions

- **Save.** The handler checks the real target with the remote file access
  policy before the write. A link gets the same answer as its target.
- **Worktree.** `isRemoteRestrictedRoot` decides if a folder can become a new
  root. A new worktree becomes a readable root, so the rule is on the folder.
  A folder that does not exist gets the answer of its nearest existing parent.
  The task that opens `workspace:registerFolder` uses the same function.
- **Rewind.** A dry run comes first for a device. The rewind stops if a listed
  file is restricted or outside the open folders, or if there is no list.
- **Agents.** The file rules apply to requests of the device. They do not limit
  an agent run; the approval mode controls it.
- **Host windows and editors.** The renderer asks
  `VSCodeService.isAvailableRemotely(method)`. A device does not show the
  external editor controls or the button for a separate Git window.
- **File links.** On a device a link opens read-only in the review surface,
  because the separate Display window is on the desktop. The Display tab of the
  Command Center shows its panel inline.

## Not in this task

- Settings, provider and key methods.
- Full Auto and "always allow" for a device.
- Pairing a new device from a paired device stays closed.
