import type { IFileSystemProvider } from '@ptah-extension/platform-core';
import { CAPABILITY_SEED_ASSET } from './seed/capability-seed.asset';
import { parseSeedDocument, type SeedDocumentResult } from './seed-document';

const USER_FILE = 'capability-seed.json';

function packagedSeed(nowMs: number) {
  return parseSeedDocument(CAPABILITY_SEED_ASSET, 'capability-seed.asset.ts', nowMs);
}

function emptySeed(nowMs: number) {
  return parseSeedDocument({ schemaVersion: 1, rows: [], aliases: [] }, 'fallback', nowMs);
}

export function defaultSeedProfiles(nowMs: number) {
  const packaged = packagedSeed(nowMs);
  return (packaged.whollyInvalid ? emptySeed(nowMs) : packaged).matrix.profiles;
}

function diagnostics(result: SeedDocumentResult, file: string): string[] {
  const counts = Object.entries({ ...result.rejected, invalidGap: result.invalidGaps })
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${kind}=${count}`);
  return counts.length
    ? [...result.reasons, `seed-invalid: ${file} ${counts.join(', ')}`]
    : [...result.reasons];
}

export async function readSeed(
  fileSystem: IFileSystemProvider,
  path: string,
  nowMs: number,
) {
  const reasons: string[] = [];
  let text: string | undefined;
  try {
    text = await fileSystem.readFile(path);
  } catch (error: unknown) {
    if (!isMissingFile(error)) reasons.push(`seed-invalid: ${USER_FILE} (unreadable)`);
  }
  if (text !== undefined) {
    const user = parseSeedDocument(text, USER_FILE, nowMs);
    reasons.push(...diagnostics(user, USER_FILE));
    if (!user.whollyInvalid) return { matrix: user.matrix, reasons };
  }
  const packaged = packagedSeed(nowMs);
  reasons.push(...diagnostics(packaged, 'capability-seed.asset.ts'));
  return { matrix: (packaged.whollyInvalid ? emptySeed(nowMs) : packaged).matrix, reasons };
}

export function isMissingFile(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error) {
    const code = error.code;
    if (code === 'ENOENT' || code === 'FileNotFound') return true;
  }
  return error instanceof Error && error.name.startsWith('EntryNotFound');
}
