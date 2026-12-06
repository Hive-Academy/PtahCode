import { join } from 'node:path';

import { CLI_DEBUG_DIR_ENV, resolveCliDebugFile } from './cli-debug-file';

describe('resolveCliDebugFile', () => {
  it('is off unless the directory option is set', () => {
    const mkdir = jest.fn();
    expect(resolveCliDebugFile({}, 'tab', 1, mkdir)).toBeUndefined();
    expect(resolveCliDebugFile({ [CLI_DEBUG_DIR_ENV]: '  ' }, 'tab', 1, mkdir)).toBeUndefined();
    expect(mkdir).not.toHaveBeenCalled();
  });

  it('creates the directory and names one file per process with a safe tab id', () => {
    const mkdir = jest.fn();
    const dir = join('logs', 'cli');
    expect(resolveCliDebugFile({ [CLI_DEBUG_DIR_ENV]: dir }, 'tab/../x:y', 42, mkdir)).toBe(
      join(dir, 'claude-cli-tab_.._x_y-42.log'),
    );
    expect(mkdir).toHaveBeenCalledWith(dir, { recursive: true, mode: 0o700 });
  });

  it('runs without a debug log when the directory cannot be created', () => {
    const mkdir = jest.fn(() => {
      throw new Error('EACCES');
    });
    expect(resolveCliDebugFile({ [CLI_DEBUG_DIR_ENV]: 'nope' }, 'tab', 1, mkdir)).toBeUndefined();
  });
});
