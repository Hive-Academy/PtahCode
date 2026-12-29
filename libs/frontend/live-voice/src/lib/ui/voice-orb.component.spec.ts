import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { VoiceOrbComponent } from './voice-orb.component';
import { orbStateOf, type OrbStateInput } from '../state/orb-state';

const base: OrbStateInput = {
  micMode: 'tap',
  micState: 'idle',
  voiceOutputState: 'silent',
  sessionStatus: 'idle',
  draftText: '',
  pendingClips: 0,
  answersQuestion: false,
  sendError: null,
  voiceError: null,
  provider: { transcription: true, synthesis: true },
  followUp: false,
  agents: 0,
};

function setup(patch: Partial<OrbStateInput> = {}, agents = 0) {
  const fixture = TestBed.createComponent(VoiceOrbComponent);
  fixture.componentRef.setInput('view', orbStateOf({ ...base, ...patch }));
  fixture.componentRef.setInput('agents', agents);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const button = el.querySelector(
    '[data-testid="orb-button"]',
  ) as HTMLButtonElement;
  const events: string[] = [];
  const c = fixture.componentInstance;
  c.activate.subscribe(() => events.push('activate'));
  c.holdStart.subscribe(() => events.push('holdStart'));
  c.holdEnd.subscribe(() => events.push('holdEnd'));
  c.holdCancel.subscribe(() => events.push('holdCancel'));
  return { fixture, el, button, events };
}

