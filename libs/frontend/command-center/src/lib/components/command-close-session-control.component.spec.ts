import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CommandCloseSessionControlComponent } from './command-close-session-control.component';

describe('CommandCloseSessionControlComponent', () => {
  let fixture: ComponentFixture<CommandCloseSessionControlComponent>;
  let closeSession: jest.Mock;

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const byTestId = (id: string): HTMLButtonElement | null =>
    el().querySelector(`[data-testid="${id}"]`);
  // The confirmation panel is a CDK overlay, portaled outside this fixture's own DOM subtree.
  const inOverlay = (selector: string): HTMLElement | null => document.querySelector(selector);

  async function render(turnAbortable = false): Promise<void> {
    fixture.componentRef.setInput('turnAbortable', turnAbortable);
    fixture.detectChanges();
    await fixture.whenStable();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [CommandCloseSessionControlComponent] });
    fixture = TestBed.createComponent(CommandCloseSessionControlComponent);
    closeSession = jest.fn();
    fixture.componentInstance.closeSession.subscribe(closeSession);
    document.body.appendChild(fixture.nativeElement);
  });

  afterEach(() => {
    fixture.destroy();
    (fixture.nativeElement as HTMLElement).remove();
  });

  it('is always visible, unlike Stop work, labelled "Close session"', async () => {
    await render(false);
    const button = byTestId('dock-close-session');
    expect(button).not.toBeNull();
    expect(button?.getAttribute('aria-label')).toBe('Close session');
    expect(button?.getAttribute('title')).toBe('Close session');
    await render(true);
    expect(byTestId('dock-close-session')).not.toBeNull();
  });

  it('closes at once while idle, with no confirmation', async () => {
    await render(false);
    byTestId('dock-close-session')?.click();
    fixture.detectChanges();
    expect(closeSession).toHaveBeenCalledTimes(1);
    expect(inOverlay('ptah-inline-confirm')).toBeNull();
  });

  it('asks for confirmation while a turn is running, and only a confirmed click closes', async () => {
    await render(true);
    byTestId('dock-close-session')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(closeSession).not.toHaveBeenCalled();
    const confirm = inOverlay('ptah-inline-confirm') as HTMLElement;
    expect(confirm.textContent).toContain('Close this Command Center session?');
    (inOverlay('[data-testid="close-session-confirm"]') as HTMLButtonElement | null)?.click();
    fixture.detectChanges();
    expect(closeSession).toHaveBeenCalledTimes(1);
    expect(inOverlay('ptah-inline-confirm')).toBeNull();
  });

  it('Keep going emits nothing and returns focus to the close button', async () => {
    await render(true);
    byTestId('dock-close-session')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    (inOverlay('[data-testid="close-session-keep"]') as HTMLButtonElement | null)?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(closeSession).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(byTestId('dock-close-session'));
  });
});
