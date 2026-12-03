import { createHash } from 'node:crypto';
import { renameSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { ulid } from 'ulid';
import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import { assertPublicationCurrent, type PublicationFence } from '../publication/publication-outbox.repository';

interface ExportMetadata { hash: string; size: number }

async function exportMetadata(path: string): Promise<ExportMetadata> {
  if (basename(path) !== 'review-export.json') throw new Error('Invalid review export path');
  const bytes = await readFile(path);
  if (bytes.length > 1_000_000) throw new Error('Review export exceeds size limit');
  return { hash: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
}

function persistExportMetadata(db: SqliteDatabase, attemptId: string, path: string, metadata: ExportMetadata): void {
  const now = Date.now();
  db.prepare(`INSERT INTO review_artifacts
    (artifact_id, attempt_id, stage, ordinal, path, content_hash, size_bytes, validated_at, retain_until)
    VALUES (?, ?, 'publication', 4, ?, ?, ?, ?, NULL)
    ON CONFLICT(attempt_id, path) DO UPDATE SET content_hash = excluded.content_hash,
      size_bytes = excluded.size_bytes, validated_at = excluded.validated_at`)
    .run(ulid(now), attemptId, path, metadata.hash, metadata.size, now);
}

/** Records the bytes written by a legacy publication caller for checked reads. */
export async function persistExportArtifact(db: SqliteDatabase, attemptId: string, path: string, signal?: AbortSignal): Promise<void> {
  const metadata = await exportMetadata(path);
  signal?.throwIfAborted();
  persistExportMetadata(db, attemptId, path, metadata);
}

interface PublicationArtifactPaths { artifactPath: string; exportPath: string }

/** Isolate asynchronous file writes and promote only while the claim still owns the target. */
export async function writeFencedPublicationArtifacts(
  db: SqliteDatabase, out: string, fence: PublicationFence, signal: AbortSignal | undefined,
  write: (directory: string) => Promise<PublicationArtifactPaths>,
): Promise<PublicationArtifactPaths> {
  const assertCurrent = (): void => {
    signal?.throwIfAborted();
    assertPublicationCurrent(db, fence);
  };
  const root = await realpath(out);
  assertCurrent();
  const scratch = await mkdtemp(join(root, '.publication-'));
  try {
    const directory = join(scratch, 'out');
    assertCurrent();
    await mkdir(directory);
    assertCurrent();
    const { artifactPath, exportPath } = await write(directory);
    const metadata = await exportMetadata(exportPath);
    db.exec('BEGIN IMMEDIATE');
    try {
      assertCurrent();
      const preview = join(root, 'review-preview.md');
      const exported = join(root, 'review-export.json');
      persistExportMetadata(db, fence.attemptId, exported, metadata);
      renameSync(artifactPath, preview);
      renameSync(exportPath, exported);
      db.exec('COMMIT');
      return { artifactPath: preview, exportPath: exported };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
