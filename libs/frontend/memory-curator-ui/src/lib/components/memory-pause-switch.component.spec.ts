import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { computed, signal } from '@angular/core';

import { MemoryDiagnosticsStateService } from '../services/memory-diagnostics-state.service';

import { MemoryPauseSwitchComponent } from './memory-pause-switch.component';

function makeState() {
  const committed = signal<boolean | null>(true);
  const pending = signal<boolean | null>(null);
  const saving = signal(false);
  const error = signal<string | null>(null);
  const enabled = computed(() => pending() ?? committed());
  return {
    committed,
    pending,
    saving,
    error,
    stub: {
      memoryEnabledCommitted: committed.asReadonly(),
      memoryEnabled: enabled,
      memoryPaused: computed(() => enabled() === false),
      memorySwitchSaving: saving.asReadonly(),
      memorySwitchError: error.asReadonly(),
      loadMemoryEnabled: jest.fn(() => Promise.resolve()),
      setMemoryEnabled: jest.fn(() => Promise.resolve()),
    } as Record<string, unknown>,
  };
}

describe('MemoryPauseSwitchComponent', () => {
  let state: ReturnType<typeof makeState>;
  let fixture: ComponentFixture<MemoryPauseSwitchComponent>;

  function render(): HTMLElement {
    state.stub['memorySwitchSaving'] = state.saving.asReadonly();
    state.stub['memorySwitchError'] = state.error.asReadonly();
    TestBed.configureTestingModule({
      imports: [MemoryPauseSwitchComponent],
      providers: [
        { provide: MemoryDiagnosticsStateService, useValue: state.stub },
      ],
    });
    fixture = TestBed.createComponent(MemoryPauseSwitchComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function toggle(root: HTMLElement): HTMLInputElement {
    return root.querySelector(
      '[data-testid="memory-enabled-toggle"]',
    ) as HTMLInputElement;
  }

  beforeEach(() => {
    state = makeState();
  });

  it('renders an accessible "Memory" switch that is on, with the read-side copy', () => {
    const root = render();
    const input = toggle(root);

    expect(input.getAttribute('role')).toBe('switch');
    expect(input.classList).toContain('toggle-sm');
    expect(input.classList).toContain('toggle-primary');
    expect(input.checked).toBe(true);
    expect(input.checked).toBe(true);
    expect(input.disabled).toBe(false);
    const label = root.querySelector('label[for="memory-enabled-toggle"]');
    expect(label?.textContent?.trim()).toBe('Memory');
    expect(
      root.querySelector('[data-testid="memory-pause-state"]')?.textContent,
    ).toContain('On');
    expect(root.textContent).toContain(
      'Pausing stops capture, background processing and manual runs (Run curator now). Saved memories are still used in chats.',
    );
    // 24px hit target around the switch.
    expect(
      root.querySelector('[data-testid="memory-enabled-toggle-target"]')
        ?.classList,
    ).toContain('min-h-6');
  });

  it('shows a clear "Paused" badge and an unchecked switch while paused', () => {
    state.committed.set(false);
    const root = render();

    const badge = root.querySelector('[data-testid="memory-pause-state"]');
    expect(badge?.textContent?.trim()).toBe('Paused');
    expect(badge?.getAttribute('data-tone')).toBe('warn');
    expect(toggle(root).checked).toBe(false);
    expect(toggle(root).checked).toBe(false);
  });

  it('applies immediately on change, with no Save step', () => {
    const root = render();
    const input = toggle(root);

    input.checked = false;
    input.dispatchEvent(new Event('change'));

    expect(state.stub['setMemoryEnabled']).toHaveBeenCalledWith(false);
  });

  it('is disabled while the value is unknown and while a write is in flight', () => {
    state.committed.set(null);
    const root = render();
    expect(toggle(root).disabled).toBe(true);
    expect(root.textContent).toContain('Checking…');

    state.committed.set(true);
    state.saving.set(true);
    fixture.detectChanges();
    expect(toggle(root).disabled).toBe(true);
    expect(root.textContent).toContain('Saving…');
  });

  it('shows a write or read failure as an alert under the switch', () => {
    state.error.set('Could not change the Memory switch.');
    const root = render();
    const alert = root.querySelector('[data-testid="memory-pause-error"]');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('Could not change the Memory switch.');
  });

  it('re-reads the host value on init, window focus and when the page becomes visible', () => {
    render();
    const load = state.stub['loadMemoryEnabled'] as jest.Mock;
    expect(load).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('focus'));
    expect(load).toHaveBeenCalledTimes(2);

    const visibility = jest
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('visible');
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      expect(load).toHaveBeenCalledTimes(3);

      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(load).toHaveBeenCalledTimes(3);
    } finally {
      visibility.mockRestore();
    }
  });

  it('removes its focus and visibility listeners on destroy', () => {
    render();
    const load = state.stub['loadMemoryEnabled'] as jest.Mock;
    fixture.destroy();
    load.mockClear();

    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));

    expect(load).not.toHaveBeenCalled();
  });

  it('emits pausedChange only when the committed value flips, not on the first read or the optimistic move', () => {
    render();
    const emitted: boolean[] = [];
    fixture.componentInstance.pausedChange.subscribe((p) => emitted.push(p));

    state.pending.set(false); // optimistic only
    fixture.detectChanges();
    expect(emitted).toEqual([]);

    state.pending.set(null);
    state.committed.set(false);
    fixture.detectChanges();
    expect(emitted).toEqual([true]);

    state.committed.set(true);
    fixture.detectChanges();
    expect(emitted).toEqual([true, false]);
  });

  it('keeps the help text and badge row identical across states, so toggling shifts nothing', () => {
    const root = render();
    const help = (): string =>
      root.querySelector('#memory-pause-help')?.textContent?.trim() ?? '';
    const running = help();
    expect(running).toContain('manual runs');

    state.committed.set(false);
    fixture.detectChanges();

    expect(help()).toBe(running);
    const badge = root.querySelector('[data-testid="memory-pause-state"]');
    // Readable size (visual review round 1): 12 px text, not the 10 px default.
    expect(badge?.classList).toContain('text-xs');
    expect(badge?.parentElement?.classList).toContain('min-h-5');
  });

  it('supports inline variant with "Memory is on/paused" label and About Memory popover', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [MemoryPauseSwitchComponent],
      providers: [
        { provide: MemoryDiagnosticsStateService, useValue: state.stub },
      ],
    });
    fixture = TestBed.createComponent(MemoryPauseSwitchComponent);
    fixture.componentRef.setInput('variant', 'inline');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    expect(
      root
        .querySelector('[data-testid="memory-pause-state"]')
        ?.textContent?.trim(),
    ).toBe('Memory is on');
    expect(root.querySelector('[data-testid="memory-pause-help"]')).toBeNull();

    state.committed.set(false);
    fixture.detectChanges();
    expect(
      root
        .querySelector('[data-testid="memory-pause-state"]')
        ?.textContent?.trim(),
    ).toBe('Memory is paused');

    const aboutBtn = root.querySelector(
      '[data-testid="memory-about-btn"]',
    ) as HTMLButtonElement;
    expect(aboutBtn.getAttribute('aria-expanded')).toBe('false');
    aboutBtn.click();
    fixture.detectChanges();
    expect(aboutBtn.getAttribute('aria-expanded')).toBe('true');
    const helpOverlay = document.querySelector(
      '[data-testid="memory-pause-help"]',
    );
    expect(helpOverlay?.textContent).toContain(
      'Pausing stops capture, background processing and manual runs',
    );

    // Phone compact layout keeps the full text in DOM (sr-only prefix) while showing short "on"/"paused" visually.
    const wrapper = root.querySelector('[data-testid="memory-pause-switch"]');
    expect(wrapper?.classList).toContain('max-sm:min-h-8');
    const prefix = root.querySelector(
      '[data-testid="memory-pause-state"] .max-sm\\:sr-only',
    );
    expect(prefix?.textContent).toBe('Memory is ');
  });
});
