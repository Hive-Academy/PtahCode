# TASK_2026_2504_5c0f — Context

Follow-up to TASK_2026_2487_01f9 (all six phases merged to main). Three items called
out in HANDOFF.md as unresolved/non-blocking follow-ups, all required before the next
release:

1. **Folder-path reuse (security).** `embedding_workspace.directory_id` already binds
   consent to a directory's `(dev, ino)` identity (`workspace-embedding-settings.ts`), but
   an inode can be reclaimed by the filesystem once the original directory is deleted, so a
   later, unrelated directory created at the same path can carry the same identity and
   inherit hosted-provider consent. Added a second, independent provenance signal: a random
   64-hex-char token written to a file *inside* the consented directory
   (`.ptah/memory/embedding-consent.token`) at the moment consent is granted, and re-verified
   on every read. Deleting the directory always deletes the token with it, regardless of
   inode reuse. Only `sha256(token)` is stored in the DB (`consent_marker`); a self-ignoring
   `.ptah/memory/.gitignore` (`*`) is written next to the token on every grant so it is not
   accidentally committed — see decisions.md D6/D7 for the parent-review follow-up on this
   (git-commit replay risk, `.gitignore`, hashing, and the explicit `cp -r` behavior).
2. **Re-embed panel text.** The panel showed "Waiting for the model download" while old
   (retired) vector tables were being reclaimed, because the coordinator emitted no stage
   change during that phase and the UI kept showing whatever stage was last emitted before
   the active index reached "ready". Added a dedicated `retiring` wire stage, emitted at both
   `schema.retireBatch()` call sites in `reembed-coordinator.ts`, with its own UI label.
3. **Low-disk preflight blocking retirement.** `ReembedCoordinator.step()` ran the
   low-disk/checkpoint-pressure preflight unconditionally every 5s, including when the only
   pending work was draining already-retired tables. Reclaiming frees disk, so blocking it on
   a low-disk preflight could wedge a workspace that specifically needs the space back.
   Skipped the preflight when every index is already `ready` and only retirement work (no
   active/manual re-embed, no pending workspace page) is pending.

## Files touched
- `libs/backend/persistence-sqlite/src/lib/migrations/0100_embedding_workspace_consent_marker.ts` (new)
- `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`
- `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts`
- `libs/backend/memory-curator/src/lib/providers/workspace-embedding-settings.ts` (+ spec)
- `libs/backend/memory-curator/src/lib/reembed-coordinator.ts` (+ spec)
- `libs/shared/src/lib/types/rpc/rpc-persistence.types.ts` (new `retiring` wire stage)
- `libs/frontend/chat/src/lib/settings/memory-index-progress.component.ts` (+ spec)

## Verification
- `npm run verify -- --related -p @ptah-extension/persistence-sqlite,@ptah-extension/memory-curator,@ptah-extension/shared,@ptah-extension/chat`
- `npm run verify -- -t lint,typecheck -p <same projects>`
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview` (template unchanged by
  item 2 — only the stage-label map and a Record type changed, no `.html`/inline template
  edits — but the panel's template interpolates the same computed label, so run it anyway).
- Electron visual check (both themes) for the re-embed panel's new "retiring" state.
