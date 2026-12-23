import { TestBed } from '@angular/core/testing';
import { ComposerRestoreService } from '@ptah-extension/chat';
import type { ProjectLearnMore } from '@ptah-extension/shared';
import { LearnMoreComponent } from './learn-more.component';

const LEARN: ProjectLearnMore = {
  explain: 'Sign-in checks who a person is.',
  compare: ['Ready-made: faster.', 'Own code: more control.'],
  mistakes: ['Storing passwords yourself.'],
  ask: 'Explain what sign-in must cover.',
  sources: [{ title: 'Sign-in guide', url: 'https://example.com/guide' }],
};

function render(
  learn: ProjectLearnMore,
  tabId: string | null = 'tab-1',
  pending: string | null = null,
) {
  const restore = jest.fn();
  const pendingFor = jest.fn(() => pending);
  TestBed.configureTestingModule({
    providers: [
      { provide: ComposerRestoreService, useValue: { restore, pendingFor } },
    ],
  });
  const fixture = TestBed.createComponent(LearnMoreComponent);
  fixture.componentRef.setInput('learn', learn);
  fixture.componentRef.setInput('tabId', tabId);
  fixture.detectChanges();
  const filled = jest.fn();
  fixture.componentInstance.composerFilled.subscribe(filled);
  const root = fixture.nativeElement as HTMLElement;
  const ask = root.querySelector(
    '[data-testid="learn-ask"]',
  ) as HTMLButtonElement;
  return { fixture, root, restore, pendingFor, ask, filled };
}

describe('LearnMoreComponent', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('keeps "Ask Ptah about this" secondary so the view has one primary action', () => {
    const { ask } = render(LEARN);
    expect(ask.classList.contains('btn-secondary')).toBe(true);
    expect(ask.classList.contains('btn-primary')).toBe(false);
  });

  it('shows explain, compare, mistakes and sources', () => {
    const { root } = render(LEARN);
    expect(
      root.querySelector('[data-testid="learn-explain"]')?.textContent,
    ).toContain('who a person is');
    expect(root.textContent).toContain('Own code: more control.');
    expect(root.textContent).toContain('Storing passwords yourself.');
    expect(
      root.querySelector('[data-testid="learn-sources"]')?.textContent,
    ).toContain('Sign-in guide');
  });

  it('leaves out the lists it does not have', () => {
    const { root } = render({ explain: 'Short.', ask: 'Q?' });
    expect(root.textContent).not.toContain('Common mistakes');
    expect(root.querySelector('[data-testid="learn-sources"]')).toBeNull();
  });

  it('puts the question in the chat box and never sends it', () => {
    const { fixture, root, restore, ask, filled } = render(LEARN);
    ask.click();
    fixture.detectChanges();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith('tab-1', [LEARN.ask]);
    expect(filled).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Nothing was sent',
    );
  });

  it('turns the button off without a chat tab', () => {
    const { ask, restore } = render(LEARN, null);
    expect(ask.disabled).toBe(true);
    ask.click();
    expect(restore).not.toHaveBeenCalled();
  });

  it('does not append the same question twice and announces the status change', () => {
    const { fixture, root, restore, ask, filled } = render(LEARN);
    const status = () => root.querySelector('[role="status"]');
    expect(status()?.getAttribute('aria-live')).toBe('polite');
    ask.click();
    fixture.detectChanges();
    const firstStatus = status()?.textContent?.trim();
    expect(firstStatus).toContain('Your question is in the chat box.');

    ask.click();
    fixture.detectChanges();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(filled).toHaveBeenCalledTimes(2);
    expect(status()?.textContent?.trim()).not.toBe(firstStatus);
    expect(status()?.textContent?.trim()).toContain('already in the chat box');
  });

  it('does not re-append when the question is already pending in the composer', () => {
    const { restore, ask } = render(LEARN, 'tab-1', LEARN.ask);
    ask.click();
    expect(restore).not.toHaveBeenCalled();
  });

  it('resets asked and status when learn or tabId changes', () => {
    const { fixture, root, restore, ask } = render(LEARN);
    ask.click();
    fixture.detectChanges();
    expect(root.textContent).toContain('Press Send when you are ready');

    fixture.componentRef.setInput('learn', {
      explain: 'Different topic.',
      ask: 'Ask about topic B.',
    });
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Press Send when you are ready');
    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe('');

    ask.click();
    fixture.detectChanges();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(root.textContent).toContain('Press Send when you are ready');

    fixture.componentRef.setInput('tabId', 'tab-2');
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Press Send when you are ready');
    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe('');
  });
});
