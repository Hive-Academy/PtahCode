import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { GithubRepositorySummary } from '@ptah-extension/shared';
import { ClonePanelComponent } from './clone-panel.component';

const repositories: readonly GithubRepositorySummary[] = [
  {
    owner: 'sample-user',
    name: 'notes',
    visibility: 'private',
    canPush: true,
    pushedAt: null,
  },
  {
    owner: 'sample-org',
    name: 'site',
    visibility: 'public',
    canPush: false,
    pushedAt: null,
  },
];

describe('ClonePanelComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(ClonePanelComponent);
    fixture.detectChanges();
    return { fixture, host: fixture.nativeElement as HTMLElement };
  }

  it.each([
    ['loading', '', 'Loading repositories'],
    ['ready', '', 'No repositories yet. Paste owner/name above.'],
    ['ready', 'absent', 'No repository matches. You can paste owner/name.'],
    ['failed', '', 'The list did not load. You can still paste owner/name.'],
  ])('renders the %s state with query %s', (state, search, text) => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('listState', state);
    fixture.componentRef.setInput('search', search);
    fixture.detectChanges();
    expect(host.textContent).toContain(text);
    if (state === 'loading')
      expect(host.querySelectorAll('[aria-hidden="true"]')).toHaveLength(3);
  });

  it('marks only the selected repository with the existing primary border', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('repositories', repositories);
    fixture.componentRef.setInput('selectedRepository', repositories[0]);
    fixture.detectChanges();
    const rows = host.querySelectorAll('label[data-glass-surface="tile"]');
    expect(rows[0].classList.contains('border-primary')).toBe(true);
    expect(rows[1].classList.contains('border-primary')).toBe(false);
  });

  it('emits search changes without starting a submit', () => {
    const { fixture, host } = render();
    const changed = jest.fn();
    const submitted = jest.fn();
    fixture.componentInstance.searchChange.subscribe(changed);
    fixture.componentInstance.submitted.subscribe(submitted);
    const search = host.querySelector('input');
    if (!search) throw new Error('Search input missing');
    search.value = 'sample-user/notes';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(changed).toHaveBeenCalledWith('sample-user/notes');
    expect(submitted).not.toHaveBeenCalled();
  });

  it('shows private and organization counts, visibility and load more', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('repositories', repositories);
    fixture.componentRef.setInput('organizationCount', 1);
    fixture.componentRef.setInput('hasMore', true);
    fixture.detectChanges();
    const more = jest.fn();
    fixture.componentInstance.loadMore.subscribe(more);
    expect(host.textContent).toContain('1 private in the loaded list');
    expect(host.textContent).toContain('1 organization');
    expect(host.textContent).toContain('sample-org/site');
    host.querySelector('button')?.click();
    expect(more).toHaveBeenCalledTimes(1);
  });

  it('keeps rows while loading more, blocks duplicate loads and can focus the first appended row', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('repositories', repositories);
    fixture.componentRef.setInput('hasMore', true);
    fixture.componentRef.setInput('listState', 'loading-more');
    fixture.detectChanges();
    expect(host.querySelectorAll('input[type="radio"]')).toHaveLength(2);
    const more = host.querySelector('button');
    const loadMore = jest.fn();
    fixture.componentInstance.loadMore.subscribe(loadMore);
    more?.click();
    expect(loadMore).not.toHaveBeenCalled();
    expect(more?.getAttribute('aria-busy')).toBe('true');
    document.body.appendChild(host);
    fixture.componentInstance.focusRepository(1);
    expect(document.activeElement).toBe(
      host.querySelectorAll('input[type="radio"]')[1],
    );
    host.remove();
  });

  it('offers paste selection and retry after a list failure', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('listState', 'failed');
    fixture.componentRef.setInput('pastedRepository', repositories[0]);
    fixture.detectChanges();
    const selected = jest.fn();
    const retry = jest.fn();
    fixture.componentInstance.repositoryChange.subscribe(selected);
    fixture.componentInstance.retryList.subscribe(retry);
    host.querySelector<HTMLInputElement>('input[type="radio"]')?.click();
    host.querySelector('button')?.click();
    expect(selected).toHaveBeenCalledWith(repositories[0]);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Use sample-user/notes');
  });

  it.each([
    'Use owner/name or an https://github.com address.',
    'Choose a repository first.',
  ])('links and focuses the search error: %s', (error) => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('searchError', error);
    fixture.detectChanges();
    document.body.appendChild(host);
    fixture.componentInstance.focusFirstError();
    const input = host.querySelector('input');
    expect(document.activeElement).toBe(input);
    expect(host.querySelector('[role="alert"]')?.id).toBe(
      input?.getAttribute('aria-describedby'),
    );
    host.remove();
  });

  it('submits once for a click and once for a form submit, and not while busy', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('selectedRepository', repositories[0]);
    fixture.detectChanges();
    const submitted = jest.fn();
    fixture.componentInstance.submitted.subscribe(submitted);
    // Enter in a field makes the browser press the only submit button of the form.
    const buttons = host.querySelectorAll<HTMLButtonElement>(
      'form button[type="submit"]',
    );
    expect(buttons).toHaveLength(1);
    const formSubmit = () =>
      host
        .querySelector('form')
        ?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
    buttons[0].click();
    expect(submitted).toHaveBeenCalledTimes(1);
    formSubmit();
    expect(submitted).toHaveBeenCalledTimes(2);
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    buttons[0].click();
    formSubmit();
    expect(submitted).toHaveBeenCalledTimes(2);
  });

  it('shows the reason of a refused request once and keeps the submit button', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('selectedRepository', repositories[0]);
    fixture.detectChanges();
    fixture.componentRef.setInput('refusal', 'Another copy is running.');
    fixture.detectChanges();
    const alerts = host.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent?.trim()).toBe('Another copy is running.');
    expect(host.querySelector('button[type="submit"]')).not.toBeNull();
  });

  it('gives two instances independent radio groups and search/error IDs', () => {
    const first = render();
    const second = render();
    for (const item of [first, second]) {
      item.fixture.componentRef.setInput('repositories', repositories);
      item.fixture.detectChanges();
    }
    expect(first.host.querySelector('input')?.id).not.toBe(
      second.host.querySelector('input')?.id,
    );
    expect(
      first.host.querySelector('input[type="radio"]')?.getAttribute('name'),
    ).not.toBe(
      second.host.querySelector('input[type="radio"]')?.getAttribute('name'),
    );
  });

  it.each(['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'])(
    'selects and focuses a repository with %s',
    (key) => {
      const { fixture, host } = render();
      fixture.componentRef.setInput('repositories', repositories);
      fixture.detectChanges();
      document.body.appendChild(host);
      const selected = jest.fn();
      fixture.componentInstance.repositoryChange.subscribe(selected);
      const radios = host.querySelectorAll<HTMLInputElement>(
        'input[type="radio"]',
      );
      radios[0].dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      );
      expect(selected).toHaveBeenCalledWith(repositories[1]);
      expect(document.activeElement).toBe(radios[1]);
      host.remove();
    },
  );

  it('keeps rows, selection and focus after a failed Load more, with its own retry', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('repositories', repositories);
    fixture.componentRef.setInput('selectedRepository', repositories[1]);
    fixture.componentRef.setInput('hasMore', true);
    fixture.detectChanges();
    document.body.appendChild(host);
    const loadMore = jest.fn();
    const retryList = jest.fn();
    fixture.componentInstance.loadMore.subscribe(loadMore);
    fixture.componentInstance.retryList.subscribe(retryList);
    const button = host.querySelector<HTMLButtonElement>(
      '[aria-label="Load more repositories"]',
    );
    button?.focus();
    button?.click();
    fixture.componentRef.setInput('listState', 'loading-more');
    fixture.detectChanges();
    expect(document.activeElement).toBe(button);
    fixture.componentRef.setInput('listState', 'failed');
    fixture.detectChanges();
    const radios = host.querySelectorAll<HTMLInputElement>(
      'input[type="radio"]',
    );
    expect(Array.from(radios, (radio) => radio.checked)).toEqual([false, true]);
    expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
      'More repositories did not load.',
    );
    expect(host.textContent).not.toContain('The list did not load.');
    expect(document.activeElement).toBe(button);
    expect(button?.textContent?.trim()).toBe('Try again');
    button?.click();
    expect(loadMore).toHaveBeenCalledTimes(2);
    expect(retryList).not.toHaveBeenCalled();
    host.remove();
  });

  it('moves the focus to the search field when the first page loads again', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('listState', 'failed');
    fixture.detectChanges();
    document.body.appendChild(host);
    const button = host.querySelector('button');
    button?.focus();
    button?.click();
    fixture.componentRef.setInput('listState', 'loading');
    fixture.detectChanges();
    expect(document.activeElement).toBe(host.querySelector('input'));
    host.remove();
  });

  it('shows the changed name and path and waits for a new press', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('selectedRepository', repositories[0]);
    fixture.componentRef.setInput('childPath', '/projects/notes');
    const submitted = jest.fn();
    fixture.componentInstance.submitted.subscribe(submitted);
    fixture.componentRef.setInput('targetChanged', {
      code: 'target-changed',
      repository: { owner: 'Sample-User', name: 'Notes' },
      childPath: '/projects/Notes',
    });
    fixture.detectChanges();
    expect(submitted).not.toHaveBeenCalled();
    expect(
      host
        .querySelector('[role="alert"]')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
    ).toBe(
      'The target changed to Sample-User/Notes in /projects/Notes. Review it, then press Clone again.',
    );
    expect(host.querySelector('[title]')?.textContent).toBe('/projects/Notes');
    expect(host.textContent).not.toContain('/projects/notes');
    const button = host.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    );
    expect(button?.textContent?.trim()).toBe('Clone');
    expect(button?.getAttribute('aria-label')).toBe('Clone Sample-User/Notes');
    button?.click();
    expect(submitted).toHaveBeenCalledTimes(1);
  });

  it('shows a pasted repository that is also listed as one choice', () => {
    const { fixture, host } = render();
    const pasted = { owner: 'Sample-Org', name: 'SITE' };
    fixture.componentRef.setInput('repositories', repositories);
    fixture.componentRef.setInput('pastedRepository', pasted);
    fixture.componentRef.setInput('selectedRepository', pasted);
    fixture.detectChanges();
    const radios = host.querySelectorAll<HTMLInputElement>(
      'input[type="radio"]',
    );
    expect(Array.from(radios, (radio) => radio.checked)).toEqual([false, true]);
    expect(host.textContent).not.toContain('Use Sample-Org/SITE');
    fixture.componentRef.setInput('listState', 'loading');
    fixture.detectChanges();
    expect(host.textContent).toContain('Use Sample-Org/SITE');
  });

  it('does not count the pasted row in focusRepository', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('repositories', repositories);
    fixture.componentRef.setInput('pastedRepository', {
      owner: 'other',
      name: 'tool',
    });
    fixture.detectChanges();
    document.body.appendChild(host);
    fixture.componentInstance.focusRepository(1);
    expect(document.activeElement?.closest('label')?.textContent).toContain(
      'sample-org/site',
    );
    host.remove();
  });

  it('keeps the focus and refuses each change while busy', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('repositories', repositories);
    fixture.componentRef.setInput('selectedRepository', repositories[0]);
    fixture.componentRef.setInput('hasMore', true);
    fixture.detectChanges();
    document.body.appendChild(host);
    const emitted = jest.fn();
    const panel = fixture.componentInstance;
    panel.searchChange.subscribe(emitted);
    panel.repositoryChange.subscribe(emitted);
    panel.loadMore.subscribe(emitted);
    panel.chooseFolder.subscribe(emitted);
    panel.submitted.subscribe(emitted);
    const controls = Array.from(
      host.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
        'input, button',
      ),
    );
    expect(controls).toHaveLength(6);
    for (const control of controls) {
      fixture.componentRef.setInput('busy', false);
      fixture.detectChanges();
      control.focus();
      fixture.componentRef.setInput('busy', true);
      fixture.detectChanges();
      expect(document.activeElement).toBe(control);
      expect(control.matches(':disabled')).toBe(false);
      expect(control.getAttribute('aria-disabled')).toBe('true');
      const click = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      });
      control.dispatchEvent(click);
      // The browser restores the old choice after a cancelled click; jsdom can leave both set.
      if (control.type === 'radio') expect(click.defaultPrevented).toBe(true);
      control.dispatchEvent(new Event('input', { bubbles: true }));
      const arrow = new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true,
      });
      control.dispatchEvent(arrow);
      if (control.type === 'radio') expect(arrow.defaultPrevented).toBe(true);
    }
    expect(host.querySelector('input')?.readOnly).toBe(true);
    expect(emitted).not.toHaveBeenCalled();
    host.remove();
  });

  it('gives the buttons of two panels different names', () => {
    const names = repositories.map((repository) => {
      const { fixture, host } = render();
      fixture.componentRef.setInput('selectedRepository', repository);
      fixture.componentRef.setInput('childPath', '/projects/x');
      fixture.detectChanges();
      return Array.from(host.querySelectorAll('button'), (button) =>
        button.getAttribute('aria-label'),
      );
    });
    expect(names).toEqual([
      ['Change folder for notes', 'Clone sample-user/notes'],
      ['Change folder for site', 'Clone sample-org/site'],
    ]);
  });

  it('focuses the destination and the submit button on request', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('selectedRepository', repositories[0]);
    fixture.detectChanges();
    document.body.appendChild(host);
    fixture.componentInstance.focusDestination();
    expect(document.activeElement?.textContent?.trim()).toBe('Choose folder');
    fixture.componentInstance.focusSubmit();
    expect(document.activeElement?.textContent?.trim()).toBe('Clone');
    host.remove();
  });
});
