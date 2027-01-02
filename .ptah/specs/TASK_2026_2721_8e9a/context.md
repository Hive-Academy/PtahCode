# Context: knowledge base export and import file

Goal: a user exports one knowledge base (and, if asked, the memories of one workspace) to a
single versioned file and sends it. Another Ptah user imports it as a new base. There is no live
link to the sender's data and no network step.

Where things live:

- `design-note.md`: the file format, redaction, embeddings (not shipped), the import rule.
- `design-note-memories.md`: the memory section, how imported memories are held for review.
- Libraries: `knowledge-ingestion/src/lib/exchange/`, `memory-curator/src/lib/exchange/`,
  RPC in `rpc-handlers/.../knowledge-exchange.rpc.ts`, UI in `memory-curator-ui`.

Fixed rules: review is mandatory for every imported item (no trust or skip option); embeddings
are never in the file; migrations stay additive (none were added); the file is plain JSON with a
sha256 digest that detects damage only.

Recorded follow-ups, not done in this task: redaction boundaries for known roots (both
redactors), duplicate check root for memories, link confirmation path
for imported concepts, dialog time against the RPC timeout, one shared root matcher in
`libs/shared`, one typed constant for the preview mock replies.

Also recorded: one `memory:restoreQuarantined` call that matches rows under both spellings of the
root (the open folder's and the requested one) restores only the open folder's rows; a second
identical call restores the rest. Making the call restore both is a small change, not done here.

Also recorded after the review round (not fixed here):

- An app exit during an import leaves a base that carries the name suffix "(import not finished)"
  until the import ends. An empty source in that base can still show as idle. A real completion
  marker needs a column and so a migration. No screen or method deletes a whole base, so an
  unfinished base can only be emptied source by source.
- A source-wide review decision has no effect on an imported source, because the per-document
  decisions win. The UI always sends a document id, so no screen reaches it.
- A review opened in the same base while an import runs is closed when the import selects its new
  base. If two verdicts of one review are in flight and the first is refused, the rollback also
  removes the second from the screen.
- The memory seed writer matches held imports by subject, but the redaction of imported text
  destroys the marker it looks for, so it never touches them. That protection is indirect.

Also recorded after the final review (not fixed here):

- The shared save helper now writes a temp file and renames it. A read-only file in a writable
  folder is replaced and stays read-only; a writable file in a read-only folder cannot be saved;
  a private export over an existing file keeps that file's mode; a process killed between the
  open and the rename leaves a hidden `.ptah-*.tmp` file. Not verified on Windows.
- The wire results of export and import use boolean pairs; a discriminated union would remove an
  impossible state. `saveFile` is optional on the save port although both adapters implement it.
- A verdict that the import wrote (`keep`) cannot be told from the user's verdict in the review
  list; nothing gates on it.
- Minor structure notes: one busy signal for the exchange state, one confirm pattern in the pane,
  one wrapper in the exchange RPC helper, one shared control-character pattern.

- From the review of the hardening fixes: the first bad item of a memory section decides the error
  code, so a cap breach in an earlier item reports `too-large` before a later invalid item; a
  foreign JSON file with over two million lists or objects is reported as too large, not as "not a
  knowledge file"; the export chunks every kept document a second time to apply the import's
  budget; the hidden-character badge also counts no-break spaces and other space separators.
- A file of plain values only (no lists or objects) is not bounded before `JSON.parse`; it is
  bounded by the 64 MiB cap alone.

- From the whole-diff review: export and import run long synchronous work on the main process
  (redaction, schema parse and digest of up to 64 MiB before the save dialog; one transaction for
  up to 100k links; the import yields per 20 documents, not per byte); the save helper replaces a
  symlink and drops owner, ACLs and hard links of the old file, and `private` only sets mode bits
  (nothing on Windows); bidi and zero-width characters survive in base names, titles and concept
  names (only review bodies and memories reveal them); the hidden-character badge counts `\r`, so
  a CRLF file shows it; a malformed stored `capturedDate` fails a whole export; the duplicate check
  for memories lowercases ASCII only in SQL; an exported source address keeps host and path.

- From the review of the unknown-path rule: a path with a space in a folder name is cut at the
  space (`C:\Users\x\a b.txt` keeps ` b.txt`; the memory rule behaves the same); the rule also
  matches a one-letter `a:/b` and a `/home/...` route inside brackets or quotes.

Also deferred: `knowledge:addSource` on a base that an import still runs (not refused), and the
size of `knowledge-rpc.handlers.spec.ts` (split it by area).

State: implemented and checked with focused specs; the visual check runs under the coordinator.
