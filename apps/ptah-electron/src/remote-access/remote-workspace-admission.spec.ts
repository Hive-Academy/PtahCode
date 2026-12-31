import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  admitRemoteWorkspaceParams,
  type AdmissionDeps,
} from './remote-workspace-admission';

const remote = { kind: 'remote', deviceId: 'd', clientId: 'c' };
let base: string;
let ws: string;
let roots: jest.Mock<readonly string[], []>;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'ptah-admission-'));
  ws = join(base, 'ws');
  mkdirSync(join(ws, 'sub'), { recursive: true });
  mkdirSync(join(base, 'ws2'));
  mkdirSync(join(base, 'outside'));
  symlinkSync(join(base, 'outside'), join(ws, 'escape'), 'dir');
  roots = jest.fn(() => [ws]);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const admit = (
  method: string,
  params: unknown,
  source: { kind: string } = remote,
) =>
  admitRemoteWorkspaceParams({
    method,
    params,
    source,
    registeredRoots: roots,
  });

describe('admitRemoteWorkspaceParams', () => {
  it('allows the registered root and a subfolder', async () => {
    await expect(admit('chat:start', { workspacePath: ws })).resolves.toEqual({
      allow: true,
    });
    await expect(
      admit('context:getAllFiles', { workspaceRoot: join(ws, 'sub') }),
    ).resolves.toEqual({ allow: true });
    await expect(
      admit('chat:start', { workspacePath: join(ws, 'sub', 'not-yet') }),
    ).resolves.toEqual({ allow: true });
  });

  it('refuses a sibling that shares the root as a string prefix', async () =>
    expect(
      admit('chat:start', { workspacePath: join(base, 'ws2') }),
    ).resolves.toEqual({ allow: false, reason: 'outside-workspace' }));

  it('refuses .. traversal out of the root', async () =>
    expect(
      admit('chat:start', { workspacePath: `${ws}/sub/../../outside` }),
    ).resolves.toEqual({ allow: false, reason: 'outside-workspace' }));

  it('refuses a symlink inside the root that points outside it, and new paths under it', async () => {
    await expect(
      admit('chat:start', { cwd: join(ws, 'escape') }),
    ).resolves.toEqual({ allow: false, reason: 'outside-workspace' });
    await expect(
      admit('chat:start', { cwd: join(ws, 'escape', 'new', 'dir') }),
    ).resolves.toEqual({ allow: false, reason: 'outside-workspace' });
  });

  it('refuses relative and non-string workspace values', async () => {
    await expect(
      admit('chat:start', { workspacePath: 'ws/sub' }),
    ).resolves.toMatchObject({ allow: false });
    await expect(
      admit('chat:start', { workspaceRoot: ['/'] }),
    ).resolves.toMatchObject({ allow: false });
  });

  it('allows workspace:switch only to a registered workspace, exactly', async () => {
    await expect(admit('workspace:switch', { path: ws })).resolves.toEqual({
      allow: true,
      switchPath: ws,
    });
    for (const path of [
      join(ws, 'sub'),
      join(base, 'outside'),
      join(ws, 'not-yet'),
      '/',
    ])
      await expect(admit('workspace:switch', { path })).resolves.toEqual({
        allow: false,
        reason: 'unregistered-switch',
      });
  });

  it('maps a symlink alias of a registered workspace to the registered spelling', async () => {
    symlinkSync(ws, join(base, 'alias'), 'dir');
    await expect(
      admit('workspace:switch', { path: join(base, 'alias') }),
    ).resolves.toEqual({ allow: true, switchPath: ws });
    await expect(
      admit('workspace:switch', { path: join(base, 'ws2') }),
    ).resolves.toEqual({ allow: false, reason: 'unregistered-switch' });
  });

  it.each([false, true])(
    'keeps the exact spelling when two registrations share a folder (reversed: %s)',
    async (reversed) => {
      const alias = join(base, 'alias');
      symlinkSync(ws, alias, 'dir');
      roots.mockReturnValue(reversed ? [alias, ws] : [ws, alias]);
      await expect(admit('workspace:switch', { path: ws })).resolves.toEqual({
        allow: true,
        switchPath: ws,
      });
      await expect(admit('workspace:switch', { path: alias })).resolves.toEqual(
        { allow: true, switchPath: alias },
      );
      // An unregistered alias that matches both registrations is ambiguous.
      symlinkSync(ws, join(base, 'other'), 'dir');
      await expect(
        admit('workspace:switch', { path: join(base, 'other') }),
      ).resolves.toEqual({ allow: false, reason: 'unregistered-switch' });
    },
  );

  it('refuses a remote workspace:switch without a usable path', async () => {
    for (const params of [{}, null, { path: '' }, { path: null }, { path: 7 }])
      await expect(admit('workspace:switch', params)).resolves.toEqual({
        allow: false,
        reason: 'unregistered-switch',
      });
  });

  it('refuses everything when no workspace is registered', async () => {
    roots.mockReturnValue([]);
    await expect(admit('workspace:switch', { path: ws })).resolves.toEqual({
      allow: false,
      reason: 'unregistered-switch',
    });
    await expect(
      admit('chat:start', { workspacePath: ws }),
    ).resolves.toMatchObject({ allow: false });
  });

  it('leaves desktop and display callers untouched and never reads the roots', async () => {
    for (const source of [{ kind: 'desktop' }, { kind: 'display' }])
      await expect(
        admit('workspace:switch', { path: '/etc' }, source),
      ).resolves.toEqual({ allow: true });
    expect(roots).not.toHaveBeenCalled();
  });

  it('skips calls without workspace parameters, and absent or empty values', async () => {
    await expect(admit('session:list', {})).resolves.toEqual({ allow: true });
    await expect(admit('session:list', null)).resolves.toEqual({ allow: true });
    await expect(
      admit('chat:start', { workspacePath: '', cwd: null, root: undefined }),
    ).resolves.toEqual({ allow: true });
    expect(roots).not.toHaveBeenCalled();
  });

  it('checks one nested object level for the workspace keys, top-level only for root and path', async () => {
    await expect(
      admit('chat:start', { options: { cwd: join(base, 'outside') } }),
    ).resolves.toEqual({ allow: false, reason: 'outside-workspace' });
    await expect(
      admit('chat:start', { root: join(base, 'outside') }),
    ).resolves.toEqual({ allow: false, reason: 'outside-workspace' });
    await expect(
      admit('plugins:getSessionOverrides', {
        override: { root: join(base, 'outside') },
      }),
    ).resolves.toEqual({ allow: true });
    await expect(
      admit('chat:start', { a: { b: { cwd: join(base, 'outside') } } }),
    ).resolves.toEqual({ allow: true });
    await expect(
      admit('file:viewContent', { path: join(base, 'outside') }),
    ).resolves.toEqual({ allow: true });
  });

  it('compares the canonical on-disk spelling exactly on win32', async () => {
    // A fake native realpath over a case-sensitive directory: `ws` and `WS`
    // are distinct siblings. Like the native call, it reports the drive
    // letter in upper case and never folds the case of a name.
    const disk = [
      'C:\\',
      'C:\\Work',
      'C:\\Work\\ws',
      'C:\\Work\\ws\\sub',
      'C:\\Work\\WS',
    ];
    const win: AdmissionDeps = {
      platform: 'win32',
      realpath: async (p) => {
        const onDisk = disk.find((d) => d === p[0].toUpperCase() + p.slice(1));
        if (onDisk) return onDisk;
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      },
    };
    roots.mockReturnValue(['C:\\Work\\ws']);
    const run = (method: string, params: unknown) =>
      admitRemoteWorkspaceParams(
        { method, params, source: remote, registeredRoots: roots },
        win,
      );
    await expect(
      run('chat:start', { workspacePath: 'C:\\Work\\WS' }),
    ).resolves.toEqual({ allow: false, reason: 'outside-workspace' });
    await expect(
      run('chat:start', { workspacePath: 'C:\\Work\\WS\\new' }),
    ).resolves.toEqual({ allow: false, reason: 'outside-workspace' });
    await expect(
      run('workspace:switch', { path: 'C:\\Work\\WS' }),
    ).resolves.toEqual({ allow: false, reason: 'unregistered-switch' });
    await expect(
      run('workspace:switch', { path: 'c:\\Work\\ws' }),
    ).resolves.toEqual({ allow: true, switchPath: 'C:\\Work\\ws' });
    await expect(
      run('chat:start', { workspacePath: 'c:/Work/ws/sub/new' }),
    ).resolves.toEqual({ allow: true });
    await expect(
      run('chat:start', { workspacePath: 'C:\\Work\\ws2' }),
    ).resolves.toMatchObject({ allow: false });
    await expect(
      run('chat:start', { workspacePath: 'D:\\Work\\ws' }),
    ).resolves.toMatchObject({ allow: false });
  });

  it('refuses a value whose resolution fails for a reason other than absence', async () => {
    const denied: AdmissionDeps = {
      platform: 'linux',
      realpath: async () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      },
    };
    await expect(
      admitRemoteWorkspaceParams(
        {
          method: 'chat:start',
          params: { workspacePath: ws },
          source: remote,
          registeredRoots: roots,
        },
        denied,
      ),
    ).resolves.toMatchObject({ allow: false });
  });
});

describe('indexing write roots', () => {
  it.each([
    'indexing:start',
    'indexing:resume',
    'indexing:setPipelineEnabled',
    'indexing:dismissStale',
    'indexing:acknowledgeDisclosure',
  ])(
    '%s requires a registered root and preserves its spelling',
    async (method) => {
      const alias = join(base, 'alias');
      symlinkSync(ws, alias, 'dir');
      for (const workspaceRoot of [
        join(ws, 'sub'),
        join(ws, 'missing'),
        '',
        undefined,
      ]) {
        await expect(admit(method, { workspaceRoot })).resolves.toEqual({
          allow: false,
          reason: 'outside-workspace',
        });
      }
      for (const workspaceRoot of [ws, alias]) {
        await expect(admit(method, { workspaceRoot })).resolves.toEqual({
          allow: true,
          indexingRoot: ws,
        });
      }
      await expect(
        admit(method, { workspaceRoot: join(ws, 'sub') }, { kind: 'desktop' }),
      ).resolves.toEqual({ allow: true });
      await expect(
        admit('indexing:getStatus', { workspaceRoot: join(ws, 'sub') }),
      ).resolves.toEqual({ allow: true });
    },
  );
});