describe('VoiceOrbComponent', () => {
  it('is a button named by the status, with the orb shortcut', () => {
    const { el, button } = setup();
    expect(button.getAttribute('aria-label')).toMatch(
      /^Ready\. Tap or (Ctrl|Cmd)\+Shift\+Space to talk$/,
    );
    expect(button.getAttribute('aria-keyshortcuts')).toBe(
      'Control+Shift+Space',
    );
    expect(
      el.querySelector('[data-testid="voice-orb"]')?.getAttribute('data-state'),
    ).toBe('idle');
  });

  it('a click activates in tap mode', () => {
    const { button, events } = setup();
    button.click();
    expect(events).toEqual(['activate']);
  });

  it('transcribing is busy and ignores clicks', () => {
    const { button, events } = setup({ pendingClips: 1 });
    expect(button.getAttribute('aria-busy')).toBe('true');
    button.click();
    expect(events).toEqual([]);
  });

  it('one satellite per agent while working, at most four', () => {
    expect(
      setup({ sessionStatus: 'running' }, 7).el.querySelectorAll(
        '[data-testid="orb-satellite"]',
      ).length,
    ).toBe(4);
    expect(
      setup({ sessionStatus: 'running' }, 2).el.querySelectorAll(
        '[data-testid="orb-satellite"]',
      ).length,
    ).toBe(2);
    expect(
      setup({}, 3).el.querySelectorAll('[data-testid="orb-satellite"]').length,
    ).toBe(0);
  });

  it('marks held speech so the animation freezes', () => {
    const { el } = setup({ voiceOutputState: 'held' });
    expect(
      el.querySelector('[data-testid="voice-orb"]')?.hasAttribute('data-held'),
    ).toBe(true);
  });

  it('push-to-talk: key press holds and release sends; click does nothing', () => {
    const { button, events } = setup({ micMode: 'ptt' });
    button.click();
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true }),
    );
    button.dispatchEvent(
      new KeyboardEvent('keyup', { key: ' ', bubbles: true }),
    );
    expect(events).toEqual(['holdStart', 'holdEnd']);
  });

  it('push-to-talk: blur during a key hold cancels without sending', () => {
    const { button, events } = setup({ micMode: 'ptt' });
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    button.dispatchEvent(new FocusEvent('blur'));
    expect(events).toEqual(['holdStart', 'holdCancel']);
  });

  function pointer(
    button: HTMLButtonElement,
    type: string,
    init: { button?: number } = {},
  ) {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: init.button ?? 0,
    });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    button.dispatchEvent(event);
  }

  function retarget(
    fixture: ReturnType<typeof setup>['fixture'],
    patch: Partial<OrbStateInput>,
  ) {
    fixture.componentRef.setInput('view', orbStateOf({ ...base, ...patch }));
    fixture.detectChanges();
  }

  it('push-to-talk: pointer press holds and release sends; other buttons are ignored', () => {
    const { button, events } = setup({ micMode: 'ptt' });
    pointer(button, 'pointerdown', { button: 2 });
    expect(events).toEqual([]);
    pointer(button, 'pointerdown');
    pointer(button, 'pointerdown');
    pointer(button, 'pointerup');
    pointer(button, 'pointerup');
    expect(events).toEqual(['holdStart', 'holdEnd']);
  });

  it.each(['pointercancel', 'lostpointercapture'])(
    'push-to-talk: %s during a pointer hold cancels',
    (type) => {
      const { button, events } = setup({ micMode: 'ptt' });
      pointer(button, 'pointerdown');
      pointer(button, type);
      pointer(button, 'pointerup');
      expect(events).toEqual(['holdStart', 'holdCancel']);
    },
  );

  it('push-to-talk: blur during a pointer hold cancels, and the next press holds again', () => {
    const { button, events } = setup({ micMode: 'ptt' });
    pointer(button, 'pointerdown');
    button.dispatchEvent(new FocusEvent('blur'));
    pointer(button, 'pointerdown');
    pointer(button, 'pointerup');
    expect(events).toEqual(['holdStart', 'holdCancel', 'holdStart', 'holdEnd']);
  });

  it('push-to-talk: Ctrl/Cmd+Shift+Space and other modified keys on the focused orb start nothing', () => {
    const { button, events } = setup({ micMode: 'ptt' });
    const mods = [
      { ctrlKey: true, shiftKey: true },
      { metaKey: true, shiftKey: true },
      { shiftKey: true },
      { altKey: true },
    ];
    for (const mod of mods) {
      const down = new KeyboardEvent('keydown', {
        key: ' ',
        code: 'Space',
        bubbles: true,
        cancelable: true,
        ...mod,
      });
      button.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(false);
      button.dispatchEvent(
        new KeyboardEvent('keyup', {
          key: ' ',
          code: 'Space',
          bubbles: true,
          ...mod,
        }),
      );
    }
    expect(events).toEqual([]);
  });

  it('push-to-talk: a key hold ends with its release even if a modifier joins mid-hold', () => {
    const { button, events } = setup({ micMode: 'ptt' });
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true }),
    );
    button.dispatchEvent(
      new KeyboardEvent('keyup', { key: ' ', shiftKey: true, bubbles: true }),
    );
    expect(events).toEqual(['holdStart', 'holdEnd']);
  });

  it('push-to-talk: a hold cancelled elsewhere (Escape) emits no stale release', () => {
    const { fixture, button, events } = setup({ micMode: 'ptt' });
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true }),
    );
    retarget(fixture, { micMode: 'ptt', micState: 'ptt-held' });
    retarget(fixture, { micMode: 'ptt', micState: 'idle' });
    button.dispatchEvent(
      new KeyboardEvent('keyup', { key: ' ', bubbles: true }),
    );
    pointer(button, 'pointerdown');
    pointer(button, 'pointerup');
    expect(events).toEqual(['holdStart', 'holdStart', 'holdEnd']);
  });

  it('push-to-talk: a hold ended by an error or a mode change emits no stale release', () => {
    const { fixture, button, events } = setup({ micMode: 'ptt' });
    pointer(button, 'pointerdown');
    retarget(fixture, {
      micMode: 'ptt',
      voiceError: { kind: 'mic-unavailable', message: 'x' },
    });
    pointer(button, 'pointerup');
    retarget(fixture, { micMode: 'ptt' });
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    retarget(fixture, { micMode: 'tap' });
    button.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }),
    );
    button.dispatchEvent(new FocusEvent('blur'));
    expect(events).toEqual(['holdStart', 'holdStart']);
  });

  it('push-to-talk: a release while the capture is still listening sends', () => {
    const { fixture, button, events } = setup({ micMode: 'ptt' });
    pointer(button, 'pointerdown');
    retarget(fixture, { micMode: 'ptt', micState: 'ptt-held' });
    pointer(button, 'pointerup');
    expect(events).toEqual(['holdStart', 'holdEnd']);
  });

  it('push-to-talk with a blocked mic still activates (open settings)', () => {
    const { button, events } = setup({
      micMode: 'ptt',
      voiceError: { kind: 'mic-denied', message: 'x' },
    });
    button.click();
    expect(events).toEqual(['activate']);
  });

  it('keeps the idle microphone ring static without animation while listening animates', () => {
    const { el } = setup();
    expect(el.querySelector('.orb[data-state="idle"] .ring-a')).not.toBeNull();
    const source = readFileSync(
      join(__dirname, 'voice-orb.component.ts'),
      'utf8',
    );
    const styles = /styles:\s*`([\s\S]*?)`/.exec(source)?.[1] ?? '';
    const idleRing =
      /\.orb\[data-state=['"]idle['"]\]\s+\.ring-a\s*\{([^}]*)\}/.exec(styles);
    expect(idleRing).not.toBeNull();
    expect(idleRing?.[1]).toMatch(/opacity:\s*0\.35/);
    expect(idleRing?.[1]).toMatch(/transform:\s*scale\(1\.18\)/);
    expect(idleRing?.[1]).not.toMatch(/\banimation\b/i);
    // Unscoped ring rules also apply to the idle ring.
    const idleRules = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
      ([, selectors]) =>
        selectors
          .split(',')
          .some(
            (selector) =>
              /data-state=['"]idle['"]/.test(selector) ||
              (/\.ring\b/.test(selector) && !selector.includes('data-state')),
          ),
    );
    expect(idleRules.length).toBeGreaterThan(1);
    for (const [, , declarations] of idleRules) {
      expect(declarations).not.toMatch(/\banimation(-name)?:(?!\s*none)/i);
    }
    expect(styles).not.toMatch(/@keyframes\s+orb-breathe\b/);
    const listeningRing =
      /\.orb\[data-state=['"]listening['"]\]\s+\.ring\s*\{([^}]*)\}/.exec(
        styles,
      );
    expect(listeningRing?.[1]).toMatch(/animation:\s*orb-ripple/);
  });
});
