import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { GitAccessState } from '@ptah-extension/shared';
import { GitAccessPanelComponent } from './git-access-panel.component';

describe('GitAccessPanelComponent', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      imports: [GitAccessPanelComponent],
      providers: [provideZonelessChangeDetection()],
    }),
  );
  function render(state: GitAccessState, repository = 'sample/app') {
    const fixture = TestBed.createComponent(GitAccessPanelComponent);
    fixture.componentRef.setInput('state', state);
    fixture.componentRef.setInput('repository', repository);
    fixture.componentRef.setInput(
      'path',
      '/projects/' + 'long-segment/'.repeat(40) + 'app',
    );
    fixture.componentRef.setInput(
      'manualCommand',
      "'/ptah copy/bin/gh' auth setup-git --hostname github.com",
    );
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement };
  }
  it.each<[GitAccessState, string, string[]]>([
    ['not-checked', 'Git access is not settled.', ['Check again']],
    ['checking', 'Checking Git access...', []],
    ['verified', 'Git can fetch and push.', []],
    ['read-only', 'Git can fetch. You have read-only access.', []],
    ['empty', 'Empty repository. Git worktrees need a first commit.', []],
    ['needs-setup', 'Let Git use your GitHub sign-in?', ['Allow', 'Not now']],
    [
      'declined',
      'Git settings were not changed. To set it up yourself:',
      ['Copy', 'Check again'],
    ],
    ['foreign-helper', 'Git settings were not changed.', ['Check again']],
    ['inconclusive', 'Ptah could not check push access.', ['Check again']],
    [
      'setup-failed',
      'Ptah could not change your Git settings. Nothing was changed.',
      ['Copy', 'Allow', 'Not now'],
    ],
    [
      'setup-incomplete',
      'Your Git settings may have changed',
      ['Copy', 'Check again'],
    ],
  ])('renders %s without a Continue control', (state, text, actions) => {
    const { element } = render(state);
    expect(element.textContent).toContain(text);
    expect(
      Array.from(element.querySelectorAll('button')).map((button) =>
        button?.textContent?.trim(),
      ),
    ).toEqual(actions);
    expect(element.textContent).not.toContain('Continue');
    expect(element.textContent).toContain('sample/app');
    const path = element.querySelector('code');
    expect(path).not.toBeNull();
    expect(path?.title).toBe(path?.textContent);
    // Each state changes the text of one persistent live region.
    const live = element.querySelectorAll('[role="status"], [role="alert"]');
    expect(live).toHaveLength(1);
    expect(live[0].textContent).toContain(text);
    if (state === 'foreign-helper')
      expect(element.textContent).not.toContain('auth setup-git');
  });
  it('names consent scope and emits distinct answers; recheck is only a read intent', () => {
    const { fixture, element } = render('needs-setup');
    expect(element.textContent).toContain(
      'github.com and gist.github.com for this user',
    );
    const action = jest.fn();
    fixture.componentInstance.action.subscribe(action);
    element.querySelectorAll('button')[0].click();
    element.querySelectorAll('button')[1].click();
    fixture.componentRef.setInput('state', 'declined');
    fixture.detectChanges();
    element.querySelectorAll('button')[1].click();
    expect(action.mock.calls).toEqual([['allow'], ['decline'], ['check']]);
  });
  it('uses unique IDs, contextual button names and independent questions in two instances', () => {
    const a = render('needs-setup', 'sample/one').element;
    const b = render('needs-setup', 'sample/two').element;
    const ids = [
      ...a.querySelectorAll('[id]'),
      ...b.querySelectorAll('[id]'),
    ].map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(a.querySelector('button')?.getAttribute('aria-label')).not.toBe(
      b.querySelector('button')?.getAttribute('aria-label'),
    );
    for (const root of [a, b])
      expect(
        root.querySelector(
          '#' +
            root
              .querySelector('[role="group"]')
              ?.getAttribute('aria-labelledby'),
        ),
      ).not.toBeNull();
  });

  it('promises no command when the host gives none', () => {
    const { fixture, element } = render('declined');
    fixture.componentRef.setInput('manualCommand', undefined);
    fixture.detectChanges();
    expect(element.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'Git settings were not changed.',
    );
  });
  it('keeps busy answers focusable, does not emit them and shows a refusal', async () => {
    const { fixture, element } = render('needs-setup');
    fixture.componentRef.setInput('busy', true);
    fixture.componentRef.setInput('refusal', 'Synthetic refusal.');
    fixture.detectChanges();
    await fixture.whenStable();
    const action = jest.fn();
    fixture.componentInstance.action.subscribe(action);
    for (const button of element.querySelectorAll('button')) {
      button.click();
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-disabled')).toBe('true');
    }
    expect(action).not.toHaveBeenCalled();
    expect(element.querySelector('[role="alert"]')?.textContent).toBe(
      'Synthetic refusal.',
    );
  });
  it('focuses the question, then the result that replaces its buttons', async () => {
    const { fixture, element } = render('needs-setup');
    document.body.append(element);
    try {
      fixture.componentInstance.focusResult();
      await fixture.whenStable();
      expect(document.activeElement).toBe(element.querySelector('h3'));
      fixture.componentRef.setInput('state', 'declined');
      fixture.componentInstance.focusResult();
      await fixture.whenStable();
      expect(document.activeElement?.textContent).toContain(
        'Git settings were not changed.',
      );
      fixture.componentInstance.focusCheck();
      await fixture.whenStable();
      expect(document.activeElement?.textContent).toContain('Check again');
    } finally {
      element.remove();
    }
  });
});
