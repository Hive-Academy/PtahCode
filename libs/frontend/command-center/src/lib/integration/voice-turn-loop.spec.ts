import { TestBed } from '@angular/core/testing';
import { VoiceOwnerService } from '@ptah-extension/chat-state';
import {
  CAPTION_ANNOUNCE_DEBOUNCE_MS,
  PcmCapture,
} from '@ptah-extension/live-voice';
import {
  createHarness,
  LOCAL_PROVIDER_CONFIG_ANSWER,
} from './integration-harness.testing';

const clip = { audioBase64: 'AA==', mimeType: 'audio/wav' } as const;

/** Every voice:transcribe call returns `transcript`; other calls succeed only when `othersSucceed`. */
function transcribeAs(
  rpc: ReturnType<typeof createHarness>['rpc'],
  transcript: string,
  othersSucceed = true,
): void {
  rpc.call.mockImplementation((async (method: string) => {
    // The consent check reads the provider setup before a clip leaves.
    if (method === 'voice:getProviderConfig')
      return LOCAL_PROVIDER_CONFIG_ANSWER;
    return {
      success: othersSucceed || method === 'voice:transcribe',
      data: method === 'voice:transcribe' ? { ok: true, transcript } : null,
    };
  }) as never);
}

describe('Command Center voice loop integration', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('starts voice and keeps the chat session when Ptah output is muted', async () => {
    const { fixture, rpc } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    const start = jest.spyOn(page.voice, 'start').mockResolvedValue(true);
    const mute = jest.spyOn(page.voice, 'toggleOutputMute');
    await page.startVoice();
    page.voice.toggleOutputMute();
    expect(start).toHaveBeenCalledTimes(1);
    expect(mute).toHaveBeenCalledTimes(1);
    expect(page.store.sessionId()).toBe('11111111-1111-4111-8111-111111111111');
    expect(rpc.call).not.toHaveBeenCalledWith('chat:abort', expect.anything());
    fixture.destroy();
  });

  it('routes a confirmed Stop work through chat abort while a turn streams', async () => {
    const { fixture, rpc, tabs } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    tabs.update((items) =>
      items.map((tab) =>
        tab.id === page.store.markedTabId()
          ? { ...tab, status: 'streaming' }
          : tab,
      ),
    );
    await page.stopWork();
    expect(rpc.call).toHaveBeenCalledWith(
      'chat:abort',
      expect.objectContaining({
        sessionId: page.store.sessionId(),
      }),
    );
    fixture.destroy();
  });

  it('keeps a local-only Stop work off the backend, with no turn streaming (gap c / defect 6)', async () => {
    const { fixture, rpc } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    await page.stopWork();
    expect(rpc.call).not.toHaveBeenCalledWith('chat:abort', expect.anything());
    fixture.destroy();
  });

  it('sends nothing for an empty draft and one trimmed draft through the page', async () => {
    const { fixture, rpc, sender } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    expect(
      await page.voice['port'].beforeOpenCapture({
        valid: () => true,
        session: { valid: () => true },
      }),
    ).toBe(true);
    page.voice['active'] = true;
    transcribeAs(rpc, '  \n ');
    await page.voice['onClip'](clip);
    expect(await page.voice.finishDraft()).toBe('empty');
    expect(sender.send).not.toHaveBeenCalled();
    expect(page.store.micState()).not.toBe('sending');
    transcribeAs(rpc, '  Check the build.  ');
    await page.voice['onClip'](clip);
    expect(await page.voice.finishDraft()).toBe('sent');
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send.mock.calls[0]?.[0]).toBe('Check the build.');
    expect(rpc.call).not.toHaveBeenCalledWith('chat:abort', expect.anything());
    fixture.destroy();
  });

  it('sends the full spoken format with a push-to-talk turn that creates its tab', async () => {
    jest.spyOn(PcmCapture.prototype, 'start').mockResolvedValue(undefined);
    jest.spyOn(PcmCapture.prototype, 'stop').mockResolvedValue(undefined);
    try {
      const { fixture, rpc, tabs, tabService } = createHarness({
        realSender: true,
      });
      const [template] = tabs();
      tabs.set([]);
      tabService.createCommandCenterTab.mockImplementation(() => {
        tabs.set([
          { ...template, id: 'new-center', claudeSessionId: '', messages: [] },
        ]);
        return 'new-center';
      });
      const page = fixture.componentInstance.page;
      const owner = TestBed.inject(VoiceOwnerService);
      transcribeAs(rpc, 'Check the tests');
      const answer = rpc.call.getMockImplementation();
      let ownerAtStart: ReturnType<typeof owner.owner> | undefined;
      rpc.call.mockImplementation(async (method, params) => {
        if (method === 'chat:start') {
          ownerAtStart = owner.owner();
          return { success: true, data: { success: true } };
        }
        return answer?.(method, params) ?? { success: true, data: null };
      });
      await page.open();
      await page.voice.setMicMode('ptt');

      expect(await page.voice.startPtt()).toBe(true);
      TestBed.tick();
      expect(page.store.markedTabId()).toBeNull();
      expect(owner.presence()).toMatchObject({ ownerTabId: '', muted: false });
      await page.voice['onClip'](clip);
      expect(await page.voice.finishDraft()).toBe('sent');

      const starts = rpc.call.mock.calls.filter(
        ([method]) => method === 'chat:start',
      );
      expect(starts).toHaveLength(1);
      expect(starts[0][1]).toMatchObject({
        tabId: 'new-center',
        // Start and end of the full format; the short reminder has neither.
        prompt: expect.stringMatching(
          /^Check the tests\n\n<system-reminder>\nWrite invisible spoken blocks .*Put the full written reply outside the blocks\.\n<\/system-reminder>$/,
        ),
      });
      // The claim got its tab only after the prompt left.
      expect(ownerAtStart).toMatchObject({
        surface: 'command-center',
        tabId: '',
      });
      TestBed.tick();
      expect(owner.isActive('new-center')).toBe(true);
      fixture.destroy();
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('speaks bounded prose at a turn boundary while keeping the full reply visible', async () => {
    const { fixture, rpc, pulses } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    // Binding flushes before the turn can end, as it does in the app.
    fixture.detectChanges();
    expect(
      await page.voice['port'].beforeOpenCapture({
        valid: () => true,
        session: { valid: () => true },
      }),
    ).toBe(true);
    page.voice['active'] = true;
    transcribeAs(rpc, 'Summarize the result.', false);
    await page.voice['onClip'](clip);
    expect(await page.voice.finishDraft()).toBe('sent');
    const reply = [
      'The change is ready. Review the summary below.',
      '```ts',
      'const secretCode = 42;',
      '```',
      'diff --git a/file b/file',
      '--- a/file',
      '+++ b/file',
      '@@ -1 +1 @@',
      '-removedDiff',
      '+addedDiff',
      '',
      'The remaining documentation is intentionally long. '.repeat(30),
    ].join('\n');
    pulses.set([
      {
        tabId: page.store.markedTabId() ?? '',
        seq: 1,
        classification: 'success',
        lastAssistantMessage: reply,
      },
    ]);
    fixture.detectChanges();
    // The provider is checked before the text is sent for speech.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const calls = rpc.call.mock.calls as unknown as [string, unknown][];
    const spoken = calls
      .filter(([method]) => method === 'voice:synthesize')
      .map(([, request]) => JSON.stringify(request))
      .join(' ');
    expect(spoken).toContain('The change is ready');
    expect(spoken).not.toMatch(/secretCode|removedDiff|addedDiff|diff --git/);
    expect(spoken.length).toBeLessThan(700);
    // Synthesis is unavailable here, so the reply's first sentence reaches the
    // caption strip; the full reply stays in the rail's Live transcript.
    fixture.detectChanges();
    const strip = fixture.nativeElement.querySelector(
      '[data-testid="caption-strip"]',
    ) as HTMLElement | null;
    expect(strip?.textContent).toContain('The change is ready.');
    expect(strip?.textContent).not.toMatch(/secretCode|addedDiff/);
    expect(
      fixture.nativeElement.querySelector('[data-testid="live-target"]')
        ?.textContent,
    ).toContain(page.store.markedTabId() ?? '');
    fixture.destroy();
  });

  it('shows and announces a reply as a caption when voice is off', async () => {
    jest.useFakeTimers();
    try {
      const { fixture, pulses } = createHarness();
      const page = fixture.componentInstance.page;
      await page.open();
      page.coordinator.chooseCurrentTab();
      fixture.detectChanges();
      pulses.set([
        {
          tabId: page.store.markedTabId() ?? '',
          seq: 1,
          classification: 'success',
          lastAssistantMessage:
            'All three tests pass now. The flaky one waited on a timer.',
        },
      ]);
      fixture.detectChanges();
      const strip = fixture.nativeElement.querySelector(
        '[data-testid="caption-strip"]',
      ) as HTMLElement | null;
      expect(strip?.textContent).toContain('All three tests pass now.');
      expect(strip?.textContent).not.toContain('flaky');
      jest.advanceTimersByTime(CAPTION_ANNOUNCE_DEBOUNCE_MS);
      fixture.detectChanges();
      expect(
        fixture.nativeElement
          .querySelector('[data-testid="caption-announcer"]')
          ?.textContent?.trim(),
      ).toBe('Ptah: All three tests pass now.');
      fixture.destroy();
    } finally {
      jest.useRealTimers();
    }
  });
});
