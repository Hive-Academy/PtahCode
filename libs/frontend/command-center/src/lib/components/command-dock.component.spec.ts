import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  ComposerAttachmentsService,
  type ChatFile,
  type ComposerImage,
} from '@ptah-extension/chat';
import type { CommandVoiceOutputState } from '../model/command-center.store';
import {
  dockAlertOf,
  type DockKeyContext,
  NarrationDraft,
  type OrbStateInput,
  orbStateOf,
  resolveDockKeydown,
  STATUS_SHORTCUT,
  TYPE_SHORTCUT,
} from '@ptah-extension/live-voice';
import {
  commandDockStyles,
  CommandDockComponent,
} from './command-dock.component';

describe('CommandDockComponent', () => {
  let fixture: ComponentFixture<CommandDockComponent>;
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const q = <T extends Element = HTMLElement>(selector: string) =>
    el().querySelector(selector) as T | null;

  function draftWith(text: string) {
    const draft = new NarrationDraft();
    if (text) draft.edit(text);
    return draft.snapshot();
  }

  function render(inputs: Record<string, unknown> = {}): string[] {
    TestBed.configureTestingModule({ imports: [CommandDockComponent] });
    fixture = TestBed.createComponent(CommandDockComponent);
    const defaults: Record<string, unknown> = {
      micMode: 'tap',
      micState: 'idle',
      voiceOutputState: 'silent',
      voiceActive: false,
      draft: draftWith(''),
      provider: { transcription: true, synthesis: true, stt: null, tts: null },
      sessionStatus: 'idle',
    };
    for (const [name, value] of Object.entries({ ...defaults, ...inputs }))
      fixture.componentRef.setInput(name, value);
    const events: string[] = [];
    const dock = fixture.componentInstance;
    for (const name of [
      'start',
      'finish',
      'pauseListening',
      'openVoiceSettings',
      'goToRequest',
      'retrySend',
      'requestStatus',
      'closeSession',
      'cancelDraft',
      'submitDraft',
      'stopWork',
      'pttStart',
      'pttEnd',
      'endVoice',
    ] as const)
      dock[name].subscribe(() => events.push(name));
    dock.modeChange.subscribe((mode) => events.push(`mode:${mode}`));
    fixture.detectChanges();
    return events;
  }

  afterEach(() => fixture?.destroy());

  it('is a labelled group: corner buttons first, then the orb, the status line, voice output and work', () => {
    render();
    const dock = q('[data-dock-layout="voice-first"]') as HTMLElement;
    expect(dock.getAttribute('role')).toBe('group');
    expect(dock.getAttribute('aria-label')).toBe('Command dock');
    const order = [
      ...dock.querySelectorAll(
        '[data-testid="dock-type"], [data-testid="dock-status-request"], [data-testid="orb-button"], [data-testid="dock-status"], ptah-voice-output-controls, ptah-command-session-controls, ptah-voice-draft-composer',
      ),
    ].map(
      (node) => node.getAttribute('data-testid') ?? node.tagName.toLowerCase(),
    );
    expect(order).toEqual([
      'dock-type',
      'dock-status-request',
      'orb-button',
      'dock-status',
      'ptah-voice-output-controls',
      'ptah-command-session-controls',
      'ptah-voice-draft-composer',
    ]);
  });

  it('has one polite status line that names the state and describes the draft field', () => {
    render();
    const status = q('[data-testid="dock-status"]') as HTMLElement;
    expect(status.getAttribute('role')).toBe('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toMatch(
      /Ready\s+Tap or (Ctrl|Cmd)\+Shift\+Space to talk/,
    );
    expect(q('textarea')?.getAttribute('aria-describedby')).toBe(status.id);
    expect(el().querySelectorAll('[aria-live="polite"]').length).toBe(1);
  });

  it('derives the orb state internally and shows working satellites from `agents`', () => {
    render({
      sessionStatus: 'running',
      turnAbortable: true,
      runningAgents: 3,
      agents: 3,
    });
    expect(q('[data-testid="voice-orb"]')?.getAttribute('data-state')).toBe(
      'working',
    );
    expect(el().querySelectorAll('[data-testid="orb-satellite"]').length).toBe(
      3,
    );
    expect(q('[data-testid="dock-status"]')?.textContent).toContain(
      '3 agents. Tap to add a follow-up',
    );
  });

  it('routes an orb tap by state: start, finish, pause listening, open settings', () => {
    let events = render();
    q<HTMLButtonElement>('[data-testid="orb-button"]')?.click();
    expect(events).toEqual(['start']);
    fixture.destroy();
    TestBed.resetTestingModule();
    events = render({ micState: 'narrating' });
    q<HTMLButtonElement>('[data-testid="orb-button"]')?.click();
    expect(events).toEqual(['finish']);
    fixture.destroy();
    TestBed.resetTestingModule();
    events = render({
      micMode: 'hands-free',
      micState: 'hands-free-listening',
    });
    q<HTMLButtonElement>('[data-testid="orb-button"]')?.click();
    expect(events).toEqual(['pauseListening']);
    fixture.destroy();
    TestBed.resetTestingModule();
    events = render({ provider: { transcription: false, synthesis: true } });
    q<HTMLButtonElement>('[data-testid="orb-button"]')?.click();
    expect(events).toEqual(['openVoiceSettings']);
  });

  it('a tap while work runs dictates a follow-up and never stops work', () => {
    const events = render({ sessionStatus: 'running', turnAbortable: true });
    q<HTMLButtonElement>('[data-testid="orb-button"]')?.click();
    expect(events).toEqual(['start']);
  });

  it('the status corner button asks for status, with its shortcut in the tooltip', () => {
    const events = render();
    const status = q<HTMLButtonElement>(
      '[data-testid="dock-status-request"]',
    ) as HTMLButtonElement;
    expect(status.getAttribute('aria-keyshortcuts')).toBe(STATUS_SHORTCUT.aria);
    expect(status.getAttribute('aria-label')).toContain(STATUS_SHORTCUT.label);
    status.click();
    expect(events).toEqual(['requestStatus']);
  });

  it('opens the attach menu from the corner, in place of a new-session button, with a paperclip trigger', () => {
    render();
    expect(q('[data-testid="dock-new-session"]')).toBeNull();
    const attach = q<HTMLButtonElement>(
      '[data-testid="chat-attach-btn"]',
    ) as HTMLButtonElement;
    expect(attach.getAttribute('aria-label')).toBe('Add attachments');
    expect(attach.getAttribute('title')).toBe('Add attachments');
    attach.click();
    fixture.detectChanges();
    // The popover attaches its panel to the CDK overlay container, outside this fixture.
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
  });

  it('Close session sits last in the corner toolbar, labelled "Close session"', () => {
    render();
    const corner = q('.dock-corner-end') as HTMLElement;
    const order = [
      ...corner.querySelectorAll(
        '[data-testid="dock-status-request"], [data-testid="chat-attach-btn"], ptah-voice-mic-controls, [data-testid="dock-close-session"]',
      ),
    ].map(
      (node) => node.getAttribute('data-testid') ?? node.tagName.toLowerCase(),
    );
    expect(order).toEqual([
      'dock-status-request',
      'chat-attach-btn',
      'ptah-voice-mic-controls',
      'dock-close-session',
    ]);
    const close = q<HTMLButtonElement>(
      '[data-testid="dock-close-session"]',
    ) as HTMLButtonElement;
    expect(close.getAttribute('aria-label')).toBe('Close session');
    expect(close.getAttribute('title')).toBe('Close session');
  });

  it('Close session is always available and closes at once while idle', () => {
    const events = render();
    q<HTMLButtonElement>('[data-testid="dock-close-session"]')?.click();
    expect(events).toEqual(['closeSession']);
  });

  it('hides End voice while no voice session is active', () => {
    render({ voiceActive: false });
    expect(q('[data-testid="dock-end-voice"]')).toBeNull();
  });

  it('shows End voice between the mic controls and Close session while a voice session is active', () => {
    render({ voiceActive: true });
    const corner = q('.dock-corner-end') as HTMLElement;
    const order = [
      ...corner.querySelectorAll(
        '[data-testid="dock-status-request"], [data-testid="chat-attach-btn"], ptah-voice-mic-controls, [data-testid="dock-end-voice"], [data-testid="dock-close-session"]',
      ),
    ].map(
      (node) => node.getAttribute('data-testid') ?? node.tagName.toLowerCase(),
    );
    expect(order).toEqual([
      'dock-status-request',
      'chat-attach-btn',
      'ptah-voice-mic-controls',
      'dock-end-voice',
      'dock-close-session',
    ]);
    const endVoice = q<HTMLButtonElement>(
      '[data-testid="dock-end-voice"]',
    ) as HTMLButtonElement;
    expect(endVoice.getAttribute('aria-label')).toBe('End voice');
    expect(endVoice.getAttribute('title')).toBe('End voice');
  });

  it('emits endVoice exactly once per click, and nothing else', () => {
    const events = render({ voiceActive: true });
    q<HTMLButtonElement>('[data-testid="dock-end-voice"]')?.click();
    expect(events).toEqual(['endVoice']);
  });

  it('shows the mic mode as a pressed toggle group and reports a change', () => {
    const events = render();
    const group = q(
      '[role="group"][aria-label="Microphone mode"]',
    ) as HTMLElement;
    const tap = group.querySelector(
      '[data-mic-mode-option="tap"]',
    ) as HTMLButtonElement;
    const ptt = group.querySelector(
      '[data-mic-mode-option="ptt"]',
    ) as HTMLButtonElement;
    expect(tap.getAttribute('aria-pressed')).toBe('true');
    expect(ptt.getAttribute('aria-pressed')).toBe('false');
    ptt.click();
    expect(events).toEqual(['mode:ptt']);
  });

  it('typing starts collapsed; the keyboard button opens and focuses the field', async () => {
    render();
    const type = q<HTMLButtonElement>(
      '[data-testid="dock-type"]',
    ) as HTMLButtonElement;
    const zone = q('[data-testid="draft-composer"]') as HTMLElement;
    expect(zone.hidden).toBe(true);
    expect(type.getAttribute('aria-expanded')).toBe('false');
    expect(type.getAttribute('aria-controls')).toBe(zone.id);
    expect(type.getAttribute('aria-keyshortcuts')).toBe(TYPE_SHORTCUT.aria);
    type.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(zone.hidden).toBe(false);
    expect(type.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(q('textarea'));
  });

  it('Esc in the open field collapses it, keeps the draft and returns focus to the keyboard button', async () => {
    render({ draft: draftWith('keep me') });
    fixture.componentInstance.openTyping();
    fixture.detectChanges();
    await fixture.whenStable();
    q('textarea')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(fixture.componentInstance.typing()).toBe(false);
    expect(document.activeElement).toBe(q('[data-testid="dock-type"]'));
    expect(q('[data-testid="dock-type-dot"]')).not.toBeNull();
    expect(q('[data-testid="draft-preview"]')?.textContent).toBe('keep me');
  });

  it('a collapsed draft shows a row whose Send is the only filled button', () => {
    const events = render({ draft: draftWith('hello') });
    const visiblePrimary = [...el().querySelectorAll('.btn-primary')].filter(
      (button) => !button.closest('[hidden]'),
    );
    expect(
      visiblePrimary.map((button) => button.getAttribute('data-testid')),
    ).toEqual(['draft-row-send']);
    expect(q('[data-testid="dock-status"]')?.textContent).toContain(
      'Draft ready',
    );
    q<HTMLButtonElement>('[data-testid="draft-row-send"]')?.click();
    q<HTMLButtonElement>('[data-testid="draft-discard"]')?.click();
    expect(events).toEqual(['submitDraft', 'cancelDraft']);
  });

  it('focusDraft opens the field (failed or refused send)', async () => {
    render({ draft: draftWith('x') });
    fixture.componentInstance.focusDraft();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(q('textarea'));
  });

  it('shows Pause/Skip/Mute only while Ptah speaks and Stop work only while work runs', () => {
    render();
    expect(q('[data-output-mute]')).toBeNull();
    expect(q('[data-testid="work-stop"]')).toBeNull();
    fixture.componentRef.setInput('voiceOutputState', 'speaking');
    fixture.componentRef.setInput('stopAvailable', true);
    fixture.detectChanges();
    expect(q('[data-output-mute]')).not.toBeNull();
    expect(q('[data-testid="work-stop"]')).not.toBeNull();
  });

  it('keeps the composer, the orb and Close session on their main behavior while only a queued reply plays (TASK_2026_2553_03d0 regression)', () => {
    // Backend turn idle, a reply still synthesizing (voiceOutputState stays
    // 'silent' until audio actually starts, CCV-05): stopAvailable is wide
    // (true), but turnAbortable (the real backend-turn signal) must stay
    // false, so every reader but Stop work reads it exactly as on main.
    const events = render({
      sessionStatus: 'idle',
      turnAbortable: false,
      stopAvailable: true,
      voiceOutputState: 'silent',
    });
    // Stop work still shows and is usable (the one reader that must widen).
    expect(q('[data-testid="work-stop"]')).not.toBeNull();
    // The composer reads as an ordinary send, not a follow-up.
    expect(q('[data-testid="draft-send"]')?.textContent?.trim()).toBe('Send');
    expect(q('[data-testid="draft-hint"]')).toBeNull();
    // The orb does not claim a backend turn is working.
    expect(q('[data-testid="voice-orb"]')?.getAttribute('data-state')).not.toBe(
      'working',
    );
    // Close session closes at once, with no danger confirmation.
    q<HTMLButtonElement>('[data-testid="dock-close-session"]')?.click();
    expect(q('[data-testid="close-session-confirm"]')).toBeNull();
    expect(events).toEqual(['closeSession']);
  });

  it('shows one alert row with its recovery action', () => {
    const events = render({ sendError: 'failed' });
    const alert = q('[data-testid="dock-alert"]') as HTMLElement;
    expect(alert.textContent).toContain("Couldn't send your draft");
    const action = alert.querySelector(
      '[data-testid="dock-alert-action"]',
    ) as HTMLButtonElement;
    // An outlined button, so the action never reads as plain bold text (VR-08).
    expect(action.classList).toContain('btn-outline');
    action.click();
    expect(events).toEqual(['retrySend']);
  });

  it('keeps the work column clear of the corner icon group and voice controls on one row (VR-06, VR-07)', () => {
    expect(commandDockStyles).toContain('minmax(min-content, 1fr)');
    expect(commandDockStyles).toMatch(/\.dock-side \{[^}]*padding-block: 36px/);
    render();
    fixture.componentRef.setInput('voiceOutputState', 'speaking');
    fixture.detectChanges();
    const group = q('.voice-output') as HTMLElement;
    expect(group.classList).toContain('flex-nowrap');
    expect(group.classList).not.toContain('flex-wrap');
  });

  it('keeps the voice-first container layout and reduced-motion rule', () => {
    expect(commandDockStyles).toContain(
      'container: command-dock / inline-size',
    );
    expect(commandDockStyles).toContain(
      '@container command-dock (max-width: 560px)',
    );
    expect(commandDockStyles).toContain('prefers-reduced-motion');
  });

  it('an orb key action is emitted by the dock as the matching orb tap output', () => {
    const events = render();
    const dock = fixture.componentInstance;
    for (const action of [
      'start',
      'finish',
      'pauseListening',
      'openVoiceSettings',
      'goToRequest',
      'retrySend',
    ] as const)
      dock.runOrbAction(action);
    dock.runOrbAction(null);
    dock.runOrbAction('hold');
    expect(events).toEqual([
      'start',
      'finish',
      'pauseListening',
      'openVoiceSettings',
      'goToRequest',
      'retrySend',
    ]);
  });

  it('snapshots attachments as data and restores sent files and images through ComposerAttachmentsService.restoreSent', () => {
    render();
    const dock = fixture.componentInstance;
    const attachments = fixture.debugElement.injector.get(
      ComposerAttachmentsService,
    );
    const file: ChatFile = {
      path: '/repo/spec.ts',
      name: 'spec.ts',
      size: 42,
      type: 'text',
      isLarge: false,
      tokenEstimate: 10,
    };
    const image: ComposerImage = {
      id: 'img-dock',
      data: 'xyz',
      mediaType: 'image/png',
      dataUrl: 'data:image/png;base64,xyz',
      name: 'dock.png',
    };
    attachments.files.set([file]);
    attachments.images.set([image]);

    const snapshot = dock.attachmentsSnapshot();
    expect(snapshot.attachments).toEqual({ files: [file], images: [image] });
    expect(snapshot.options).toEqual({
      files: ['/repo/spec.ts'],
      images: [{ data: 'xyz', mediaType: 'image/png' }],
    });

    snapshot.removeSent();
    expect(attachments.files()).toEqual([]);
    expect(attachments.images()).toEqual([]);

    const restoreSpy = jest.spyOn(attachments, 'restoreSent');
    dock.restoreAttachments([file], [image]);
    expect(restoreSpy).toHaveBeenCalledWith([file], [image]);
    expect(attachments.files()).toEqual([file]);
    expect(attachments.images()).toEqual([image]);
  });
});

describe('dockAlertOf', () => {
  const ready = { transcription: true, synthesis: true };
  it('picks send failure, a waiting request, mic errors, then a missing provider', () => {
    expect(dockAlertOf(null, ready, null)).toBeNull();
    expect(dockAlertOf(null, ready, 'question')?.action).toBe('goToRequest');
    expect(
      dockAlertOf({ kind: 'mic-denied', message: 'Blocked.' }, ready, null)
        ?.action,
    ).toBe('openVoiceSettings');
    expect(
      dockAlertOf({ kind: 'worklet', message: 'x' }, ready, null)?.action,
    ).toBe('retryMic');
    expect(dockAlertOf({ kind: 'tts', message: 'x' }, ready, null)).toBeNull();
    expect(
      dockAlertOf(null, { transcription: true, synthesis: false }, null)
        ?.actionLabel,
    ).toBe('Open Voice settings');
  });
});

describe('resolveDockKeydown', () => {
  const host = document.createElement('div');
  const dockEl = document.createElement('div');
  dockEl.className = 'command-dock';
  dockEl.setAttribute('role', 'group');
  const field = document.createElement('textarea');
  const button = document.createElement('button');
  const region = document.createElement('div');
  region.className = 'stage';
  region.setAttribute('tabindex', '0');
  host.append(dockEl, field, button, region);
  document.body.append(host);
  afterAll(() => host.remove());

  function key(
    target: Element,
    init: KeyboardEventInit & { keyCode?: number },
    ctx: Partial<Omit<DockKeyContext, 'host'>> = {},
    orb: Partial<OrbStateInput> = {},
  ) {
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    if (init.keyCode !== undefined)
      Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    Object.defineProperty(event, 'target', { value: target });
    const micMode = ctx.micMode ?? 'tap';
    const micState = ctx.micState ?? 'idle';
    const voiceOutputState =
      ctx.voiceOutputState ?? ('silent' as CommandVoiceOutputState);
    // The orb action the dock would derive for the same inputs (what a tap does).
    const orbAction = orbStateOf({
      micMode,
      micState,
      voiceOutputState,
      sessionStatus: 'idle',
      draftText: '',
      pendingClips: 0,
      answersQuestion: false,
      sendError: null,
      voiceError: null,
      provider: { transcription: true, synthesis: true },
      followUp: false,
      agents: 0,
      ...orb,
    }).action;
    return resolveDockKeydown(event, {
      micMode,
      micState,
      voiceOutputState,
      hasDraft: false,
      host,
      orbAction,
      ...ctx,
    });
  }
  const narrate = { key: ' ', code: 'Space', ctrlKey: true, shiftKey: true };

  it('maps Ctrl/Cmd+Shift+Space per mode, also while typing', () => {
    expect(key(field, narrate)).toBe('start');
    expect(key(field, { ...narrate, ctrlKey: false, metaKey: true })).toBe(
      'start',
    );
    expect(key(field, narrate, { micState: 'narrating' })).toBe('finish');
    expect(key(field, narrate, { micState: 'narration-paused' })).toBe(
      'finish',
    );
    expect(key(field, narrate, { micMode: 'ptt' })).toBe('pttStart');
    expect(
      key(field, narrate, {
        micMode: 'hands-free',
        micState: 'hands-free-listening',
      }),
    ).toBe('pauseListening');
    expect(
      key(field, narrate, {
        micMode: 'hands-free',
        micState: 'hands-free-paused',
      }),
    ).toBe('start');
    // PtahReview 4813966830: a hands-free send keeps the mic open, so the shortcut pauses it.
    expect(
      key(field, narrate, { micMode: 'hands-free', micState: 'sending' }),
    ).toBe('pauseListening');
    expect(key(field, { ...narrate, repeat: true })).toBeNull();
    expect(key(field, { ...narrate, isComposing: true })).toBeNull();
  });

  it('Ctrl/Cmd+Shift+Space does exactly what tapping the orb does in every orb state (DH-02)', () => {
    for (const micMode of ['tap', 'ptt', 'hands-free'] as const) {
      const talk = micMode === 'ptt' ? 'pttStart' : 'start';
      expect(key(field, narrate, { micMode }, { answersQuestion: true })).toBe(
        'goToRequest',
      );
      expect(key(field, narrate, { micMode }, { sendError: 'approval' })).toBe(
        'goToRequest',
      );
      expect(
        key(
          field,
          narrate,
          { micMode },
          { provider: { transcription: false, synthesis: true } },
        ),
      ).toBe('openVoiceSettings');
      expect(
        key(
          field,
          narrate,
          { micMode },
          { voiceError: { kind: 'mic-denied', message: 'x' } },
        ),
      ).toBe('openVoiceSettings');
      expect(key(field, narrate, { micMode }, { sendError: 'failed' })).toBe(
        'retrySend',
      );
      expect(key(field, narrate, { micMode }, { pendingClips: 1 })).toBeNull();
      expect(
        key(field, narrate, { micMode }, { sessionStatus: 'running' }),
      ).toBe(talk);
    }
    expect(
      key(field, narrate, { micMode: 'ptt', micState: 'ptt-held' }),
    ).toBeNull();
    expect(
      key(
        field,
        narrate,
        { micMode: 'ptt' },
        { voiceError: { kind: 'worklet', message: 'x' } },
      ),
    ).toBe('start');
    expect(key(field, narrate, { orbAction: null })).toBeNull();
  });

  it('holds plain Space to talk only on the page or dock background', () => {
    const space = { key: ' ', code: 'Space' };
    expect(key(host, space, { micMode: 'ptt' })).toBe('pttStart');
    expect(key(dockEl, space, { micMode: 'ptt' })).toBe('pttStart');
    expect(key(field, space, { micMode: 'ptt' })).toBeNull();
    expect(key(button, space, { micMode: 'ptt' })).toBeNull();
    expect(key(region, space, { micMode: 'ptt' })).toBeNull();
    expect(
      key(host, { ...space, repeat: true }, { micMode: 'ptt' }),
    ).toBeNull();
    expect(key(host, space)).toBeNull();
  });

  it('finishes on Enter only from the background while capturing, never during IME', () => {
    const enter = { key: 'Enter', code: 'Enter' };
    expect(key(host, enter, { micState: 'narrating' })).toBe('finish');
    expect(key(button, enter, { micState: 'narrating' })).toBeNull();
    expect(key(region, enter, { micState: 'narrating' })).toBeNull();
    expect(key(host, enter)).toBeNull();
    expect(
      key(host, { ...enter, keyCode: 229 }, { micState: 'narrating' }),
    ).toBeNull();
  });

  it('cancels with Escape while capturing and never discards an idle typed draft', () => {
    const esc = { key: 'Escape', code: 'Escape' };
    expect(key(field, esc, { micState: 'narrating' })).toBe('cancelDraft');
    expect(key(field, esc, { micState: 'ptt-held', micMode: 'ptt' })).toBe(
      'cancelDraft',
    );
    expect(
      key(field, esc, {
        micMode: 'hands-free',
        micState: 'hands-free-listening',
        hasDraft: true,
      }),
    ).toBe('cancelDraft');
    expect(
      key(field, esc, {
        micMode: 'hands-free',
        micState: 'hands-free-listening',
      }),
    ).toBeNull();
    expect(key(field, esc, { hasDraft: true })).toBeNull();
    expect(key(field, esc, { micState: 'sending' })).toBeNull();
  });

  it('controls only Ptah voice with Ctrl/Cmd+Shift+. / S / M and has no Stop work shortcut', () => {
    const mod = { ctrlKey: true, shiftKey: true };
    expect(
      key(
        field,
        { ...mod, key: '>', code: 'Period' },
        { voiceOutputState: 'speaking' },
      ),
    ).toBe('togglePause');
    expect(
      key(
        field,
        { ...mod, key: 'S', code: 'KeyS' },
        { voiceOutputState: 'held' },
      ),
    ).toBe('skip');
    expect(key(field, { ...mod, key: 'S', code: 'KeyS' })).toBeNull();
    expect(key(field, { ...mod, key: 'M', code: 'KeyM' })).toBe('toggleMute');
    const all = [
      'KeyA',
      'KeyX',
      'Backspace',
      'Delete',
      'Escape',
      'KeyQ',
      'Period',
      'KeyS',
      'KeyM',
      'Space',
    ].map((code) =>
      key(
        field,
        { ...mod, code, key: code },
        { voiceOutputState: 'speaking', micState: 'narrating' },
      ),
    );
    expect(all).not.toContain('stopWork');
  });

  it('opens the typing field with Ctrl/Cmd+Shift+T and asks for status with Ctrl/Cmd+Shift+A (D37)', () => {
    const mod = { ctrlKey: true, shiftKey: true };
    expect(key(field, { ...mod, key: 'T', code: 'KeyT' })).toBe('openTyping');
    expect(
      key(host, {
        ...mod,
        metaKey: true,
        ctrlKey: false,
        key: 'T',
        code: 'KeyT',
      }),
    ).toBe('openTyping');
    expect(key(field, { ...mod, key: 'A', code: 'KeyA' })).toBe(
      'requestStatus',
    );
    expect(
      key(field, { ...mod, key: 'A', code: 'KeyA', repeat: true }),
    ).toBeNull();
    expect(key(field, { ctrlKey: true, key: 't', code: 'KeyT' })).toBeNull();
    expect(key(field, { ...mod, key: 'I', code: 'KeyI' })).toBeNull();
  });
});
