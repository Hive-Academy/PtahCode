import {
  realpathSync,
  chmodSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitExecutable } from './git-executable';
import { GhUseLock } from './gh-executable-resolver';

it.each([
  ['2.23.9', 'too-old'],
  ['2.24.0', 'ready'],
  ['2.50.1.windows.1', 'ready'],
  ['invalid', 'failed'],
])('classifies git version %s', async (version, kind) => {
  const dir = mkdtempSync(join(tmpdir(), 'ptah-git-'));
  try {
    const file = join(dir, process.platform === 'win32' ? 'git.exe' : 'git');
    writeFileSync(
      file,
      Buffer.from(
        process.platform === 'win32'
          ? '4d5a0000'
          : process.platform === 'darwin'
            ? 'cffaedfe'
            : '7f454c46',
        'hex',
      ),
    );
    chmodSync(file, 0o700);
    async function* stream() {
      yield Buffer.from('git version ' + version + '\n');
    }
    const resolver = gitExecutable({
      cwd: dir,
      env: { PATH: dir },
      lock: new GhUseLock(),
      processes: {
        start: () => ({
          stdout: stream(),
          stderr: stream(),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'confirmed',
        }),
        terminateAll: async () => 'confirmed',
        retryFenced: async () => 'confirmed',
      },
    });
    const result = await resolver.resolve({
      signal: new AbortController().signal,
    });
    expect(result.kind).toBe(kind);
    if (result.kind === 'ready')
      expect(result.guard.fileIdentities?.[0]).toMatchObject({
        path: file,
        realpath: realpathSync.native(file),
      });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
