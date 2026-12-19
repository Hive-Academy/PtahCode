import { EventEmitter } from 'node:events';
import { openSignInWindow } from './browser-sign-in-window';

function setup(event: 'spawn' | 'error') {
  const child = Object.assign(new EventEmitter(), { unref: jest.fn() });
  const spawn = jest.fn(
    (_command: string, _args: readonly string[], _options: object) => {
      setImmediate(() => child.emit(event, new Error('ENOENT')));
      return child as never;
    },
  );
  const findChrome = jest.fn(async () => '/found/chrome');
  return { child, deps: { spawn, findChrome } };
}

describe('openSignInWindow', () => {
  it('starts a plain Chrome that nobody can control', async () => {
    const { child, deps } = setup('spawn');
    const window = await openSignInWindow(
      { chromePath: '/opt/chrome', userDataDir: '/data/work' },
      deps,
    );
    expect(deps.spawn).toHaveBeenCalledWith(
      '/opt/chrome',
      [
        '--user-data-dir=/data/work',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-sync',
      ],
      { detached: true, stdio: 'ignore', windowsHide: false },
    );
    expect(deps.findChrome).not.toHaveBeenCalled();
    expect(child.unref).toHaveBeenCalled();

    const closed = jest.fn();
    void window.closed.then(closed);
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).not.toHaveBeenCalled();
    child.emit('exit', 0);
    await window.closed;
  });

  it('finds Chrome when no path is set', async () => {
    const { deps } = setup('spawn');
    await openSignInWindow({ chromePath: '', userDataDir: '/data/work' }, deps);
    expect(deps.spawn.mock.calls[0][0]).toBe('/found/chrome');
  });

  it('rejects when Chrome does not start', async () => {
    const { deps } = setup('error');
    await expect(
      openSignInWindow({ chromePath: '/no', userDataDir: '/d' }, deps),
    ).rejects.toThrow('ENOENT');
  });
});
