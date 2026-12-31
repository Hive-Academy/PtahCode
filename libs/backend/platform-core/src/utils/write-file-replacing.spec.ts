import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fsPromises from 'fs/promises';
import { writeFileReplacing } from './write-file-replacing';

jest.mock('fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('fs/promises')>('fs/promises');
  return {
    ...actual,
    open: jest.fn(actual.open),
    rename: jest.fn(actual.rename),
  };
});

const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises');
const open = jest.mocked(fsPromises.open);
const rename = jest.mocked(fsPromises.rename);

const OLD = Buffer.from('the previous file', 'utf8');
const NEW = Buffer.from('the new content', 'utf8');
const itOnPosix = process.platform === 'win32' ? it.skip : it;

describe('writeFileReplacing', () => {
  let folder: string;
  let target: string;

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'write-file-replacing-'));
    target = path.join(folder, 'handbook.json');
    open.mockReset().mockImplementation(actual.open);
    rename.mockReset().mockImplementation(actual.rename);
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('creates a new file and leaves nothing else in the folder', async () => {
    await writeFileReplacing(target, NEW);

    expect(fs.readFileSync(target)).toEqual(NEW);
    expect(fs.readdirSync(folder)).toEqual(['handbook.json']);
  });

  it('replaces the previous file through an exclusive file in the same folder', async () => {
    fs.writeFileSync(target, OLD);

    await writeFileReplacing(target, NEW);

    expect(fs.readFileSync(target)).toEqual(NEW);
    expect(fs.readdirSync(folder)).toEqual(['handbook.json']);
    expect(open).toHaveBeenCalledTimes(1);
    const [temporary, flag, mode] = open.mock.calls[0];
    expect(path.dirname(String(temporary))).toBe(folder);
    expect(temporary).not.toBe(target);
    expect([flag, mode]).toEqual(['wx', 0o600]);
  });

  it('keeps the previous file when the write fails halfway', async () => {
    fs.writeFileSync(target, OLD);
    const failure = new Error('no space left on device');
    open.mockImplementation(async (...args) => {
      const handle = await actual.open(...args);
      handle.writeFile = async () => {
        await handle.write(NEW, 0, 2);
        throw failure;
      };
      return handle;
    });

    await expect(writeFileReplacing(target, NEW)).rejects.toBe(failure);

    expect(fs.readFileSync(target)).toEqual(OLD);
    expect(fs.readdirSync(folder)).toEqual(['handbook.json']);
  });

  it('keeps the previous file when the replacement fails', async () => {
    fs.writeFileSync(target, OLD);
    const failure = new Error('operation not permitted');
    rename.mockRejectedValue(failure);

    await expect(writeFileReplacing(target, NEW)).rejects.toBe(failure);

    expect(fs.readFileSync(target)).toEqual(OLD);
    expect(fs.readdirSync(folder)).toEqual(['handbook.json']);
  });

  it('removes the temporary file when a folder has the target name', async () => {
    fs.mkdirSync(target);

    await expect(writeFileReplacing(target, NEW)).rejects.toThrow();

    expect(fs.readdirSync(folder)).toEqual(['handbook.json']);
    expect(fs.statSync(target).isDirectory()).toBe(true);
  });

  itOnPosix('replaces a symlink and leaves its target file as is', async () => {
    const linked = path.join(folder, 'linked.txt');
    fs.writeFileSync(linked, OLD);
    fs.symlinkSync(linked, target);

    await writeFileReplacing(target, NEW);

    expect(fs.readFileSync(linked)).toEqual(OLD);
    expect(fs.lstatSync(target).isFile()).toBe(true);
    expect(fs.readFileSync(target)).toEqual(NEW);
  });
  describe('the mode of the file', () => {
    const modeOf = (file: string) => fs.lstatSync(file).mode & 0o7777;

    /** Runs `body` with this umask, and restores the one the process had. */
    async function withUmask(mask: number, body: () => Promise<void>) {
      const previous = process.umask(mask);
      try {
        await body();
      } finally {
        process.umask(previous);
      }
    }

    itOnPosix('keeps the mode of the file it replaces', async () => {
      fs.writeFileSync(target, OLD);
      fs.chmodSync(target, 0o644);

      await writeFileReplacing(target, NEW);

      expect(modeOf(target)).toBe(0o644);
      expect(fs.readFileSync(target)).toEqual(NEW);
    });

    itOnPosix('keeps the execute bit and the group bits', async () => {
      fs.writeFileSync(target, OLD);
      fs.chmodSync(target, 0o754);

      await writeFileReplacing(target, NEW);

      expect(modeOf(target)).toBe(0o754);
    });

    itOnPosix(
      'keeps the mode of a file that is stricter than the default',
      async () => {
        fs.writeFileSync(target, OLD);
        fs.chmodSync(target, 0o600);

        await writeFileReplacing(target, NEW, { newFileMode: 0o644 });

        expect(modeOf(target)).toBe(0o600);
      },
    );

    itOnPosix('gives a new file the default of the process umask', async () => {
      await withUmask(0o027, async () => {
        await writeFileReplacing(target, NEW);
      });

      expect(modeOf(target)).toBe(0o640);
    });

    itOnPosix('gives a new private file the mode 0600', async () => {
      await withUmask(0o022, async () => {
        await writeFileReplacing(target, NEW, { newFileMode: 0o600 });
      });

      expect(modeOf(target)).toBe(0o600);
    });

    itOnPosix(
      'gives a file the new-file mode when only a symlink was there',
      async () => {
        const linked = path.join(folder, 'linked.txt');
        fs.writeFileSync(linked, OLD);
        fs.chmodSync(linked, 0o755);
        fs.symlinkSync(linked, target);

        await withUmask(0o022, async () => {
          await writeFileReplacing(target, NEW);
        });

        expect(modeOf(target)).toBe(0o644);
        expect(modeOf(linked)).toBe(0o755);
      },
    );

    itOnPosix('does not widen the mode of the temporary file', async () => {
      let during: number | null = null;
      open.mockImplementation(async (...args) => {
        const handle = await actual.open(...args);
        during = (await handle.stat()).mode & 0o7777;
        return handle;
      });

      await writeFileReplacing(target, NEW, { newFileMode: 0o666 });

      expect(during).toBe(0o600);
    });
  });
});
