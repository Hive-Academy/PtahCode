# Knowledge base export and import: design note

Status: built. Branch `feat/knowledge-base-export`, based on `origin/main`.

## Goal

A user exports one knowledge base to one file and sends it themselves. Another Ptah user imports
the file and gets a new base. There is no live link to the sender's data and no network step.

## Where it lives

| Piece | Place |
|---|---|
| File format (zod), exporter, importer | `libs/backend/knowledge-ingestion/src/lib/exchange/` |
| Redaction helper shared with the display rule | `.../pipeline/display-redaction.ts` (`redactLocalPaths`) |
| Wire types, 3 new RPC methods (`knowledge:exportBase`, `knowledge:importBase`, `knowledge:listImportedMemories`) | `libs/shared/src/lib/types/rpc/rpc-knowledge.types.ts` |
| Handlers (file dialogs, size cap, errors) | `libs/backend/rpc-handlers/.../knowledge-exchange.rpc.ts` (called from `knowledge-rpc.handlers.ts`) |
| Export and Import actions | `libs/frontend/memory-curator-ui` (Knowledge library pane) |

No migration. The import writes only through the existing store and pipeline, so every table
stays as migration 0104 made it. Nothing is altered.

## 1. File format (version 1)

One UTF-8 JSON file, extension `.ptahkb.json`.

```
{
  "format": "ptah-knowledge-base",
  "formatVersion": 1,
  "exportedAt": "2026-12-31",              // date only, no clock or zone
  "integrity": { "algorithm": "sha256", "digest": "<hex of canonical JSON of base>" },
  "embedding": { "policy": "reembed-locally" },
  "base": {
    "name": "...", "description": "..." | null,
    "sources": [{
      "ref": "s1",                          // file-local id, not a database id
      "kind": "markdown-folder" | "html-folder" | "local-repo",
      "title": "...", "sourceUrl": "https://..." | null,
      "capturedDate": "YYYY-MM-DD", "revision": "<commit>" | null,
      "documents": [{
        "ref": "d1", "relativePath": "guides/a.md", "title": "...",
        "sourceUrl": null, "origin": "...", "docDate": null, "docVersion": null,
        "text": "<extracted text, secret-scanned>",
        "review": { "decision": "keep", "reason": null }
      }]
    }],
    "concepts": [{
      "slug": "...", "concept": "...", "capability": "...", "binding": "neutral",
      "whenNotToUse": null, "agreement": "unknown", "agreementNote": null,
      "links": [
        { "role": "explains", "sourceRef": "s1", "documentRef": "d1", "anchor": "...",
          "passage": { "ordinal": 0, "digest": "<sha256 of the passage text>" }, "conditions": null },
        { "role": "implements", "sourceRef": "s2", "filePath": "src/a.ts", "lineStart": 1, "lineEnd": 9,
          "commitSha": "<sha>", "codeLanguage": "ts", "conditions": null }
      ]
    }]
  }
}
```

What the file never holds: absolute paths, `root_path`, `workspace_root`, the home folder, database
ids (ULIDs carry a timestamp), `last_error`, timestamps of the machine, project bindings, decision
states, link confirmations, memory tables, code-index rows, chunks, vectors. Memories are the
one exception, and only when the user asks for them: see `design-note-memories.md`.

What it holds and why:

- **Documents**: the extracted, secret-scanned text. Chunks are not shipped. The receiver
  re-chunks with its own chunker, so a chunker change cannot leave stale passages.
- **Reviewed decisions**: only documents the sender kept are exported. An excluded or rejected
  document is left out with its text, because the user chose not to keep it. The `review` field
  records the sender's keep verdict and reason.
- **Links**: `explains` links point at a document and a heading anchor, `implements` links at a
  repository-relative file, a line range and a commit. Only links the sender confirmed are
  exported. Pending, rejected and stale links are not.
- **Bindings**: none are exported. `knowledge_project_binding` and `knowledge_decision_state` are
  keyed on a workspace path on the sender's machine and hold the user's disclosure
  acknowledgement. They are a fact about a project, not about the base. The chunk-level `binding`
  label (neutral, class-bound, vendor-specific, mixed) is derived from text and is recomputed by
  the receiver's classifier. Concepts carry their own `binding` label.

Which sources: sources in sync state `ready` only (reviewed and committed). A base with none
cannot be exported, and the user is told why.

### Redaction (same rules as display redaction)

