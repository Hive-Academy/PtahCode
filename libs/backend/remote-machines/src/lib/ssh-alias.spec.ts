import {
  listSshAliases,
  resolveSshAlias,
  validateSshAlias,
  type RunSshCommand,
} from './ssh-alias';

it('rejects SSH option injection and invalid aliases', () => {
  for (const alias of ['-oProxyCommand=evil', '-host', 'a b', 'a/b', '*'])
    expect(() => validateSshAlias(alias)).toThrow();
  expect(validateSshAlias('host_1.example')).toBe('host_1.example');
});

it('returns no suggestions for a missing config and reports other read failures', async () => {
  const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
  const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
  await expect(
    listSshAliases(jest.fn().mockRejectedValue(missing)),
  ).resolves.toEqual([]);
  await expect(
    listSshAliases(jest.fn().mockRejectedValue(denied)),
  ).rejects.toBe(denied);
});

it.each([
  ['', null],
  ['proxyjump relay,other@[192.0.2.1]:222\n', 'relay,other@[192.0.2.1]:222'],
  ['proxyjump operator@[2001:db8::1]:2201\n', 'operator@[2001:db8::1]:2201'],
])(
  'resolves a typed alias through OpenSSH with its original config (%s)',
  async (config, proxyJump) => {
    const run = jest.fn<ReturnType<RunSshCommand>, Parameters<RunSshCommand>>(
      async () => ({
        status: 'exited',
        code: 0,
        stdout:
          'host manual-host\nuser alice\nhostname Actual.Example\nport 2200\n' +
          config,
        stderr: '',
      }),
    );
    const signal = new AbortController().signal;
    await expect(resolveSshAlias('manual-host', signal, run)).resolves.toEqual({
      alias: 'manual-host',
      host: 'actual.example',
      port: 2200,
      user: 'alice',
      proxyJump,
    });
    expect(run).toHaveBeenCalledWith('ssh', ['-G', '--', 'manual-host'], {
      signal,
    });
    run.mockClear();
    await expect(resolveSshAlias('-F', signal, run)).rejects.toThrow(
      'Invalid SSH alias',
    );
    expect(run).not.toHaveBeenCalled();
  },
);

it.each([
  'proxycommand shell-command\n',
  "proxyjump 'bad'\n",
  'proxyjump user@[::1]:65536\n',
  'proxyjump relay,,server\n',
  'proxyjump relay,unsafe/host\n',
])('rejects an unsupported effective route (%s)', async (config) => {
  const run: RunSshCommand = async () => ({
    status: 'exited',
    code: 0,
    stdout: 'user alice\nhostname actual.example\nport 22\n' + config,
    stderr: '',
  });
  await expect(
    resolveSshAlias('manual-host', undefined, run),
  ).rejects.toMatchObject({
    reason: 'invalid-route',
  });
});

it('lists concrete Host aliases', async () => {
  const read = jest.fn(
    async () => 'Host dev *.example test-2\nHost ? one\nHostName ignored\n',
  );
  expect(await listSshAliases(read, '/home/test')).toEqual([
    'dev',
    'test-2',
    'one',
  ]);
  expect(read).toHaveBeenCalledWith('/home/test/.ssh/config', 'utf8');
});
