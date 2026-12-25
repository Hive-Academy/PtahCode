import { PassThrough, Readable } from 'node:stream';
import { homedir } from 'node:os';
import { BrowserWindow, dialog, net, shell, webContents } from 'electron';
import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  GhExecutableResolver,
  GhProcess,
  GhUseLock,
  GithubSetupService,
  ghEnvironment,
  ghRelease,
  gitExecutable,
  type ExternalPagePort,
  type FolderPickerPort,
  type GhRequestPort,
  type MainWindowPort,
} from '@ptah-extension/cli-agent-runtime';
import {
  PLATFORM_TOKENS,
  type IProcessSpawner,
  type IWorkspaceProvider,
  type SpawnLaunchGuard,
} from '@ptah-extension/platform-core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { IpcBridge } from '../ipc/ipc-bridge';
import type { BootRefs } from '../activation/boot-coordinator';

// Match the handler's globally registered host token without widening its barrel.
const WORKSPACE_ACTIVATION_WINDOW_HOST = Symbol.for(
  'WorkspaceActivationWindowHost',
);

export const GITHUB_SETUP_TOKENS = {
  GH_RESOLVER: Symbol.for('GhResolver'),
  GITHUB_SETUP_SERVICE: CLI_AGENT_RUNTIME_TOKENS.GITHUB_SETUP_SERVICE,
  USE_LOCK: Symbol.for('GithubUseLock'),
  MAIN_WINDOW: CLI_AGENT_RUNTIME_TOKENS.GITHUB_MAIN_WINDOW,
} as const;

/** Electron's redirect event precedes a response; never follow it here. */
export function electronGhRequest(
  request: typeof net.request = (options) => net.request(options),
): GhRequestPort {
  return {
    request: (url, signal) =>
      new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error('Download aborted'));
          return;
        }
        const child = request({
          url,
          method: 'GET',
          redirect: 'manual',
          credentials: 'omit',
          useSessionCookies: false,
        });
        const body = new PassThrough();
        // An error can precede the caller attaching its iterator.
        body.on('error', () => undefined);
        let settled = false;
        let ended = false;
        const fail = () => {
          const error = new Error('GitHub download failed');
          if (!settled) {
            settled = true;
            reject(error);
          } else if (!ended) body.destroy(error);
          signal.removeEventListener('abort', abort);
        };
        const abort = () => {
          fail();
          child.abort();
        };
        signal.addEventListener('abort', abort, { once: true });
        child.on('error', fail);
        child.on('abort', fail);
        // No `close` listener: Electron closes the request when its own side is
        // finished, before the response. Only the response can end too early.
        child.on('redirect', (status, _method, location) => {
          if (settled) return;
          settled = true;
          ended = true;
          signal.removeEventListener('abort', abort);
          resolve({ status, location, body: Readable.from([]) });
          child.abort();
        });
        child.on('response', (response) => {
          if (settled) return;
          settled = true;
          const location = response.headers['location'];
          resolve({
            status: response.statusCode,
            location: typeof location === 'string' ? location : undefined,
            body,
          });
          response.on('end', () => {
            ended = true;
            signal.removeEventListener('abort', abort);
            body.end();
          });
          response.on('error', fail);
          response.on('aborted', fail);
          // Electron implements a Readable here, but its types do not show this.
          const source = response as typeof response &
            Pick<Readable, 'once' | 'pause' | 'resume'>;
          source.once('close', () => {
            if (!ended) fail();
          });
          // A slow disk must slow the download, not end it.
          body.on('drain', () => source.resume());
          response.on('data', (chunk) => {
            if (!body.destroyed && !body.write(chunk)) source.pause();
          });
        });
        body.on('close', () => {
          if (!ended) abort();
        });
        try {
          child.end();
        } catch {
          abort();
        }
      }),
  };
}

