import {
  buildArgs,
  findTailscale,
  manualServeCommand,
  type TailscaleCommand,
} from './tailscale-cli';

const target = 'http://127.0.0.1:47811';
const addArgv = ['serve', '--bg', '--https=47812', target];
const record = {
  path: '/',
  dnsName: 'node.ts.net',
  cliPath: '/bin/tailscale',
  state: 'applied',
  updatedAt: 0,
  generation: 1,
  tailnetPort: 47812,
  target,
  addArgv,
} as const;
const add = {
  kind: 'serve-add',
  localPort: 47811,
  tailnetPort: 47812,
} as const;

it('emits only the five permitted argv forms', () => {
  const commands: [TailscaleCommand, string[]][] = [
    [{ kind: 'version' }, ['version']],
    [{ kind: 'status' }, ['status', '--json']],
    [{ kind: 'serve-status' }, ['serve', 'status', '--json']],
    [add, addArgv],
    [{ kind: 'serve-off', record }, [...addArgv, 'off']],
  ];
  for (const [command, expected] of commands) {
    expect(buildArgs(command)).toEqual(expected);
    expect(buildArgs(command).join(' ')).not.toContain('funnel');
  }
  expect(manualServeCommand(47812, 47811)).toBe(
    'tailscale serve --bg --https=47812 ' + target,
  );
  expect(() =>
    buildArgs({ kind: 'funnel' } as unknown as TailscaleCommand),
  ).toThrow();
});

it('round trips varying ports and rejects changes at every stored argument', () => {
  for (const port of [1, 80, 443, 47812, 65535]) {
    const argv = buildArgs({ ...add, tailnetPort: port });
    const stored = { ...record, tailnetPort: port, addArgv: argv };
    expect(buildArgs({ kind: 'serve-off', record: stored })).toEqual([
      ...argv,
      'off',
    ]);
    for (let index = 0; index <= argv.length; index++) {
      const changed = [...argv];
      changed[index] = 'funnel';
      expect(() =>
        buildArgs({
          kind: 'serve-off',
          record: { ...stored, addArgv: changed },
        }),
      ).toThrow();
    }
  }
  expect(() =>
    buildArgs({
      kind: 'serve-off',
      record: { ...record, target: target + '/other' },
    }),
  ).toThrow();
});
it.each([0, -1, 65536, NaN, Infinity, 1.5, '1; whoami', '--help'])(
  'refuses invalid port %s',
  (value) => {
    expect(() => buildArgs({ ...add, localPort: value as number })).toThrow();
    expect(() => buildArgs({ ...add, tailnetPort: value as number })).toThrow();
  },
);

const runFile = jest.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
it.each([
  ['darwin', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'],
  ['darwin', '/opt/homebrew/bin/tailscale'],
  ['darwin', '/usr/local/bin/tailscale'],
  ['linux', '/usr/bin/tailscale'],
  ['linux', '/usr/sbin/tailscale'],
  ['linux', '/usr/local/bin/tailscale'],
  ['linux', '/snap/bin/tailscale'],
  ['win32', 'D:\\Apps\\Tailscale\\tailscale.exe'],
] as const)('locates a regular file on %s at %s', async (platform, path) => {
  const cli = await findTailscale({
    platform,
    env: { ProgramFiles: 'D:\\Apps' },
    lookup: async () => './tailscale',
    isFile: async (candidate) => candidate === path,
    runFile,
  });
  expect(cli?.path).toBe(path);
});
it('prefers the absolute PATH result and enforces execFile limits with a minimal environment', async () => {
  const path = '/opt/ts/bin/tailscale';
  const cli = await findTailscale({
    platform: 'linux',
    env: { HOME: '/home/a', SECRET: 'secret' },
    lookup: async () => path,
    isFile: async () => true,
    runFile,
  });
  await cli?.run(add);
  expect(runFile).toHaveBeenCalledWith(path, addArgv, {
    shell: false,
    timeout: 5000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    encoding: 'utf8',
    killSignal: 'SIGKILL',
    env: { HOME: '/home/a' },
  });
});
it('never selects relative paths, missing files or directories', async () => {
  const isFile = jest.fn(async (path: string) => {
    if (path === '/usr/bin/tailscale') throw Error('missing');
    return false;
  });
  expect(
    await findTailscale({
      platform: 'linux',
      lookup: async () => 'tailscale',
      isFile,
      runFile,
    }),
  ).toBeNull();
  expect(isFile).not.toHaveBeenCalledWith('tailscale');
});
