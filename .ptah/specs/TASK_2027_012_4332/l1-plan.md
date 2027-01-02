# L1 plan: saved memory reaches every session and lane

Checked against main `fa346229bc` and revised after an independent critique.

Deferred to a later phase (L1b in the [program table](../TASK_2027_011_3a41/context.md)):
system CLI lanes, the per-vendor switch and its notice, and the Settings column. The sections
below keep their design and are marked "deferred". Pull request #2276 does not contain them.

## What each session kind gets

| Session kind                             | Block                                                                                                              | Where it enters                                                                            | Cap                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Main chat, local or from a paired device | Snapshot (existing count setting, default 3 titles, each with a one-line fact). First turn: up to 5 recalled facts | `SdkQueryOptionsBuilder` (already wired; new renderer)                                     | 4096 bytes snapshot, 5 x 400 chars recall     |
| Claude lane and Ptah CLI lane            | Snapshot                                                                                                           | System prompt from `assembleSpawnOptions`                                                  | 4096 bytes                                    |
| System CLI lane (deferred to L1b)        | Snapshot                                                                                                           | Appended to `projectGuidance` in `doSpawnSdk`; skipped on resume                           | 4096 bytes, 1024 for the argv path (opencode) |
| SDK subagent                             | Titles and top 3 facts                                                                                             | `SubagentStart` `additionalContext`; the handler gets the injector; never for bot sessions | 2048 bytes                                    |
| Bot runs                                 | Unchanged                                                                                                          | Existing bot entries                                                                       | unchanged                                     |

- The one-line fact is the first sentence of the memory `content` (no contract change),
  after the seed prefix comment is stripped.
- The existing switch `memory.triggers.sessionStart.injectionEnabled` turns every audience off.
- Deferred to L1b: a spec per vendor proves what reaches its prompt (codex, copilot, cursor, opencode, pi, grok,
  kimi, antigravity). Antigravity, grok, copilot and kimi get it on the first turn only. Pi
  writes guidance into a lane file: the spec checks the file is removed with the lane.
- Claude and Ptah CLI lanes have no vendor switch: they run on the user's own provider,
  like the main chat.

## Privacy, at render time (one function, the only code that turns rows into prompt text)

Order per field: strip seed prefix, redact secrets (whole field, also PEM blocks, which move
into the shared redactor), mask home paths, collapse line breaks, escape `<`, `>` and
backticks, then cut to the cap. The block is framed as untrusted recalled notes, so memory
text cannot close the `system-reminder` wrapper or add a heading.
Home paths: the current home plus `/home/x`, `/Users/x`, `/root`, `/var/home/x`,
`/mnt/c/Users/x`, `C:\Users\x`, `C:/Users/x`, UNC and `file://` forms. Not covered (stated in
the spec): e-mail addresses, host names, secrets written in prose without `key=value`.

- Recall reads the memories of the open workspace only (commit 1, with an explicit scope type).
- Root mapping: `checkoutMemoryRoot(cwd)` = main checkout of a linked worktree, else the
  nearest ancestor with `.git`, else cwd. It moves to `platform-core`.
- Writes: the curator maps the root once at its boundary (before merge lookup, append and
  insert) and keeps the original path for finding the session file. Never for bot rows.
  Rows already stored under a removed worktree path are not migrated.

## Per-vendor switch (Settings, Electron), deferred to L1b

- `memory.vendorSharing` (map vendor to boolean, default on) and `memory.vendorSharingNoticed`,
  both registered as object settings with defaults in `platform-core` file settings.
- A "Memory" column in the CLI matrix. First lane to a vendor with no notice flag sends no
  memory. The flag is set only after the notice was delivered; the spawn does not wait for it.
  A host with no UI never sets the flag, so it never sends. Read once in `doSpawnSdk`.

## Proof (each spec fails without its protection)

1. Key, PEM block, home paths, seed prefix, and `</system-reminder>` in a memory do not
   reach the block. 2. No root, or a blank root, gives no recall. 3. A worktree cwd reads and
   writes under the main root; a forged `.git` does not. 4. Switch off, first lane, resume and
   bot subagent get no block. The vendor switch and first lane parts come with L1b. 5. Caps hold for long and many memories.

## Order of commits

1 explicit read scope (privacy). 2 shared helpers (root mapping, path masks, PEM).
3 renderer and main chat. 4 curator write root. 5 Claude, Ptah CLI and subagent. Deferred to L1b:
6 system CLI lanes and switch. 7 Settings column with the Electron check in both themes.
