import { Component, CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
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

const LEARN_B: ProjectLearnMore = {
  explain: 'Different topic.',
  ask: 'Ask about topic B.',
};

@Component({
  standalone: true,
  imports: [LearnMoreComponent],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <ptah-project-page-host>
      <ptah-learn-more
        [learn]="learn()"
        [tabId]="tabId()"
        (composerFilled)="filled()"
      />
      <ptah-session-embed>
        <textarea data-testid="composer-textarea"></textarea>
      </ptah-session-embed>
    </ptah-project-page-host>
  `,
})
class HostComponent {
  public readonly learn = signal<ProjectLearnMore>(LEARN);
  public readonly tabId = signal<string | null>('tab-1');
  public readonly filled = jest.fn();
}

function render(
  learn: ProjectLearnMore,
  tabId: string | null = 'tab-1',
  pending: string | null = null,
) {
  TestBed.configureTestingModule({
    imports: [HostComponent],
    providers: [ComposerRestoreService],
  });
  const composer = TestBed.inject(ComposerRestoreService);
  if (tabId !== null && pending !== null) {
    composer.restore(tabId, [pending]);
  }
  const restore = jest.spyOn(composer, 'restore');
  const fixture = TestBed.createComponent(HostComponent);
  fixture.componentInstance.learn.set(learn);
  fixture.componentInstance.tabId.set(tabId);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const ask = root.querySelector(
    '[data-testid="learn-ask"]',
  ) as HTMLButtonElement;
  const textarea = root.querySelector(
    '[data-testid="composer-textarea"]',
  ) as HTMLTextAreaElement;
  const status = () => root.querySelector('[role="status"]');
  const filled = fixture.componentInstance.filled;
  const setLearn = (next: ProjectLearnMore) => {
    fixture.componentInstance.learn.set(next);
    fixture.detectChanges();
  };
  const setTabId = (next: string | null) => {
    fixture.componentInstance.tabId.set(next);
    fixture.detectChanges();
  };
  /** Mirrors ChatInputComponent.applyComposerRestore (lines 1652-1660). */
  const consumeIntoComposer = (tab = 'tab-1') => {
    const restored = composer.consume(tab);
    if (restored !== null) {
      const current = textarea.value;
      textarea.value = current.trim() ? `${restored}\n${current}` : restored;
    }
    fixture.detectChanges();
    fixture.detectChanges();
  };
  return {
    fixture,
    root,
    composer,
    restore,
    ask,
    textarea,
    status,
    filled,
    setLearn,
    setTabId,
    consumeIntoComposer,
  };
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
    const { fixture, composer, restore, ask, status, filled } = render(LEARN);
    ask.click();
    fixture.detectChanges();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith('tab-1', [LEARN.ask]);
    expect(composer.pendingFor('tab-1')).toBe(LEARN.ask);
    expect(filled).toHaveBeenCalledTimes(1);
    expect(status()?.textContent).toContain('Nothing was sent');
  });

  it('turns the button off without a chat tab', () => {
    const { ask, restore } = render(LEARN, null);
    expect(ask.disabled).toBe(true);
    ask.click();
    expect(restore).not.toHaveBeenCalled();
  });

  it('does not append the same question twice and announces the status change', () => {
    const { fixture, restore, ask, status, filled } = render(LEARN);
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

  it('keeps status and blocks duplicates after ChatInput consumes pending text alongside an existing draft', () => {
    const {
      fixture,
      root,
      composer,
      restore,
      ask,
      textarea,
      status,
      consumeIntoComposer,
    } = render(LEARN);
    textarea.value = 'My existing draft';
    ask.click();
    fixture.detectChanges();
    expect(composer.pendingFor('tab-1')).toBe(LEARN.ask);

    consumeIntoComposer('tab-1');
    expect(composer.pendingFor('tab-1')).toBeNull();
    expect(textarea.value).toBe(`${LEARN.ask}\nMy existing draft`);
    expect(root.textContent).toContain('Press Send when you are ready');

    ask.click();
    fixture.detectChanges();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(status()?.textContent).toContain('already in the chat box');
  });

  it('does not duplicate when navigating A -> B -> A while A remains in the composer', () => {
    const {
      fixture,
      root,
      restore,
      ask,
      status,
      setLearn,
      consumeIntoComposer,
    } = render(LEARN);
    ask.click();
    fixture.detectChanges();
    consumeIntoComposer('tab-1');

    setLearn(LEARN_B);
    expect(root.textContent).not.toContain('Press Send when you are ready');
    expect(status()?.textContent?.trim()).toBe('');

    setLearn(LEARN);
    expect(root.textContent).toContain('Press Send when you are ready');
    ask.click();
    fixture.detectChanges();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(status()?.textContent).toContain('already in the chat box');
  });

  it('restores again after the user deletes the draft from the composer', () => {
    const {
      fixture,
      root,
      composer,
      restore,
      ask,
      textarea,
      status,
      consumeIntoComposer,
    } = render(LEARN);
    ask.click();
    fixture.detectChanges();
    consumeIntoComposer('tab-1');
    expect(root.textContent).toContain('Press Send when you are ready');

    textarea.value = '';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Press Send when you are ready');

    ask.click();
    fixture.detectChanges();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(composer.pendingFor('tab-1')).toBe(LEARN.ask);
    expect(status()?.textContent).toContain('Your question is in the chat box.');
  });

  it('restores again after the message is sent and the composer clears without an input event', () => {
    const {
      fixture,
      root,
      composer,
      restore,
      ask,
      textarea,
      status,
      consumeIntoComposer,
    } = render(LEARN);
    ask.click();
    fixture.detectChanges();
    consumeIntoComposer('tab-1');
    expect(root.textContent).toContain('Press Send when you are ready');

    // Sending clears ChatInputComponent's [value] binding without firing an input event.
    textarea.value = '';
    fixture.detectChanges();
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Press Send when you are ready');

    ask.click();
    fixture.detectChanges();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(composer.pendingFor('tab-1')).toBe(LEARN.ask);
    expect(status()?.textContent).toContain('Your question is in the chat box.');
  });

  it('checks exact line/block boundaries rather than substring matches', () => {
    const { fixture, root, restore, ask, textarea } = render(LEARN);
    textarea.value = `Please ${LEARN.ask} Thanks.`;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Press Send when you are ready');

    ask.click();
    fixture.detectChanges();
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it('resets status when learn or tabId changes', () => {
    const { fixture, root, restore, ask, status, setLearn, setTabId } =
      render(LEARN);
    ask.click();
    fixture.detectChanges();
    expect(root.textContent).toContain('Press Send when you are ready');

    setLearn(LEARN_B);
    expect(root.textContent).not.toContain('Press Send when you are ready');
    expect(status()?.textContent?.trim()).toBe('');

    ask.click();
    fixture.detectChanges();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(root.textContent).toContain('Press Send when you are ready');

    setTabId('tab-2');
    expect(root.textContent).not.toContain('Press Send when you are ready');
    expect(status()?.textContent?.trim()).toBe('');
  });
});
