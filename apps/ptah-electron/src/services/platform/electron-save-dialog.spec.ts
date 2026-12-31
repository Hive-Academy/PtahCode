/**
 * ElectronSaveDialog — `saveFile` tells a cancelled dialog from a failed write;
 * `showSaveAndWrite` keeps its older contract of a path or null.
 */
jest.mock('electron', () => ({
  dialog: { showSaveDialog: jest.fn() },
}));
jest.mock('fs/promises', () => ({ writeFile: jest.fn() }));

import { dialog } from 'electron';
import * as fs from 'fs/promises';
import type { Logger } from '@ptah-extension/vscode-core';
import { ElectronSaveDialog } from './electron-save-dialog';

const showSaveDialog = dialog.showSaveDialog as unknown as jest.Mock;
const writeFile = fs.writeFile as unknown as jest.Mock;

const FILE_PATH = '/home/dev/out/handbook.json';
const OPTIONS = {
  defaultFilename: 'handbook.json',
  filters: { JSON: ['json'] },
  title: 'Export',
  content: Buffer.from('{}', 'utf8'),
};

describe('ElectronSaveDialog', () => {
  let logger: { info: jest.Mock; error: jest.Mock };
  let provider: ElectronSaveDialog;

  beforeEach(() => {
    showSaveDialog
      .mockReset()
      .mockResolvedValue({ canceled: false, filePath: FILE_PATH });
    writeFile.mockReset().mockResolvedValue(undefined);
    logger = { info: jest.fn(), error: jest.fn() };
    provider = new ElectronSaveDialog(logger as unknown as Logger);
  });

  it('writes the content to the chosen path and reports it as saved', async () => {
    expect(await provider.saveFile(OPTIONS)).toEqual({
      status: 'saved',
      path: FILE_PATH,
    });
    expect(showSaveDialog).toHaveBeenCalledWith({
      title: 'Export',
      defaultPath: 'handbook.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    expect(writeFile).toHaveBeenCalledWith(FILE_PATH, OPTIONS.content);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    { canceled: true, filePath: '' },
    { canceled: false, filePath: '' },
  ])('reports %j as cancelled and writes nothing', async (answer) => {
    showSaveDialog.mockResolvedValue(answer);

    expect(await provider.saveFile(OPTIONS)).toEqual({ status: 'cancelled' });
    expect(writeFile).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('reports a write error as failed and logs it once', async () => {
    writeFile.mockRejectedValue(new Error('ENOSPC: no space left on device'));

    expect(await provider.saveFile(OPTIONS)).toEqual({ status: 'failed' });
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      '[ElectronSaveDialog] Failed to save file',
      { error: 'ENOSPC: no space left on device' },
    );
  });

  it('showSaveAndWrite returns the path of a saved file', async () => {
    expect(await provider.showSaveAndWrite(OPTIONS)).toBe(FILE_PATH);
  });

  it('showSaveAndWrite returns null for a cancelled dialog and a failed write', async () => {
    showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' });
    expect(await provider.showSaveAndWrite(OPTIONS)).toBeNull();
    expect(logger.error).not.toHaveBeenCalled();

    writeFile.mockRejectedValue(new Error('EACCES'));
    expect(await provider.showSaveAndWrite(OPTIONS)).toBeNull();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