Applied by the exporter, again by the importer (a file is untrusted input):

1. Document text, titles, version: `scanSecrets` (credentials and PEM blocks to `[REDACTED]`).
2. URLs: `redactUrl` (scheme, host, path only; userinfo, query and fragment dropped).
3. Relative paths: the handler's `relativePath` rule (drop `..`, drop an absolute prefix) then
   `redactPath`.
4. Name, description, titles, reasons: `redactLocalPaths`. This is the regex of the handler's
   `display()` moved into `display-redaction.ts`, and `display()` now calls it, so both use one
   rule.
5. Body text replaces known roots with `[path]` and masks file URLs, drives, shares and
   absolute paths from other machines. Bare POSIX paths can also be routes. The heuristic
   keeps API routes, explicit HTTP examples and nginx location blocks unless they name
   a home path or contain traversal. Single words survive outside Markdown links.
   Ambiguous absolute link and image destinations such as `/docs/guide` are masked,
   even when the writer intended a site route. Relative links and web URLs survive.
   Spaces delimit path tokens, so a filename with spaces may be only partly masked.

### Size cap and versioning

- Cap: 64 MiB for the whole file, 5 MiB per document text, 200 sources, 20 000 documents. The
  exporter refuses to write above the cap and tells the user which limit it hit. The importer
  reads the file size from `stat` before reading it.
- Order of checks on import: size, JSON parse, `format` marker, `formatVersion`, the number of
  entries on the raw JSON, then the full zod schema (strict objects, closed enums; a list stops at
  its first bad entry). The opaque `memories` section may hold 1 000 000 values. A newer version gives "This file uses format version N.
  This Ptah reads version 1. Update Ptah to import it." A file that is not a Ptah export gives
  "This is not a Ptah knowledge base file." Error messages never quote file content or paths.
- The digest detects a damaged or truncated file. It is not a signature (see rule below).

## 2. Embeddings: not shipped

The embedding space of a base is fixed in migration 0104 (`knowledge_index_meta`, one local
owner, pinned dimension). The importer re-embeds locally with that model at commit time. Vectors
are not in the file. Reasons:

1. **Safety.** A vector decides what a passage is retrieved for. A vector in a foreign file need
   not match the text next to it, so a crafted file could make a passage rank first for any query
   (retrieval poisoning), and no check on the receiver can prove vector and text agree short of
   embedding the text again, which makes the shipped vector pointless.
2. **Fit.** The file would only be valid for the same model, dimension and format revision, so a
   later model change would break old files.
3. **Size.** About 1.5 KB per passage at 384 dimensions, as base64 more. Text is smaller.
4. **Review boundary.** Embedding happens at commit, after review. Importing must not embed what
   the user has not seen.

## 3. Import rule

**Chosen rule: the file is never trusted as reviewed.** An import creates a new base, writes the
sources and documents, then runs the receiver's own local stages and stops at the review step,
exactly like `knowledge:prepareSource` does. The user reviews, then commits, and commit embeds.

Steps, one transaction per source where the store allows it:

1. Validate the file (size, version, schema, integrity digest).
2. Create a **new** base. The name is the file's name; if it exists, ` (imported)` then
   ` (imported 2)` and so on are appended. An existing base is never read, updated or deleted.
3. Per source: add a source with a virtual root `ptah-import:<baseId>:<n>` (no folder exists), kind from the
   file, sync state `running` then `review`.
4. Per document: apply `scanSecrets`, `redactUrl`, the path rules, compute `content_hash`
   locally (SHA-256 of the text), run `judgeQuality`, then `upsertDocument`.
5. Mark stage cursors `discover`, `extract` and `quality` done, then call the existing
   `KnowledgePipeline.prepare(sourceId, { stopAtReview: true })`. It runs dedup, chunk and
   classify with the receiver's code and sets the state to `review`. The pipeline's reader is
   never called because extraction is marked done.
6. The sender's `keep` verdict is stored with `decided_by = 'import'`, and only for documents the
   local quality gate did not reject. A locally rejected document stays excluded.
7. Concepts and links are inserted after chunking. An `explains` link is resolved to a local
   chunk by the file-local `documentRef`, the anchor and the optional `passage` (digest first, then
   ordinal between equal texts). Without a match under several equal anchors the link is not
   guessed. A link that does not resolve is dropped and counted.
   Every link starts `pending`. The sender's confirmation is not carried over.
