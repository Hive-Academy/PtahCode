import { mkdtempSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeWhenReleased } from './pi-test-cleanup';

function fail(code: string): never {
  throw Object.assign(new Error(`${code}, refused`), { code });
}

describe('removeWhenReleased', () => {
  it('deletes a directory with its files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-test-cleanup-'));
    writeFileSync(join(dir, 'a.txt'), 'a');
    await removeWhenReleased(dir);
    expect(existsSync(dir)).toBe(false);
  });

  it.each(['EPERM', 'EBUSY', 'ENOTEMPTY'])(
    'tries again after %s until the directory is released',
    async (code) => {
      let refusals = 3;
      const remove = jest.fn(() => {
        if (refusals-- > 0) fail(code);
      });
      await removeWhenReleased('x', { remove, intervalMs: 1 });
      expect(remove).toHaveBeenCalledTimes(4);
    },
  );

  it('throws the last error when the directory stays held past the deadline', async () => {
    let attempts = 0;
    const remove = jest.fn(() => {
      attempts++;
      throw Object.assign(new Error(`EPERM, attempt ${attempts}`), {
        code: 'EPERM',
      });
    });
    const error = await removeWhenReleased('x', {
      remove,
      intervalMs: 1,
      deadlineMs: 100,
    }).catch((caught: unknown) => caught);
    expect(attempts).toBeGreaterThan(1);
    expect(error).toMatchObject({
      code: 'EPERM',
      message: `EPERM, attempt ${attempts}`,
    });
  });

  it.each(['EACCES', 'EIO'])(
    'throws %s at once, without a retry',
    async (code) => {
      const remove = jest.fn(() => fail(code));
      await expect(
        removeWhenReleased('x', { remove, intervalMs: 1 }),
      ).rejects.toMatchObject({ code });
      expect(remove).toHaveBeenCalledTimes(1);
    },
  );

  it('throws an error without a code at once', async () => {
    const remove = jest.fn(() => {
      throw new Error('boom');
    });
    await expect(removeWhenReleased('x', { remove })).rejects.toThrow('boom');
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
