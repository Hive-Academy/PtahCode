import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AntigravityWorkspaceMap } from './antigravity-workspace-map';

interface TestDatabase { exec(sql: string): void; prepare(sql: string): { run(...args: (string | number | null)[]): void }; close(): void }
type TestDatabaseCtor = new (file: string) => TestDatabase;

describe('AntigravityWorkspaceMap', () => {
  let home: string;
  const workspace = path.resolve(os.tmpdir(), 'agy-map-work');
  const otherWorkspace = path.resolve(os.tmpdir(), 'agy-map-other');
  const historyWorkspace = path.resolve(os.tmpdir(), 'agy-map-history');

  beforeEach(async () => { home = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-agy-map-')); });
  afterEach(async () => { await fs.rm(home, { recursive: true, force: true }); });

  /** Writes `conversation_summaries` rows; a string value is stored verbatim, an array as JSON. */
  function summaries(rows: Array<[string, string[] | string]>): void {
    const Driver = require('better-sqlite3') as TestDatabaseCtor;
    const db = new Driver(path.join(home, 'conversation_summaries.db'));
    try {
      db.exec('CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT "", workspace_uris TEXT NOT NULL)');
      const insert = db.prepare('INSERT OR REPLACE INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)');
      for (const [id, uris] of rows) insert.run(id, typeof uris === 'string' ? uris : JSON.stringify(uris));
    } finally {
      db.close();
    }
  }

  async function history(lines: string[]): Promise<void> {
    await fs.writeFile(path.join(home, 'history.jsonl'), lines.map((line) => `${line}\n`).join(''));
  }

  const entry = (conversationId: string, workspacePath: string) => JSON.stringify({ display: '/synthetic', timestamp: 1, conversationId, workspace: workspacePath });

  it('maps nothing when neither source exists', async () => {
    await expect(new AntigravityWorkspaceMap(home).workspaceOf('conv-a')).resolves.toBeNull();
  });

  it('takes the first local file URI of each summary row', async () => {
    summaries([
      ['conv-a', [pathToFileURL(workspace).href, pathToFileURL(otherWorkspace).href]],
      ['conv-b', ['https://example.invalid/repo', pathToFileURL(otherWorkspace).href]],
      ['conv-empty', []],
      ['conv-bad-json', '{not json'],
      ['conv-not-array', JSON.stringify({ uri: pathToFileURL(workspace).href })],
      ['conv-relative', ['relative/path']],
    ]);
    const map = new AntigravityWorkspaceMap(home);
    await expect(map.workspaceOf('conv-a')).resolves.toBe(workspace);
    await expect(map.workspaceOf('conv-b')).resolves.toBe(otherWorkspace);
    for (const id of ['conv-empty', 'conv-bad-json', 'conv-not-array', 'conv-relative', 'conv-unknown']) {
      await expect(map.workspaceOf(id)).resolves.toBeNull();
    }
  });

  it('prefers the summaries database and fills the rest from history, where later lines win', async () => {
    summaries([['conv-a', [pathToFileURL(workspace).href]]]);
    await history([
      entry('conv-a', historyWorkspace),
      entry('conv-b', workspace),
      '{broken line',
      JSON.stringify({ conversationId: 'conv-c' }),
      entry('conv-d', 'relative/dir'),
      '',
      entry('conv-b', pathToFileURL(otherWorkspace).href),
    ]);
    const map = new AntigravityWorkspaceMap(home);
    await expect(map.workspaceOf('conv-a')).resolves.toBe(workspace);
    await expect(map.workspaceOf('conv-b')).resolves.toBe(otherWorkspace);
    await expect(map.workspaceOf('conv-c')).resolves.toBeNull();
    await expect(map.workspaceOf('conv-d')).resolves.toBeNull();
  });

  it('uses history alone when the summaries database is absent', async () => {
    await history([entry('conv-a', historyWorkspace)]);
    await expect(new AntigravityWorkspaceMap(home).workspaceOf('conv-a')).resolves.toBe(historyWorkspace);
  });

  it('rebuilds only when a source file changes its size or mtime', async () => {
    const historyFile = path.join(home, 'history.jsonl');
    // Whole-second times survive a utimes round trip exactly.
    const mtime = new Date(Date.parse('2026-10-01T00:00:00Z'));
    await history([entry('conv-a', workspace)]);
    await fs.utimes(historyFile, mtime, mtime);
    const map = new AntigravityWorkspaceMap(home);
    await expect(map.workspaceOf('conv-a')).resolves.toBe(workspace);

    // Same size and mtime: the cached map is kept.
    await history([entry('conv-a', path.join(path.dirname(workspace), 'agy-map-wxrk'))]);
    await fs.utimes(historyFile, mtime, mtime);
    expect((await fs.stat(historyFile)).size).toBe(Buffer.byteLength(`${entry('conv-a', workspace)}\n`));
    await expect(map.workspaceOf('conv-a')).resolves.toBe(workspace);

    // A changed file is read again.
    await history([entry('conv-a', otherWorkspace)]);
    const later = new Date(mtime.getTime() + 5_000);
    await fs.utimes(historyFile, later, later);
    await expect(map.workspaceOf('conv-a')).resolves.toBe(otherWorkspace);

    // A database that appears later becomes the authority.
    summaries([['conv-a', [pathToFileURL(historyWorkspace).href]]]);
    await expect(map.workspaceOf('conv-a')).resolves.toBe(historyWorkspace);
  });

  it('throws when the summaries database exists but cannot be read', async () => {
    await fs.writeFile(path.join(home, 'conversation_summaries.db'), 'not a sqlite database');
    await history([entry('conv-a', workspace)]);
    await expect(new AntigravityWorkspaceMap(home).workspaceOf('conv-a')).rejects.toThrow();
  });
});
