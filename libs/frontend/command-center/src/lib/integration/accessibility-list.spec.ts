import { TestBed } from '@angular/core/testing';
import { createHarness } from './integration-harness.testing';

describe('Command Center accessible page integration', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('shows a canvas and a text work list with usable voice and text controls', async () => {
    const { fixture } = createHarness();
    await fixture.componentInstance.page.open();
    fixture.componentInstance.page.coordinator.chooseCurrentTab();
    // The work list lives behind the rail's Work tab.
    fixture.componentInstance.activeTab.set('work');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('canvas')).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('ptah-command-work-list'),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('ptah-voice-mic-controls button'),
    ).not.toBeNull();
    // The orb is the voice control; Ptah voice controls show only while Ptah speaks (D35).
    expect(
      fixture.nativeElement.querySelector(
        'ptah-voice-orb [data-testid="orb-button"]',
      ),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('ptah-voice-output-controls button'),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector('ptah-voice-draft-composer textarea'),
    ).not.toBeNull();
    fixture.destroy();
  });

  it('exposes every Microphone and Ptah voice control as a named, enabled native button and routes each one without stopping work', async () => {
    const { fixture } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    const start = jest.spyOn(page.voice, 'start').mockResolvedValue(true);
    const mute = jest.spyOn(page.voice, 'toggleOutputMute');
    const pause = jest.spyOn(page.voice, 'toggleOutputPause');
    const skip = jest.spyOn(page.voice, 'interruptSpeech');
    const endVoice = jest.spyOn(page, 'endVoice').mockResolvedValue(undefined);
    const abort = jest.spyOn(page.coordinator, 'stop');
    const control = (selector: string): HTMLButtonElement | null =>
      fixture.nativeElement.querySelector(selector);
    const expectReachable = (
      button: HTMLButtonElement | null,
      name: string,
    ) => {
      expect(button).not.toBeNull();
      expect(
        (
          button?.getAttribute('aria-label') ??
          button?.textContent ??
          ''
        ).trim(),
      ).toContain(name);
      expect(button?.disabled).toBe(false);
      expect(button?.getAttribute('tabindex')).not.toBe('-1');
    };

    page.store.setProvider({
      transcription: true,
      synthesis: true,
      stt: null,
      tts: null,
    });
    fixture.detectChanges();
    const orb = control('ptah-voice-orb [data-testid="orb-button"]');
    expectReachable(orb, '');
    expect(orb?.getAttribute('aria-label')?.trim()).toBeTruthy();
    orb?.click();
    expect(start).toHaveBeenCalledTimes(1);

    page.store.setVoiceOutputState('speaking');
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        '[role="group"][aria-label="Ptah voice"]',
      ),
    ).not.toBeNull();
    expectReachable(control('[data-output-pause]'), 'Pause');
    expectReachable(control('[data-output-skip]'), 'Skip');
    expectReachable(control('[data-output-mute]'), 'Mute');
    control('[data-output-pause]')?.click();
    control('[data-output-skip]')?.click();
    control('[data-output-mute]')?.click();
    expect(pause).toHaveBeenCalledTimes(1);
    expect(skip).toHaveBeenCalledTimes(1);
    expect(mute).toHaveBeenCalledTimes(1);
    expect(abort).not.toHaveBeenCalled();

    page.store.setVoiceActive(true);
    fixture.detectChanges();
    expectReachable(control('[data-testid="dock-end-voice"]'), 'End voice');
    control('[data-testid="dock-end-voice"]')?.click();
    expect(endVoice).toHaveBeenCalledTimes(1);
    expect(abort).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('sends a typed draft from the labelled draft field with Enter', async () => {
    const { fixture, sender } = createHarness();
    await fixture.componentInstance.page.open();
    fixture.componentInstance.page.coordinator.chooseCurrentTab();
    fixture.detectChanges();
    const field: HTMLTextAreaElement = fixture.nativeElement.querySelector(
      'ptah-voice-draft-composer textarea',
    );
    expect(
      fixture.nativeElement.querySelector(`label[for="${field.id}"]`)
        ?.textContent,
    ).toContain('Message draft');
    field.value = 'Check the release plan';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    field.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }),
    );
    for (let i = 0; i < 5; i++) await fixture.whenStable();
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send.mock.calls[0]?.[0]).toBe('Check the release plan');
    fixture.destroy();
  });

  it('moves between work rows with the arrow keys, selects one with Enter and announces a state change as text', async () => {
    const { fixture, projectionInput } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    // The work list lives behind the rail's Work tab.
    fixture.componentInstance.activeTab.set('work');
    const rootSessionId = page.store.sessionId() ?? '';
    const children = (betaState: 'running' | 'completed') =>
      ['Alpha', 'Beta'].map((name) => ({
        tabId: `tab-${name}`,
        sessionId: `session-${name}`,
        parentSessionId: rootSessionId,
        state: name === 'Beta' ? betaState : ('running' as const),
        name,
      }));
    projectionInput.update((input) => ({
      ...input,
      children: children('running'),
    }));
    fixture.detectChanges();
    const rows = (): HTMLElement[] =>
      Array.from(
        fixture.nativeElement.querySelectorAll(
          'ptah-command-work-list ul [role="button"]',
        ),
      );
    expect(rows().map((row) => row.getAttribute('tabindex'))).toEqual([
      '0',
      '-1',
    ]);
    const key = (name: string) =>
      new KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true,
      });
    rows()[0]?.dispatchEvent(key('ArrowDown'));
    fixture.detectChanges();
    expect(document.activeElement).toBe(rows()[1]);
    expect(rows().map((row) => row.getAttribute('tabindex'))).toEqual([
      '-1',
      '0',
    ]);
    rows()[1]?.dispatchEvent(key('Enter'));
    fixture.detectChanges();
    expect(page.store.selectedId()).toBe('child:session-Beta');
    expect(
      fixture.nativeElement.querySelector('[aria-label="Selected work"]')
        ?.textContent,
    ).toContain('Beta');

    projectionInput.update((input) => ({
      ...input,
      children: children('completed'),
    }));
    fixture.detectChanges();
    fixture.detectChanges();
    const live = fixture.nativeElement.querySelector(
      'ptah-command-work-list [aria-live="polite"]',
    );
    expect(live?.textContent).toContain('Beta: completed');
    expect(rows()[1]?.textContent).toContain('Completed');
    fixture.destroy();
  });

  it('renders a pending ordinary question as an accessible action', async () => {
    const { fixture, questions, chat, sender } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    questions.set([
      {
        id: 'q1',
        tabId: page.store.markedTabId() ?? '',
        questions: [
          {
            question: 'Which branch?',
            header: 'Branch',
            options: [],
            multiSelect: false,
          },
        ],
      },
    ]);
    TestBed.tick();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('#pending-title')?.textContent,
    ).toContain('Branch');
    expect(
      fixture.nativeElement.querySelector('#pending-answer'),
    ).not.toBeNull();
    expect(page.answerOrdinaryQuestion('q1', 'main')).toBe(true);
    expect(chat.handleQuestionResponse).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'q1' }),
      page.store.markedTabId(),
    );
    expect(sender.send).not.toHaveBeenCalled();
    fixture.destroy();
  });
});