/** Attach lazily: the main window is created after the pre-window phase. */
export function electronGithubWindow(
  getWindow: () => BrowserWindow | null,
): MainWindowPort {
  const reload = new Set<(id: number) => void>();
  const destroyed = new Set<(id: number) => void>();
  const observed = new Map<
    Electron.WebContents,
    { generation: number; release(): void }
  >();
  const current = () => {
    const window = getWindow();
    // A closed window stays referenced while the app runs without a window, and
    // its `webContents` getter then throws into the work that reports a change.
    if (!window || window.isDestroyed()) return null;
    const contents = window.webContents;
    if (!contents || contents.isDestroyed()) return null;
    if (!observed.has(contents)) {
      const state = {
        generation: 0,
        release: () => {
          contents.removeListener('did-start-navigation', onNavigation);
          contents.removeListener('destroyed', onDestroyed);
          observed.delete(contents);
        },
      };
      const onNavigation = (
        _event: Electron.Event,
        _url: string,
        inPlace: boolean,
        mainFrame: boolean,
      ) => {
        if (inPlace || !mainFrame) return;
        state.generation++;
        for (const listener of reload) listener(contents.id);
      };
      // Read now: destroyed contents are not a safe source of their ID, and the
      // next window can adopt the work only when this ID reaches the listeners.
      const id = contents.id;
      const onDestroyed = () => {
        state.release();
        for (const listener of destroyed) listener(id);
      };
      observed.set(contents, state);
      contents.on('did-start-navigation', onNavigation);
      contents.once('destroyed', onDestroyed);
    }
    return contents;
  };
  const subscribe = (
    set: Set<(id: number) => void>,
    listener: (id: number) => void,
  ) => {
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!reload.size && !destroyed.size)
        for (const state of observed.values()) state.release();
    };
  };
  return {
    mainWindowId: () => current()?.id ?? null,
    captureDelivery: (id) => {
      const contents = current();
      const state = contents && observed.get(contents);
      const generation = state?.generation;
      return (deliver) => {
        if (
          contents &&
          contents.id === id &&
          current() === contents &&
          observed.get(contents) === state &&
          state?.generation === generation
        )
          deliver();
      };
    },
    onReload: (listener) => subscribe(reload, listener),
    onDestroyed: (listener) => subscribe(destroyed, listener),
  };
}

/** Called after the IPC bridge exists. */
export function bindElectronGithubWindow(
  container: DependencyContainer,
  getWindow: () => BrowserWindow | null,
  bridge: Pick<IpcBridge, 'mainWindowId' | 'onWindowDestroyed'>,
): void {
  container.register(GITHUB_SETUP_TOKENS.MAIN_WINDOW, {
    useValue: electronGithubWindow(getWindow),
  });
  container.register(WORKSPACE_ACTIVATION_WINDOW_HOST, {
    useValue: {
      mainWindowId: () => bridge.mainWindowId(),
      onWindowDestroyed: (id: number, callback: () => void) =>
        bridge.onWindowDestroyed(id, callback),
    },
  });
}

/**
 * Send each state change to the document that owns it. The bridge sends at once
 * and only to that document: no queue, child window, remote client or recording.
 */
export function pushElectronGithubSetup(
  container: DependencyContainer,
  bridge: Pick<IpcBridge, 'captureWindowSender'>,
  logger: Pick<Logger, 'warn'>,
): void {
  try {
    container
      .resolve<GithubSetupService>(GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE)
      .onChange((ownerWindowId, payload) => {
        bridge.captureWindowSender(ownerWindowId)?.({
          type: MESSAGE_TYPES.GITHUB_SETUP_CHANGED,
          payload,
        });
      });
  } catch {
    logger.warn('[Ptah Electron] GitHub setup push failed to bind (non-fatal)');
  }
}

export interface ElectronGithubSetupPorts {
  mainWindow?: MainWindowPort;
  folderPicker?: FolderPickerPort;
  externalPage?: ExternalPagePort;
  request?: GhRequestPort;
  cwd?: string;
}

