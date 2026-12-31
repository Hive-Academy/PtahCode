/**
 * CliSaveDialog — writes into the current working directory, which each test
 * points at its own temporary folder.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fsPromises from 'fs/promises';
import { CliSaveDialog } from './cli-save-dialog';

jest.mock('fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('fs/promises')>('fs/promises');
  return {
    ...actual,
    open: jest.fn(actual.open),
    writeFile: jest.fn(actual.writeFile),
  };
});

const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises');
const itOnPosix = process.platform === 'win32' ? it.skip : it;

const OPTIONS = {
  defaultFilename: 'handbook.json',
  filters: { JSON: ['json'] },
  title: 'Export',
  content: Buffer.from('{"author":"dev"}', 'utf8'),
};

describe('CliSaveDialog', () => {
  let folder: string;
  let target: string;
  let logger: { error: jest.Mock };
  let provider: CliSaveDialog;

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-save-dialog-'));
    target = path.join(folder, OPTIONS.defaultFilename);
    jest.spyOn(process, 'cwd').mockReturnValue(folder);
    jest.mocked(fsPromises.open).mockReset().mockImplementation(actual.open);
    jest
      .mocked(fsPromises.writeFile)
      .mockReset()
      .mockImplementation(actual.writeFile);
    logger = { error: jest.fn() };
    provider = new CliSaveDialog(logger);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  /** A folder at the target path fails the write on every system and user. */
  function blockTarget(): void {
    fs.mkdirSync(target);
  }

  /** Two bytes reach the disk, then the disk is full. */
  function failWriteHalfway(): void {
    const failure = Object.assign(new Error('no space'), { code: 'ENOSPC' });
    jest.mocked(fsPromises.open).mockImplementationOnce(async (...args) => {
      const handle = await actual.open(...args);
      handle.writeFile = async () => {
        await handle.write(OPTIONS.content, 0, 2);
        throw failure;
      };
      return handle;
    });
    jest.mocked(fsPromises.writeFile).mockImplementationOnce(async (file) => {
      await actual.writeFile(file, OPTIONS.content.subarray(0, 2));
      throw failure;
    });
  }

  it('writes the content to the working directory and reports it as saved', async () => {
    expect(await provider.saveFile(OPTIONS)).toEqual({
      status: 'saved',
      path: target,
    });
    expect(fs.readFileSync(target)).toEqual(OPTIONS.content);
    expect(logger.error).not.toHaveBeenCalled();
  });

  describe('the mode of the saved file', () => {
    const modeOf = (file: string) => fs.statSync(file).mode & 0o7777;

    itOnPosix('keeps the mode of the file it replaces', async () => {
      fs.writeFileSync(target, 'the previous file');
      fs.chmodSync(target, 0o755);

      await provider.saveFile({ ...OPTIONS, private: true });

      expect(modeOf(target)).toBe(0o755);
    });

    itOnPosix('gives a new file the default of the umask', async () => {
      const previous = process.umask(0o027);
      try {
        await provider.saveFile(OPTIONS);
      } finally {
        process.umask(previous);
      }

      expect(modeOf(target)).toBe(0o640);
    });

    itOnPosix('gives a new private file the mode 0600', async () => {
      const previous = process.umask(0o022);
      try {
        await provider.saveFile({ ...OPTIONS, private: true });
      } finally {
        process.umask(previous);
      }

      expect(modeOf(target)).toBe(0o600);
    });
  });

  it('keeps only the file name, so a path cannot leave the directory', async () => {
    const result = await provider.saveFile({
      ...OPTIONS,
      defaultFilename: '../elsewhere/handbook.json',
    });

    expect(result).toEqual({ status: 'saved', path: target });
    expect(fs.readdirSync(folder)).toEqual(['handbook.json']);
  });

  it('reports a write error as failed and logs its code once, without the path', async () => {
    blockTarget();

    expect(await provider.saveFile(OPTIONS)).toEqual({ status: 'failed' });
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      '[CliSaveDialog] Could not write the file',
      { code: expect.any(String), errorName: expect.any(String) },
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(folder);
  });

  it('keeps the previous file when the write fails halfway', async () => {
    fs.writeFileSync(target, 'the previous file');
    failWriteHalfway();

    expect(await provider.saveFile(OPTIONS)).toEqual({ status: 'failed' });

    expect(fs.readFileSync(target, 'utf8')).toBe('the previous file');
    expect(fs.readdirSync(folder)).toEqual(['handbook.json']);
  });

  itOnPosix('replaces a symlink and leaves its target file as is', async () => {
    const linked = path.join(folder, 'linked.txt');
    fs.writeFileSync(linked, 'the linked file');
    fs.symlinkSync(linked, target);

    expect(await provider.saveFile(OPTIONS)).toEqual({
      status: 'saved',
      path: target,
    });

    expect(fs.readFileSync(linked, 'utf8')).toBe('the linked file');
    expect(fs.lstatSync(target).isFile()).toBe(true);
    expect(fs.readFileSync(target)).toEqual(OPTIONS.content);
  });

  it.each(['', '..'])(
    'reports the file name %j as failed and writes nothing',
    async (defaultFilename) => {
      expect(await provider.saveFile({ ...OPTIONS, defaultFilename })).toEqual({
        status: 'failed',
      });
      expect(fs.readdirSync(folder)).toEqual([]);
      expect(logger.error).not.toHaveBeenCalled();
    },
  );

  it('showSaveAndWrite returns the path of a saved file', async () => {
    expect(await provider.showSaveAndWrite(OPTIONS)).toBe(target);
  });

  it('showSaveAndWrite returns null when the write fails', async () => {
    blockTarget();

    expect(await provider.showSaveAndWrite(OPTIONS)).toBeNull();
  });
});
