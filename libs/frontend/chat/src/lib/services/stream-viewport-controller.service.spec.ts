import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, SurfaceRouterService } from '@ptah-extension/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import { StreamViewportController } from './stream-viewport-controller.service';

describe('StreamViewportController', () => {
  let activeTabId: ReturnType<typeof signal<string | null>>;
  let visibleTabIds: ReturnType<typeof signal<ReadonlySet<string>>>;
  let currentSurface: ReturnType<typeof signal<string>>;
  let call: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    activeTabId = signal('tab-1');
    visibleTabIds = signal(new Set(['tab-2']));
    currentSurface = signal('chat');
    call = jest.fn().mockResolvedValue({
      success: true,
      data: { acceptedProtocolVersion: 2 },
    });
    TestBed.configureTestingModule({
      providers: [
        StreamViewportController,
        {
          provide: TabManagerService,
          useValue: { activeTabId, visibleTabIds },
        },
        { provide: SurfaceRouterService, useValue: { currentSurface } },
        { provide: ClaudeRpcService, useValue: { call } },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
  });

  it('declares a distinct, debounced viewport and exposes its tiers after v2 acceptance', async () => {
    const controller = TestBed.inject(StreamViewportController);
    TestBed.flushEffects();
    jest.advanceTimersByTime(50);
    await Promise.resolve();

    expect(call).toHaveBeenCalledWith('chat:setStreamViewport', {
      protocolVersion: 2,
      focusedTabId: 'tab-1',
      visibleTabIds: ['tab-1', 'tab-2'],
    });
    expect(controller.tierFor('tab-1')).toBe('focused');
    expect(controller.tierFor('tab-2')).toBe('visible');
    expect(controller.tierFor('tab-3')).toBe('hidden');

    activeTabId.set('tab-2');
    TestBed.flushEffects();
    jest.advanceTimersByTime(50);
    await Promise.resolve();
    expect(call).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenLastCalledWith('chat:setStreamViewport', {
      protocolVersion: 2,
      focusedTabId: 'tab-2',
      visibleTabIds: ['tab-2'],
    });
  });

  it('falls back to focused scheduling when v2 is not accepted', async () => {
    call.mockResolvedValueOnce({
      success: true,
      data: { acceptedProtocolVersion: 1 },
    });
    const controller = TestBed.inject(StreamViewportController);
    TestBed.flushEffects();
    jest.advanceTimersByTime(50);
    await Promise.resolve();

    expect(controller.tierFor('hidden-tab')).toBe('focused');
  });

  it('keeps focused scheduling when the declaration resolves without a reply', async () => {
    call.mockResolvedValueOnce(undefined);
    const controller = TestBed.inject(StreamViewportController);
    TestBed.flushEffects();
    jest.advanceTimersByTime(50);
    await Promise.resolve();
    expect(controller.tierFor('tab-2')).toBe('focused');
  });

  it('records an immediate resync declaration before the pending viewport debounce', async () => {
    const controller = TestBed.inject(StreamViewportController);
    TestBed.flushEffects();
    jest.advanceTimersByTime(50);
    await Promise.resolve();
    call.mockClear();
    activeTabId.set('tab-2');
    TestBed.flushEffects();
    await controller.requestStreamResync('tab-3');
    jest.advanceTimersByTime(50);
    await Promise.resolve();
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith('chat:setStreamViewport', {
      protocolVersion: 2,
      focusedTabId: 'tab-2',
      visibleTabIds: ['tab-2'],
      resyncTabIds: ['tab-3'],
    });
  });

  it('requests one immediate resync with the current viewport only after v2 acceptance', async () => {
    const controller = TestBed.inject(StreamViewportController);
    await controller.requestStreamResync('tab-3');
    expect(call).not.toHaveBeenCalled();
    TestBed.flushEffects();
    jest.advanceTimersByTime(50);
    await Promise.resolve();
    call.mockClear();
    await controller.requestStreamResync('tab-3');
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith('chat:setStreamViewport', {
      protocolVersion: 2,
      focusedTabId: 'tab-1',
      visibleTabIds: ['tab-1', 'tab-2'],
      resyncTabIds: ['tab-3'],
    });
    TestBed.flushEffects();
    jest.advanceTimersByTime(50);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('warns and resolves when an immediate resync RPC rejects', async () => {
    const controller = TestBed.inject(StreamViewportController);
    TestBed.flushEffects();
    jest.advanceTimersByTime(50);
    await Promise.resolve();
    call.mockRejectedValueOnce(new Error('offline'));
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    await expect(
      controller.requestStreamResync('tab-3'),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      '[StreamViewportController] stream resync request failed',
    );
    warn.mockRestore();
  });

  it('resyncOnReconnect declares viewport with deduplicated resyncTabIds even before prior v2 acceptance', async () => {
    const controller = TestBed.inject(StreamViewportController);
    const accepted = await controller.resyncOnReconnect(['tab-1', 'tab-1', '']);
    expect(accepted).toBe(true);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith('chat:setStreamViewport', {
      protocolVersion: 2,
      focusedTabId: 'tab-1',
      visibleTabIds: ['tab-1', 'tab-2'],
      resyncTabIds: ['tab-1'],
    });
    expect(controller.tierFor('tab-3')).toBe('hidden');
  });

  it('resyncOnReconnect returns false when the host falls back to v1 or fails', async () => {
    call.mockResolvedValueOnce({
      success: true,
      data: { acceptedProtocolVersion: 1 },
    });
    const controller = TestBed.inject(StreamViewportController);
    await expect(controller.resyncOnReconnect(['tab-1'])).resolves.toBe(false);
  });

  it('clears declaredViewport when resyncOnReconnect fails so a later effect can re-declare', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    const controller = TestBed.inject(StreamViewportController);
    TestBed.flushEffects();

    call.mockRejectedValueOnce(new Error('offline'));
    await expect(controller.resyncOnReconnect(['tab-1'])).resolves.toBe(false);
    expect(call).toHaveBeenCalledTimes(1);

    // Change surface away and back to trigger the effect for the same chat viewport.
    currentSurface.set('settings');
    TestBed.flushEffects();
    currentSurface.set('chat');
    TestBed.flushEffects();
    jest.advanceTimersByTime(50);
    await Promise.resolve();

    expect(call).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenLastCalledWith('chat:setStreamViewport', {
      protocolVersion: 2,
      focusedTabId: 'tab-1',
      visibleTabIds: ['tab-1', 'tab-2'],
    });
    expect(controller.tierFor('tab-3')).toBe('hidden');
    warn.mockRestore();
  });

  it('clears declaredViewport when requestStreamResync fails so a pending debounced declaration still runs', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    const controller = TestBed.inject(StreamViewportController);
    TestBed.flushEffects();
    jest.advanceTimersByTime(50);
    await Promise.resolve();
    call.mockClear();

    activeTabId.set('tab-2');
    TestBed.flushEffects();

    call.mockRejectedValueOnce(new Error('offline'));
    await controller.requestStreamResync('tab-3');
    expect(call).toHaveBeenCalledTimes(1);

    // The pending debounced declaration for tab-2 runs instead of being skipped.
    jest.advanceTimersByTime(50);
    await Promise.resolve();

    expect(call).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenLastCalledWith('chat:setStreamViewport', {
      protocolVersion: 2,
      focusedTabId: 'tab-2',
      visibleTabIds: ['tab-2'],
    });
    warn.mockRestore();
  });
});