export function registerElectronGithubSetup(
  container: DependencyContainer,
  logger: Logger,
  ports: ElectronGithubSetupPorts = {},
): void {
  container.register(GITHUB_SETUP_TOKENS.USE_LOCK, {
    useFactory: instanceCachingFactory(() => new GhUseLock()),
  });
  const processesToken = Symbol('GithubProcesses');
  container.register(processesToken, {
    useFactory: instanceCachingFactory(
      (c) =>
        new GhProcess(
          c.resolve<IProcessSpawner>(SDK_TOKENS.SDK_PROCESS_SPAWNER),
          { lock: c.resolve<GhUseLock>(GITHUB_SETUP_TOKENS.USE_LOCK) },
        ),
    ),
  });
  const resolverOptions = (c: DependencyContainer) => ({
    processes: c.resolve<GhProcess>(processesToken),
    lock: c.resolve<GhUseLock>(GITHUB_SETUP_TOKENS.USE_LOCK),
    cwd: ports.cwd ?? homedir(),
  });
  container.register(GITHUB_SETUP_TOKENS.GH_RESOLVER, {
    useFactory: instanceCachingFactory(
      (c) => new GhExecutableResolver(resolverOptions(c)),
    ),
  });
  container.register(GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE, {
    useFactory: instanceCachingFactory((c) => {
      const mainWindow =
        ports.mainWindow ??
        c.resolve<MainWindowPort>(GITHUB_SETUP_TOKENS.MAIN_WINDOW);
      const owner = (id: number) => {
        if (mainWindow.mainWindowId() !== id) return null;
        const contents = webContents.fromId(id);
        return contents && !contents.isDestroyed()
          ? BrowserWindow.fromWebContents(contents)
          : null;
      };
      return new GithubSetupService({
        ...resolverOptions(c),
        ghResolver: c.resolve<GhExecutableResolver>(
          GITHUB_SETUP_TOKENS.GH_RESOLVER,
        ),
        gitResolver: gitExecutable(resolverOptions(c)),
        request: ports.request ?? electronGhRequest(),
        mainWindow,
        folderPicker: ports.folderPicker ?? {
          chooseDirectory: async (id) => {
            const window = owner(id);
            if (!window) return null;
            const result = await dialog.showOpenDialog(window, {
              properties: ['openDirectory'],
            });
            return owner(id) === window && !result.canceled
              ? (result.filePaths[0] ?? null)
              : null;
          },
          showFolder: async (id, path) => {
            if (!owner(id)) return false;
            return (await shell.openPath(path)) === '';
          },
        },
        externalPage: ports.externalPage ?? {
          open: async (id, url) => {
            if (!owner(id)) return false;
            await shell.openExternal(url);
            return true;
          },
        },
        getActiveWorkspacePath: () =>
          c
            .resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
            // The active folder, not the first one in the list.
            .getWorkspaceRoot() ?? null,
        onGitSetupFailed: (outcome) =>
          logger.warn('[Ptah Electron] Git access setup did not finish', {
            ...outcome,
          }),
        installSupported:
          ghRelease(process.platform, process.arch) !== undefined,
      });
    }),
  });
}

/** Recovery itself appends only a validated managed bin; failure never blocks boot. */
export async function recoverElectronGithubSetup(
  container: DependencyContainer,
  logger: Pick<Logger, 'warn'>,
  signal?: AbortSignal,
  refs?: Pick<BootRefs, 'githubSetup'>,
): Promise<void> {
  try {
    const facade = container.resolve<GithubSetupService>(
      GITHUB_SETUP_TOKENS.GITHUB_SETUP_SERVICE,
    );
    // Recovery can spawn before runtime wiring; quit must already own the facade.
    if (refs) refs.githubSetup = facade;
    const outcome = await facade.recoverAtBoot(signal);
    if (outcome !== 'pinned' && outcome !== 'previous' && outcome !== 'absent')
      logger.warn('[Ptah Electron] GitHub recovery incomplete', { outcome });
  } catch {
    logger.warn('[Ptah Electron] GitHub recovery failed (non-fatal)');
  }
}

/**
 * The reader owns the lease until close. Null means that no native executable
 * exists, and the reader then runs plain `gh`. A lock timeout or an error is not
 * null: an installer can own the executable, so the reader must not start one.
 */
export async function resolveForPr(container: DependencyContainer): Promise<{
  command: string;
  env: NodeJS.ProcessEnv;
  launchGuard: SpawnLaunchGuard;
  release(): void;
} | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  let lease: { release(): void } | undefined;
  try {
    lease = await container
      .resolve<GhUseLock>(GITHUB_SETUP_TOKENS.USE_LOCK)
      .acquireShared(controller.signal);
    const resolved = await container
      .resolve<GhExecutableResolver>(GITHUB_SETUP_TOKENS.GH_RESOLVER)
      .resolve({ acceptOld: true, signal: controller.signal });
    if (resolved.kind !== 'ready' && resolved.kind !== 'too-old') {
      lease.release();
      return null;
    }
    return {
      command: resolved.path,
      env: ghEnvironment(process.env),
      launchGuard: resolved.guard,
      release: lease.release,
    };
  } catch (error) {
    lease?.release();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
