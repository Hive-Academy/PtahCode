import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { VoiceOutputState } from '../state/voice-state.types';
import { VoiceOutputControlsComponent } from './voice-output-controls.component';

describe('VoiceOutputControlsComponent (Ptah voice)', () => {
  let fixture: ComponentFixture<VoiceOutputControlsComponent>;
  let events: string[];
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const q = (selector: string) =>
    el().querySelector(selector) as HTMLButtonElement | null;

  function render(state: VoiceOutputState): void {
    TestBed.configureTestingModule({ imports: [VoiceOutputControlsComponent] });
    fixture = TestBed.createComponent(VoiceOutputControlsComponent);
    events = [];
    const c = fixture.componentInstance;
    c.togglePause.subscribe(() => events.push('togglePause'));
    c.skip.subscribe(() => events.push('skip'));
    c.toggleMute.subscribe(() => events.push('toggleMute'));
    fixture.componentRef.setInput('state', state);
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  it.each(['silent', 'muted'] as const)(
    'renders nothing while Ptah is %s (Mute only while speaking, D35)',
    (state) => {
      render(state);
      expect(el().querySelector('button')).toBeNull();
      expect(el().querySelector('[role="meter"]')).toBeNull();
    },
  );

  it.each(['speaking', 'held', 'paused'] as const)(
    'shows Pause/Skip/Mute while %s',
    (state) => {
      render(state);
      expect(
        el().querySelector('[role="group"]')?.getAttribute('aria-label'),
      ).toBe('Ptah voice');
      expect(q('[data-output-pause]')).not.toBeNull();
      expect(q('[data-output-skip]')).not.toBeNull();
      expect(q('[data-output-mute]')?.getAttribute('aria-pressed')).toBe(
        'false',
      );
    },
  );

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
    expect(q('[data-output-skip]')?.getAttribute('aria-keyshortcuts')).toBe(
      'Control+Shift+S',
    );
    expect(q('[data-output-mute]')?.getAttribute('aria-keyshortcuts')).toBe(
      'Control+Shift+M',
    );
  });

  describe('with muteAlways (a chat composer)', () => {
    function renderAlways(state: VoiceOutputState): void {
      render(state);
      fixture.componentRef.setInput('muteAlways', true);
      fixture.detectChanges();
    }

    it.each(['silent', 'speaking', 'held', 'paused', 'muted'] as const)(
      'keeps Mute on screen while %s and reports its state',
      (state) => {
        renderAlways(state);
        const mute = q('[data-output-mute]');
        expect(mute?.getAttribute('aria-pressed')).toBe(
          String(state === 'muted'),
        );
        expect(mute?.getAttribute('aria-label')).toBe('Mute');
        mute?.click();
        expect(events).toEqual(['toggleMute']);
      },
    );

    it('keeps Pause and Skip unavailable with nothing to say', () => {
      renderAlways('silent');
      for (const selector of ['[data-output-pause]', '[data-output-skip]']) {
        expect(q(selector)?.getAttribute('aria-disabled')).toBe('true');
        q(selector)?.click();
      }
      expect(events).toEqual([]);
      fixture.componentRef.setInput('state', 'speaking');
      fixture.detectChanges();
      expect(q('[data-output-pause]')?.hasAttribute('aria-disabled')).toBe(
        false,
      );
    });
  });
});
