import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CommandSessionControlsComponent } from './command-session-controls.component';

describe('CommandSessionControlsComponent (Work)', () => {
  let fixture: ComponentFixture<CommandSessionControlsComponent>;
  let stop: jest.Mock;
  let stopped: jest.Mock;

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const byTestId = (id: string): HTMLButtonElement | null =>
    el().querySelector(`[data-testid="${id}"]`);

  async function render(turnAbortable: boolean, runningAgents = 0): Promise<void> {
    fixture.componentRef.setInput('turnAbortable', turnAbortable);
    fixture.componentRef.setInput('runningAgents', runningAgents);
    fixture.detectChanges();
    await fixture.whenStable();
  }

  async function openConfirm(): Promise<void> {
    byTestId('work-stop')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [CommandSessionControlsComponent] });
    fixture = TestBed.createComponent(CommandSessionControlsComponent);
    stop = jest.fn();
    stopped = jest.fn();
    fixture.componentInstance.stopWork.subscribe(stop);
    fixture.componentInstance.stopped.subscribe(stopped);
    document.body.appendChild(fixture.nativeElement);
  });

  afterEach(() => {
    fixture.destroy();
    (fixture.nativeElement as HTMLElement).remove();
  });

  it('renders nothing while no work runs, and a Work group with Stop work while it does', async () => {
    await render(false);
    expect(el().querySelector('[role="group"]')).toBeNull();
    expect(byTestId('work-stop')).toBeNull();
    fixture.componentInstance.openConfirm();
    fixture.detectChanges();
    expect(el().querySelector('ptah-inline-confirm')).toBeNull();
    await render(true);
    expect(el().querySelector('[role="group"][aria-label="Work"]')).not.toBeNull();
    expect(byTestId('work-stop')?.className).toContain('btn-outline');
    expect(el().querySelector('textarea, input')).toBeNull();
  });

  it('closes an open confirmation when work ends', async () => {
    await render(true, 1);
    await openConfirm();
    await render(false, 0);
    await render(true, 0);
    expect(el().querySelector('ptah-inline-confirm')).toBeNull();
  });

  it('opens the confirm with focus on Keep running and the consequence described', async () => {
    await render(true, 2);
    await openConfirm();
    const confirm = el().querySelector('ptah-inline-confirm') as HTMLElement;
    expect(confirm.textContent).toContain('Stop all work?');
    expect(confirm.textContent).toContain('2 agents stop now. Your last message stays in the chat.');
    const describedBy = confirm.getAttribute('aria-describedby') as string;
    expect(document.getElementById(describedBy)?.textContent).toBe('2 agents stop now. Your last message stays in the chat.');
    expect(document.activeElement).toBe(byTestId('work-stop-keep'));
    expect(stop).not.toHaveBeenCalled();
    // 32px confirm buttons, like the dock's other controls (VR-10).
    expect(byTestId('work-stop-keep')?.classList).toContain('btn-sm');
    expect(byTestId('work-stop-confirm')?.classList).toContain('btn-sm');
  });

  it('describes a lone Ptah and a single agent in plain words', async () => {
    await render(true, 0);
    expect(fixture.componentInstance.detail()).toBe('Ptah stops now. Your last message stays in the chat.');
    await render(true, 1);
    expect(fixture.componentInstance.detail()).toBe('1 agent stops now. Your last message stays in the chat.');
  });

  it('Keep working emits nothing and returns focus to Stop work', async () => {
    await render(true, 2);
    await openConfirm();
    byTestId('work-stop-keep')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(stop).not.toHaveBeenCalled();
    expect(el().querySelector('ptah-inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(byTestId('work-stop'));
  });

  it('Escape closes the confirm, is consumed there and emits nothing', async () => {
    await render(true, 2);
    await openConfirm();
    const outer = jest.fn();
    el().addEventListener('keydown', outer);
    byTestId('work-stop-keep')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    expect(outer).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(el().querySelector('ptah-inline-confirm')).toBeNull();
  });

  it('a confirmed stop emits exactly once and tells the dock to place focus', async () => {
    await render(true, 2);
    await openConfirm();
    const confirmButton = byTestId('work-stop-confirm') as HTMLButtonElement;
    confirmButton.click();
    confirmButton.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(el().querySelector('ptah-inline-confirm')).toBeNull();
  });

  it('has no keyboard shortcut for Stop work', async () => {
    await render(true, 2);
    for (const init of [
      { key: 's', ctrlKey: true, shiftKey: true },
      { key: 'Escape' },
      { key: 'Enter' },
      { key: '.', ctrlKey: true, shiftKey: true },
    ]) {
      el().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
    }
    fixture.detectChanges();
    expect(el().querySelector('ptah-inline-confirm')).toBeNull();
    expect(stop).not.toHaveBeenCalled();
  });

  it('closes an open confirmation when the shown session changes (CodeRabbit 4813752601)', async () => {
    fixture.componentRef.setInput('sessionKey', 'tab-a');
    await render(true);
    await openConfirm();
    expect(el().querySelector('ptah-inline-confirm')).not.toBeNull();
    fixture.componentRef.setInput('sessionKey', 'tab-b');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(el().querySelector('ptah-inline-confirm')).toBeNull();
    fixture.componentInstance.onConfirm();
    expect(stop).not.toHaveBeenCalled();
  });
});
