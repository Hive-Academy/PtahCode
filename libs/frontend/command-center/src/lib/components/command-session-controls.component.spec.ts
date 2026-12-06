import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CommandSessionControlsComponent } from './command-session-controls.component';

describe('CommandSessionControlsComponent (Work)', () => {
  let fixture: ComponentFixture<CommandSessionControlsComponent>;
  let stop: jest.Mock;
  let status: jest.Mock;
  let startNew: jest.Mock;

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const byTestId = (id: string): HTMLButtonElement | null =>
    el().querySelector(`[data-testid="${id}"]`);
  const button = (text: string): HTMLButtonElement | undefined =>
    ([...el().querySelectorAll('button')] as HTMLButtonElement[]).find(
      (candidate) => candidate.textContent?.trim() === text,
    );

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
    status = jest.fn();
    startNew = jest.fn();
    fixture.componentInstance.stopWork.subscribe(stop);
    fixture.componentInstance.requestStatus.subscribe(status);
    fixture.componentInstance.newSession.subscribe(startNew);
    document.body.appendChild(fixture.nativeElement);
  });

  afterEach(() => {
    fixture.destroy();
    (fixture.nativeElement as HTMLElement).remove();
  });

  it('is a Work group that keeps Status and Start new', async () => {
    await render(false);
    const group = el().querySelector('[role="group"][aria-label="Work"]');
    expect(group).not.toBeNull();
    button('Status')?.click();
    button('Start new')?.click();
    expect(status).toHaveBeenCalledTimes(1);
    expect(startNew).toHaveBeenCalledTimes(1);
    expect(el().querySelector('textarea, input')).toBeNull();
  });

  it('disables Stop work while nothing is running', async () => {
    await render(false);
    const stopButton = byTestId('work-stop') as HTMLButtonElement;
    expect(stopButton.disabled).toBe(true);
    fixture.componentInstance.openConfirm();
    fixture.detectChanges();
    expect(el().querySelector('ptah-inline-confirm')).toBeNull();
    expect(stop).not.toHaveBeenCalled();
  });

  it('opens the confirm with focus on Keep running and the consequence described', async () => {
    await render(true, 2);
    await openConfirm();
    const confirm = el().querySelector('ptah-inline-confirm') as HTMLElement;
    expect(confirm.textContent).toContain('Stop all running work?');
    expect(confirm.textContent).toContain('Ptah and 2 agents stop. Your draft stays.');
    const describedBy = confirm.getAttribute('aria-describedby') as string;
    expect(document.getElementById(describedBy)?.textContent).toBe('Ptah and 2 agents stop. Your draft stays.');
    expect(document.activeElement).toBe(byTestId('work-stop-keep'));
    expect(stop).not.toHaveBeenCalled();
  });

  it('describes a lone Ptah and a single agent in plain words', async () => {
    await render(true, 0);
    expect(fixture.componentInstance.detail()).toBe('Ptah stops. Your draft stays.');
    await render(true, 1);
    expect(fixture.componentInstance.detail()).toBe('Ptah and 1 agent stop. Your draft stays.');
  });

  it('Keep running emits nothing and returns focus to Stop work', async () => {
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

  it('a confirmed stop emits exactly once and moves focus to Status', async () => {
    await render(true, 2);
    await openConfirm();
    const confirmButton = byTestId('work-stop-confirm') as HTMLButtonElement;
    confirmButton.click();
    expect(document.activeElement).toBe(button('Status'));
    confirmButton.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(el().querySelector('ptah-inline-confirm')).toBeNull();
    expect(document.activeElement).toBe(button('Status'));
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
