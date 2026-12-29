import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import {
  PLATFORM_TOKENS,
  type IProcessSpawner,
  type ProcessSpawnRequest,
} from '@ptah-extension/platform-core';
import { container as rootContainer } from 'tsyringe';
import type {
  BrowserWindow,
  ClientRequest,
  IncomingMessage,
  net,
} from 'electron';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  GithubSetupService,
  type MainWindowPort,
} from '@ptah-extension/cli-agent-runtime';
import type { Logger } from '@ptah-extension/vscode-core';
const { WORKSPACE_ACTIVATION_WINDOW_HOST } = jest.requireActual<
  typeof import('../../../../libs/backend/rpc-handlers/src/lib/handlers/workspace-activation')
>(
  '../../../../libs/backend/rpc-handlers/src/lib/handlers/workspace-activation',
);
import {
  bindElectronGithubWindow,
  electronGhRequest,
  electronGithubWindow,
  GITHUB_SETUP_TOKENS,
  recoverElectronGithubSetup,
  registerElectronGithubSetup,
  resolveForPr,
} from './github-setup-composition';

const logger = { warn: jest.fn() } as unknown as Logger;
const windowPort = (): MainWindowPort => ({
  mainWindowId: () => 7,
  captureDelivery: () => (deliver) => deliver(),
  onReload: () => () => undefined,
  onDestroyed: () => () => undefined,
});
const signal = () => new AbortController().signal;

function transport() {
  const child: EventEmitter & { end: jest.Mock; abort: jest.Mock } =
    Object.assign(new EventEmitter(), {
      // Electron finishes and closes the request side before the response.
      end: jest.fn(() => {
        child.emit('finish');
        child.emit('close');
      }),
      abort: jest.fn(),
    });
  const request = jest.fn(() => child as unknown as ClientRequest);
  const port = electronGhRequest(request as typeof net.request);
  const response = Object.assign(new EventEmitter(), {
    headers: {},
    statusCode: 200,
    pause: jest.fn(),
    resume: jest.fn(),
  });
  return { child, request, port, response };
}
async function consume(body: AsyncIterable<Uint8Array>) {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString();
}

