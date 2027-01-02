/**
 * ElectronSaveDialog — `saveFile` tells a cancelled dialog from a failed write;
 * `showSaveAndWrite` keeps its older contract of a path or null. Each test
 * writes into its own temporary folder.
 */
jest.mock('electron', () => ({
  dialog: { showSaveDialog: jest.fn() },
}));
jest.mock('fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('fs/promises')>('fs/promises');
  return {
    ...actual,
    open: jest.fn(actual.open),
    writeFile: jest.fn(actual.writeFile),
  };
});

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { inspect } from 'node:util';
import { dialog } from 'electron';
import * as fsPromises from 'fs/promises';
import type { Logger } from '@ptah-extension/vscode-core';
import { ElectronSaveDialog } from './electron-save-dialog';

const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises');
const showSaveDialog = dialog.showSaveDialog as unknown as jest.Mock;
const open = jest.mocked(fsPromises.open);
const writeFile = jest.mocked(fsPromises.writeFile);

const itOnPosix = process.platform === 'win32' ? it.skip : it;

const OPTIONS = {
  defaultFilename: 'handbook.json',
  filters: { JSON: ['json'] },
  title: 'Export',
  content: Buffer.from('{"author":"dev"}', 'utf8'),
};

describe('ElectronSaveDialog', () => {
  let folder: string;
  let target: string;
  let logger: { info: jest.Mock; error: jest.Mock };
  let provider: ElectronSaveDialog;

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-save-dialog-'));
    target = path.join(folder, OPTIONS.defaultFilename);
    showSaveDialog
      .mockReset()
      .mockResolvedValue({ canceled: false, filePath: target });
    open.mockReset().mockImplementation(actual.open);
    writeFile.mockReset().mockImplementation(actual.writeFile);
    logger = { info: jest.fn(), error: jest.fn() };
    provider = new ElectronSaveDialog(logger as unknown as Logger);
  });

  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  /** Two bytes reach the disk, then the write throws `failure`. */
  function failWriteHalfway(failure: Error): void {
    open.mockImplementationOnce(async (...args) => {
      const handle = await actual.open(...args);
      handle.writeFile = async () => {
        await handle.write(OPTIONS.content, 0, 2);
        throw failure;
      };
      return handle;
    });
    writeFile.mockImplementationOnce(async (file) => {
      await actual.writeFile(file, OPTIONS.content.subarray(0, 2));
      throw failure;
    });
  }

  it('writes the content to the chosen path and reports it as saved', async () => {
    fs.writeFileSync(target, 'the previous file');

    expect(await provider.saveFile(OPTIONS)).toEqual({
      status: 'saved',
      path: target,
    });
    expect(showSaveDialog).toHaveBeenCalledWith({
      title: 'Export',
      defaultPath: 'handbook.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    expect(fs.readFileSync(target)).toEqual(OPTIONS.content);
    expect(fs.readdirSync(folder)).toEqual(['handbook.json']);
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

  it.each([
    { canceled: true, filePath: '' },
    { canceled: false, filePath: '' },
  ])('reports %j as cancelled and writes nothing', async (answer) => {
    showSaveDialog.mockResolvedValue(answer);

    expect(await provider.saveFile(OPTIONS)).toEqual({ status: 'cancelled' });
    expect(fs.readdirSync(folder)).toEqual([]);
    expect(open).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('keeps the previous file when the write fails halfway', async () => {
    fs.writeFileSync(target, 'the previous file');
    failWriteHalfway(new Error('ENOSPC: no space left on device'));

    expect(await provider.saveFile(OPTIONS)).toEqual({ status: 'failed' });

    expect(fs.readFileSync(target, 'utf8')).toBe('the previous file');
    expect(fs.readdirSync(folder)).toEqual(['handbook.json']);
  });

  /** `inspect` also prints the message of an Error, which JSON drops. */
  function logged(): string {
    return inspect([logger.info.mock.calls, logger.error.mock.calls], {
      depth: null,
    });
  }

  it('reports a write error as failed and logs its code once, without the path', async () => {
    failWriteHalfway(
      Object.assign(new Error(`EACCES: permission denied, open '${target}'`), {
        code: 'EACCES',
      }),
    );

    expect(await provider.saveFile(OPTIONS)).toEqual({ status: 'failed' });
    expect(logged()).not.toContain(path.basename(folder));
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.error.mock.calls).toEqual([
      ['[ElectronSaveDialog] Failed to save file', { code: 'EACCES' }],
    ]);
  });

  it('logs no code for an error whose code is not a string', async () => {
    failWriteHalfway(Object.assign(new Error('failed'), { code: { target } }));

    expect(await provider.saveFile(OPTIONS)).toEqual({ status: 'failed' });
    expect(logger.error.mock.calls).toEqual([
      ['[ElectronSaveDialog] Failed to save file', { code: undefined }],
    ]);
  });

  it('logs a saved file without its path', async () => {
    expect((await provider.saveFile(OPTIONS)).status).toBe('saved');

    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logged()).not.toContain(path.basename(folder));
    expect(logged()).not.toContain(OPTIONS.defaultFilename);
  });

  it('showSaveAndWrite returns the path of a saved file', async () => {
    expect(await provider.showSaveAndWrite(OPTIONS)).toBe(target);
  });

  it('showSaveAndWrite returns null for a cancelled dialog and a failed write', async () => {
    showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' });
    expect(await provider.showSaveAndWrite(OPTIONS)).toBeNull();
    expect(logger.error).not.toHaveBeenCalled();

    failWriteHalfway(new Error('EACCES'));
    expect(await provider.showSaveAndWrite(OPTIONS)).toBeNull();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
