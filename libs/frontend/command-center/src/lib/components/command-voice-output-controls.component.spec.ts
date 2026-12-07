import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { CommandVoiceOutputState } from '../model/command-center.store';
import { CommandVoiceOutputControlsComponent } from './command-voice-output-controls.component';

describe('CommandVoiceOutputControlsComponent (Ptah voice)', () => {
  let fixture: ComponentFixture<CommandVoiceOutputControlsComponent>;
  let events: string[];
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const q = (selector: string) => el().querySelector(selector) as HTMLButtonElement | null;

  function render(state: CommandVoiceOutputState): void {
    TestBed.configureTestingModule({ imports: [CommandVoiceOutputControlsComponent] });
    fixture = TestBed.createComponent(CommandVoiceOutputControlsComponent);
    events = [];
    const c = fixture.componentInstance;
    c.togglePause.subscribe(() => events.push('togglePause'));
    c.skip.subscribe(() => events.push('skip'));
    c.toggleMute.subscribe(() => events.push('toggleMute'));
    fixture.componentRef.setInput('state', state);
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  it.each(['silent', 'muted'] as const)('renders nothing while Ptah is %s (Mute only while speaking, D35)', (state) => {
    render(state);
    expect(el().querySelector('button')).toBeNull();
    expect(el().querySelector('[role="meter"]')).toBeNull();
  });

  it.each(['speaking', 'held', 'paused'] as const)('shows Pause/Skip/Mute while %s', (state) => {
    render(state);
    expect(el().querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Ptah voice');
    expect(q('[data-output-pause]')).not.toBeNull();
    expect(q('[data-output-skip]')).not.toBeNull();
    expect(q('[data-output-mute]')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('paused offers Resume; speaking offers Pause', () => {
    render('paused');
    expect(q('[data-output-pause]')?.getAttribute('aria-label')).toBe('Resume');
    fixture.componentRef.setInput('state', 'speaking');
    fixture.detectChanges();
    expect(q('[data-output-pause]')?.getAttribute('aria-label')).toBe('Pause');
  });

  it('emits its own intents and carries the shortcuts', () => {
    render('speaking');
    q('[data-output-pause]')?.click();
    q('[data-output-skip]')?.click();
    q('[data-output-mute]')?.click();
    expect(events).toEqual(['togglePause', 'skip', 'toggleMute']);
    expect(q('[data-output-skip]')?.getAttribute('aria-keyshortcuts')).toBe('Control+Shift+S');
    expect(q('[data-output-mute]')?.getAttribute('aria-keyshortcuts')).toBe('Control+Shift+M');
  });
});
