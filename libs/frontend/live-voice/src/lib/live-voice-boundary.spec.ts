import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

/** Both voice surfaces depend on this library, so an import of either one is a cycle. */
const ALLOWED = [
  '@ptah-extension/ui',
  '@ptah-extension/core',
  '@ptah-extension/chat-state',
  '@ptah-extension/chat-types',
  '@ptah-extension/shared',
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

describe('live-voice boundary', () => {
  it('imports only the libraries below both voice surfaces', () => {
    const files = sources(__dirname);
    expect(files.length).toBeGreaterThan(20);
    const imported = new Set(
      files.flatMap((file) =>
        [
          ...readFileSync(file, 'utf8').matchAll(
            /(?:from|import\()\s*'(@ptah-extension\/[^']+)'/g,
          ),
        ].map((match) => match[1]),
      ),
    );
    expect([...imported].filter((name) => !ALLOWED.includes(name))).toEqual([]);
  });
});
