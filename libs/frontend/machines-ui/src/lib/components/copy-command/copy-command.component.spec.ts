import { Clipboard } from '@angular/cdk/clipboard';
import { TestBed } from '@angular/core/testing';
import { CopyCommandComponent } from './copy-command.component';

const COMMAND = "ptah-worker pair --workspace 'ws_0123456789ab' --ttl 600";

function renderCopyCommand() {
  const copy = jest.fn<boolean | Promise<boolean>, [string]>();
  const fixture = TestBed.configureTestingModule({
    providers: [{ provide: Clipboard, useValue: { copy } }],
  }).createComponent(CopyCommandComponent);
  fixture.componentRef.setInput('command', COMMAND);
  fixture.componentRef.setInput('label', 'Copy pairing command');
  fixture.detectChanges();

  const root: HTMLElement = fixture.nativeElement;
  const button = root.querySelector('button');
  const status = root.querySelector('[role="status"]');
  if (!button || !status) throw new Error('Missing copy button or status');

  return {
    copy,
    fixture,
    button,
    status,
    click: () => {
      button.click();
      fixture.detectChanges();
    },
    message: () => status.textContent?.trim(),
  };
}

describe('CopyCommandComponent', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('announces success only after a pending clipboard write succeeds and clears the status', async () => {
    const view = renderCopyCommand();
    const write = Promise.withResolvers<boolean>();
    view.copy.mockReturnValueOnce(write.promise);

    expect(view.button.type).toBe('button');
    expect(view.button.getAttribute('aria-label')).toBe(
      'Copy pairing command: ' + COMMAND,
    );
    expect(view.status.getAttribute('aria-live')).toBe('polite');
    expect(view.status.getAttribute('aria-atomic')).toBe('true');
    expect(view.message()).toBe('');

    view.click();
    expect(view.copy).toHaveBeenCalledWith(COMMAND);
    expect(view.button.textContent?.trim()).toBe('Copy');
    jest.advanceTimersByTime(2000);
    expect(view.message()).toBe('');

    write.resolve(true);
    await write.promise;
    view.fixture.detectChanges();
    expect(view.message()).toBe('Copied');
    expect(view.button.textContent?.trim()).toBe('Copied');

    jest.advanceTimersByTime(1999);
    view.fixture.detectChanges();
    expect(view.message()).toBe('Copied');
    jest.advanceTimersByTime(1);
    view.fixture.detectChanges();
    expect(view.message()).toBe('');
    expect(view.button.textContent?.trim()).toBe('Copy');
  });

  it('replaces a successful synchronous CDK copy with failure when a retry returns false', async () => {
    const view = renderCopyCommand();
    view.copy.mockReturnValueOnce(true).mockReturnValueOnce(false);
    view.click();
    await Promise.resolve();
    view.fixture.detectChanges();
    expect(view.message()).toBe('Copied');

    view.click();
    expect(view.message()).toBe('');
    await Promise.resolve();
    view.fixture.detectChanges();
    expect(view.message()).toBe('Copy failed');
    expect(view.button.textContent?.trim()).toBe('Copy failed');

    jest.advanceTimersByTime(2000);
    view.fixture.detectChanges();
    expect(view.message()).toBe('');
  });

  it('waits for rejection and publishes a generic failure', async () => {
    const view = renderCopyCommand();
    const write = Promise.withResolvers<boolean>();
    view.copy.mockReturnValueOnce(write.promise);
    view.click();
    expect(view.message()).toBe('');

    write.reject(new Error(COMMAND));
    await Promise.resolve();
    view.fixture.detectChanges();
    expect(view.message()).toBe('Copy failed');
  });

  it('handles a synchronous clipboard exception', () => {
    const view = renderCopyCommand();
    view.copy.mockImplementationOnce(() => {
      throw new Error(COMMAND);
    });
    view.click();
    expect(view.message()).toBe('Copy failed');
  });

  it('ignores earlier results after a second click', async () => {
    const view = renderCopyCommand();
    const write = Promise.withResolvers<boolean>();
    view.copy.mockReturnValueOnce(write.promise).mockReturnValueOnce(false);
    view.click();
    view.click();
    await Promise.resolve();
    view.fixture.detectChanges();
    expect(view.message()).toBe('Copy failed');

    write.resolve(true);
    await write.promise;
    view.fixture.detectChanges();
    expect(view.message()).toBe('Copy failed');
  });

  it('clears feedback when the command input changes', async () => {
    const view = renderCopyCommand();
    view.copy.mockReturnValueOnce(true);
    view.click();
    await Promise.resolve();
    view.fixture.detectChanges();
    expect(view.message()).toBe('Copied');

    view.fixture.componentRef.setInput('command', 'ptah-worker status');
    view.fixture.detectChanges();
    expect(view.message()).toBe('');
  });

  it('cancels the feedback timer on destruction', async () => {
    const view = renderCopyCommand();
    view.copy.mockReturnValueOnce(true);
    view.click();
    await Promise.resolve();
    const pendingTimers = jest.getTimerCount();
    expect(pendingTimers).toBeGreaterThan(0);

    view.fixture.destroy();
    expect(jest.getTimerCount()).toBe(pendingTimers - 1);
  });

  it('ignores a write that succeeds after destruction', async () => {
    const view = renderCopyCommand();
    const write = Promise.withResolvers<boolean>();
    view.copy.mockReturnValueOnce(write.promise);
    view.click();
    view.fixture.destroy();
    const schedule = jest.spyOn(globalThis, 'setTimeout');

    write.resolve(true);
    await write.promise;
    expect(schedule).not.toHaveBeenCalledWith(expect.any(Function), 2000);
    expect(view.message()).toBe('');
  });
});
