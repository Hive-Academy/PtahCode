import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { CommandVoiceOutputState } from '../model/command-center.store';
import {
  CommandVoiceOutputControlsComponent,
  SKIPPED_LABEL_MS,
} from './command-voice-output-controls.component';

type Fixture = ComponentFixture<CommandVoiceOutputControlsComponent>;

function render(state: CommandVoiceOutputState = 'silent'): Fixture {
  TestBed.configureTestingModule({ imports: [CommandVoiceOutputControlsComponent] });
  const fixture = TestBed.createComponent(CommandVoiceOutputControlsComponent);
  fixture.componentRef.setInput('state', state);
  fixture.detectChanges();
  return fixture;
}

function set(fixture: Fixture, name: string, value: unknown): void {
  fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
}

const root = (fixture: Fixture) => fixture.nativeElement as HTMLElement;
const pause = (fixture: Fixture) => root(fixture).querySelector('[data-output-pause]') as HTMLButtonElement;
const skip = (fixture: Fixture) => root(fixture).querySelector('[data-output-skip]') as HTMLButtonElement;
const mute = (fixture: Fixture) => root(fixture).querySelector('[data-output-mute]') as HTMLButtonElement;
const label = (fixture: Fixture) => root(fixture).querySelector('[data-output-label]')?.textContent?.trim();
const speaker = (fixture: Fixture) => root(fixture).querySelector('[role="meter"][aria-label="Speaker"]') as HTMLElement;

function spyOutputs(fixture: Fixture) {
  const spies = { togglePause: jest.fn(), skip: jest.fn(), toggleMute: jest.fn() };
  fixture.componentInstance.togglePause.subscribe(spies.togglePause);
  fixture.componentInstance.skip.subscribe(spies.skip);
  fixture.componentInstance.toggleMute.subscribe(spies.toggleMute);
  return spies;
}

describe('CommandVoiceOutputControlsComponent', () => {
  it('is a labelled group with the voice state words', () => {
    const fixture = render();
    expect(root(fixture).querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Ptah voice');
    const expected: Record<CommandVoiceOutputState, string> = {
      silent: 'Quiet', speaking: 'Speaking', held: 'Held while you talk', paused: 'Paused', muted: 'Muted',
    };
    for (const [state, word] of Object.entries(expected)) {
      set(fixture, 'state', state);
      expect(label(fixture)).toBe(word);
    }
  });

  it('pauses and resumes the current reply and disables Pause and Skip with nothing to play', () => {
    const fixture = render('speaking');
    const spies = spyOutputs(fixture);
    expect(pause(fixture).textContent?.trim()).toBe('Pause');
    expect(pause(fixture).getAttribute('title')).toMatch(/Pause Ptah's voice \((Ctrl|Cmd)\+Shift\+\.\)/);
    pause(fixture).click();
    set(fixture, 'state', 'paused');
    expect(pause(fixture).textContent?.trim()).toBe('Resume');
    expect(pause(fixture).getAttribute('title')).toContain('Resume from where it stopped');
    pause(fixture).click();
    set(fixture, 'state', 'held');
    expect(pause(fixture).disabled).toBe(false);
    expect(spies.togglePause).toHaveBeenCalledTimes(2);
    for (const state of ['silent', 'muted'] as const) {
      set(fixture, 'state', state);
      expect(pause(fixture).disabled).toBe(true);
      expect(skip(fixture).disabled).toBe(true);
    }
  });

  it('keeps Skipped through the move to silent for 2.5 s (PtahReview 4813966851)', () => {
    jest.useFakeTimers();
    try {
      const fixture = render('speaking');
      const spies = spyOutputs(fixture);
      skip(fixture).click();
      fixture.detectChanges();
      expect(spies.skip).toHaveBeenCalledTimes(1);
      expect(label(fixture)).toBe('Skipped');
      // The Skip itself moves output to silent at once; the label must survive it.
      set(fixture, 'state', 'silent');
      expect(label(fixture)).toBe('Skipped');
      jest.advanceTimersByTime(SKIPPED_LABEL_MS - 1);
      fixture.detectChanges();
      expect(label(fixture)).toBe('Skipped');
      jest.advanceTimersByTime(1);
      fixture.detectChanges();
      expect(label(fixture)).toBe('Quiet');
    } finally {
      jest.useRealTimers();
    }
  });

  it('newer speech replaces Skipped at once', () => {
    const fixture = render('speaking');
    skip(fixture).click();
    set(fixture, 'state', 'silent');
    expect(label(fixture)).toBe('Skipped');
    set(fixture, 'state', 'speaking');
    expect(label(fixture)).toBe('Speaking');
    set(fixture, 'state', 'silent');
    expect(label(fixture)).toBe('Quiet');
  });

  it('toggles mute in any state with a pressed state', () => {
    const fixture = render('silent');
    const spies = spyOutputs(fixture);
    expect(mute(fixture).disabled).toBe(false);
    expect(mute(fixture).textContent?.trim()).toBe('Mute');
    expect(mute(fixture).getAttribute('aria-pressed')).toBe('false');
    expect(mute(fixture).getAttribute('title')).toContain('Replies still appear as text.');
    mute(fixture).click();
    set(fixture, 'state', 'muted');
    expect(mute(fixture).textContent?.trim()).toBe('Unmute');
    expect(mute(fixture).getAttribute('aria-pressed')).toBe('true');
    mute(fixture).click();
    expect(spies.toggleMute).toHaveBeenCalledTimes(2);
  });

  it('exposes a clamped five-bar speaker meter only while speaking', () => {
    const fixture = render('held');
    set(fixture, 'outputLevel', 0.6);
    expect(speaker(fixture).getAttribute('aria-hidden')).toBe('true');
    expect(speaker(fixture).querySelectorAll('.h-5')).toHaveLength(0);
    set(fixture, 'state', 'speaking');
    expect(speaker(fixture).getAttribute('aria-hidden')).toBeNull();
    expect(speaker(fixture).getAttribute('aria-valuenow')).toBe('60');
    expect(speaker(fixture).getAttribute('aria-valuetext')).toBe('Speaker level 60%');
    expect(speaker(fixture).querySelectorAll('span')).toHaveLength(5);
    expect(speaker(fixture).querySelector('span')?.classList).toContain('bg-state-need');
    set(fixture, 'outputLevel', 2);
    expect(speaker(fixture).getAttribute('aria-valuenow')).toBe('100');
    set(fixture, 'outputLevel', -1);
    expect(speaker(fixture).getAttribute('aria-valuenow')).toBe('0');
  });

  it('only emits output intents; no control stops work', () => {
    const fixture = render('speaking');
    const spies = spyOutputs(fixture);
    for (const button of root(fixture).querySelectorAll('button')) button.click();
    expect(spies.togglePause).toHaveBeenCalledTimes(1);
    expect(spies.skip).toHaveBeenCalledTimes(1);
    expect(spies.toggleMute).toHaveBeenCalledTimes(1);
    const component = fixture.componentInstance as unknown as Record<string, unknown>;
    for (const name of ['stop', 'stopWork', 'abort', 'interrupt']) expect(component[name]).toBeUndefined();
  });
});
