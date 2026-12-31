/**
 * VSCodeService unit specs.
 *
 * Strategy: Set `window.vscode` and `window.ptahConfig` before TestBed
 * (mirrors the claude-rpc.service.spec.ts pattern). The service calls
 * `initializeFromGlobals()` in its constructor, so the globals must be
 * in place before injection.
 */

import { TestBed } from '@angular/core/testing';
import {
  BROWSER_FALLBACK_METHOD_NAMES,
  MESSAGE_TYPES,
} from '@ptah-extension/shared';
import { LoggingService } from './logging.service';
import {
  VSCodeService,
  WebviewConfig,
  initializeVSCodeService,
  provideVSCodeService,
} from './vscode.service';

interface PtahTestWindow {
  vscode?: {
    postMessage: jest.Mock<void, [unknown]>;
    getState: jest.Mock<unknown, []>;
    setState: jest.Mock<void, [unknown]>;
  };
  ptahConfig?: Partial<WebviewConfig>;
}

function getPtahWindow(): PtahTestWindow {
  return window as unknown as PtahTestWindow;
}

function installVsCodeApi(config?: Partial<WebviewConfig>): {
  postMessage: jest.Mock<void, [unknown]>;
  getState: jest.Mock<unknown, []>;
  setState: jest.Mock<void, [unknown]>;
} {
  const postMessage = jest.fn<void, [unknown]>();
  const getState = jest.fn<unknown, []>().mockReturnValue({});
  const setState = jest.fn<void, [unknown]>();

  getPtahWindow().vscode = { postMessage, getState, setState };
  getPtahWindow().ptahConfig = {
    isVSCode: true,
    theme: 'dark',
    workspaceRoot: '/my/workspace',
    workspaceName: 'workspace',
    extensionUri: 'vscode-resource://ext',
    baseUri: '',
    iconUri: 'icon.svg',
    userIconUri: 'user.png',
    isElectron: false,
    ...config,
  };

  return { postMessage, getState, setState };
}

function uninstallVsCodeApi(): void {
  delete getPtahWindow().vscode;
  delete getPtahWindow().ptahConfig;
}

