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
redactors), duplicate check root for memories, atomic save in Electron, link confirmation path
for imported concepts, dialog time against the RPC timeout, one shared root matcher in
`libs/shared`, one typed constant for the preview mock replies.

Also recorded: one `memory:restoreQuarantined` call that matches rows under both spellings of the
root (the open folder's and the requested one) restores only the open folder's rows; a second
identical call restores the rest. Making the call restore both is a small change, not done here.

Also deferred: `knowledge:addSource` on a base that an import still runs (not refused), and the
size of `knowledge-rpc.handlers.spec.ts` (split it by area).

State: implemented and checked with focused specs; the visual check runs under the coordinator.
