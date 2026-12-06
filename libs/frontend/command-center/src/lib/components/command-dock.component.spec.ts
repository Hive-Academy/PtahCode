import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { CommandMicMode, CommandMicState, CommandVoiceOutputState } from '../model/command-center.store';
import { NarrationDraft } from '../model/narration-draft';
import {
  commandDockStyles,
  CommandDockComponent,
  resolveDockKeydown,
  type DockKeyContext,
} from './command-dock.component';
import { CommandMicControlsComponent } from './command-mic-controls.component';
import { CommandVoiceOutputControlsComponent } from './command-voice-output-controls.component';

describe('CommandDockComponent', () => {
  let fixture: ComponentFixture<CommandDockComponent>;
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;

  function draftWith(text: string) {
    const draft = new NarrationDraft();
    if (text) draft.edit(text);
    return draft.snapshot();
  }

  function render(inputs: Record<string, unknown> = {}): void {
    TestBed.configureTestingModule({ imports: [CommandDockComponent] });
    fixture = TestBed.createComponent(CommandDockComponent);
    const defaults: Record<string, unknown> = {
      micMode: 'tap',
      micState: 'idle',
      voiceOutputState: 'silent',
      draft: draftWith(''),
      provider: { transcription: true, synthesis: true, stt: null, tts: null },
      sessionStatus: 'idle',
    };
    for (const [name, value] of Object.entries({ ...defaults, ...inputs }))
      fixture.componentRef.setInput(name, value);
    // No whenStable here: a live draft keeps its elapsed clock interval running.
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  it('renders draft, Microphone, Ptah voice and Work groups in focus order with Work last', async () => {
    render();
    const dock = el().querySelector('[data-dock-layout="responsive"]') as HTMLElement;
    expect(dock.getAttribute('role')).toBe('group');
    expect(dock.getAttribute('aria-label')).toBe('Command dock');
    expect(dock.querySelector('ptah-command-voice-hud')).toBeNull();
    const order = [...dock.children].map((child) => child.tagName.toLowerCase());
    expect(order.slice(0, 4)).toEqual([
      'ptah-command-draft-composer',
      'ptah-command-mic-controls',
      'ptah-command-voice-output-controls',
      'ptah-command-session-controls',
    ]);
    expect(dock.querySelector('[role="group"][aria-label="Microphone"]')).not.toBeNull();
    expect(dock.querySelector('[role="group"][aria-label="Ptah voice"]')).not.toBeNull();
    expect(dock.querySelector('[role="group"][aria-label="Work"]')).not.toBeNull();
    const textarea = dock.querySelector('textarea') as HTMLTextAreaElement;
    const status = dock.querySelector('[data-mic-status]') as HTMLElement;
    expect(textarea.getAttribute('aria-describedby')).toContain(status.id);
  });

  it('keys every layout rule to the dock container, not the page', () => {
    const styles = commandDockStyles;
    expect(styles).toContain('container: command-dock / inline-size');
    expect(styles).not.toMatch(/@container \(/);
    const [mobile, rest] = styles.split('@container command-dock (min-width: 721px)');
    const [medium, wide] = rest.split('@container command-dock (min-width: 1121px)');
    expect(mobile).toContain("grid-template-areas: 'draft' 'mic' 'voice' 'work' 'status'");
    expect(mobile).toContain('border-top-width: 1px');
    expect(medium).toContain("grid-template-areas: 'draft draft' 'mic mic' 'voice work' 'status status'");
    expect(medium).toContain('minmax(0, max-content) minmax(min-content, 1fr)');
    expect(wide).toContain("'draft draft draft draft' 'mic voice . work' 'status status status status'");
    expect(wide).toContain('auto auto minmax(0, 1fr) auto');
    expect(styles).toContain('var(--glass-divider, var(--ptah-border-color))');
  });

  it('forwards each Microphone and Ptah voice intent, and none of them stops work', async () => {
    render({ micState: 'narrating', voiceOutputState: 'speaking' });
    const dock = fixture.componentInstance;
    const stopWork = jest.fn();
    dock.stopWork.subscribe(stopWork);
    const seen: string[] = [];
    const names = [
      'start', 'finish', 'cancelDraft', 'pttStart', 'pttEnd', 'pttCancel', 'pauseListening',
      'openVoiceSettings', 'togglePause', 'skip', 'toggleMute',
    ] as const;
    for (const name of names) dock[name].subscribe(() => seen.push(name));
    const modes: CommandMicMode[] = [];
    dock.modeChange.subscribe((mode) => modes.push(mode));
    const mic = fixture.debugElement.query(By.directive(CommandMicControlsComponent))
      .componentInstance as CommandMicControlsComponent;
    const output = fixture.debugElement.query(By.directive(CommandVoiceOutputControlsComponent))
      .componentInstance as CommandVoiceOutputControlsComponent;
    mic.start.emit();
    mic.finish.emit();
    mic.cancelDraft.emit();
    mic.pttStart.emit();
    mic.pttEnd.emit();
    mic.pttCancel.emit();
    mic.pauseListening.emit();
    mic.openVoiceSettings.emit();
    mic.modeChange.emit('ptt');
    output.togglePause.emit();
    output.skip.emit();
    output.toggleMute.emit();
    expect(seen).toEqual([...names]);
    expect(modes).toEqual(['ptt']);
    expect(stopWork).not.toHaveBeenCalled();
  });

  it('forwards draft edits and sends, Status and Start new', async () => {
    render({ draft: draftWith('Check status') });
    const dock = fixture.componentInstance;
    const edits: string[] = [];
    const submit = jest.fn();
    const status = jest.fn();
    const newSession = jest.fn();
    dock.draftEdit.subscribe((text) => edits.push(text));
    dock.submitDraft.subscribe(submit);
    dock.requestStatus.subscribe(status);
    dock.newSession.subscribe(newSession);
    const textarea = el().querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = 'Check status now';
    textarea.dispatchEvent(new Event('input'));
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    el().querySelector<HTMLButtonElement>('.session-new')?.click();
    [...el().querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Status')?.click();
    expect(edits).toEqual(['Check status now']);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledTimes(1);
    expect(newSession).toHaveBeenCalledTimes(1);
  });

  it('emits Stop work only after the inline confirmation', async () => {
    render({ turnAbortable: true, runningAgents: 2, sessionStatus: 'running' });
    const stopWork = jest.fn();
    fixture.componentInstance.stopWork.subscribe(stopWork);
    el().querySelector<HTMLButtonElement>('[data-testid="work-stop"]')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(stopWork).not.toHaveBeenCalled();
    el().querySelector<HTMLButtonElement>('[data-testid="work-stop-confirm"]')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(stopWork).toHaveBeenCalledTimes(1);
    expect(el().querySelector('[data-session-status]')?.textContent).toContain(
      'Session running. 2 agents working.',
    );
  });

  it.each<[CommandMicMode, CommandMicState, boolean, string]>([
    ['tap', 'idle', false, 'Press Narrate or Ctrl+Shift+Space to talk.'],
    ['ptt', 'idle', false, 'Hold Space or the mic button to talk.'],
    ['hands-free', 'hands-free-paused', false, 'Listening paused.'],
    ['tap', 'narrating', false, "Listening. Pauses won't send."],
    ['ptt', 'ptt-held', false, 'Talking. Release to send, Esc to cancel.'],
    ['tap', 'sending', true, 'Sending as a follow-up. Running work continues.'],
  ])('shows the %s/%s status line', async (micMode, micState, turnAbortable, copy) => {
    render({ micMode, micState, turnAbortable });
    expect(el().querySelector('[data-mic-status]')?.textContent?.trim()).toBe(copy);
  });

  it('turns the status line into an alert with Retry send or Go to the request', async () => {
    render({ sendError: 'failed', draft: draftWith('Keep me') });
    const retry = jest.fn();
    const goTo = jest.fn();
    fixture.componentInstance.retrySend.subscribe(retry);
    fixture.componentInstance.goToRequest.subscribe(goTo);
    const alert = el().querySelector('[data-send-error]') as HTMLElement;
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain("Couldn't send your draft. It's still here.");
    [...alert.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Retry send')?.click();
    expect(retry).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('sendError', 'approval');
    fixture.detectChanges();
    const refused = el().querySelector('[data-send-error]') as HTMLElement;
    expect(refused.textContent).toContain('Approve or deny the request on the page. Your draft is kept.');
    [...refused.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Go to the request')?.click();
    expect(goTo).toHaveBeenCalledTimes(1);
    fixture.componentInstance.focusDraft();
    expect(document.activeElement).toBe(el().querySelector('textarea'));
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
  ) {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    Object.defineProperty(event, 'target', { value: target });
    return resolveDockKeydown(event, {
      micMode: 'tap',
      micState: 'idle',
      voiceOutputState: 'silent' as CommandVoiceOutputState,
      hasDraft: false,
      host,
      ...ctx,
    });
  }
  const narrate = { key: ' ', code: 'Space', ctrlKey: true, shiftKey: true };

  it('maps Ctrl/Cmd+Shift+Space per mode, also while typing', () => {
    expect(key(field, narrate)).toBe('start');
    expect(key(field, { ...narrate, ctrlKey: false, metaKey: true })).toBe('start');
    expect(key(field, narrate, { micState: 'narrating' })).toBe('finish');
    expect(key(field, narrate, { micState: 'narration-paused' })).toBe('finish');
    expect(key(field, narrate, { micMode: 'ptt' })).toBe('pttStart');
    expect(key(field, narrate, { micMode: 'hands-free', micState: 'hands-free-listening' })).toBe('pauseListening');
    expect(key(field, narrate, { micMode: 'hands-free', micState: 'hands-free-paused' })).toBe('start');
    // PtahReview 4813966830: a hands-free send keeps the mic open, so the shortcut pauses it.
    expect(key(field, narrate, { micMode: 'hands-free', micState: 'sending' })).toBe('pauseListening');
    expect(key(field, { ...narrate, repeat: true })).toBeNull();
    expect(key(field, { ...narrate, isComposing: true })).toBeNull();
  });

  it('holds plain Space to talk only on the page or dock background', () => {
    const space = { key: ' ', code: 'Space' };
    expect(key(host, space, { micMode: 'ptt' })).toBe('pttStart');
    expect(key(dockEl, space, { micMode: 'ptt' })).toBe('pttStart');
    expect(key(field, space, { micMode: 'ptt' })).toBeNull();
    expect(key(button, space, { micMode: 'ptt' })).toBeNull();
    expect(key(region, space, { micMode: 'ptt' })).toBeNull();
    expect(key(host, { ...space, repeat: true }, { micMode: 'ptt' })).toBeNull();
    expect(key(host, space)).toBeNull();
  });

  it('finishes on Enter only from the background while capturing, never during IME', () => {
    const enter = { key: 'Enter', code: 'Enter' };
    expect(key(host, enter, { micState: 'narrating' })).toBe('finish');
    expect(key(button, enter, { micState: 'narrating' })).toBeNull();
    expect(key(region, enter, { micState: 'narrating' })).toBeNull();
    expect(key(host, enter)).toBeNull();
    expect(key(host, { ...enter, keyCode: 229 }, { micState: 'narrating' })).toBeNull();
  });

  it('cancels with Escape while capturing and never discards an idle typed draft', () => {
    const esc = { key: 'Escape', code: 'Escape' };
    expect(key(field, esc, { micState: 'narrating' })).toBe('cancelDraft');
    expect(key(field, esc, { micState: 'ptt-held', micMode: 'ptt' })).toBe('cancelDraft');
    expect(key(field, esc, { micMode: 'hands-free', micState: 'hands-free-listening', hasDraft: true })).toBe('cancelDraft');
    expect(key(field, esc, { micMode: 'hands-free', micState: 'hands-free-listening' })).toBeNull();
    expect(key(field, esc, { hasDraft: true })).toBeNull();
    expect(key(field, esc, { micState: 'sending' })).toBeNull();
  });

  it('controls only Ptah voice with Ctrl/Cmd+Shift+. / S / M and has no Stop work shortcut', () => {
    const mod = { ctrlKey: true, shiftKey: true };
    expect(key(field, { ...mod, key: '>', code: 'Period' }, { voiceOutputState: 'speaking' })).toBe('togglePause');
    expect(key(field, { ...mod, key: 'S', code: 'KeyS' }, { voiceOutputState: 'held' })).toBe('skip');
    expect(key(field, { ...mod, key: 'S', code: 'KeyS' })).toBeNull();
    expect(key(field, { ...mod, key: 'M', code: 'KeyM' })).toBe('toggleMute');
    const all = ['KeyA', 'KeyX', 'Backspace', 'Delete', 'Escape', 'KeyQ', 'Period', 'KeyS', 'KeyM', 'Space']
      .map((code) => key(field, { ...mod, code, key: code }, { voiceOutputState: 'speaking', micState: 'narrating' }));
    expect(all).not.toContain('stopWork');
  });
});
