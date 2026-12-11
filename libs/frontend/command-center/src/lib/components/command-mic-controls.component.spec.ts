import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { CommandMicMode, CommandMicState } from '../model/command-center.store';
import { COMMAND_MIC_MODE_OPTIONS, CommandMicControlsComponent } from './command-mic-controls.component';

describe('CommandMicControlsComponent (mode toggle group)', () => {
  let fixture: ComponentFixture<CommandMicControlsComponent>;
  let changes: CommandMicMode[];
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const option = (mode: CommandMicMode) =>
    el().querySelector(`[data-mic-mode-option="${mode}"]`) as HTMLButtonElement;

  function render(mode: CommandMicMode, state: CommandMicState = 'idle', hasDraft = false): void {
    TestBed.configureTestingModule({ imports: [CommandMicControlsComponent] });
    fixture = TestBed.createComponent(CommandMicControlsComponent);
    changes = [];
    fixture.componentInstance.modeChange.subscribe((next) => changes.push(next));
    fixture.componentRef.setInput('mode', mode);
    fixture.componentRef.setInput('state', state);
    fixture.componentRef.setInput('hasDraft', hasDraft);
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  it('lists tap-to-narrate first (D2), then push-to-talk and hands-free', () => {
    expect(COMMAND_MIC_MODE_OPTIONS.map((entry) => entry.mode)).toEqual(['tap', 'ptt', 'hands-free']);
  });

  it('is a labelled group of three icon buttons with the current one pressed', () => {
    render('hands-free');
    expect(el().querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Microphone mode');
    expect(option('tap').getAttribute('aria-pressed')).toBe('false');
    expect(option('hands-free').getAttribute('aria-pressed')).toBe('true');
    expect(option('ptt').getAttribute('aria-label')).toMatch(/^Push to talk\. /);
  });

  it('emits a change for another mode, nothing for the current one', () => {
    render('tap');
    option('tap').click();
    option('ptt').click();
    expect(changes).toEqual(['ptt']);
  });

  it.each(['narrating', 'narration-paused', 'ptt-held', 'sending'] as const)('locks the group while %s and says why', (state) => {
    render('tap', state);
    expect(option('ptt').getAttribute('aria-disabled')).toBe('true');
    expect(option('ptt').getAttribute('aria-label')).toContain('Finish or cancel to change the mode');
    option('ptt').click();
    expect(changes).toEqual([]);
  });

  it('locks hands-free listening only while a draft is in progress', () => {
    render('hands-free', 'hands-free-listening', true);
    expect(fixture.componentInstance.modeLocked()).toBe(true);
    fixture.componentRef.setInput('hasDraft', false);
    fixture.detectChanges();
    expect(fixture.componentInstance.modeLocked()).toBe(false);
  });
});