8. Nothing is enabled for any project. The receiver turns the base on in the Setup Hub, which
   shows the disclosure.

**Why not "verified export".** A verified path would need a signature from a key the receiver
trusts. Ptah has no such key. A hash in the file cannot prove who wrote the file. So the
"reviewed only if verified" option is not offered in version 1, and no field in the file can
switch the review off.

Imported sources have no folder, so `knowledge:prepareSource` refuses them (restart would delete
every document, because no file is found). Commit works because extraction is marked done. To
refresh, the user imports a newer file.

## 4. RPC and UI

New methods, host-only like the others (no remote access):

- `knowledge:exportBase { baseId, includeMemories?, workspaceRoot? }` → opens a save dialog
  (`ISaveDialogProvider`, `saveFile` when the host has it), writes the file, returns
  `{ saved, failed, fileName, sourceCount, documentCount, memoryCount, byteSize }`. A cancel
  returns `saved: false, failed: false`; a failed write returns `failed: true` and the pane shows
  an error.
- `knowledge:importBase { workspaceRoot? }` → opens a file dialog (`IFileDialog`), stats, reads,
  imports, returns `{ imported, base, sourceCount, documentCount, droppedLinkCount, renamed,
  memoriesImported, memoryDuplicateCount }`. Cancel returns `imported: false`. The path never goes
  over the wire; the renderer never reads files. `workspaceRoot` must be an open workspace.
- `knowledge:listImportedMemories { workspaceRoot? }` → the memories an import holds for review,
  with every stored text field (see `design-note-memories.md`).

UI, in the Knowledge library pane: an **Export** button in the base header (disabled while the
base has no stored source, with the reason as visible hint text tied to the button by `aria-describedby`) and an **Import** button beside **Create
base**. Success and failure show as alerts in the pane's existing alert slot, and the imported
base is selected so its sources show "Review". Electron first. Neither the dialog nor the pane has
been visually checked in this run.

## 5. Not decided here, left to the user

- Whether to offer a signed export later (needs a key story).
- Whether to compress the file (gzip). Plain JSON is easy to inspect before sending, which suits
  a privacy-first product, and the cap bounds the size.
- Whether imports should merge into an existing base. Version 1 never merges.

## 6. Test plan

- Format: round trip, size, unknown version, wrong marker, unknown key, bad digest, hostile paths.
- Exporter: no absolute path, home, workspace root, secret or database id in the output; excluded
  and unconfirmed material absent; unready source absent.
- Importer: new base always; name collision; lands in `review`; zero embedder calls before
  commit; commit embeds; hostile text rescanned; locally rejected doc stays out; links resolve or
  drop; existing base untouched.
- Handlers: both methods, cancel, size cap, missing dialog capability.
- Pane: Export and Import actions, disabled states, alerts.

## 7. Rules added after review

- The importer sets the origin of every document to `third-party`. The `origin` in the file is the
  sender's view, so a text marked `user-authored` was not written by the user who imports it.
- A bulk restore never accepts an imported memory. Neither `all: true` nor the `reason` selector
  lifts one (`memory.store.ts`); only explicit ids accept one, so the user always chooses each item.
- A failed store of an imported source returns it to `review` with the reason kept. The source has
  no folder, so it cannot be prepared again; the data stays in review and the store can be retried.
- Commit and delete of a source are refused while the import that created it runs, and the source
  reads as `running` until the import ends.
- The memory review shows hidden characters (tag characters, zero-width characters, bidirectional
  controls) as `⟦U+XXXX⟧` markers, and a row that has any shows a warning while it is closed,
  because Accept works without opening it.
- Accept uses the open folder's spelling of the workspace root, because the import stored that one.
  If that restores nothing, the spelling the caller sent is tried, because the list matches it.
- Derived sizes are limited (`DERIVED_LIMITS` in `pipeline/derived-limits.ts`), because every section
  repeats the headings above it. Headings are cut at 1 000 characters and section paths at 4 000, for
  local sources as well. Only imported sources are refused: above 50 000 passages per document, above
  1 MiB plus 16 times the document size of headings, paths and anchors, or above 512 MiB for the
  whole import. The check runs while the sections are made, and a refused import leaves no row.
- The new base has ` (import not finished)` in its name until the import ends. If the app exits
  before that, the half-written base keeps this name. No screen or method deletes a whole base yet, so
  the user can delete only its sources; a base-level delete is a recorded follow-up.
