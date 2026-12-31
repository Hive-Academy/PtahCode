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
});
