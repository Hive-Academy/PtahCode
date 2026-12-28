import { mkdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Keep workspace roots inside the owning SQLite fixture's cleanup directory. */
export function embeddingDirectories(databasePath: () => string) {
  return (name: string) => {
    const root = join(dirname(databasePath()), name);
    mkdirSync(root, { recursive: true });
    return realpathSync.native(root);
  };
}
