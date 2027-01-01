import { promisify } from 'node:util';

const mockExecFile = jest.fn();

jest.mock('node:child_process', () => ({
  // `promisify(execFile)` in the module under test takes this custom form.
  execFile: Object.assign(() => undefined, {
    [promisify.custom]: (...args: unknown[]) => mockExecFile(...args),
  }),
}));

import {
  readProcessStartTime,
  resetOwnProcessStartTimeForTests,
} from './process-start-time';

const platform = Object.getOwnPropertyDescriptor(process, 'platform');

/** A PowerShell probe that prints these ticks. */
const ticks = (value: string) => Promise.resolve({ stdout: `${value}\r\n` });
const timedOut = () => Promise.reject(new Error('Command timed out'));

describe('readProcessStartTime on Windows', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    mockExecFile.mockReset();
    resetOwnProcessStartTimeForTests();
  });
  afterAll(() => {
    if (platform) Object.defineProperty(process, 'platform', platform);
  });

  it('reads the start time of this process once', async () => {
    mockExecFile.mockImplementation(() => ticks('639000000000000001'));
    await expect(readProcessStartTime(process.pid)).resolves.toBe(
      'win32:639000000000000001',
    );
    await expect(readProcessStartTime(process.pid)).resolves.toBe(
      'win32:639000000000000001',
    );
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it('shares one read between calls that arrive together', async () => {
    mockExecFile.mockImplementation(() => ticks('639000000000000002'));
    const all = await Promise.all([
      readProcessStartTime(process.pid),
      readProcessStartTime(process.pid),
      readProcessStartTime(process.pid),
    ]);
    expect(all).toEqual(Array(3).fill('win32:639000000000000002'));
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it('reads again once after a failed read', async () => {
    mockExecFile
      .mockImplementationOnce(timedOut)
      .mockImplementationOnce(() => ticks('639000000000000003'));
    await expect(readProcessStartTime(process.pid)).resolves.toBe(
      'win32:639000000000000003',
    );
    expect(mockExecFile).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failure: the next call reads again', async () => {
    mockExecFile
      .mockImplementationOnce(timedOut)
      .mockImplementationOnce(timedOut)
      .mockImplementationOnce(() => ticks('639000000000000004'));
    await expect(readProcessStartTime(process.pid)).resolves.toBeUndefined();
    expect(mockExecFile).toHaveBeenCalledTimes(2);
    await expect(readProcessStartTime(process.pid)).resolves.toBe(
      'win32:639000000000000004',
    );
    expect(mockExecFile).toHaveBeenCalledTimes(3);
  });

  it('reads the start time of another process every time, without a retry', async () => {
    mockExecFile.mockImplementation(() => ticks('639000000000000005'));
    await readProcessStartTime(process.pid + 1);
    await readProcessStartTime(process.pid + 1);
    expect(mockExecFile).toHaveBeenCalledTimes(2);

    mockExecFile.mockReset();
    mockExecFile.mockImplementation(timedOut);
    await expect(
      readProcessStartTime(process.pid + 1),
    ).resolves.toBeUndefined();
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it.each([0, -1, 1.5, Number.NaN])(
    'returns undefined for pid %s',
    async (pid) => {
      await expect(readProcessStartTime(pid)).resolves.toBeUndefined();
      expect(mockExecFile).not.toHaveBeenCalled();
    },
  );
});