describe('VSCodeService', () => {
  let service: VSCodeService;

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    TestBed.resetTestingModule();
    uninstallVsCodeApi();
  });

  // ── initializeFromGlobals ──────────────────────────────────────────────────

  describe('initializeFromGlobals', () => {
    it('sets isConnected=false in dev mode (no window.vscode)', () => {
      // Do NOT install VS Code API — simulate dev mode
      uninstallVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.isConnected()).toBe(false);
    });

    it('sets isConnected=true and config when vscode and ptahConfig are present', () => {
      installVsCodeApi({ isElectron: false });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.isConnected()).toBe(true);
      expect(service.config().isVSCode).toBe(true);
      expect(service.config().extensionUri).toBe('vscode-resource://ext');
    });

    it('sets isConnected=true even when ptahConfig is absent (logs warning)', () => {
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const ptahWin = getPtahWindow();
      ptahWin.vscode = {
        postMessage: jest.fn(),
        getState: jest.fn(() => ({})),
        setState: jest.fn(),
      };
      // No ptahConfig
      delete ptahWin.ptahConfig;

      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.isConnected()).toBe(true);
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('no ptahConfig'),
      );
      consoleSpy.mockRestore();
    });
  });

  // ── getAssetUri ──────────────────────────────────────────────────────────

  describe('getAssetUri()', () => {
    it('returns relative ./path when isElectron=true', () => {
      installVsCodeApi({ isElectron: true });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.getAssetUri('assets/logo.png')).toBe('./assets/logo.png');
    });

    it('returns extensionUri/path when connected with extensionUri and not Electron', () => {
      installVsCodeApi({
        isElectron: false,
        extensionUri: 'vscode-resource://ext',
      });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.getAssetUri('assets/logo.png')).toBe(
        'vscode-resource://ext/assets/logo.png',
      );
    });

    it('returns /path when not connected (no vscode api)', () => {
      uninstallVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.getAssetUri('assets/logo.png')).toBe('/assets/logo.png');
    });
  });

  // ── updateWorkspaceRoot ───────────────────────────────────────────────────

  describe('updateWorkspaceRoot()', () => {
    it('updates workspaceRoot and derives workspaceName from last path segment', () => {
      installVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      service.updateWorkspaceRoot('/users/dev/my-project');
      expect(service.config().workspaceRoot).toBe('/users/dev/my-project');
      expect(service.config().workspaceName).toBe('my-project');
    });

    it('derives workspaceName from Windows-style path', () => {
      installVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      service.updateWorkspaceRoot('C:\\Users\\dev\\my-project');
      expect(service.config().workspaceName).toBe('my-project');
    });

    it('workspaceName is empty string when path is empty (??  does not guard falsy)', () => {
      installVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      service.updateWorkspaceRoot('');
      // ''.split(/[/\\]/).pop() === '' (not null/undefined), so ?? 'Workspace' is NOT
      // triggered. The implementation uses ?? (nullish coalescing), not ||, so an empty
      // string passes through unchanged. workspaceName is ''.
      const name = service.config().workspaceName;
      expect(name).toBe('');
    });
  });

  // ── isElectron getter ─────────────────────────────────────────────────────

  describe('isElectron getter', () => {
    it('returns true when config has isElectron=true', () => {
      installVsCodeApi({ isElectron: true });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.isElectron).toBe(true);
    });

    it('returns false when config has isElectron=false', () => {
      installVsCodeApi({ isElectron: false });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.isElectron).toBe(false);
    });

    it('returns false when isElectron is not set in config', () => {
      const ptahWin = getPtahWindow();
      ptahWin.vscode = {
        postMessage: jest.fn(),
        getState: jest.fn(() => ({})),
        setState: jest.fn(),
      };
      ptahWin.ptahConfig = {
        isVSCode: true,
        theme: 'dark',
        workspaceRoot: '',
        workspaceName: '',
        extensionUri: '',
        baseUri: '',
        iconUri: '',
        userIconUri: '',
        // No isElectron field
      };
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.isElectron).toBe(false);
    });
  });

  // ── isRemoteClient getter ─────────────────────────────────────────────────

  describe('isRemoteClient getter', () => {
    it('returns true only when the bridge config sets isRemoteClient=true', () => {
      installVsCodeApi({ isElectron: true, isRemoteClient: true });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.isRemoteClient).toBe(true);
      // A remote client also reports Electron, so callers check this flag first.
      expect(service.isElectron).toBe(true);
    });

    it('returns false for the Electron desktop window (flag absent)', () => {
      installVsCodeApi({ isElectron: true });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.isRemoteClient).toBe(false);
    });

    it('returns false when no globals are installed', () => {
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.isRemoteClient).toBe(false);
    });
  });

  describe('isAvailableRemotely()', () => {
    const snapshot = {
      v: 2,
      permissionCeiling: 'yolo',
      alwaysAllow: true,
      unavailable: [
        { method: 'workspace:registerFolder', reason: 'host-only' },
        { method: 'remoteAccess:enable', reason: 'desktop-admin' },
        { method: 'file:pick', reason: 'browser-fallback', fallback: 'upload' },
      ],
    } as const;

    function setup(
      isRemoteClient: boolean,
      remoteCapabilities: WebviewConfig['remoteCapabilities'],
    ) {
      installVsCodeApi({
        isElectron: true,
        isRemoteClient,
        remoteCapabilities,
      });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);
      expect(service.remoteCapabilities).toEqual(remoteCapabilities);
    }

    it('offers permission controls on desktop without a capability snapshot', () => {
      setup(false, undefined);
      expect(service.fullAutoAvailable).toBe(true);
      expect(service.alwaysAllowAvailable).toBe(true);
    });

    it('ignores all restrictions on desktop', () => {
      setup(false, snapshot);
      expect(service.fullAutoAvailable).toBe(true);
      expect(service.alwaysAllowAvailable).toBe(true);
      for (const { method } of snapshot.unavailable) {
        expect(service.isAvailableRemotely(method)).toBe(true);
      }
      expect(service.isAvailableRemotely('workspace:addFolder')).toBe(true);
    });

    it('blocks only listed methods for every snapshot reason', () => {
      setup(true, snapshot);
      expect(service.fullAutoAvailable).toBe(true);
      expect(service.alwaysAllowAvailable).toBe(true);
      for (const { method } of snapshot.unavailable) {
        expect(service.isAvailableRemotely(method)).toBe(false);
      }
      expect(service.isAvailableRemotely('workspace:addFolder')).toBe(true);
      expect(service.isAvailableRemotely('workspace:listRecent')).toBe(true);
    });

    it.each([
      { state: 'missing', capabilities: undefined },
      {
        state: 'old',
        capabilities: {
          v: 1,
          permissionCeiling: 'auto-edit',
          alwaysAllow: false,
          unavailable: [],
        } as unknown as WebviewConfig['remoteCapabilities'],
      },
      {
        state: 'incomplete',
        capabilities: {
          incomplete: true,
          permissionCeiling: 'auto-edit',
          alwaysAllow: false,
        } as const,
      },
    ])(
      'fails closed for every method with $state capabilities',
      ({ capabilities }) => {
        setup(true, capabilities);
        expect(service.fullAutoAvailable).toBe(false);
        expect(service.alwaysAllowAvailable).toBe(false);
        // A host-only method the client has no fallback for either.
        expect(service.isAvailableRemotely('workspace:registerFolder')).toBe(
          false,
        );
        // Every known browser-fallback method.
        for (const method of BROWSER_FALLBACK_METHOD_NAMES) {
          expect(service.isAvailableRemotely(method)).toBe(false);
        }
        // A method that would otherwise be shared is also blocked: the
        // snapshot is not trusted at all until a real one arrives.
        expect(service.isAvailableRemotely('workspace:listRecent')).toBe(false);
      },
    );
  });

  describe('openExternalLinkFallback()', () => {
    function setup(
      isRemoteClient: boolean,
      remoteCapabilities: WebviewConfig['remoteCapabilities'],
    ) {
      installVsCodeApi({
        isElectron: true,
        isRemoteClient,
        remoteCapabilities,
      });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);
    }

    afterEach(() => {
      (window.open as jest.Mock | undefined)?.mockRestore?.();
    });

    it('opens the link itself and returns true when the host route is unavailable', () => {
      setup(true, undefined);
      const openSpy = jest.spyOn(window, 'open').mockReturnValue(null);
      expect(service.openExternalLinkFallback('https://example.com/doc')).toBe(
        true,
      );
      expect(openSpy).toHaveBeenCalledWith(
        'https://example.com/doc',
        '_blank',
        'noopener,noreferrer',
      );
    });

    it('returns false without opening anything on desktop', () => {
      setup(false, undefined);
      const openSpy = jest.spyOn(window, 'open').mockReturnValue(null);
      expect(service.openExternalLinkFallback('https://example.com')).toBe(
        false,
      );
      expect(openSpy).not.toHaveBeenCalled();
    });

    it('returns false without opening anything for a non-http(s) URL', () => {
      setup(true, undefined);
      const openSpy = jest.spyOn(window, 'open').mockReturnValue(null);
      expect(service.openExternalLinkFallback('javascript:alert(1)')).toBe(
        false,
      );
      expect(openSpy).not.toHaveBeenCalled();
    });
  });

  // ── getPtahIconUri / getPtahUserIconUri ───────────────────────────────────

  describe('getPtahIconUri()', () => {
    it('returns iconUri from config when set', () => {
      installVsCodeApi({ iconUri: 'custom-icon.svg' });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.getPtahIconUri()).toBe('custom-icon.svg');
    });

    it('falls back to getAssetUri when iconUri is empty', () => {
      installVsCodeApi({
        iconUri: '',
        isElectron: false,
        extensionUri: 'vscode-resource://ext',
      });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      const uri = service.getPtahIconUri();
      expect(uri).toContain('assets/ptah-icon.svg');
    });
  });

  describe('getPtahUserIconUri()', () => {
    it('returns userIconUri from config when set', () => {
      installVsCodeApi({ userIconUri: 'user-avatar.png' });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.getPtahUserIconUri()).toBe('user-avatar.png');
    });

    it('falls back to getAssetUri when userIconUri is empty', () => {
      installVsCodeApi({
        userIconUri: '',
        isElectron: false,
        extensionUri: 'vscode-resource://ext',
      });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      const uri = service.getPtahUserIconUri();
      expect(uri).toContain('assets/user-icon.png');
    });
  });

  // ── postMessage ───────────────────────────────────────────────────────────

  describe('postMessage()', () => {
    it('calls vscode.postMessage when vscode api is present', () => {
      const { postMessage } = installVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      const msg = { type: 'RPC_CALL', payload: { method: 'test', params: {} } };
      service.postMessage(msg);

      expect(postMessage).toHaveBeenCalledWith(msg);
    });

    it('logs warning and does not throw when no vscode api', () => {
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      uninstallVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(() => service.postMessage({ type: 'test' })).not.toThrow();
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('not available'),
      );
      consoleSpy.mockRestore();
    });
  });

  // ── getState ──────────────────────────────────────────────────────────────

  describe('getState()', () => {
    it('reads Electron state once before writes, then merges and returns writes', () => {
      const { getState, setState } = installVsCodeApi({ isElectron: true });
      getState.mockReturnValue({ first: 1, second: 2 });
      service = TestBed.inject(VSCodeService);
      expect(service.getState('first')).toBe(1);
      expect(service.getState('second')).toBe(2);
      expect(service.getState('missing')).toBeUndefined();
      expect(getState).toHaveBeenCalledTimes(1);
      service.setState('third', 3);
      expect(getState).toHaveBeenCalledTimes(1);
      expect(setState).toHaveBeenCalledWith({ first: 1, second: 2, third: 3 });
      expect(service.getState('third')).toBe(3);
    });

    it.each([undefined, null, 42])(
      'caches an invalid Electron host state: %s',
      (value) => {
        const { getState } = installVsCodeApi({ isElectron: true });
        getState.mockReturnValue(value);
        service = TestBed.inject(VSCodeService);
        expect(service.getState('missing')).toBeUndefined();
        expect(service.getState('missing')).toBeUndefined();
        expect(getState).toHaveBeenCalledTimes(1);
      },
    );

    it('reads once for a new Electron root and not for the same root', () => {
      const { getState } = installVsCodeApi({ isElectron: true });
      service = TestBed.inject(VSCodeService);
      service.getState('a');
      service.updateWorkspaceRoot('/my/workspace');
      service.getState('b');
      expect(getState).toHaveBeenCalledTimes(1);
      service.updateWorkspaceRoot('/other');
      service.getState('c');
      service.getState('d');
      expect(getState).toHaveBeenCalledTimes(2);
    });

    it('drops root A keys after switching to root B following a read and write', () => {
      const { getState, setState } = installVsCodeApi({ isElectron: true });
      getState.mockReturnValue({ fromA: 'original' });
      service = TestBed.inject(VSCodeService);
      expect(service.getState('fromA')).toBe('original');
      service.setState('k1', 'A value');
      service.updateWorkspaceRoot('/root-b');
      getState.mockReturnValue({ fromB: 'next' });
      expect(service.getState('k1')).toBeUndefined();
      expect(service.getState('fromB')).toBe('next');
      service.setState('k2', 'B value');
      expect(getState).toHaveBeenCalledTimes(2);
      expect(setState).toHaveBeenLastCalledWith({
        fromB: 'next',
        k2: 'B value',
      });
    });

    it('warns once for a slow Electron read without state content', () => {
      const { getState } = installVsCodeApi({ isElectron: true });
      getState.mockReturnValue({ secret: 'private-value' });
      const warn = jest
        .spyOn(TestBed.inject(LoggingService), 'warn')
        .mockImplementation();
      jest
        .spyOn(performance, 'now')
        .mockReturnValueOnce(10)
        .mockReturnValueOnce(8122);
      service = TestBed.inject(VSCodeService);
      service.getState('secret');
      service.getState('secret');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        'VSCodeService',
        'slow sync state read {"durationMs":8112}',
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private-value');
    });

    it('calls the host for every non-Electron read', () => {
      const { getState } = installVsCodeApi();
      service = TestBed.inject(VSCodeService);
      service.getState('a');
      service.getState('b');
      expect(getState).toHaveBeenCalledTimes(2);
    });
    it('returns undefined when no vscode api', () => {
      uninstallVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.getState('my-key')).toBeUndefined();
    });

    it('returns undefined when vscode.getState returns null/undefined', () => {
      installVsCodeApi();
      getPtahWindow().vscode!.getState = jest.fn().mockReturnValue(null);
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.getState('my-key')).toBeUndefined();
    });

    it('returns the typed value from state object by key', () => {
      installVsCodeApi();
      getPtahWindow().vscode!.getState = jest.fn().mockReturnValue({
        'my-key': { data: 42 },
      });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.getState<{ data: number }>('my-key')).toEqual({
        data: 42,
      });
    });

    it('returns undefined for a key not in the state object', () => {
      installVsCodeApi();
      getPtahWindow().vscode!.getState = jest
        .fn()
        .mockReturnValue({ 'other-key': 'x' });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.getState('my-key')).toBeUndefined();
    });
  });

  // ── setState ──────────────────────────────────────────────────────────────

  describe('setState()', () => {
    it('logs warning and does not throw when no vscode api', () => {
      const consoleSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      uninstallVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(() => service.setState('key', { value: 1 })).not.toThrow();
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('not available'),
      );
      consoleSpy.mockRestore();
    });

    it('merges new key-value into existing state object', () => {
      const { setState, getState } = installVsCodeApi();
      getState.mockReturnValue({ 'existing-key': 'existing-value' });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      service.setState('new-key', { data: 123 });

      expect(setState).toHaveBeenCalledWith({
        'existing-key': 'existing-value',
        'new-key': { data: 123 },
      });
    });

    it('keeps an Electron route while later writes see stale async IPC state', () => {
      const { setState, getState } = installVsCodeApi({ isElectron: true });
      getState.mockReturnValue({ theme: 'dark' });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      const route = {
        v: 1,
        route: '/harness-builder/new-project/tab-1',
        seed: 'chat',
        panelId: 'electron-main',
      };
      service.setState('ptahRoute', route);
      service.updateWorkspaceRoot('/my/workspace');
      service.setState('layout', { mode: 'single' });

      expect(getState).toHaveBeenCalledTimes(1);
      expect(setState).toHaveBeenLastCalledWith({
        theme: 'dark',
        ptahRoute: route,
        layout: { mode: 'single' },
      });
      expect(service.getState('ptahRoute')).toEqual(route);
    });

    it('reads and merges the new workspace state after an Electron workspace switch', () => {
      const { setState, getState } = installVsCodeApi({ isElectron: true });
      getState.mockReturnValue({ branchA: 'main', layoutA: 'grid' });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      service.setState('ptahRoute', '/workspace-a/route');
      service.updateWorkspaceRoot('/workspace-b');
      getState.mockReturnValue({ branchB: 'feature', layoutB: 'single' });

      expect(service.getState('branchB')).toBe('feature');
      expect(service.getState('branchA')).toBeUndefined();
      expect(service.getState('ptahRoute')).toBeUndefined();

      service.setState('ptahRoute', '/workspace-b/route');

      expect(setState).toHaveBeenLastCalledWith({
        branchB: 'feature',
        layoutB: 'single',
        ptahRoute: '/workspace-b/route',
      });
      expect(service.getState('branchB')).toBe('feature');
    });

    it('creates new state object when current state is empty/null', () => {
      const { setState, getState } = installVsCodeApi();
      getState.mockReturnValue(null);
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      service.setState('key', 'value');

      expect(setState).toHaveBeenCalledWith({ key: 'value' });
    });
  });

  // ── handleMessage (MessageHandler implementation) ─────────────────────────

  describe('handleMessage()', () => {
    it('updates workspaceRoot when WORKSPACE_CHANGED payload has path', () => {
      installVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      service.handleMessage({
        type: MESSAGE_TYPES.WORKSPACE_CHANGED,
        payload: { workspaceInfo: { path: '/new/workspace' } },
      });

      expect(service.config().workspaceRoot).toBe('/new/workspace');
      expect(service.config().workspaceName).toBe('workspace');
    });

    it('is a no-op when payload is undefined', () => {
      installVsCodeApi({ workspaceRoot: '/original' });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(() => {
        service.handleMessage({ type: MESSAGE_TYPES.WORKSPACE_CHANGED });
      }).not.toThrow();

      expect(service.config().workspaceRoot).toBe('/original');
    });

    it('is a no-op when workspaceInfo is null', () => {
      installVsCodeApi({ workspaceRoot: '/original' });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(() => {
        service.handleMessage({
          type: MESSAGE_TYPES.WORKSPACE_CHANGED,
          payload: { workspaceInfo: null },
        });
      }).not.toThrow();

      expect(service.config().workspaceRoot).toBe('/original');
    });

    it('declares WORKSPACE_CHANGED in handledMessageTypes', () => {
      installVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.handledMessageTypes).toContain(
        MESSAGE_TYPES.WORKSPACE_CHANGED,
      );
    });
  });

  // ── REMOTE_RECONNECTED capability refresh ────────────────────────────────

  describe('REMOTE_RECONNECTED capability refresh', () => {
    const v2 = {
      v: 2,
      permissionCeiling: 'yolo',
      alwaysAllow: true,
      unavailable: [{ method: 'remoteAccess:enable', reason: 'desktop-admin' }],
    } as unknown as WebviewConfig['remoteCapabilities'];
    const v2Other = {
      v: 2,
      permissionCeiling: 'yolo',
      alwaysAllow: true,
      unavailable: [],
    } as unknown as WebviewConfig['remoteCapabilities'];
    const incomplete = {
      incomplete: true,
      permissionCeiling: 'auto-edit',
      alwaysAllow: false,
    } as unknown as WebviewConfig['remoteCapabilities'];

    function replaceGlobalConfig(
      remoteCapabilities: WebviewConfig['remoteCapabilities'],
      extra: Partial<WebviewConfig> = {},
    ): void {
      // The bridge replaces the whole global after it validated the snapshot.
      getPtahWindow().ptahConfig = {
        ...getPtahWindow().ptahConfig,
        remoteCapabilities,
        ...extra,
      };
    }

    function reconnect(payload?: unknown): void {
      service.handleMessage({
        type: MESSAGE_TYPES.REMOTE_RECONNECTED,
        payload,
      });
    }

    function availability() {
      return {
        fullAuto: service.fullAutoAvailable,
        alwaysAllow: service.alwaysAllowAvailable,
        method: service.isAvailableRemotely('remoteAccess:enable'),
        other: service.isAvailableRemotely('workspace:listRecent'),
      };
    }

    it('declares REMOTE_RECONNECTED in handledMessageTypes', () => {
      installVsCodeApi({ isElectron: true, isRemoteClient: true });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      expect(service.handledMessageTypes).toContain(
        MESSAGE_TYPES.REMOTE_RECONNECTED,
      );
    });

    it('follows v2 -> incomplete -> v2 on one instance', () => {
      installVsCodeApi({
        isElectron: true,
        isRemoteClient: true,
        remoteCapabilities: v2,
      });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);
      expect(availability()).toEqual({
        fullAuto: true,
        alwaysAllow: true,
        method: false,
        other: true,
      });

      replaceGlobalConfig(incomplete);
      reconnect();
      expect(service.remoteCapabilities).toBe(incomplete);
      expect(availability()).toEqual({
        fullAuto: false,
        alwaysAllow: false,
        method: false,
        other: false,
      });

      replaceGlobalConfig(v2Other);
      reconnect();
      expect(service.remoteCapabilities).toBe(v2Other);
      expect(availability()).toEqual({
        fullAuto: true,
        alwaysAllow: true,
        method: true,
        other: true,
      });
    });

    it('shows the new value to a handler that runs after it in the same message', () => {
      installVsCodeApi({
        isElectron: true,
        isRemoteClient: true,
        remoteCapabilities: v2,
      });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);
      const seen: boolean[] = [];
      const consumer = {
        handledMessageTypes: [MESSAGE_TYPES.REMOTE_RECONNECTED],
        handleMessage: () => seen.push(service.fullAutoAvailable),
      };
      // The router calls the handlers of one type in registration order. The
      // webview config registers VSCodeService before every other handler of
      // this message.
      const handlers = [service, consumer];

      replaceGlobalConfig(incomplete);
      for (const handler of handlers) {
        handler.handleMessage({ type: MESSAGE_TYPES.REMOTE_RECONNECTED });
      }
      replaceGlobalConfig(v2);
      for (const handler of handlers) {
        handler.handleMessage({ type: MESSAGE_TYPES.REMOTE_RECONNECTED });
      }

      expect(seen).toEqual([false, true]);
    });

    it('takes the snapshot from the global, never from the message payload', () => {
      installVsCodeApi({
        isElectron: true,
        isRemoteClient: true,
        remoteCapabilities: incomplete,
      });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      reconnect({ remoteCapabilities: v2, isRemoteClient: true });

      expect(service.remoteCapabilities).toBe(incomplete);
      expect(service.fullAutoAvailable).toBe(false);
    });

    it('does not change a desktop renderer', () => {
      installVsCodeApi({ isElectron: true, isRemoteClient: false });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);
      const before = service.config();

      replaceGlobalConfig(incomplete);
      reconnect();

      expect(service.config()).toBe(before);
      expect(service.remoteCapabilities).toBeUndefined();
      expect(service.fullAutoAvailable).toBe(true);
    });

    it('ignores a global that is no longer a remote client config', () => {
      installVsCodeApi({
        isElectron: true,
        isRemoteClient: true,
        remoteCapabilities: v2,
      });
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      replaceGlobalConfig(incomplete, { isRemoteClient: false });
      reconnect();

      expect(service.remoteCapabilities).toBe(v2);
    });
  });

  // ── Factory functions ─────────────────────────────────────────────────────

  describe('initializeVSCodeService()', () => {
    it('returns a no-op function', () => {
      installVsCodeApi();
      TestBed.configureTestingModule({ providers: [VSCodeService] });
      service = TestBed.inject(VSCodeService);

      const fn = initializeVSCodeService(service);
      expect(typeof fn).toBe('function');
      expect(() => fn()).not.toThrow();
    });
  });

  describe('provideVSCodeService()', () => {
    it('returns an array with VSCodeService and an APP_INITIALIZER provider', () => {
      const providers = provideVSCodeService();
      expect(Array.isArray(providers)).toBe(true);
      expect(providers.length).toBe(2);
    });
  });
});
