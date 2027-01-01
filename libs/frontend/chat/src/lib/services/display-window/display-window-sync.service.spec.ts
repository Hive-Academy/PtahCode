import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ClaudeRpcService,
  ThemeService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  DISPLAY_WINDOW_STATE_MAX_BYTES,
  DISPLAY_WINDOW_PUSH_TYPES,
  type ArtifactRecord,
} from '@ptah-extension/shared';
import { ActionBannerService } from '../action-banner.service';
import { ArtifactStore } from '../artifact.store';
import { DisplayDockState } from '../display-dock/display-dock.state';
import {
  DisplayWindowSync,
  type DisplayWindowSource,
} from './display-window-sync.service';

const artifact: ArtifactRecord = {
  id: 'abcdefghijklmnop',
  title: 'Preview',
  revision: 1,
  sessionId: 'tab-1',
  viewerUrl: 'ptah-artifact://abcdefghijklmnop/index.html',
  createdAt: '2026-10-20T12:00:00.000Z',
};

const settle = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

type RpcReply = { success: boolean; data?: unknown; error?: string };

describe('DisplayWindowSync', () => {
  let replies: Record<string, RpcReply>;
  let call: jest.Mock;
  // Pending animation frames by id. Angular's zoneless scheduler also uses
  // requestAnimationFrame and cancels its own frame, so cancel removes one id only.
  let frames: Map<number, () => void>;
  let nextFrameId: number;
  let isElectron: boolean;
  let available: boolean;
  const theme = signal('ptah-glass');
  const artifacts = signal<readonly ArtifactRecord[]>([]);

  beforeEach(() => {
    frames = new Map();
    nextFrameId = 0;
    isElectron = true;
    available = true;
    theme.set('ptah-glass');
    artifacts.set([]);
    replies = {
      'displayWindow:status': {
        success: true,
        data: { supported: true, open: false },
      },
      'displayWindow:open': { success: true, data: { ok: true } },
      'displayWindow:close': { success: true, data: { closed: true } },
      'displayWindow:publishState': {
        success: true,
        data: { delivered: true },
      },
    };
    call = jest.fn(
      async (method: string) =>
        replies[method] ?? { success: false, error: 'unknown' },
    );
    jest
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        nextFrameId += 1;
        frames.set(nextFrameId, () => callback(0));
        return nextFrameId;
      });
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      frames.delete(id);
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function setup(): {
    sync: DisplayWindowSync;
    dock: DisplayDockState;
    tabId: WritableSignal<string | null>;
    source: DisplayWindowSource;
    unbind: () => void;
    focusVersion: WritableSignal<number>;
  } {
    TestBed.configureTestingModule({
      providers: [
        { provide: ActionBannerService, useValue: { showError: jest.fn() } },
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: VSCodeService,
          useValue: { isElectron, isAvailableRemotely: () => available },
        },
        {
          provide: ThemeService,
          useValue: {
            currentTheme: theme,
            isDarkMode: () => theme() !== 'ptah-glass-light',
          },
        },
        {
          provide: ArtifactStore,
          useValue: { panelArtifacts: () => artifacts() },
        },
      ],
    });
    const sync = TestBed.inject(DisplayWindowSync);
    const dock = new DisplayDockState();
    const tabId = signal<string | null>('tab-1');
    const focusVersion = signal(0);
    const source = { tabId, dock, focusVersion };
    const unbind = sync.bindSource(source);
    return { sync, dock, tabId, source, unbind, focusVersion };
  }

  it('honors a native window close during the current streaming turn', async () => {
    const { dock, sync } = setup();
    dock.requestAutoOpen('tab-1', 'turn-1', 'id:chart');
    await flushFrame();
    sync.handleMessage({ type: DISPLAY_WINDOW_PUSH_TYPES.closed });
    dock.requestAutoOpen('tab-1', 'turn-1', 'id:chart');
    await flushFrame();
    expect(
      call.mock.calls.filter(([method]) => method === 'displayWindow:open'),
    ).toHaveLength(1);
    dock.openSurface('tab-1', 'id:chart');
    await flushFrame();
    expect(
      call.mock.calls.filter(([method]) => method === 'displayWindow:open'),
    ).toHaveLength(2);
  });

  it('does not replay an old open request after its view was closed and rebound', async () => {
    const { dock, sync, source, unbind } = setup();
    dock.open('tab-1');
    await flushFrame();
    sync.handleMessage({ type: DISPLAY_WINDOW_PUSH_TYPES.closed });
    unbind();
    sync.bindSource(source);
    await flushFrame();
    expect(
      call.mock.calls.filter(([method]) => method === 'displayWindow:open'),
    ).toHaveLength(1);
  });

  it('opens automatically, refreshes without focusing, and focuses an explicit file click', async () => {
    const { dock } = setup();
    dock.requestArtifactAutoOpen('tab-1', 'artifact-a');
    await flushFrame();
    await flushFrame();
    expect(
      call.mock.calls.filter(([method]) => method === 'displayWindow:open'),
    ).toHaveLength(1);
    dock.requestArtifactAutoOpen('tab-1', 'artifact-b');
    await flushFrame();
    expect(
      call.mock.calls.filter(([method]) => method === 'displayWindow:open'),
    ).toHaveLength(1);
    dock.openFile('tab-1', {
      kind: 'image-file',
      title: 'Image',
      path: '/image.png',
    });
    await flushFrame();
    expect(
      call.mock.calls.filter(([method]) => method === 'displayWindow:open'),
    ).toHaveLength(2);
  });

  it('keeps the inline fallback on hosts without detached display support', async () => {
    isElectron = false;
    const { dock } = setup();
    dock.requestArtifactAutoOpen('tab-1', 'artifact-a');
    await flushFrame();
    expect(call).not.toHaveBeenCalledWith('displayWindow:open', {});
  });

  it('never opens or reads the window on a client that cannot have one', async () => {
    available = false;
    const { dock, sync } = setup();
    dock.requestAutoOpen('tab-1', 'turn-1', 'id:chart');
    await flushFrame();
    expect(sync.error()).toBeNull();
    dock.openSurface('tab-1', 'id:chart');
    await flushFrame();
    dock.close('tab-1');
    dock.openSurface('tab-1', 'id:chart');
    await flushFrame();
    expect(dock.tab('tab-1')).toMatchObject({
      open: true,
      selection: { kind: 'surface', surfaceKey: 'id:chart' },
    });
    expect(sync.error()).toBeNull();
    expect(
      TestBed.inject(ActionBannerService).showError,
    ).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it.each([
    ['closed', { type: DISPLAY_WINDOW_PUSH_TYPES.closed }],
    [
      'attach',
      {
        type: DISPLAY_WINDOW_PUSH_TYPES.action,
        payload: { tabId: 'tab-1', action: { type: 'attach' } },
      },
    ],
    [
      'select',
      {
        type: DISPLAY_WINDOW_PUSH_TYPES.action,
        payload: { tabId: 'tab-1', action: { type: 'select', key: 'id:b' } },
      },
    ],
  ])(
    'ignores a %s push of the desktop window on a remote client',
    async (_name, message) => {
      available = false;
      replies['displayWindow:close'] = { success: false, error: 'HOST_ONLY' };
      const { dock, sync } = setup();
      dock.openSurface('tab-1', 'id:chart');
      await flushFrame();
      sync.handleMessage(message);
      await settle();
      expect(dock.tab('tab-1')).toMatchObject({
        open: true,
        selection: { kind: 'surface', surfaceKey: 'id:chart' },
      });
      expect(call).not.toHaveBeenCalled();
      expect(sync.error()).toBeNull();
      expect(
        TestBed.inject(ActionBannerService).showError,
      ).not.toHaveBeenCalled();
    },
  );

  it('routes a background-tab display without changing the active chat tab', async () => {
    const { dock, tabId } = setup();
    dock.openFile('tab-2', {
      kind: 'image-file',
      title: 'Image',
      path: '/image.png',
    });
    await flushFrame();
    await flushFrame();
    expect(tabId()).toBe('tab-1');
    expect(call).toHaveBeenCalledWith(
      'displayWindow:publishState',
      expect.objectContaining({ tabId: 'tab-2' }),
    );
  });

  function publishCalls(): unknown[][] {
    return call.mock.calls.filter(
      ([method]) => method === 'displayWindow:publishState',
    );
  }

  /** Runs effects, waits past the publish timer, and runs pending rAF frames. */
  async function flushFrame(): Promise<void> {
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve, 25));
    const pending = [...frames.values()];
    frames.clear();
    for (const frame of pending) frame();
    await Promise.resolve();
  }

  function lastPublished(): { tabId: string; state: Record<string, unknown> } {
    const last = publishCalls().at(-1) as [
      string,
      { tabId: string; state: Record<string, unknown> },
    ];
    return last[1];
  }

  it('asks the status once on Electron and restores a detached window', async () => {
    replies['displayWindow:status'] = {
      success: true,
      data: { supported: true, open: true },
    };
    const { sync } = setup();
    await settle();
    expect(call).toHaveBeenCalledWith('displayWindow:status', {});
    expect(sync.detached()).toBe(true);
  });

  it('replaces a cached embed snapshot with a notice after reload has no bound source', async () => {
    replies['displayWindow:status'] = {
      success: true,
      data: { supported: true, open: true, tabId: 'tab-embed' },
    };
    const { sync, unbind } = setup();
    unbind();
    await settle();
    await flushFrame();
    expect(sync.detached()).toBe(true);
    expect(lastPublished().tabId).toBe('tab-embed');
    expect(lastPublished().state).toMatchObject({ notice: expect.any(String) });
  });

  it('does not ask the status outside Electron', () => {
    isElectron = false;
    setup();
    expect(call).not.toHaveBeenCalledWith('displayWindow:status', {});
  });

  it('detach opens the window and publishes the bound tab once per tick, only on change', async () => {
    artifacts.set([artifact]);
    const { sync, dock } = setup();
    await sync.focus();
    expect(sync.detached()).toBe(true);
    expect(sync.error()).toBeNull();

    await flushFrame();
    expect(publishCalls()).toHaveLength(1);
    const [, params] = publishCalls()[0] as [
      string,
      { tabId: string; revision: number; state: Record<string, unknown> },
    ];
    expect(params.tabId).toBe('tab-1');
    expect(params.revision).toBe(1);
    expect(params.state['artifacts']).toEqual([artifact]);
    expect(params.state['theme']).toEqual({ name: 'ptah-glass', mode: 'dark' });

    // No change: no publish.
    await flushFrame();
    expect(publishCalls()).toHaveLength(1);

    // Two changes in one tick: one publish.
    dock.openArtifact('tab-1', artifact.id);
    theme.set('ptah-glass-light');
    await flushFrame();
    expect(publishCalls()).toHaveLength(2);
    const [, next] = publishCalls()[1] as [
      string,
      { revision: number; state: Record<string, unknown> },
    ];
    expect(next.revision).toBe(2);
    expect(next.state['selectedKey']).toBe(`artifact:${artifact.id}`);
    expect(next.state['theme']).toEqual({
      name: 'ptah-glass-light',
      mode: 'light',
    });
  });

  it('keeps publishing while no animation frame runs (main window minimized)', async () => {
    const { sync, dock } = setup();
    await sync.focus();
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(publishCalls()).toHaveLength(1);
    dock.openArtifact('tab-1', artifact.id);
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve, 25));
    // No rAF frame was run, yet both publishes went out.
    expect(publishCalls()).toHaveLength(2);
  });

  it('retries a failed publish a bounded number of times', async () => {
    jest.useFakeTimers();
    replies['displayWindow:publishState'] = { success: false, error: 'down' };
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const { sync } = setup();
    await sync.focus();
    TestBed.tick();
    await jest.advanceTimersByTimeAsync(16);
    expect(publishCalls()).toHaveLength(1);
    // 500, 1000 and 1500 ms backoff: three retries, then it stops.
    await jest.advanceTimersByTimeAsync(10_000);
    expect(publishCalls()).toHaveLength(4);
    expect(warn).toHaveBeenCalledTimes(4);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(publishCalls()).toHaveLength(4);
  });

  it('a retry after a failed publish succeeds without a dock change', async () => {
    jest.useFakeTimers();
    replies['displayWindow:publishState'] = { success: false, error: 'down' };
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { sync } = setup();
    await sync.focus();
    TestBed.tick();
    await jest.advanceTimersByTimeAsync(16);
    replies['displayWindow:publishState'] = {
      success: true,
      data: { delivered: true },
    };
    await jest.advanceTimersByTimeAsync(500);
    expect(publishCalls()).toHaveLength(2);
    expect((publishCalls()[1] as [string, { tabId: string }])[1].tabId).toBe(
      'tab-1',
    );
    await jest.advanceTimersByTimeAsync(10_000);
    expect(publishCalls()).toHaveLength(2);
  });

  it('publishes an artifact request automatically', async () => {
    const { dock } = setup();
    dock.openArtifact('tab-1', artifact.id);
    await flushFrame();
    await flushFrame();
    expect(publishCalls()).toHaveLength(1);
  });

  it('reports a host without a window and stays attached', async () => {
    replies['displayWindow:open'] = {
      success: true,
      data: { ok: false, reason: 'desktop-only' },
    };
    const { sync } = setup();
    await sync.focus();
    expect(sync.detached()).toBe(false);
    expect(sync.error()).toContain('desktop app only');
  });

  it('refuses a snapshot over the size cap', async () => {
    artifacts.set([
      { ...artifact, title: 'x'.repeat(DISPLAY_WINDOW_STATE_MAX_BYTES) },
    ]);
    const { sync } = setup();
    await sync.focus();
    await flushFrame();
    // The window gets a small notice instead of keeping old content.
    expect(publishCalls()).toHaveLength(1);
    expect(lastPublished().state['notice']).toContain('too large');
    expect(lastPublished().state['artifacts']).toEqual([]);
    expect(sync.error()).toContain('too large');
  });

  it('publishes a notice when the source unbinds while detached', async () => {
    artifacts.set([artifact]);
    const { sync, tabId } = setup();
    await sync.focus();
    await flushFrame();
    expect(lastPublished().state['artifacts']).toEqual([artifact]);
    tabId.set(null);
    await flushFrame();
    expect(publishCalls()).toHaveLength(2);
    expect(lastPublished().tabId).toBe('tab-1');
    expect(lastPublished().state['notice']).toContain('no chat tab');
    expect(lastPublished().state['artifacts']).toEqual([]);
  });

  it('the closed push attaches again', async () => {
    const { sync } = setup();
    await sync.focus();
    sync.handleMessage({ type: 'displayWindow:closed' });
    expect(sync.detached()).toBe(false);
  });

  it('applies an action only to the bound tab', async () => {
    const { sync, dock } = setup();
    sync.handleMessage({
      type: 'displayWindow:action',
      payload: { tabId: 'tab-1', action: { type: 'select', key: 'id:stats' } },
    });
    expect(dock.tab('tab-1').selection).toEqual({
      kind: 'surface',
      surfaceKey: 'id:stats',
    });

    sync.handleMessage({
      type: 'displayWindow:action',
      payload: { tabId: 'tab-2', action: { type: 'select', key: 'id:other' } },
    });
    expect(dock.tab('tab-2').selection).toBeNull();
    expect(dock.tab('tab-1').selection).toEqual({
      kind: 'surface',
      surfaceKey: 'id:stats',
    });
  });

  it('republishes the current view after dropping a stale-tab action', async () => {
    const { sync } = setup();
    await sync.focus();
    await flushFrame();
    expect(publishCalls()).toHaveLength(1);
    sync.handleMessage({
      type: 'displayWindow:action',
      payload: { tabId: 'tab-old', action: { type: 'select', key: 'id:old' } },
    });
    await flushFrame();
    expect(publishCalls()).toHaveLength(2);
    expect(lastPublished().tabId).toBe('tab-1');
  });

  it('the attach action from a stale tab still closes the window', async () => {
    const { sync } = setup();
    await sync.focus();
    sync.handleMessage({
      type: 'displayWindow:action',
      payload: { tabId: 'tab-old', action: { type: 'attach' } },
    });
    await settle();
    expect(call).toHaveBeenCalledWith('displayWindow:close', {});
    expect(sync.detached()).toBe(false);
  });

  it('ignores an invalid action payload', () => {
    const { sync, dock } = setup();
    const before = dock.tab('tab-1');
    sync.handleMessage({
      type: 'displayWindow:action',
      payload: { tabId: 'tab-1', action: { type: 'eval' } },
    });
    expect(dock.tab('tab-1')).toBe(before);
  });

  it('clears the full-screen request when the window leaves full screen', () => {
    const { sync, dock } = setup();
    dock.requestFullscreenArtifact('tab-1', artifact.id);
    sync.handleMessage({
      type: 'displayWindow:action',
      payload: { tabId: 'tab-1', action: { type: 'fullscreen-closed' } },
    });
    expect(dock.fullscreenArtifact('tab-1')).toBeNull();
  });

  it('the attach action closes the window', async () => {
    const { sync } = setup();
    await sync.focus();
    sync.handleMessage({
      type: 'displayWindow:action',
      payload: { tabId: 'tab-1', action: { type: 'attach' } },
    });
    await settle();
    expect(call).toHaveBeenCalledWith('displayWindow:close', {});
    expect(sync.detached()).toBe(false);
  });

  it('binds the single window to the focused Command Center session and restores chat', async () => {
    const { sync, dock: chatDock } = setup();
    const commandDock = new DisplayDockState();
    const focusedSession = signal<string | null>('command-root');
    commandDock.openFile('command-root', {
      kind: 'markdown-file',
      path: '/root/report.md',
      workspaceRoot: '/root',
      title: 'report.md',
    });
    const unbind = sync.bindSource({
      tabId: focusedSession,
      dock: commandDock,
      focusVersion: signal(0),
    });
    await sync.focus();
    expect(sync.count()).toBe(1);
    sync.handleMessage({
      type: 'displayWindow:action',
      payload: {
        tabId: 'command-root',
        action: { type: 'select', key: 'file:chosen' },
      },
    });
    expect(commandDock.tab('command-root').selection).toEqual({
      kind: 'file',
      fileKey: 'file:chosen',
    });
    expect(chatDock.tab('tab-1').selection).toBeNull();
    focusedSession.set('command-child');
    expect(sync.count()).toBe(0);
    unbind();
    chatDock.openFile('tab-1', {
      kind: 'image-file',
      path: '/root/photo.png',
      workspaceRoot: '/root',
      title: 'photo.png',
    });
    expect(sync.count()).toBe(1);
  });

  it('follows ChatView, Command Center, then ChatView focus and falls back on close', async () => {
    const { sync, dock: chatDock } = setup();
    const chatFocus = signal(0);
    const commandFocus = signal(0);
    const chatTab = signal<string | null>('chat-focused');
    const unbindChat = sync.bindSource({
      tabId: chatTab,
      dock: chatDock,
      focusVersion: chatFocus,
    });
    const commandDock = new DisplayDockState();
    const unbindCommand = sync.bindSource({
      tabId: signal('command-focused'),
      dock: commandDock,
      focusVersion: commandFocus,
    });
    await sync.focus();
    chatFocus.set(1);
    await flushFrame();
    expect(lastPublished().tabId).toBe('chat-focused');
    commandFocus.set(1);
    await flushFrame();
    expect(lastPublished().tabId).toBe('command-focused');
    chatFocus.set(2);
    await flushFrame();
    expect(lastPublished().tabId).toBe('chat-focused');
    chatTab.set(null);
    await flushFrame();
    expect(lastPublished().tabId).toBe('command-focused');
    unbindCommand();
    unbindChat();
  });

  it('keeps the main view bound when a passive embed registers later', async () => {
    const { sync } = setup();
    const embed = {
      tabId: signal<string | null>('tab-embed'),
      dock: new DisplayDockState(),
      focusVersion: signal(0),
      passive: true,
    };
    const unbindEmbed = sync.bindSource(embed);
    await sync.focus();
    await flushFrame();
    expect(lastPublished().tabId).toBe('tab-1');
    embed.dock.open('tab-embed');
    await flushFrame();
    expect(lastPublished().tabId).toBe('tab-embed');
    unbindEmbed();
  });

  it('keeps an explicitly selected passive embed bound through main view focus', async () => {
    const { sync, focusVersion: mainFocus } = setup();
    const embed = {
      tabId: signal<string | null>('tab-embed'),
      dock: new DisplayDockState(),
      focusVersion: signal(0),
      passive: true,
    };
    sync.bindSource(embed);
    embed.dock.open('tab-embed');
    await flushFrame();
    mainFocus.update((version) => version + 1);
    TestBed.tick();
    await flushFrame();
    expect(lastPublished().tabId).toBe('tab-embed');
  });

  it('rebinds to the view that opens a display and ignores inactive view updates', async () => {
    const { sync, dock: firstDock } = setup();
    const secondDock = new DisplayDockState();
    const second = {
      tabId: signal<string | null>('tab-2'),
      dock: secondDock,
      focusVersion: signal(0),
      passive: true,
    };
    const unbindSecond = sync.bindSource(second);
    await sync.focus();
    await flushFrame();
    expect(lastPublished().tabId).toBe('tab-1');
    secondDock.select('tab-2', { kind: 'artifact', artifactId: artifact.id });
    await flushFrame();
    expect(publishCalls()).toHaveLength(1);
    secondDock.open('tab-2');
    await flushFrame();
    await flushFrame();
    expect(lastPublished().tabId).toBe('tab-2');
    firstDock.select('tab-1', { kind: 'artifact', artifactId: artifact.id });
    await flushFrame();
    expect(publishCalls()).toHaveLength(2);
    unbindSecond();
    await flushFrame();
    expect(lastPublished().tabId).toBe('tab-1');
    expect(sync.count()).toBe(0);
    const publishedAfterUnbind = publishCalls().length;
    secondDock.openArtifact('tab-2', 'another');
    await flushFrame();
    expect(publishCalls()).toHaveLength(publishedAfterUnbind);
  });

  it('unbinding stops the actions and the snapshot', async () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: ActionBannerService, useValue: { showError: jest.fn() } },
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: VSCodeService,
          useValue: { isElectron: false, isAvailableRemotely: () => true },
        },
        {
          provide: ThemeService,
          useValue: { currentTheme: theme, isDarkMode: () => true },
        },
        { provide: ArtifactStore, useValue: { panelArtifacts: () => [] } },
      ],
    });
    const sync = TestBed.inject(DisplayWindowSync);
    const dock = new DisplayDockState();
    const unbind = sync.bindSource({
      tabId: signal('tab-1'),
      dock,
      focusVersion: signal(0),
    });
    unbind();
    sync.handleMessage({
      type: 'displayWindow:action',
      payload: { tabId: 'tab-1', action: { type: 'select', key: 'id:stats' } },
    });
    expect(dock.tab('tab-1').selection).toBeNull();
    expect(sync.count()).toBe(0);
  });
});
