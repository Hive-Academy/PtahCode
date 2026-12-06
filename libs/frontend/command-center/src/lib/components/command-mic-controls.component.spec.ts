import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { CommandMicMode, CommandMicState, CommandProviderReadiness, CommandVoiceError } from '../model/command-center.store';
import { CommandMicControlsComponent } from './command-mic-controls.component';

type Fixture = ComponentFixture<CommandMicControlsComponent>;

interface Setup {
  readonly mode?: CommandMicMode;
  readonly state?: CommandMicState;
  readonly hasDraft?: boolean;
  readonly provider?: CommandProviderReadiness;
  readonly voiceError?: CommandVoiceError | null;
}

function render(setup: Setup = {}): Fixture {
  TestBed.configureTestingModule({ imports: [CommandMicControlsComponent] });
  const fixture = TestBed.createComponent(CommandMicControlsComponent);
  fixture.componentRef.setInput('mode', setup.mode ?? 'tap');
  fixture.componentRef.setInput('state', setup.state ?? 'idle');
  fixture.componentRef.setInput('hasDraft', setup.hasDraft ?? false);
  fixture.componentRef.setInput('provider', setup.provider ?? { transcription: true, synthesis: true });
  fixture.componentRef.setInput('voiceError', setup.voiceError ?? null);
  fixture.detectChanges();
  return fixture;
}

function set(fixture: Fixture, name: string, value: unknown): void {
  fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
}

const root = (fixture: Fixture) => fixture.nativeElement as HTMLElement;
const primary = (fixture: Fixture) => root(fixture).querySelector('[data-mic-primary]') as HTMLButtonElement;
const cancelButton = (fixture: Fixture) => root(fixture).querySelector('[data-mic-cancel]') as HTMLButtonElement | null;
const chip = (fixture: Fixture) => root(fixture).querySelector('[data-mic-mode-chip]') as HTMLButtonElement;
const meter = (fixture: Fixture) => root(fixture).querySelector('[role="meter"][aria-label="Microphone level"]') as HTMLElement;
const buttonByText = (fixture: Fixture, text: string) =>
  [...root(fixture).querySelectorAll('button')].find(button => button.textContent?.trim() === text) as HTMLButtonElement | undefined;
const options = () => [...document.querySelectorAll('ptah-native-option')] as HTMLElement[];

function spyOutputs(fixture: Fixture) {
  const component = fixture.componentInstance;
  const spies = {
    start: jest.fn(), finish: jest.fn(), cancelDraft: jest.fn(), pttStart: jest.fn(), pttEnd: jest.fn(),
    pttCancel: jest.fn(), pauseListening: jest.fn(), modeChange: jest.fn(), openVoiceSettings: jest.fn(),
  };
  for (const [name, spy] of Object.entries(spies)) {
    (component[name as keyof typeof spies] as { subscribe(fn: (value: unknown) => void): unknown }).subscribe(spy);
  }
  return spies;
}

function pointer(target: HTMLElement, type: string, button = 0): void {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button });
  Object.defineProperty(event, 'pointerId', { value: 7 });
  target.dispatchEvent(event);
}