describe('Electron GitHub request', () => {
  it.each([301, 302, 303, 307, 308])(
    'returns redirect %i without following or credentials',
    async (status) => {
      const { child, request, port } = transport();
      const result = port.request('https://github.com/fixture', signal());
      child.emit(
        'redirect',
        status,
        'GET',
        'https://release-assets.githubusercontent.com/fixture',
      );
      expect(await result).toMatchObject({
        status,
        location: 'https://release-assets.githubusercontent.com/fixture',
      });
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({
          redirect: 'manual',
          credentials: 'omit',
          useSessionCookies: false,
        }),
      );
      expect(request).toHaveBeenCalledTimes(1);
      expect(child.abort).toHaveBeenCalledTimes(1);
      child.emit('error', new Error('expected cancellation'));
      expect(await consume((await result).body)).toBe('');
    },
  );
  it('streams response bytes through end', async () => {
    const { child, port, response } = transport();
    const pending = port.request('https://github.com/fixture', signal());
    child.emit('response', response as unknown as IncomingMessage);
    const result = await pending;
    response.emit('data', Buffer.from('fixture'));
    response.emit('end');
    expect(await consume(result.body)).toBe('fixture');
  });
  it('does not create a request for a pre-aborted signal', async () => {
    const { port, request } = transport();
    const controller = new AbortController();
    controller.abort();
    await expect(
      port.request('https://github.com/fixture', controller.signal),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it.each(['error', 'abort'])('rejects %s before headers', async (event) => {
    const { child, port } = transport();
    const pending = port.request('https://github.com/fixture', signal());
    child.emit(event, new Error('fixture'));
    await expect(pending).rejects.toThrow('GitHub download failed');
  });
  it.each(['error', 'aborted'])('rejects a response %s', async (event) => {
    const { child, port, response } = transport();
    const pending = port.request('https://github.com/fixture', signal());
    child.emit('response', response);
    const { body } = await pending;
    response.emit(event, new Error('fixture'));
    await expect(consume(body)).rejects.toThrow('GitHub download failed');
  });
  it('aborts during the body and removes the signal listener', async () => {
    const { child, port, response } = transport();
    const controller = new AbortController();
    const remove = jest.spyOn(controller.signal, 'removeEventListener');
    const pending = port.request(
      'https://github.com/fixture',
      controller.signal,
    );
    child.emit('response', response);
    const { body } = await pending;
    controller.abort();
    await expect(consume(body)).rejects.toThrow();
    expect(child.abort).toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });
  it('rejects a response that closes before its end', async () => {
    const { child, port, response } = transport();
    const pending = port.request('https://github.com/fixture', signal());
    child.emit('response', response);
    const { body } = await pending;
    response.emit('close');
    await expect(consume(body)).rejects.toThrow('GitHub download failed');
  });
  it('pauses the response for a slow consumer and completes without an abort', async () => {
    const { child, port } = transport();
    const pending = port.request('https://github.com/fixture', signal());
    const chunk = Buffer.alloc(64 * 1024, 1);
    let sent = 0;
    const response = Object.assign(
      new Readable({
        read() {
          this.push(sent++ < 48 ? chunk : null);
        },
      }),
      { headers: {}, statusCode: 200 },
    );
    child.emit('response', response);
    const { body } = await pending;
    // The network is much faster than the first write.
    for (let turn = 0; turn < 100; turn++)
      await new Promise<void>((resolve) => setImmediate(resolve));
    expect(sent).toBeLessThan(16);
    let size = 0;
    for await (const part of body) {
      size += part.length;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(size).toBe(48 * chunk.length);
    expect(child.abort).not.toHaveBeenCalled();
  });
});

describe('Electron GitHub request cancellation', () => {
  it('aborts when a consumer returns before response end', async () => {
    const { child, port, response } = transport();
    const pending = port.request('https://github.com/fixture', signal());
    child.emit('response', response);
    const { body } = await pending;
    response.emit('data', Buffer.from('fixture'));
    for await (const chunk of body) {
      expect(chunk.length).toBeGreaterThan(0);
      break;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(child.abort).toHaveBeenCalled();
  });
});

describe('Electron GitHub composition', () => {
  it('registers lazily and returns one facade for all consumers without spawning', async () => {
    const c = rootContainer.createChildContainer();
    const spawnProcess = jest.fn();
    c.register(SDK_TOKENS.SDK_PROCESS_SPAWNER, { useValue: { spawnProcess } });
    registerElectronGithubSetup(c, logger, {
      mainWindow: windowPort(),
      cwd: process.cwd(),
    });
    expect(spawnProcess).not.toHaveBeenCalled();
    const facade = c.resolve<GithubSetupService>(
      GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE,
    );
    expect(facade).toBe(c.resolve(GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE));
    expect(c.resolve(GITHUB_SETUP_TOKENS.GH_RESOLVER)).toBe(
      c.resolve(GITHUB_SETUP_TOKENS.GH_RESOLVER),
    );
    expect(spawnProcess).not.toHaveBeenCalled();
    await facade.terminateAll();
  });
  it('gives the facade the active folder and not the first folder', async () => {
    const c = rootContainer.createChildContainer();
    c.register(SDK_TOKENS.SDK_PROCESS_SPAWNER, {
      useValue: { spawnProcess: jest.fn() },
    });
    c.register(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      useValue: {
        getWorkspaceFolders: () => ['/work/first', '/work/active'],
        getWorkspaceRoot: () => '/work/active',
      },
    });
    registerElectronGithubSetup(c, logger, {
      mainWindow: windowPort(),
      cwd: process.cwd(),
    });
    const facade = c.resolve<GithubSetupService>(
      GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE,
    );
    expect(
      (
        facade as unknown as { getActiveWorkspacePath(): string | null }
      ).getActiveWorkspacePath(),
    ).toBe('/work/active');
    await facade.terminateAll();
  });
  it.each(['pinned', 'previous', 'absent', 'policy-blocked', 'stop-failed'])(
    'lets boot continue on recovery %s',
    async (outcome) => {
      const c = rootContainer.createChildContainer();
      const recoverAtBoot = jest.fn(async () => outcome);
      c.register(GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE, {
        useValue: { recoverAtBoot },
      });
      const log = { warn: jest.fn() };
      await expect(recoverElectronGithubSetup(c, log)).resolves.toBeUndefined();
      expect(recoverAtBoot).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledTimes(
        ['pinned', 'previous', 'absent'].includes(outcome) ? 0 : 1,
      );
    },
  );
  it('contains failed recovery without exposing error details', async () => {
    const c = rootContainer.createChildContainer();
    const log = { warn: jest.fn() };
    await expect(recoverElectronGithubSetup(c, log)).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith(
      '[Ptah Electron] GitHub recovery failed (non-fatal)',
    );
  });
  it('binds the activation host to bridge identity and destruction', () => {
    const c = rootContainer.createChildContainer();
    const bridge = {
      mainWindowId: jest.fn(() => 7),
      onWindowDestroyed: jest.fn((_id: number, _callback: () => void) => true),
    };
    bindElectronGithubWindow(c, () => null, bridge);
    const host = c.resolve<typeof bridge>(WORKSPACE_ACTIVATION_WINDOW_HOST);
    expect(host.mainWindowId()).toBe(7);
    const callback = jest.fn();
    expect(host.onWindowDestroyed(7, callback)).toBe(true);
    expect(bridge.onWindowDestroyed).toHaveBeenCalledWith(7, callback);
  });
});

describe('Recovery shutdown ownership', () => {
  it('captures the facade before recovery starts any work', async () => {
    const c = rootContainer.createChildContainer();
    const refs: {
      githubSetup: {
        terminateAll(): Promise<'confirmed' | 'unconfirmed'>;
      } | null;
    } = { githubSetup: null };
    const facade = {
      terminateAll: async () => 'confirmed' as const,
      recoverAtBoot: jest.fn(async () => {
        expect(refs.githubSetup).toBe(facade);
        return 'absent';
      }),
    };
    c.register(GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE, { useValue: facade });
    await recoverElectronGithubSetup(c, logger, undefined, refs);
    expect(refs.githubSetup).toBe(facade);
  });
});

describe('Electron window lifetime', () => {
  it('names a destroyed window without reading the destroyed contents', () => {
    let gone = false;
    const contents = Object.assign(new EventEmitter(), {
      isDestroyed: () => gone,
    });
    Object.defineProperty(contents, 'id', {
      get: () => {
        if (gone) throw new TypeError('Object has been destroyed');
        return 11;
      },
    });
    const port = electronGithubWindow(
      () =>
        ({
          isDestroyed: () => false,
          webContents: contents,
        }) as unknown as BrowserWindow,
    );
    const destroyed = jest.fn();
    port.onDestroyed(destroyed);
    expect(port.mainWindowId()).toBe(11);
    gone = true;
    contents.emit('destroyed');
    expect(destroyed).toHaveBeenCalledWith(11);
  });

  it('has no main window while the closed window is still referenced', () => {
    const closed = {
      isDestroyed: () => true,
      get webContents(): never {
        throw new TypeError('Object has been destroyed');
      },
    } as unknown as BrowserWindow;
    const port = electronGithubWindow(() => closed);
    const deliver = jest.fn();

    expect(port.mainWindowId()).toBeNull();
    port.captureDelivery(7)(deliver);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('invalidates queued delivery on reload or successor and unsubscribes on shutdown', () => {
    const contents = Object.assign(new EventEmitter(), {
      id: 7,
      isDestroyed: () => false,
    });
    let current: BrowserWindow | null = {
      isDestroyed: () => false,
      webContents: contents,
    } as unknown as BrowserWindow;
    const port = electronGithubWindow(() => current);
    const reload = jest.fn();
    const destroyed = jest.fn();
    const offReload = port.onReload(reload);
    const offDestroyed = port.onDestroyed(destroyed);
    const deliver = jest.fn();
    const captured = port.captureDelivery(7);
    captured(deliver);
    expect(deliver).toHaveBeenCalledTimes(1);
    contents.emit('did-start-navigation', {}, 'file:///fixture', false, true);
    captured(deliver);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledWith(7);
    const afterReload = port.captureDelivery(7);
    current = null;
    afterReload(deliver);
    expect(deliver).toHaveBeenCalledTimes(1);
    contents.emit('destroyed');
    expect(destroyed).toHaveBeenCalledWith(7);
    offReload();
    offDestroyed();
    expect(contents.listenerCount('did-start-navigation')).toBe(0);
    expect(contents.listenerCount('destroyed')).toBe(0);
  });
});

describe('PR reader resolver adapter', () => {
  it.each(['ready', 'too-old'])(
    'passes a %s guarded executable and retains lease through child close',
    async (kind) => {
      const c = rootContainer.createChildContainer();
      const release = jest.fn();
      c.register(GITHUB_SETUP_TOKENS.USE_LOCK, {
        useValue: { acquireShared: async () => ({ release }) },
      });
      c.register(GITHUB_SETUP_TOKENS.GH_RESOLVER, {
        useValue: {
          resolve: async () => ({
            kind,
            path: '/fixture/gh',
            guard: {},
            version: '2.0.0',
          }),
        },
      });
      const before = { ...process.env };
      const resolved = await resolveForPr(c);
      expect(resolved?.command).toBe('/fixture/gh');
      expect(resolved?.env['GH_TOKEN']).toBeUndefined();
      expect(process.env).toEqual(before);
      expect(release).not.toHaveBeenCalled();
      resolved?.release();
      expect(release).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['missing', 'failed'])(
    'returns null for %s for the reader to handle',
    async (kind) => {
      const c = rootContainer.createChildContainer();
      const release = jest.fn();
      c.register(GITHUB_SETUP_TOKENS.USE_LOCK, {
        useValue: { acquireShared: async () => ({ release }) },
      });
      c.register(GITHUB_SETUP_TOKENS.GH_RESOLVER, {
        useValue: { resolve: async () => ({ kind }) },
      });
      expect(await resolveForPr(c)).toBeNull();
      expect(release).toHaveBeenCalledTimes(1);
    },
  );
  it('releases on a resolver exception', async () => {
    const c = rootContainer.createChildContainer();
    const release = jest.fn();
    c.register(GITHUB_SETUP_TOKENS.USE_LOCK, {
      useValue: { acquireShared: async () => ({ release }) },
    });
    c.register(GITHUB_SETUP_TOKENS.GH_RESOLVER, {
      useValue: {
        resolve: async () => {
          throw new Error('fixture');
        },
      },
    });
    await expect(resolveForPr(c)).rejects.toThrow('fixture');
    expect(release).toHaveBeenCalledTimes(1);
  });
  it('starts no gh in the reader while an installer keeps the lock', async () => {
    const { GitHubPrStatusReader } = jest.requireActual<
      typeof import('../../../../libs/backend/vscode-core/src/services/git/github-pr-status.reader')
    >(
      '../../../../libs/backend/vscode-core/src/services/git/github-pr-status.reader',
    );
    const c = rootContainer.createChildContainer();
    const resolve = jest.fn();
    c.register(GITHUB_SETUP_TOKENS.USE_LOCK, {
      useValue: {
        acquireShared: (abort: AbortSignal) =>
          new Promise((_, reject) =>
            abort.addEventListener('abort', () => reject(abort.reason)),
          ),
      },
    });
    c.register(GITHUB_SETUP_TOKENS.GH_RESOLVER, { useValue: { resolve } });
    const spawnProcess = jest.fn();
    const reader = new GitHubPrStatusReader(
      { spawner: { spawnProcess } as unknown as IProcessSpawner },
      () => resolveForPr(c),
    );
    jest.useFakeTimers();
    try {
      const status = reader.read('/fixture', 'main');
      await jest.advanceTimersByTimeAsync(15_000);
      expect(await status).toMatchObject({ reason: 'failed' });
    } finally {
      jest.useRealTimers();
    }
    expect(resolve).not.toHaveBeenCalled();
    expect(spawnProcess).not.toHaveBeenCalled();
  });
});

describe('PR reader child lifetime', () => {
  it('releases on close and restores the four reader variables only in that child', async () => {
    const { GitHubPrStatusReader } = jest.requireActual<
      typeof import('../../../../libs/backend/vscode-core/src/services/git/github-pr-status.reader')
    >(
      '../../../../libs/backend/vscode-core/src/services/git/github-pr-status.reader',
    );
    const c = rootContainer.createChildContainer();
    const release = jest.fn();
    c.register(GITHUB_SETUP_TOKENS.USE_LOCK, {
      useValue: { acquireShared: async () => ({ release }) },
    });
    c.register(GITHUB_SETUP_TOKENS.GH_RESOLVER, {
      useValue: {
        resolve: async () => ({
          kind: 'ready',
          path: '/fixture/gh',
          guard: {},
        }),
      },
    });
    const child = Object.assign(new EventEmitter(), {
      stdin: null,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      whenSpawned: Promise.resolve(123),
      pid: 123,
      killed: false,
      exitCode: null,
      kill: jest.fn(),
    });
    const spawnProcess = jest.fn((_request: ProcessSpawnRequest) => child);
    const saved = { ...process.env };
    const keys = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GH_HOST'];
    try {
      for (const key of keys) process.env[key] = 'synthetic-reader-value';
      const reader = new GitHubPrStatusReader(
        { spawner: { spawnProcess } as unknown as IProcessSpawner },
        () => resolveForPr(c),
      );
      const pending = reader.read('/fixture', 'main');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(spawnProcess).toHaveBeenCalledTimes(1);
      for (const key of keys)
        expect(spawnProcess.mock.calls[0][0].env?.[key]).toBe(
          'synthetic-reader-value',
        );
      const setupResolution = await resolveForPr(c);
      for (const key of keys) expect(setupResolution?.env[key]).toBeUndefined();
      setupResolution?.release();
      release.mockClear();
      child.stdout.end('[]');
      child.stderr.end();
      child.emit('exit', 0);
      expect(release).not.toHaveBeenCalled();
      child.emit('close', 0);
      expect(await pending).toEqual({ status: 'unavailable', reason: 'no-pr' });
      expect(release).toHaveBeenCalledTimes(1);
      for (const key of keys)
        expect(process.env[key]).toBe('synthetic-reader-value');
    } finally {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
});
