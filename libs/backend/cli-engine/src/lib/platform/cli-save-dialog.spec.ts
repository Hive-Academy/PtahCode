/**
 * CliSaveDialog — writes into the current working directory, which each test
 * points at its own temporary folder.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CliSaveDialog } from './cli-save-dialog';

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

  it('writes the content to the working directory and reports it as saved', async () => {
    expect(await provider.saveFile(OPTIONS)).toEqual({
      status: 'saved',
      path: target,
    });
    expect(fs.readFileSync(target)).toEqual(OPTIONS.content);
    expect(logger.error).not.toHaveBeenCalled();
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
