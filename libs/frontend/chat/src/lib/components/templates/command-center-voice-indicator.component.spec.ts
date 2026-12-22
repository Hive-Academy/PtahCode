import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  type VoicePresenceState,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import { AppStateManager, SurfaceRouterService } from '@ptah-extension/core';
import { CommandCenterVoiceIndicatorComponent } from './command-center-voice-indicator.component';

describe('CommandCenterVoiceIndicatorComponent', () => {
  let fixture: ComponentFixture<CommandCenterVoiceIndicatorComponent>;
  let host: HTMLElement;
  let sessions: VoiceOwnerService;
  const currentSurface = signal('chat');
  const setCurrentView = jest.fn();
  const controls = {
    toggleMute: jest.fn(),
    release: jest.fn(async () => undefined),
  };
  const listening: VoicePresenceState = {
    state: 'listening',
    micOpen: true,
    muted: false,
  };

  function render(voice: VoicePresenceState | null) {
    sessions.publishPresence(sessions.owner()?.token ?? '', voice);
    fixture.detectChanges();
  }

  function button(selector: string) {
    const element = host.querySelector<HTMLButtonElement>(selector);
    if (!element) throw new Error(`Missing button ${selector}`);
    return element;
  }

  beforeEach(() => {
    currentSurface.set('chat');
    setCurrentView.mockReset();
    TestBed.configureTestingModule({
      imports: [CommandCenterVoiceIndicatorComponent],
      providers: [
        { provide: AppStateManager, useValue: { setCurrentView } },
        { provide: SurfaceRouterService, useValue: { currentSurface } },
      ],
    });
    sessions = TestBed.inject(VoiceOwnerService);
    controls.toggleMute.mockReset();
    controls.release.mockClear();
    void sessions.claim('command-center', 'root', controls);
    fixture = TestBed.createComponent(CommandCenterVoiceIndicatorComponent);
    host = fixture.nativeElement;
  });

  it('renders nothing before or after a session', () => {
    fixture.detectChanges();
    expect(host.childElementCount).toBe(0);
    render(listening);
    expect(host.querySelector('.mic-open')).not.toBeNull();
    render(null);
    expect(host.childElementCount).toBe(0);
  });

  it('hides on Command Center and reappears when the surface changes', () => {
    currentSurface.set('command-center');
    render(listening);
    expect(host.childElementCount).toBe(0);
    currentSurface.set('chat');
    fixture.detectChanges();
    expect(host.querySelector('[role="status"]')).not.toBeNull();
  });

  it.each([
    ['listening', 'Listening'],
    ['speaking', 'Speaking'],
    ['thinking', 'Thinking'],
    ['idle', 'Voice on'],
  ] as const)('announces %s politely', (state, label) => {
    render({ ...listening, state });
    const status = host.querySelector('[role="status"]');
    expect(status?.getAttribute('aria-live')).toBe('polite');
    expect(status?.classList.contains('sr-only')).toBe(true);
    expect(status?.textContent?.trim()).toBe(`${label}, microphone open`);
    const opener = button('button[aria-label$="open Command Center"]');
    expect(opener.title).toContain(label);
    expect(opener.querySelector('.state-label')?.textContent).toBe(label);
  });

  it('shows mic state independently of output mute and opens Command Center', () => {
    render({ ...listening, muted: true });
    expect(host.querySelector('.mic-open')).not.toBeNull();
    render({ ...listening, micOpen: false });
    expect(host.querySelector('.mic-open')).toBeNull();
    const label = button('button[aria-label$="open Command Center"]');
    expect(label.getAttribute('aria-label')).toContain('microphone closed');
    label.click();
    expect(setCurrentView).toHaveBeenCalledWith('command-center');
  });

  it('delegates mute and stop separately and reflects published mute state', () => {
    render(listening);
    const mute = button('button[aria-pressed]');
    expect(mute.getAttribute('aria-label')).toBe("Mute Ptah's voice");
    expect(mute.title).toBe("Mute Ptah's voice");
    expect(mute.querySelector('lucide-angular')).not.toBeNull();
    expect(mute.textContent?.trim()).toBe('');
    expect(mute.getAttribute('aria-pressed')).toBe('false');
    mute.click();
    expect(controls.toggleMute).toHaveBeenCalledTimes(1);
    expect(controls.release).not.toHaveBeenCalled();
    render({ ...listening, muted: true });
    expect(mute.getAttribute('aria-pressed')).toBe('true');
    expect(mute.title).toBe("Unmute Ptah's voice");
    const stop = button(
      'button[aria-label="Stop voice and release microphone"]',
    );
    expect(stop.title).toBe('Stop voice and release microphone');
    expect(stop.querySelector('lucide-angular')).not.toBeNull();
    expect(stop.textContent?.trim()).toBe('');
    stop.click();
    expect(controls.release).toHaveBeenCalledTimes(1);
    expect(controls.release).toHaveBeenCalledWith('user');
  });
});
