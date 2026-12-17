// 0100_embedding_workspace_consent_marker — folder-path-reuse hardening
// (TASK follow-up to TASK_2026_2487_01f9).
//
// `embedding_workspace.directory_id` already binds consent to the directory's
// (dev, inode) pair, but an inode can be reclaimed by the filesystem after the
// original directory is deleted, so a later, unrelated directory created at
// the same path can carry the same identity. `consent_marker` stores the hash
// of a random token the caller writes (plaintext) to a file *inside* the
// consented directory, alongside a self-ignoring `.gitignore`
// (`workspace-embedding-settings.ts`); deleting the directory deletes the
// file with it, so a reused inode no longer reproduces a matching token, and
// the plaintext never leaves the DB storing only a hash. Additive only:
// existing rows keep `consent_marker` NULL, which `readSelection` treats as
// consent absent (fails closed) rather than as a value to migrate, per
// decisions.md.
export const sql = `
ALTER TABLE embedding_workspace ADD COLUMN consent_marker TEXT
  CHECK (consent_marker IS NULL OR (length(consent_marker) = 64 AND consent_marker NOT GLOB '*[^0-9a-f]*'));
`;
