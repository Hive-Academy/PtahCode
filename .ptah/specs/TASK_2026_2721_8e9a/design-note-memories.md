# Memories in the export file: design note

Status: built. Adds to `design-note.md`; nothing in the knowledge
section changes. This note replaces the earlier line "no session memories" in the knowledge
note: the user now wants memories in the same file.

## Decisions fixed by the user

- Same file, same `formatVersion` 1 container. The knowledge section stays as designed.
- Review is mandatory for every imported item, knowledge sources and memories alike. There is no
  trust option, no skip-review option, and no field in the file can switch review off. The digest
  detects damage only; it says nothing about who wrote the file.
- Memory tables are not changed. Migrations stay additive (this work adds none).
- Imported memories land unreviewed and not active until the user accepts them.
- No vectors in the file. Memories are embedded locally on the receiving machine.

## Format of the memory section

A new optional key `memories` next to `base`. The knowledge library types it as `unknown` and
only covers it in the digest (digest = sha256 of canonical JSON of `{ base, memories }`, or
`{ base }` when there are no memories). The memory library owns and validates its own schema
(zod, strict, closed enums), so `knowledge-ingestion` never imports `memory-curator`.

```
"memories": {
  "scope": "workspace" | "unscoped",        // what was exported, informational
  "items": [{
    "ref": "m1",                             // file-local id, not a database id
    "tier": "core" | "recall" | "archival",
    "kind": "fact" | "preference" | "event" | "entity",
    "type": "bugfix" | "feature" | "decision" | "discovery" | "refactor" | "change",
    "subject": "..." | null,
    "content": "...",
    "chunks": [{ "ord": 0, "text": "..." }],
    "salience": 0.4, "decayRate": 0.01,
    "request": null, "investigated": null, "learned": null, "completed": null, "nextSteps": null,
    "concepts": ["..."],                     // at most 5
    "files": ["src/a.ts"]                    // repository-relative only
  }]
}
```

Caps: 5 000 items, 64 KiB per content or chunk text, 100 chunks per item, and the 64 MiB cap of
the whole file. The exporter refuses above a cap and says which one.

## What is exported

Memories are read through the store's existing `list` (active rows only: a quarantined row is
already filtered out) and `getChunks`. Only ordinary memories are exported, not bot-owned ones,
because a bot partition holds a conversation of another party. Scope is one place: the
workspace the user is in, or the unscoped rows when no workspace is open. Memories of other
workspaces never leave. The memories are opt-in per export (a checkbox, default off).

## How each item keeps its tier and kind

`tier`, `kind` and `type` are written as they are and validated against closed enums on import.
They go into `MemoryInsert` unchanged, so a `core` preference stays a `core` preference. An
`archival` item keeps `archival` and the store sets `archived_at` as it does for any archival
insert. Salience and decay rate are carried and clamped to the range the store accepts. Not
carried: id, session id, workspace root, source message ids (they point into a session log on the
sender's machine), timestamps, hit count, pinned flag, expiry, owner bot, quarantine columns.
An imported memory starts with 0 hits, is not pinned and has fresh timestamps.

## What is redacted

Exporter, and again the importer (a file is untrusted input):

1. `redactSecrets` on content, every chunk text, subject, the five summary fields and concepts.
2. The workspace root, the home folder and any other local root are replaced by `[path]` in all
   text, longest first, with both slash styles.
3. `files`: an absolute path inside the exported workspace becomes repository-relative; an
   absolute path elsewhere, or any path with `..`, is dropped. Segments go through `redactPath`.
4. Session ids, message ids and the workspace root are not in the file at all.

## How they land: unreviewed and not active

Every imported memory is written with the store's existing quarantine state: `quarantined_at` set
and `quarantine_reason = 'import:pending-review'`, in the same `INSERT` that creates the row, so
there is no moment in which it is active. A small additive change to `MemoryStore`
(`MemoryInsert.quarantine`, no table change, the columns exist since migration 0048) makes that
possible. A quarantined memory is not listed, not searched, not merged into and not embedded by a
hosted provider (the existing guards in list, search, `findMergeCandidates` and the provider
router).

Imported memories belong to the receiving workspace: `knowledge:importBase` takes the receiver's
`workspaceRoot` and the importer writes it to `workspace_root` in that same `INSERT`. They are
still quarantined until accepted, and accepting one makes it active in that workspace only. The
root is stored as the open folder's own spelling (found with the requested root), because a
restore matches it by equality; the import refuses a
root that is not an open workspace, as `memory:restoreQuarantined` does. With no workspace open
a file that holds memories marked `scope: workspace` is refused before the base is created ("Open a
folder to import the memories in this file"); memories are never widened to unscoped. The export uses
the open folder's exact text as the root, so two folders that differ only by a space stay apart.

Review path: the Knowledge library shows an "Imported memories" panel from
`knowledge:listImportedMemories` (reason `import:pending-review`, held in the open workspace, or
unscoped with none open) with tier, kind, subject and the full text. The list reloads when the
workspace changes. Every text is shown with hidden characters (tag characters, zero-width
characters, bidirectional controls) as `⟦U+XXXX⟧` markers, and a row that has any warns while it
is closed. Per row, Accept calls `memory:restoreQuarantined` with the id and that same root (the
host restores under the open folder's spelling, the one the import stored; if that restores
nothing, the spelling the caller sent is tried), and Discard calls the host-only
`knowledge:discardImportedMemories`. That call is one conditional DELETE: the id, the open folder
(exact text, no trimming), an unowned row, still quarantined, with the import reason. A row that was
accepted in the meantime is not deleted, and the call returns the real count. The generic
`memory:forget` is not used for this path. A bulk restore and the `reason` selector never accept an imported memory. "Accept all" and
"Discard all" act on the listed set. Acceptance is the only way a memory becomes active, and
restore queues its vectors, which is the existing path.

## Embeddings

Not in the file. Chunk text is shipped, vectors are not. The store embeds at insert with its own
local embedder, as for any memory. A hosted provider embeds a chunk only after the user restores
the memory (the router already skips quarantined rows). Same reasons as for knowledge: a foreign
vector can poison retrieval, and it ties the file to one model.

## Duplicates

Key = tier + kind + trimmed lower-case subject + sha256 of whitespace-normalised content. An item
is skipped, and counted as `duplicateCount`, when an earlier item in the same file has the key, or
when an existing memory of the receiving scope (active or quarantined) has it, found through the
additive read method `listForDuplicateCheck`. The same item in another workspace is no duplicate.
A same-subject item with different content is imported (quarantined), not merged: merging would
change a memory the user already has without review. The user can compare after accepting.

## Order and failure

The importer validates the whole file (envelope, knowledge section, memory section) before it
writes anything. Knowledge is imported first, then memories. If duplicate detection or a memory
write fails, the host returns the committed base with `imported: true` and
`memoryImportIncomplete: true`. Counts cover only completed inserts and identified duplicates.
Saved memories stay quarantined. The receipt warns that repeating the full import would create
another base. Neither the receipt nor the log includes the storage error or memory text.

## Result and UI

`knowledge:importBase` returns the memory counts too (`memoriesImported`, `memoryDuplicateCount`);
`knowledge:exportBase` takes `includeMemories` and the active workspace root, and returns
`memoryCount`. The pane adds the checkbox and the "Imported memories" review panel. Both
`knowledge:importBase` and `knowledge:listImportedMemories` take the receiving `workspaceRoot`:
memories are scoped to it at insert and stay quarantined until accepted.
