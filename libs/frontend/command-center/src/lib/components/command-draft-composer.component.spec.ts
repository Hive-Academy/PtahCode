import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CommandDraftComposerComponent } from './command-draft-composer.component';
import type { CommandMicState } from '../model/command-center.store';
import type { DraftSegment, NarrationDraftSnapshot } from '../model/narration-draft';

function snapshot(
  text: string,
  extra: { segments?: DraftSegment[]; pendingClips?: number; failedClip?: boolean } = {},
): NarrationDraftSnapshot {
  return {
    generation: 1,
    revision: 1,
    segments: extra.segments ?? (text ? [{ kind: 'user', text }] : []),
    text,
    pendingClips: extra.pendingClips ?? 0,
    failedClip: extra.failedClip ?? false,
    source: 'text',
  };
}

describe('CommandDraftComposerComponent', () => {
  let fixture: ComponentFixture<CommandDraftComposerComponent>;
  let composer: CommandDraftComposerComponent;
  let submit: jest.Mock;
  let edit: jest.Mock;

  function render(draft: NarrationDraftSnapshot, micState: CommandMicState = 'idle'): void {
    fixture.componentRef.setInput('draft', draft);
    fixture.componentRef.setInput('micState', micState);
    fixture.detectChanges();
  }
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const textarea = (): HTMLTextAreaElement => el().querySelector('textarea') as HTMLTextAreaElement;
  const sendButton = (): HTMLButtonElement =>
    el().querySelector('[data-testid="draft-send"]') as HTMLButtonElement;
  function pressEnter(init: KeyboardEventInit & { keyCode?: number } = {}): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
    if (init.keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    textarea().dispatchEvent(event);
    return event;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [CommandDraftComposerComponent] });
    fixture = TestBed.createComponent(CommandDraftComposerComponent);
    composer = fixture.componentInstance;
    submit = jest.fn();
    edit = jest.fn();
    composer.submitDraft.subscribe(submit);
    composer.draftEdit.subscribe(edit);
    document.body.appendChild(fixture.nativeElement);
  });

  afterEach(() => {
    fixture.destroy();
    (fixture.nativeElement as HTMLElement).remove();
    jest.useRealTimers();
  });

  it('renders the store draft with a labelled textarea and reports every edit as full text', () => {
    render(snapshot('Compare Grok'));
    const input = textarea();
    expect(input.value).toBe('Compare Grok');
    expect(input.placeholder).toBe('Type or narrate a message for Ptah');
    const label = el().querySelector(`label[for="${input.id}"]`);
    expect(label?.textContent?.trim()).toBe('Message draft');
    input.value = 'Compare Grok and Kimi';
    input.dispatchEvent(new Event('input'));
    expect(edit).toHaveBeenCalledWith('Compare Grok and Kimi');
  });

  it('sends once on Enter, keeps Shift+Enter as a newline and ignores IME composition', () => {
    render(snapshot('Ship it'));
    const shift = pressEnter({ shiftKey: true });
    expect(shift.defaultPrevented).toBe(false);
    pressEnter({ isComposing: true });
    pressEnter({ keyCode: 229 });
    expect(submit).not.toHaveBeenCalled();
    const enter = pressEnter();
    expect(enter.defaultPrevented).toBe(true);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('sends nothing for a blank idle draft, but Enter while narrating finishes (empty outcome upstream)', () => {
    render(snapshot('   '));
    expect(sendButton().disabled).toBe(true);
    sendButton().click();
    pressEnter();
    expect(submit).not.toHaveBeenCalled();
    render(snapshot(''), 'narrating');
    pressEnter();
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('is read-only while sending and never sends twice', () => {
    render(snapshot('Pause the Kimi investigator'), 'sending');
    expect(textarea().readOnly).toBe(true);
    expect(sendButton().disabled).toBe(true);
    pressEnter();
    textarea().dispatchEvent(new Event('input'));
    expect(submit).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
    expect(el().textContent).toContain('Sending');
  });

  it('keeps a failed send draft editable and lets the user send it again', () => {
    render(snapshot('Retry this'), 'sending');
    render(snapshot('Retry this'), 'idle');
    expect(textarea().value).toBe('Retry this');
    expect(textarea().readOnly).toBe(false);
    expect(sendButton().disabled).toBe(false);
    sendButton().click();
    expect(submit).toHaveBeenCalledTimes(1);
    composer.focusDraft();
    expect(document.activeElement).toBe(textarea());
  });

  it('expands while narrating with state word, hint and pending clip placeholder', () => {
    render(
      snapshot('Compare the results', {
        segments: [
          { kind: 'user', text: 'Compare the results' },
          { kind: 'clip', id: { generation: 1, seq: 2 }, state: 'pending', text: '' },
        ],
        pendingClips: 1,
      }),
      'narrating',
    );
    const box = el().querySelector('[data-testid="draft-composer"]') as HTMLElement;
    expect(box.hasAttribute('data-live')).toBe(true);
    expect(el().textContent).toContain('Narrating');
    expect(el().querySelector('[data-testid="draft-pending"]')?.textContent).toContain('Transcribing…');
    expect(el().querySelector('[data-testid="draft-hint"]')?.textContent).toBe(
      'Press Enter or say "that\'s all" to send. Shift+Enter adds a line. Esc cancels.',
    );
    expect(textarea().placeholder).toBe('Start talking. Your words appear here.');
    render(snapshot('x'), 'ptt-held');
    expect(el().textContent).toContain('Talking');
    expect(el().querySelector('[data-testid="draft-hint"]')?.textContent).toBe('Release to send. Esc cancels.');
  });

  it('stays collapsed in hands-free until speech arrives', () => {
    render(snapshot(''), 'hands-free-listening');
    expect(el().querySelector('[data-live]')).toBeNull();
    render(snapshot('Status please'), 'hands-free-listening');
    expect(el().querySelector('[data-live]')).not.toBeNull();
    expect(el().querySelector('[data-testid="draft-hint"]')?.textContent).toBe(
      'A pause sends. Enter sends now. Esc cancels.',
    );
  });

  it('offers Retry and Remove for a failed clip as an alert', () => {
    const retry = jest.fn();
    const remove = jest.fn();
    composer.retryClip.subscribe(retry);
    composer.removeClip.subscribe(remove);
    const id = { generation: 1, seq: 3 };
    render(
      snapshot('Keep this', {
        segments: [
          { kind: 'user', text: 'Keep this' },
          { kind: 'clip', id, state: 'failed', text: '' },
        ],
        failedClip: true,
      }),
    );
    const row = el().querySelector('[data-testid="draft-failed-clip"]') as HTMLElement;
    expect(row.getAttribute('role')).toBe('alert');
    expect(row.textContent).toContain("Couldn't transcribe the last part.");
    const [retryButton, removeButton] = [...row.querySelectorAll('button')];
    retryButton.click();
    removeButton.click();
    expect(retry).toHaveBeenCalledWith(id);
    expect(remove).toHaveBeenCalledWith(id);
    expect(sendButton().disabled).toBe(false);
  });

  it('disables Retry and Remove while the draft is sending (CCV-02)', () => {
    const retry = jest.fn();
    const remove = jest.fn();
    composer.retryClip.subscribe(retry);
    composer.removeClip.subscribe(remove);
    const id = { generation: 1, seq: 4 };
    render(
      snapshot('Sent text', {
        segments: [
          { kind: 'user', text: 'Sent text' },
          { kind: 'clip', id, state: 'failed', text: '' },
        ],
        failedClip: true,
      }),
      'sending',
    );
    const row = el().querySelector('[data-testid="draft-failed-clip"]') as HTMLElement;
    const buttons = [...row.querySelectorAll('button')];
    expect(buttons.map((button) => button.disabled)).toEqual([true, true]);
    buttons.forEach((button) => button.click());
    expect(retry).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('shows the follow-up badge only for follow-ups and the question badge instead when answering', () => {
    render(snapshot('More detail'));
    expect(el().querySelector('[data-testid="draft-badge"]')).toBeNull();
    fixture.componentRef.setInput('followUp', true);
    fixture.detectChanges();
    expect(el().querySelector('[data-testid="draft-badge"]')?.textContent).toBe('Sends as a follow-up');
    expect(sendButton().getAttribute('aria-label')).toBe('Send as a follow-up (Enter)');
    fixture.componentRef.setInput('answersQuestion', true);
    fixture.detectChanges();
    const badges = el().querySelectorAll('[data-testid="draft-badge"]');
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toBe("Answers Ptah's question");
  });

  it('describes the draft with the dock status line', () => {
    fixture.componentRef.setInput('describedBy', 'dock-status');
    render(snapshot(''));
    expect(textarea().getAttribute('aria-describedby')).toBe('dock-status');
  });

  it('runs one elapsed clock while live and releases it when the draft collapses', () => {
    jest.useFakeTimers();
    const setSpy = jest.spyOn(globalThis, 'setInterval');
    const clearSpy = jest.spyOn(globalThis, 'clearInterval');
    render(snapshot(''), 'narrating');
    jest.advanceTimersByTime(14_000);
    fixture.detectChanges();
    expect(el().querySelector('[data-testid="draft-elapsed"]')?.textContent).toBe('0:14');
    expect(setSpy).toHaveBeenCalledTimes(1);
    const timer = setSpy.mock.results[0].value;
    render(snapshot(''), 'idle');
    expect(clearSpy).toHaveBeenCalledWith(timer);
    setSpy.mockRestore();
    clearSpy.mockRestore();
  });
});
