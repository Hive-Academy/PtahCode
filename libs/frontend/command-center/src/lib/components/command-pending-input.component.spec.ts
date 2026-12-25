import { TestBed } from '@angular/core/testing';
import type { CommandPendingInput } from '../model/command-center.store';
import { CommandPendingInputComponent } from './command-pending-input.component';

const pending: CommandPendingInput = {
  id: 'q1',
  kind: 'question',
  title: 'Choose a branch',
  description: 'Which release branch should we inspect?',
};
function buttonWithText(root: HTMLElement, text: string): HTMLButtonElement {
  const button = Array.from(root.querySelectorAll('button')).find((item) =>
    item.textContent?.includes(text),
  );
  if (!button) throw new Error(`Missing button: ${text}`);
  return button;
}

describe('CommandPendingInputComponent', () => {
  function setup() {
    TestBed.configureTestingModule({ imports: [CommandPendingInputComponent] });
    const fixture = TestBed.createComponent(CommandPendingInputComponent);
    fixture.componentRef.setInput('pending', pending);
    fixture.detectChanges();
    return fixture;
  }

  it('keeps an assertive announcement region mounted while pending changes', () => {
    const fixture = setup();
    const live = fixture.nativeElement.querySelector(
      '[aria-live="assertive"]',
    ) as HTMLElement;
    expect(live.getAttribute('aria-atomic')).toBe('true');
    expect(live.textContent).toContain('Action required: Choose a branch');
    fixture.componentRef.setInput('pending', null);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-live="assertive"]')).toBe(
      live,
    );
    expect(live.textContent?.trim()).toBe('');
    expect(fixture.nativeElement.querySelector('#pending-title')).toBeNull();
    fixture.componentRef.setInput('pending', {
      ...pending,
      title: 'Choose a target',
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-live="assertive"]')).toBe(
      live,
    );
    expect(live.textContent).toContain('Action required: Choose a target');
  });

  it('uses the ptahInput owner at size md', () => {
    const fixture = setup();
    const answer = fixture.nativeElement.querySelector(
      '#pending-answer',
    ) as HTMLInputElement;
    expect(answer.getAttribute('data-ptah-control')).toBe('input');
    expect(answer.className).toContain('input-md');
  });

  it('scrolls the question body while keeping Send answer outside it', () => {
    const fixture = setup();
    fixture.componentRef.setInput('choices', ['release/next']);
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('section') as HTMLElement;
    const input = fixture.nativeElement.querySelector(
      '#pending-answer',
    ) as HTMLInputElement;
    expect(card.className).not.toContain('overflow-y-auto');
    expect(card.className).toContain('border-state-need');
    const description = card.querySelector('p.overflow-y-auto') as HTMLElement;
    expect(description.className).toContain('max-h-[96px]');
    expect(description.textContent).toContain(pending.description);
    expect(description.contains(buttonWithText(card, 'Send answer'))).toBe(
      false,
    );
    expect(input.placeholder).toBe('e.g. release/next');
    expect(input.getAttribute('data-ptah-control')).toBe('input');
  });

  it('shows and emits the full ordinary choice', () => {
    const fixture = setup();
    fixture.componentRef.setInput('choices', [
      'release/next',
      'release/stable',
    ]);
    fixture.detectChanges();
    const response = jest.fn();
    fixture.componentInstance.response.subscribe(response);
    const choice = buttonWithText(fixture.nativeElement, 'release/stable');
    choice.click();
    expect(response).toHaveBeenCalledWith({
      id: 'q1',
      answer: 'release/stable',
    });
    expect(fixture.nativeElement.textContent).toContain(pending.description);
  });

  it('clears a typed answer when the pending request id changes', () => {
    const fixture = setup();
    fixture.componentInstance.answer.set('answer for q1');
    fixture.detectChanges();
    fixture.componentRef.setInput('pending', { ...pending, id: 'q2' });
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector(
      '#pending-answer',
    ) as HTMLInputElement | null;
    if (!input) throw new Error('Missing answer input');
    expect(input.value).toBe('');
    expect(fixture.componentInstance.answer()).toBe('');
  });

  it('emits an ordinary answer once despite duplicate clicks', () => {
    const fixture = setup();
    const response = jest.fn();
    fixture.componentInstance.response.subscribe(response);
    const choice = buttonWithText(fixture.nativeElement, 'Send answer');
    fixture.componentInstance.answer.set('release/next');
    fixture.detectChanges();
    choice.click();
    choice.click();
    fixture.detectChanges();
    expect(response).toHaveBeenCalledTimes(1);
    expect(choice.disabled).toBe(true);
  });

  it('re-enables a rejected answer with feedback, then sends a valid answer once', () => {
    const fixture = setup();
    fixture.componentRef.setInput('choices', ['Decline']);
    fixture.detectChanges();
    const response = jest.fn();
    fixture.componentInstance.response.subscribe(response);
    fixture.componentInstance.answer.set('yes');
    fixture.detectChanges();
    const send = buttonWithText(fixture.nativeElement, 'Send answer');
    send.click();
    send.click();
    expect(response).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('answerResult', {
      id: 'q1',
      accepted: false,
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'That answer is not accepted here',
    );
    expect(send.disabled).toBe(false);
    const decline = buttonWithText(fixture.nativeElement, 'Decline');
    decline.click();
    decline.click();
    expect(response).toHaveBeenCalledTimes(2);
    expect(response).toHaveBeenLastCalledWith({ id: 'q1', answer: 'Decline' });
    fixture.componentRef.setInput('answerResult', { id: 'q1', accepted: true });
    fixture.detectChanges();
    expect(send.disabled).toBe(true);
  });

  it('uses a scoped question card and keeps the typed answer available', () => {
    const fixture = setup();
    expect(fixture.nativeElement.textContent).toContain('For this session');
    expect(
      fixture.nativeElement.querySelector('#pending-title')?.textContent,
    ).toContain(pending.title);
    expect(
      fixture.nativeElement.querySelector(
        '[data-test="pending-kind-icon"] svg',
      ),
    ).not.toBeNull();
    const response = jest.fn();
    fixture.componentInstance.response.subscribe(response);
    const answer = fixture.nativeElement.querySelector(
      '#pending-answer',
    ) as HTMLInputElement;
    answer.value = 'release/next';
    answer.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    buttonWithText(fixture.nativeElement, 'Send answer').click();
    expect(response).toHaveBeenCalledWith({ id: 'q1', answer: 'release/next' });
  });

  it('shows the site and the full text of a browser approval', () => {
    const fixture = setup();
    const description = 'line one\n'.repeat(40);
    fixture.componentRef.setInput('pending', {
      ...pending,
      kind: 'approval',
      description,
      needsFullText: true,
      browserOrigin: 'https://example.com',
    });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(
      root.querySelector('[data-testid="browser-approval-origin"]')
        ?.textContent,
    ).toContain('https://example.com');
    expect(
      root.querySelector('[data-testid="browser-approval-text"]')?.textContent,
    ).toBe(description);
  });

  it('uses the approval card with explicit Deny and Approve controls', () => {
    const fixture = setup();
    fixture.componentRef.setInput('pending', {
      ...pending,
      kind: 'approval',
      title: 'Repository access',
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Action required · approval',
    );
    expect(
      fixture.nativeElement.querySelector(
        '[data-test="pending-kind-icon"] svg',
      ),
    ).not.toBeNull();
    expect(fixture.nativeElement.querySelector('#pending-answer')).toBeNull();
    const response = jest.fn();
    fixture.componentInstance.response.subscribe(response);
    buttonWithText(fixture.nativeElement, 'Approve').click();
    expect(response).toHaveBeenCalledWith({ id: 'q1', answer: 'Approve' });
  });

  it('uses one scrollable text region for browser approvals and keeps actions outside it', () => {
    const fixture = setup();
    fixture.componentRef.setInput('pending', {
      ...pending,
      kind: 'approval',
      title: 'ptah_browser_click permission',
      description: 'Click button\n'.repeat(20),
      needsFullText: true,
      browserOrigin: 'https://example.test',
    });
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('section') as HTMLElement;
    expect(
      card.querySelector('[data-testid="pending-approval-scroll"]'),
    ).toBeNull();
    const details = card.querySelector(
      'ptah-browser-approval-details',
    ) as HTMLElement | null;
    expect(details).not.toBeNull();
    expect(details?.className).toContain('flex-1');
    expect(details?.className).toContain('min-h-0');
    const scrollers = card.querySelectorAll('.overflow-y-auto');
    expect(scrollers).toHaveLength(1);
    const textRegion = card.querySelector(
      '[data-testid="browser-approval-text"]',
    ) as HTMLElement | null;
    expect(scrollers[0]).toBe(textRegion);
    expect(textRegion?.className).toContain('flex-1');
    expect(textRegion?.className).toContain('min-h-24');
    expect(textRegion?.className).toContain('browser-approval-fill-body');
    expect(textRegion?.className).not.toContain('max-h-60');
    expect(textRegion?.contains(buttonWithText(card, 'Approve'))).toBe(false);
    expect(textRegion?.contains(buttonWithText(card, 'Deny'))).toBe(false);
    expect(card.className).toContain('min-h-0');
    expect(card.className).toContain('max-h-full');
    expect((fixture.nativeElement as HTMLElement).className).toContain(
      'min-h-0',
    );
  });

  it('gives the non-browser description a minimum height so it does not collapse', () => {
    const fixture = setup();
    fixture.componentRef.setInput('pending', {
      ...pending,
      kind: 'approval',
      title: 'file permission',
      description: 'write',
      requiresChatReview: true,
    });
    fixture.detectChanges();
    const desc = fixture.nativeElement.querySelector(
      '[data-testid="pending-description-scroll"]',
    ) as HTMLElement | null;
    expect(desc?.className).toContain('min-h-12');
    expect(desc?.className).toContain('overflow-y-auto');
  });

  it('offers Open in chat and Deny without Approve when requiresChatReview is set', () => {
    const fixture = setup();
    fixture.componentRef.setInput('pending', {
      ...pending,
      kind: 'approval',
      title: 'file permission',
      description: 'write',
      requiresChatReview: true,
    });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(
      root.querySelector('[data-testid="pending-chat-review"]'),
    ).not.toBeNull();
    expect(
      Array.from(root.querySelectorAll('button'), (btn) =>
        btn.textContent?.trim(),
      ),
    ).toEqual(['Deny', 'Open in chat']);
    const opened = jest.fn();
    const response = jest.fn();
    fixture.componentInstance.openInChat.subscribe(opened);
    fixture.componentInstance.response.subscribe(response);
    buttonWithText(root, 'Open in chat').click();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(response).not.toHaveBeenCalled();
    fixture.componentInstance.respond('q1', 'Approve');
    expect(response).not.toHaveBeenCalled();
  });
});