function key(target: HTMLElement, type: 'keydown' | 'keyup', keyName: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent(type, { key: keyName, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('CommandMicControlsComponent', () => {
  describe('tap mode', () => {
    it('turns Narrate into Done on the same element and keeps focus on it', () => {
      const fixture = render();
      const spies = spyOutputs(fixture);
      const button = primary(fixture);
      expect(root(fixture).querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Microphone');
      expect(button.textContent?.trim()).toBe('Narrate');
      expect(button.getAttribute('title')).toMatch(/Start narrating \((Ctrl|Cmd)\+Shift\+Space\)\. Pauses won't send\./);
      expect(cancelButton(fixture)).toBeNull();
      button.focus();
      button.click();
      expect(spies.start).toHaveBeenCalledTimes(1);

      set(fixture, 'state', 'narrating');
      expect(primary(fixture)).toBe(button);
      expect(document.activeElement).toBe(button);
      expect(button.textContent?.trim()).toBe('Done');
      button.click();
      expect(spies.finish).toHaveBeenCalledTimes(1);
      cancelButton(fixture)?.click();
      expect(spies.cancelDraft).toHaveBeenCalledTimes(1);
      expect(spies.pttCancel).not.toHaveBeenCalled();
    });

    it('keeps Done and Cancel while narration is paused', () => {
      const fixture = render({ state: 'narration-paused' });
      expect(primary(fixture).textContent?.trim()).toBe('Done');
      expect(cancelButton(fixture)?.disabled).toBe(false);
    });

    it('shows Sending as busy with Cancel disabled and emits nothing while sending', () => {
      const fixture = render({ state: 'sending' });
      const spies = spyOutputs(fixture);
      expect(primary(fixture).textContent?.trim()).toBe('Sending');
      expect(primary(fixture).getAttribute('aria-busy')).toBe('true');
      expect(cancelButton(fixture)?.disabled).toBe(true);
      primary(fixture).click();
      cancelButton(fixture)?.click();
      expect(spies.finish).not.toHaveBeenCalled();
      expect(spies.cancelDraft).not.toHaveBeenCalled();
    });
  });

  describe('push to talk', () => {
    it('starts on pointer down and sends on release; a click alone does nothing', () => {
      const fixture = render({ mode: 'ptt' });
      const spies = spyOutputs(fixture);
      const button = primary(fixture);
      expect(button.textContent?.trim()).toBe('Hold to talk');
      expect(button.getAttribute('aria-pressed')).toBe('false');
      button.click();
      expect(spies.pttStart).not.toHaveBeenCalled();
      expect(spies.start).not.toHaveBeenCalled();

      pointer(button, 'pointerdown');
      expect(spies.pttStart).toHaveBeenCalledTimes(1);
      set(fixture, 'state', 'ptt-held');
      expect(button.textContent?.trim()).toBe('Release to send');
      expect(button.getAttribute('aria-pressed')).toBe('true');
      expect(button.classList).toContain('mic-held');
      pointer(button, 'pointerup');
      pointer(button, 'lostpointercapture');
      expect(spies.pttEnd).toHaveBeenCalledTimes(1);
      expect(spies.pttCancel).not.toHaveBeenCalled();
    });

    it('cancels instead of sending when pointer capture is lost or the pointer is cancelled', () => {
      const fixture = render({ mode: 'ptt' });
      const spies = spyOutputs(fixture);
      const button = primary(fixture);
      pointer(button, 'pointerdown');
      pointer(button, 'lostpointercapture');
      pointer(button, 'pointerup');
      pointer(button, 'pointerdown');
      pointer(button, 'pointercancel');
      expect(spies.pttStart).toHaveBeenCalledTimes(2);
      expect(spies.pttCancel).toHaveBeenCalledTimes(2);
      expect(spies.pttEnd).not.toHaveBeenCalled();
    });

    it('ignores secondary buttons', () => {
      const fixture = render({ mode: 'ptt' });
      const spies = spyOutputs(fixture);
      pointer(primary(fixture), 'pointerdown', 2);
      expect(spies.pttStart).not.toHaveBeenCalled();
    });

    it('holds with Space on the button, ignores auto-repeat, and cancels on blur', () => {
      const fixture = render({ mode: 'ptt' });
      const spies = spyOutputs(fixture);
      const button = primary(fixture);
      button.focus();
      expect(key(button, 'keydown', ' ').defaultPrevented).toBe(true);
      key(button, 'keydown', ' ', { repeat: true });
      expect(spies.pttStart).toHaveBeenCalledTimes(1);
      key(button, 'keyup', ' ');
      expect(spies.pttEnd).toHaveBeenCalledTimes(1);

      key(button, 'keydown', 'Enter');
      button.blur();
      key(button, 'keyup', 'Enter');
      expect(spies.pttStart).toHaveBeenCalledTimes(2);
      expect(spies.pttCancel).toHaveBeenCalledTimes(1);
      expect(spies.pttEnd).toHaveBeenCalledTimes(1);
    });

    it('routes Cancel to pttCancel while held and does not start while sending', () => {
      const fixture = render({ mode: 'ptt', state: 'ptt-held' });
      const spies = spyOutputs(fixture);
      cancelButton(fixture)?.click();
      expect(spies.pttCancel).toHaveBeenCalledTimes(1);
      expect(spies.cancelDraft).not.toHaveBeenCalled();
      set(fixture, 'state', 'sending');
      expect(primary(fixture).textContent?.trim()).toBe('Sending');
      pointer(primary(fixture), 'pointerdown');
      expect(spies.pttStart).not.toHaveBeenCalled();
    });
  });

  describe('hands-free', () => {
    it('starts and pauses listening as a pressed toggle', () => {
      const fixture = render({ mode: 'hands-free' });
      const spies = spyOutputs(fixture);
      const button = primary(fixture);
      expect(button.textContent?.trim()).toBe('Start listening');
      expect(button.getAttribute('aria-pressed')).toBe('false');
      button.click();
      expect(spies.start).toHaveBeenCalledTimes(1);

      set(fixture, 'state', 'hands-free-listening');
      expect(button.textContent?.trim()).toBe('Pause listening');
      expect(button.getAttribute('aria-pressed')).toBe('true');
      expect(button.className).toContain('btn-outline');
      expect(cancelButton(fixture)).toBeNull();
      button.click();
      expect(spies.pauseListening).toHaveBeenCalledTimes(1);

      set(fixture, 'state', 'hands-free-paused');
      expect(button.textContent?.trim()).toBe('Start listening');
      button.click();
      expect(spies.start).toHaveBeenCalledTimes(2);
    });

    it('pauses listening during a send and keeps the meter live (PtahReview 4813966830)', () => {
      const fixture = render({ mode: 'hands-free', state: 'sending' });
      const spies = spyOutputs(fixture);
      expect(primary(fixture).textContent?.trim()).toBe('Pause listening');
      expect(meter(fixture).getAttribute('data-mic-open')).toBe('true');
      expect(meter(fixture).getAttribute('aria-hidden')).toBeNull();
      primary(fixture).click();
      expect(spies.pauseListening).toHaveBeenCalledTimes(1);
      expect(spies.start).not.toHaveBeenCalled();
    });

    it('locks the mode menu for a paused hands-free draft (CodeRabbit 4813752567)', () => {
      const fixture = render({ mode: 'hands-free', state: 'hands-free-paused', hasDraft: true });
      expect(fixture.componentInstance.modeLocked()).toBe(true);
      set(fixture, 'hasDraft', false);
      expect(fixture.componentInstance.modeLocked()).toBe(false);
    });

    it('offers Send now and Cancel before Pause listening once speech is in the draft', () => {
      const fixture = render({ mode: 'hands-free', state: 'hands-free-listening', hasDraft: true });
      const spies = spyOutputs(fixture);
      const buttons = [...root(fixture).querySelectorAll('button')].map(button => button.textContent?.trim());
      expect(buttons.slice(0, 3)).toEqual(['Send now', 'Cancel', 'Pause listening']);
      buttonByText(fixture, 'Send now')?.click();
      cancelButton(fixture)?.click();
      expect(spies.finish).toHaveBeenCalledTimes(1);
      expect(spies.cancelDraft).toHaveBeenCalledTimes(1);
    });
  });

  describe('meter', () => {
    it('is hidden and dimmed while the mic is closed and live with clamped values while open', () => {
      const fixture = render();
      set(fixture, 'inputLevel', 2);
      expect(meter(fixture).getAttribute('aria-hidden')).toBe('true');
      expect(meter(fixture).querySelector('span')?.classList).toContain('opacity-35');
      set(fixture, 'state', 'narrating');
      expect(meter(fixture).getAttribute('aria-hidden')).toBeNull();
      expect(meter(fixture).getAttribute('aria-valuenow')).toBe('100');
      expect(meter(fixture).getAttribute('aria-valuetext')).toBe('Microphone level 100%');
      expect(meter(fixture).querySelector('span')?.classList).toContain('bg-state-need');
      expect(meter(fixture).querySelectorAll('span')).toHaveLength(6);
      set(fixture, 'inputLevel', Number.NaN);
      expect(meter(fixture).getAttribute('aria-valuenow')).toBe('0');
      set(fixture, 'state', 'narration-paused');
      expect(meter(fixture).getAttribute('data-mic-open')).toBe('true');
    });
  });

  describe('mode menu', () => {
    it('labels the chip and opens on ArrowDown with the current mode active', () => {
      const fixture = render({ mode: 'ptt' });
      const trigger = chip(fixture);
      expect(trigger.getAttribute('aria-label')).toBe('Microphone mode: Push to talk');
      expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      key(trigger, 'keydown', 'ArrowDown');
      fixture.detectChanges();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      const listbox = document.getElementById(trigger.getAttribute('aria-controls') ?? '');
      expect(listbox?.getAttribute('role')).toBe('listbox');
      expect(options()).toHaveLength(3);
      expect(trigger.getAttribute('aria-activedescendant')).toBe(options()[1].id);
      expect(options()[1].textContent).toContain('(current)');
      expect(options()[2].textContent).toContain('Always listening. A pause sends.');
    });

    it('moves with wrap, Home and End, and chooses with Enter, returning focus to the chip', () => {
      const fixture = render();
      const spies = spyOutputs(fixture);
      const trigger = chip(fixture);
      trigger.focus();
      key(trigger, 'keydown', 'Enter');
      fixture.detectChanges();
      key(trigger, 'keydown', 'ArrowUp');
      fixture.detectChanges();
      expect(trigger.getAttribute('aria-activedescendant')).toBe(options()[2].id);
      key(trigger, 'keydown', 'ArrowDown');
      fixture.detectChanges();
      expect(trigger.getAttribute('aria-activedescendant')).toBe(options()[0].id);
      key(trigger, 'keydown', 'End');
      fixture.detectChanges();
      expect(trigger.getAttribute('aria-activedescendant')).toBe(options()[2].id);
      key(trigger, 'keydown', 'Home');
      key(trigger, 'keydown', 'ArrowDown');
      fixture.detectChanges();
      key(trigger, 'keydown', ' ');
      fixture.detectChanges();
      expect(spies.modeChange).toHaveBeenCalledWith('ptt');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);
    });

    it('closes on Escape without a change and consumes the key', () => {
      const fixture = render();
      const spies = spyOutputs(fixture);
      const outer = jest.fn();
      root(fixture).addEventListener('keydown', outer);
      const trigger = chip(fixture);
      trigger.click();
      fixture.detectChanges();
      key(trigger, 'keydown', 'ArrowDown');
      const escape = key(trigger, 'keydown', 'Escape');
      fixture.detectChanges();
      expect(escape.defaultPrevented).toBe(true);
      expect(outer).toHaveBeenCalledTimes(1);
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);
      expect(spies.modeChange).not.toHaveBeenCalled();
    });

    it('closes on Tab without preventing focus movement, and on a backdrop click', () => {
      const fixture = render();
      const trigger = chip(fixture);
      trigger.click();
      fixture.detectChanges();
      expect(key(trigger, 'keydown', 'Tab').defaultPrevented).toBe(false);
      fixture.detectChanges();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');

      trigger.click();
      fixture.detectChanges();
      (document.querySelector('.ptah-dropdown-layer [role="presentation"]') as HTMLElement).click();
      fixture.detectChanges();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });

    it('chooses with a click and emits nothing for the current mode', () => {
      const fixture = render({ mode: 'hands-free' });
      const spies = spyOutputs(fixture);
      chip(fixture).click();
      fixture.detectChanges();
      options()[2].click();
      fixture.detectChanges();
      expect(spies.modeChange).not.toHaveBeenCalled();
      chip(fixture).click();
      fixture.detectChanges();
      options()[0].click();
      fixture.detectChanges();
      expect(spies.modeChange).toHaveBeenCalledWith('tap');
    });

    it.each([
      ['tap', 'narrating', false],
      ['tap', 'narration-paused', false],
      ['tap', 'sending', false],
      ['ptt', 'ptt-held', false],
      ['hands-free', 'hands-free-listening', true],
    ] as const)('is disabled in %s/%s and explains why', (mode, state, hasDraft) => {
      const fixture = render({ mode, state, hasDraft });
      expect(chip(fixture).disabled).toBe(true);
      expect(chip(fixture).getAttribute('title')).toBe('Finish or cancel to change the mode');
    });

    it('stays available while hands-free listens without a draft and closes when capture locks it', () => {
      const fixture = render({ mode: 'hands-free', state: 'hands-free-listening' });
      const trigger = chip(fixture);
      expect(trigger.disabled).toBe(false);
      trigger.click();
      fixture.detectChanges();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      set(fixture, 'hasDraft', true);
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(options()).toHaveLength(0);
    });
  });

  describe('recovery', () => {
    it('shows permission copy, disables Narrate, and opens Voice settings', () => {
      const fixture = render({ voiceError: { kind: 'mic-denied', message: 'Microphone blocked. Allow it in Voice settings, or type instead.' } });
      const spies = spyOutputs(fixture);
      expect(root(fixture).textContent).toContain('Microphone blocked.');
      expect(primary(fixture).disabled).toBe(true);
      const settings = buttonByText(fixture, 'Open Voice settings') as HTMLButtonElement;
      expect(settings.className).toContain('btn-ghost');
      settings.click();
      expect(spies.openVoiceSettings).toHaveBeenCalledTimes(1);
    });

    it('offers Retry microphone for unavailable and worklet errors without permission settings', () => {
      const fixture = render();
      const spies = spyOutputs(fixture);
      for (const kind of ['mic-unavailable', 'worklet'] as const) {
        set(fixture, 'voiceError', { kind, message: 'Capture failed.' });
        expect(root(fixture).textContent).not.toContain('Open Voice settings');
        expect(primary(fixture).disabled).toBe(true);
        buttonByText(fixture, 'Retry microphone')?.click();
      }
      expect(spies.start).toHaveBeenCalledTimes(2);
    });

    it.each(['stt', 'tts', 'playback', 'chat'] as const)('shows the %s message and keeps Narrate enabled', kind => {
      const fixture = render({ voiceError: { kind, message: `Failure ${kind}.` } });
      expect(root(fixture).textContent).toContain(`Failure ${kind}.`);
      expect(primary(fixture).disabled).toBe(false);
    });

    it('offers Voice settings when a provider is missing and blocks capture without transcription', () => {
      const fixture = render({ provider: { transcription: false, synthesis: true } });
      expect(root(fixture).textContent).toContain('A voice provider is missing.');
      expect(primary(fixture).disabled).toBe(true);
      set(fixture, 'provider', { transcription: true, synthesis: false });
      expect(root(fixture).textContent).toContain('A voice provider is missing.');
      expect(primary(fixture).disabled).toBe(false);
    });

    it('keeps Done enabled during capture even when the provider later reports missing', () => {
      const fixture = render({ state: 'narrating', provider: { transcription: false, synthesis: true } });
      expect(primary(fixture).disabled).toBe(false);
    });
  });

  it('exposes no work-stopping output', () => {
    const fixture = render();
    const component = fixture.componentInstance as unknown as Record<string, unknown>;
    for (const name of ['stop', 'stopWork', 'abort', 'interrupt']) expect(component[name]).toBeUndefined();
  });
});
