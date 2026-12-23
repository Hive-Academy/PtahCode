import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ownedBashOperations } from './pi-worker-shells';

const run = promisify(execFile);

(process.platform === 'win32' ? it.skip : it)(
  'keeps the FIFO reader out of the user command children',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-reader-spec-'));
    const owner = 'reader-regression';
    try {
      const operations = ownedBashOperations(
        {
          async exec(command, cwd) {
            const { stdout } = await run('/bin/sh', ['-c', command], {
              cwd,
              timeout: 3000,
              windowsHide: true,
            });
            return { exitCode: 0, output: stdout };
          },
        },
        owner,
        root,
      );
      // Inspect from inside the exec'd command. A reader parented here would
      // make waitpid(-1) wait for the release that only follows this return.
      const script = `
        const { execFileSync } = require('node:child_process');
        const table = execFileSync('/bin/ps', ['-Aww', '-o', 'pid=,ppid=,args='], { encoding: 'utf8', windowsHide: true });
        const reader = table.split('\\n').find(line => line.includes('ptah-pi/${owner}/') && /IFS= read/.test(line) && !line.includes('const table'));
        if (!reader) throw Error('missing reader');
        if (Number(reader.trim().split(/\\s+/)[1]) === process.pid) throw Error('reader is a child');
        console.log('reader independent');
      `;
      const command = `exec '${process.execPath.replaceAll("'", "'\\''")}' -e '${script.replaceAll("'", "'\\''")}'`;
      await expect(
        operations.exec(command, root, { onData: () => undefined }),
      ).resolves.toMatchObject({ exitCode: 0, output: 'reader independent\n' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
