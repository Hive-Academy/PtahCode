import { atomicWrite } from './atomic-file';
function fixture(fail?: string) {
  const calls: string[] = [];
  const step = (name: string) => {
    calls.push(name);
    if (fail === name) throw Error(name);
  };
  const io = {
    open: jest.fn(async (_path: string, flags: string, _mode?: number) => {
      const target = flags === 'wx' ? 'file' : 'dir';
      step('open ' + target);
      return {
        writeFile: async () => step('write'),
        sync: async () => step('sync ' + target),
        close: async () => step('close ' + target),
      };
    }),
    rename: jest.fn(async () => step('rename')),
    unlink: jest.fn(async () => step('unlink')),
  };
  return { calls, io };
}
it.each(['linux', 'win32'] as const)(
  'flushes and replaces in order on %s',
  async (platform) => {
    const { calls, io } = fixture();
    expect(await atomicWrite('devices', 'data', io, platform)).toEqual({
      ok: true,
    });
    expect(io.open).toHaveBeenCalledWith(
      expect.stringMatching(/^devices[.].+[.]tmp$/),
      'wx',
      0o600,
    );
    expect(calls).toEqual([
      'open file',
      'write',
      'sync file',
      'close file',
      'rename',
      ...(platform === 'linux' ? ['open dir', 'sync dir', 'close dir'] : []),
    ]);
  },
);
it.each(['open file', 'write', 'sync file', 'close file', 'rename'])(
  'handles %s failure before rename',
  async (fail) => {
    const { io } = fixture(fail);
    expect(await atomicWrite('devices', 'data', io, 'linux')).toEqual({
      ok: false,
      stage: 'before-rename',
    });
    if (fail === 'open file') expect(io.unlink).not.toHaveBeenCalled();
    else expect(io.unlink).toHaveBeenCalledWith(io.open.mock.calls[0][0]);
    if (fail !== 'rename') expect(io.rename).not.toHaveBeenCalled();
  },
);
it('leaves the new file in place on uncertain durability', async () => {
  const { io } = fixture('sync dir');
  expect(await atomicWrite('devices', 'data', io, 'linux')).toEqual({
    ok: false,
    stage: 'after-rename',
  });
  expect(io.rename).toHaveBeenCalledTimes(1);
  expect(io.unlink).not.toHaveBeenCalled();
});
