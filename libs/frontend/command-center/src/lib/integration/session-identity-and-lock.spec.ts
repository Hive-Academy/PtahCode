import { CommandCenterVoiceService } from '../voice/command-center-voice.service';
import { TestBed } from '@angular/core/testing';
import { CommandCenterSendLockService } from '@ptah-extension/chat-state';
import { CommandCenterSessionCoordinator } from '../model/session-coordinator';
import { PcmCapture } from '@ptah-extension/live-voice';
import { createHarness } from './integration-harness.testing';

describe('Command Center session integration', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('opens the marked chat session and sends text through the existing sender', async () => {
    const { fixture, sender } = createHarness();
    const page = fixture.componentInstance.page;
    expect(await page.open()).toBeNull();
    page.coordinator.chooseCurrentTab();
    expect(page.store.sessionId()).toBe('11111111-1111-4111-8111-111111111111');
    await page.sendCommand('Investigate CI');
    expect(sender.send).toHaveBeenCalledWith(
      'Investigate CI',
      expect.objectContaining({
        tabId: page.store.markedTabId(),
        ownerToken: expect.any(String),
      }),
    );
    fixture.destroy();
  });

  it('keeps the session identity across voice stop and a new page open', async () => {
    const { fixture } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    await TestBed.inject(CommandCenterVoiceService).endVoice();
    expect(page.store.sessionId()).toBe('11111111-1111-4111-8111-111111111111');
    expect(await page.open()).toBeNull();
    page.coordinator.chooseCurrentTab();
    fixture.destroy();
  });

  it('uses one active root and exposes an explicit New action', async () => {
    const { fixture } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    const coordinator = fixture.debugElement.injector.get(
      CommandCenterSessionCoordinator,
    );
    expect(coordinator.newCommandCenter()).toBe(page.store.markedTabId());
    expect(page.store.sessionId()).toBeNull();
    fixture.destroy();
  });

  describe('capture lock', () => {
    const providerConfig = {
      success: true,
      data: {
        ok: true,
        config: {
          sttProvider: 'local',
          ttsProvider: 'local',
          local: { sttDownloaded: true, ttsDownloaded: true },
          elevenlabs: { apiKeyConfigured: false },
        },
      },
    };
    let captureStop: jest.SpyInstance;

    beforeEach(() => {
      jest.spyOn(PcmCapture.prototype, 'start').mockResolvedValue(undefined);
      captureStop = jest
        .spyOn(PcmCapture.prototype, 'stop')
        .mockResolvedValue(undefined);
    });

    afterEach(() => jest.restoreAllMocks());

    async function openConfigured() {
      const harness = createHarness();
      const page = harness.fixture.componentInstance.page;
      harness.rpc.call.mockImplementation((async (method: string) =>
        method === 'voice:getProviderConfig'
          ? providerConfig
          : { success: true, data: null }) as never);
      await page.open();
      page.coordinator.chooseCurrentTab();
      const lock = TestBed.inject(CommandCenterSendLockService);
      const tabId = page.store.markedTabId() ?? '';
      const held = () => lock.isHeld(tabId, 'other-owner');
      const aborts = () =>
        harness.rpc.call.mock.calls.filter(
          ([method]) => (method as string) === 'chat:abort',
        ).length;
      return { ...harness, page, held, aborts };
    }

    it('acquires the lock when configured capture starts and releases it on Done in tap mode without abort', async () => {
      const { fixture, page, sender, held, aborts } = await openConfigured();
      expect(await page.voice.setMicMode('tap')).toBe(true);
      expect(await page.voice.start()).toBe(true);
      expect(held()).toBe(true);
      page.voice.editDraft('Check the build');
      await page.voice.finishDraft();
      expect(sender.send).toHaveBeenCalledWith(
        'Check the build',
        expect.not.objectContaining({
          commandCenterStatusContext: expect.anything(),
        }),
      );
      expect(held()).toBe(false);
      expect(captureStop).toHaveBeenCalled();
      expect(aborts()).toBe(0);
      expect(await page.voice.start()).toBe(true);
      expect(held()).toBe(true);
      fixture.destroy();
    });

    it('releases the device and lock on Cancel in tap mode without abort, then reacquires on capture', async () => {
      const { fixture, page, sender, held, aborts } = await openConfigured();
      expect(await page.voice.setMicMode('tap')).toBe(true);
      expect(await page.voice.start()).toBe(true);
      page.voice.editDraft('Discard me');
      page.voice.cancelDraft();
      await Promise.resolve();
      expect(held()).toBe(false);
      expect(captureStop).toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
      expect(aborts()).toBe(0);
      expect(await page.voice.start()).toBe(true);
      expect(held()).toBe(true);
      fixture.destroy();
    });

    it('releases the device and lock when hands-free listening is deactivated without abort', async () => {
      const { fixture, page, held, aborts } = await openConfigured();
      expect(await page.voice.setMicMode('hands-free')).toBe(true);
      expect(await page.voice.start()).toBe(true);
      expect(held()).toBe(true);
      await page.voice.pauseListening();
      expect(held()).toBe(false);
      expect(captureStop).toHaveBeenCalled();
      expect(aborts()).toBe(0);
      fixture.destroy();
    });

    it('keeps capture, lock and draft when output is muted', async () => {
      const { fixture, page, held, aborts } = await openConfigured();
      expect(await page.voice.setMicMode('tap')).toBe(true);
      expect(await page.voice.start()).toBe(true);
      page.voice.editDraft('Keep this draft');
      page.voice.toggleOutputMute();
      expect(held()).toBe(true);
      expect(captureStop).not.toHaveBeenCalled();
      expect(page.store.draft().text).toBe('Keep this draft');
      expect(page.store.voiceOutputState()).toBe('muted');
      expect(aborts()).toBe(0);
      fixture.destroy();
    });
  });
});
