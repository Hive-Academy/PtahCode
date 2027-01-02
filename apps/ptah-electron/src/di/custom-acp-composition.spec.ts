import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { CustomAcpAgentEntrySchema } from '@ptah-extension/shared';
import {
  CUSTOM_ACP_SHELL_COMMAND_MESSAGE,
  createCustomAcpBackgroundUse,
  createElectronCustomAcpAgentsPort,
  customAcpCommandPreparer,
  resolveCustomAcpCommand,
  type CustomAcpCommandHost,
} from './custom-acp-composition';

describe('custom ACP agent command lookup', () => {
  const previousPath = process.env['PATH'];
  const name = process.platform === 'win32' ? 'my-agent.exe' : 'my-agent';
  let dir: string;
  let agent: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'ptah-custom-acp-'));
    agent = join(dir, name);
    writeFileSync(agent, '');
    chmodSync(agent, 0o755);
    writeFileSync(join(dir, 'notes.txt'), '', { mode: 0o644 });
    process.env['PATH'] = [dir, previousPath].join(delimiter);
  });
  afterAll(() => {
    if (previousPath === undefined) delete process.env['PATH'];
    else process.env['PATH'] = previousPath;
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds a bare name on PATH and accepts an absolute executable', async () => {
    expect(await resolveCustomAcpCommand(name)).toBe(agent);
    expect(await resolveCustomAcpCommand(agent)).toBe(agent);
  });

  it('refuses a missing, a non-executable and a relative command', async () => {
    expect(await resolveCustomAcpCommand('ptah-no-such-agent')).toBeUndefined();
    expect(await resolveCustomAcpCommand(join(dir, 'gone'))).toBeUndefined();
    expect(
      await resolveCustomAcpCommand(join(dir, 'notes.txt')),
    ).toBeUndefined();
    expect(
      await resolveCustomAcpCommand(`./${relative(process.cwd(), agent)}`),
    ).toBeUndefined();
  });

  it('never reads a command as shell text', async () => {
    expect(await resolveCustomAcpCommand(`${name} --acp`)).toBeUndefined();
  });
});

describe('custom ACP agent background-use switch', () => {
  it('follows the entry, and a deleted or unknown agent is off', () => {
    const agents = new Map<string, 'on' | 'off'>([['mine', 'on']]);
    const read = createCustomAcpBackgroundUse(() => ({
      get: (id) => {
        const backgroundUse = agents.get(id);
        return backgroundUse
          ? CustomAcpAgentEntrySchema.parse({
              id,
              name: id,
              command: 'agent',
              backgroundUse,
            })
          : undefined;
      },
    }));
    expect(read('acp-mine')).toBe('on');
    agents.set('mine', 'off');
    expect(read('acp-mine')).toBe('off');
    agents.delete('mine');
    expect(read('acp-mine')).toBe('off');
    expect(read('codex')).toBe('off');
  });

  it('throws while the settings are not registered', () => {
    expect(() =>
      createCustomAcpBackgroundUse(() => undefined)('acp-mine'),
    ).toThrow();
  });

  it('is bound before the phase that registers the SDK services', () => {
    const container = readFileSync(join(__dirname, 'container.ts'), 'utf8');
    const at = container.indexOf('registerCustomAcpBackgroundUse(root)');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(container.indexOf('registerPhase2Libraries(root'));
  });
});

describe('custom ACP agent commands on Windows', () => {
  const windows = (
    found: readonly string[],
    path = 'C:\\Tools;"C:\\Program Files\\Agent"',
  ): CustomAcpCommandHost => ({
    platform: 'win32',
    path,
    cwd: 'C:\\Ptah',
    find: async () => found,
  });

  it('skips a match that only the current directory gives', async () => {
    const planted = 'C:\\Ptah\\agent.exe';
    expect(
      await resolveCustomAcpCommand('agent', windows([planted])),
    ).toBeUndefined();
    expect(
      await resolveCustomAcpCommand(
        'agent',
        windows([planted, 'C:\\Tools\\agent.exe']),
      ),
    ).toBe('C:\\Tools\\agent.exe');
    expect(
      await resolveCustomAcpCommand('agent', windows(['agent.exe'])),
    ).toBeUndefined();
  });

  it('accepts the current directory when it is on PATH or in the command', async () => {
    const agent = 'C:\\Ptah\\agent.exe';
    expect(
      await resolveCustomAcpCommand('agent', windows([agent], '"c:\\ptah\\"')),
    ).toBe(agent);
    expect(await resolveCustomAcpCommand(agent, windows([agent]))).toBe(agent);
  });

  const direct = async (command: string) => ({ command, prefixArgs: [] });

  it.each([
    'C:\\Tools\\secret-dir\\agent.cmd',
    'C:\\Tools\\secret-dir\\agent.BAT',
    'C:\\Tools\\secret-dir\\agent.ps1',
    'C:\\Tools\\secret-dir\\agent',
    'node.exe',
  ])('never starts %s through the command interpreter', async (command) => {
    const error = await customAcpCommandPreparer(direct, 'win32')(
      command,
      [],
    ).catch((reason: unknown) => reason);
    expect(error).toEqual(new Error(CUSTOM_ACP_SHELL_COMMAND_MESSAGE));
    expect(String(error)).not.toContain('secret-dir');
    await expect(
      customAcpCommandPreparer(direct, 'linux')(command, []),
    ).resolves.toEqual({ command, prefixArgs: [] });
  });

  it('starts an npm command file through node, and refuses any other', async () => {
    const warn = jest.fn();
    const npm = 'C:\\npm\\agent.cmd';
    const prepare = async (command: string) =>
      command === npm
        ? {
            command: 'C:\\node\\node.exe',
            prefixArgs: ['C:\\npm\\agent.js'],
          }
        : { command, prefixArgs: [] };
    const resolve = (found: string) =>
      createElectronCustomAcpAgentsPort(
        {
          get: () => undefined,
          list: () => [],
          getSecretEnv: async () => ({}),
          secretEnvState: () => ({}),
          revision: () => 0,
        },
        { logger: { warn }, prepareCommand: prepare, host: windows([found]) },
      ).resolveCommand('agent');

    expect(await resolve(npm)).toBe(npm);
    expect(await resolve('C:\\Tools\\agent.exe')).toBe('C:\\Tools\\agent.exe');
    expect(warn).not.toHaveBeenCalled();
    expect(await resolve('C:\\Tools\\agent.bat')).toBeUndefined();
    expect(warn.mock.calls).toEqual([[CUSTOM_ACP_SHELL_COMMAND_MESSAGE]]);
  });
});
