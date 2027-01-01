# L1 plan: saved memory reaches every session and lane

Checked against main `fa346229bc`. Replaces the earlier plan where they differ.

## What each session kind gets

| Session kind | Block | Where it enters | Cap |
| --- | --- | --- | --- |
| Main chat, local or from a paired device | Snapshot: up to 5 titles, each with a one-line fact. First turn: up to 5 recalled facts for the task text | `SdkQueryOptionsBuilder.buildSystemPrompt` and `buildInitialQueryContext` (already wired; the block gets the new renderer) | 4096 bytes snapshot, 5 x 400 chars recall |
| Claude lane and Ptah CLI lane | Snapshot only | System prompt from `assembleSpawnOptions` | 4096 bytes |
| System CLI lane (codex, copilot, cursor, antigravity, opencode, pi, grok, kimi) | Snapshot only | Appended to `projectGuidance` in `doSpawnSdk`, where the vendor is final | 4096 bytes; only when the vendor switch is on |
| SDK subagent (Agent tool) | Titles and top 3 facts | `SubagentStart` hook `additionalContext` (SDK type supports it) | 2048 bytes |
| Bot runs | Unchanged (own partition) | Existing bot entries | unchanged |

A chat from a paired device uses the same builder as a local chat, so it gets the same block.
The Claude lane and the Ptah CLI lane run on the user's own provider, like the main chat,
so they have no vendor switch.

## Privacy, at render time

- One function `renderMemoryBlock` is the only code that turns memory rows into prompt text.
  Every field goes through: secret redaction (`redactSecrets` plus a PEM block scan), home path
  masking (the current home folder and the generic `/home/<name>`, `/Users/<name>`,
  `C:\Users\<name>` forms), and line-break collapse (a memory cannot add a heading or an
  instruction line). Today redaction runs only when a memory is stored.
- Workspace: the root is `worktreeMainRoot(cwd) ?? cwd`. The mapping helper moves from
  `cli-agent-runtime` to `platform-core` (the injector is in `agent-sdk`, which cannot import
  `cli-agent-runtime`); `maskHomeDirectory` moves there too.
- Today `buildBlock(query, undefined)` searches every workspace. It now returns an empty block
  without a root. The recall result is also filtered to memories whose stored root equals the
  mapped root.
- Stored memories of a worktree child: the `workspace_root` written for a memory is mapped to
  the main checkout at the single insert point (not in the trigger payload, because the
  payload root also finds the session file on disk). Rows already stored under a deleted
  worktree path stay where they are (not migrated).

## Per-vendor switch (Settings, Electron)

- Setting `memory.vendorSharing`: a map vendor -> boolean, default on for every vendor.
  A "Memory" column in the CLI matrix of Settings.
- First lane to a vendor that has no "notice shown" flag: sends no memory, sets the flag, and
  shows a one-time notice with the switch. From the next lane on, the switch decides.
  The flag is stored per vendor (`memory.vendorSharingNoticed`).
- The switch is read at spawn time in `doSpawnSdk`, once per lane. A resumed lane does not
  add the block again.

## Proof (specs that fail without the protection)

1. A memory with a key, a PEM block and a home path renders without them.
2. A memory of another workspace never appears, including `buildBlock` without a root.
3. A worktree cwd reads and writes under the main checkout root; a forged `.git` file does not.
4. A vendor with the switch off, and the first lane to a new vendor, get no block.
5. Size caps hold with long and many memories; a memory cannot inject a heading.

## Not in L1

Remote memory RPC changes (dropped), external MCP callers (read only report to the front
desk), L2 to R1.
