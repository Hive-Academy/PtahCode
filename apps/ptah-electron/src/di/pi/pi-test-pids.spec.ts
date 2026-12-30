import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitForPidFile } from './pi-test-pids';

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

describe('waitForPidFile', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pi-test-pids-'));
    file = join(dir, 'job.pid');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('does not resolve while the file is empty, then returns the pid written', async () => {
    writeFileSync(file, '');
    let settled = false;
    const result = waitForPidFile(file).finally(() => {
      settled = true;
    });
    await tick();
    await tick();
    expect(settled).toBe(false);
    writeFileSync(file, String(12345));
    await expect(result).resolves.toBe(12345);
  });

  it('accepts whitespace and a newline around the pid', async () => {
    writeFileSync(file, '  777\n');
    await expect(waitForPidFile(file)).resolves.toBe(777);
  });

  it.each(['0', '1', 'abc', '12abc', ''])(
    'rejects when the file only holds %j',
    async (text) => {
      writeFileSync(file, text);
      await expect(
        waitForPidFile(file, { attempts: 5, intervalMs: 1 }),
      ).rejects.toThrow('Timed out waiting for a pid in ' + file);
    },
  );

  it('rejects when the file is missing', async () => {
    await expect(
      waitForPidFile(file, { attempts: 5, intervalMs: 1 }),
    ).rejects.toThrow('Timed out waiting for a pid in ' + file);
  });

  it('retries when the path cannot be read as a file', async () => {
    await expect(
      waitForPidFile(dir, { attempts: 3, intervalMs: 1 }),
    ).rejects.toThrow('Timed out waiting for a pid in ' + dir);
  });
});
