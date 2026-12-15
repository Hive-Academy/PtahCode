import { TestBed } from '@angular/core/testing';
import { CommandCenterHeaderComponent } from './command-center-header.component';

describe('CommandCenterHeaderComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [CommandCenterHeaderComponent] }));

  it('shows Hands-on state and warns only when delegation is prompt-only', () => {
    const fixture = TestBed.createComponent(CommandCenterHeaderComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const toggle = root.querySelector('[aria-label="Hands-on"]') as HTMLButtonElement;
    expect(toggle.textContent).toContain('Hands-on');
    expect(toggle.textContent).toContain('Off');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(root.textContent).not.toContain('cannot block tools');
    fixture.componentRef.setInput('roleUnenforced', true);
    fixture.detectChanges();
    expect(root.textContent).toContain('cannot block tools');
    expect(root.textContent).not.toContain('to your next message after the current work finishes');
    fixture.componentInstance.handsOnChange.subscribe(value => fixture.componentRef.setInput('handsOn', value));
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.textContent).toContain('On');
    expect(root.textContent).not.toContain('cannot block tools');
    fixture.componentRef.setInput('handsOnDisabled', true);
    fixture.detectChanges();
    expect(toggle.disabled).toBe(true);
    fixture.destroy();
  });

  it.each([
    { handsOn: true, message: 'Hands-on applies to your next message after the current work finishes. This message still runs with orchestrator limits.' },
    { handsOn: false, message: 'Orchestrator limits apply to your next message after the current work finishes. This message still runs with Hands-on access.' },
  ])('shows a status only while the switch is pending (Hands-on=$handsOn)', ({ handsOn, message }) => {
    const fixture = TestBed.createComponent(CommandCenterHeaderComponent);
    const root = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('handsOn', handsOn);
    fixture.detectChanges();
    expect(root.textContent).not.toContain('to your next message after the current work finishes');
    fixture.componentRef.setInput('rolePending', true);
    fixture.detectChanges();
    expect(root.querySelector('p[role="status"]')?.textContent?.trim()).toBe(message);
    expect(root.textContent).not.toContain('cannot block tools');
    fixture.componentRef.setInput('rolePending', false);
    fixture.detectChanges();
    expect(root.textContent).not.toContain('to your next message after the current work finishes');
    fixture.destroy();
  });

  it('shows session, provider status and warns at 70 percent', () => {
    const fixture = TestBed.createComponent(CommandCenterHeaderComponent);
    fixture.componentRef.setInput('sessionId', '123456789abcdef');
    fixture.componentRef.setInput('sessionStatus', 'running');
    fixture.componentRef.setInput('voiceProviderText', 'Whisper / Kokoro');
    fixture.componentRef.setInput('showContext', true);
    fixture.componentRef.setInput('contextLabel', '69%');
    fixture.componentRef.setInput('contextPercent', 69);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Session 12345678');
    expect(fixture.nativeElement.textContent).toContain('Whisper / Kokoro');
    expect(fixture.nativeElement.textContent).not.toContain('Warning');
    fixture.componentRef.setInput('contextPercent', 70);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Warning');
  });

  it('shows the selected session id once it arrives and never reads new while running', () => {
    const fixture = TestBed.createComponent(CommandCenterHeaderComponent);
    const idBadge = (): string =>
      (fixture.nativeElement.querySelector('[data-testid="header-session-id"]') as HTMLElement).textContent?.trim() ?? '';
    const statusBadge = (): string =>
      (fixture.nativeElement.querySelector('[data-testid="header-session-status"]') as HTMLElement).textContent?.trim() ?? '';
    fixture.detectChanges();
    expect(idBadge()).toBe('Session new');
    expect(statusBadge()).toBe('idle');

    fixture.componentRef.setInput('sessionStatus', 'running');
    fixture.detectChanges();
    expect(idBadge()).toBe('Session pending');
    expect(statusBadge()).toBe('running');

    fixture.componentRef.setInput('sessionId', 'abcdef0123456789');
    fixture.detectChanges();
    expect(idBadge()).toBe('Session abcdef01');

    fixture.componentRef.setInput('sessionStatus', 'stopped');
    fixture.detectChanges();
    expect(statusBadge()).toBe('stopped');
    expect(idBadge()).toBe('Session abcdef01');
  });

  it('follows a session switch from a terminal session to a running one', () => {
    const fixture = TestBed.createComponent(CommandCenterHeaderComponent);
    fixture.componentRef.setInput('sessionId', 'aaaaaaaa1111');
    fixture.componentRef.setInput('sessionStatus', 'error');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="header-session-status"]')?.textContent?.trim()).toBe('error');
    fixture.componentRef.setInput('sessionId', 'bbbbbbbb2222');
    fixture.componentRef.setInput('sessionStatus', 'running');
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="header-session-id"]')?.textContent?.trim()).toBe('Session bbbbbbbb');
    expect(root.querySelector('[data-testid="header-session-status"]')?.textContent?.trim()).toBe('running');
    expect(root.querySelector('[data-testid="header-session-status"]')?.getAttribute('role')).toBe('status');
  });

  it('shows provider readiness and keeps the voice settings entry', () => {
    const fixture = TestBed.createComponent(CommandCenterHeaderComponent);
    const settings = jest.fn();
    fixture.componentInstance.voiceSettings.subscribe(settings);
    fixture.componentRef.setInput('voiceReady', true);
    fixture.componentRef.setInput('voiceAriaStatus', 'Voice ready. Open voice settings');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.bg-success')).not.toBeNull();
    expect(root.querySelector('[role="alert"]')).toBeNull();
    const buttons = Array.from(root.querySelectorAll('button'));
    const entry = buttons.find((b) => b.textContent?.includes('Voice settings'));
    expect(root.querySelector('[aria-label="Voice ready. Open voice settings"]')).not.toBeNull();
    entry?.click();
    expect(settings).toHaveBeenCalledTimes(1);
  });

  it('offers settings recovery and emits both actions', () => {
    const fixture = TestBed.createComponent(CommandCenterHeaderComponent);
    const settings = jest.fn();
    const theme = jest.fn();
    fixture.componentInstance.voiceSettings.subscribe(settings);
    fixture.componentInstance.themeToggle.subscribe(theme);
    fixture.componentRef.setInput('micError', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Microphone access blocked');
    const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
    buttons.find(button => button.textContent?.includes('Open Voice settings'))?.click();
    (fixture.nativeElement.querySelector('[aria-label="Switch to light theme"]') as HTMLButtonElement).click();
    expect(settings).toHaveBeenCalledTimes(1);
    expect(theme).toHaveBeenCalledTimes(1);
  });
});
