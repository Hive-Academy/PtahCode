import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { GithubOwnerChoice } from '@ptah-extension/shared';
import {
  CreatePanelComponent,
  type CreateRepositoryDraft,
} from './create-panel.component';

const owners: readonly GithubOwnerChoice[] = [
  { ownerChoiceId: 'sample-user-choice', login: 'sample-user', kind: 'user' },
  {
    ownerChoiceId: 'sample-org-choice',
    login: 'sample-org',
    kind: 'organization',
  },
];
const draft: CreateRepositoryDraft = {
  ownerChoiceId: owners[0].ownerChoiceId,
  name: 'notes',
  description: '',
  visibility: 'private',
};

describe('CreatePanelComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(CreatePanelComponent);
    fixture.componentRef.setInput('owners', owners);
    fixture.detectChanges();
    return { fixture, host: fixture.nativeElement as HTMLElement };
  }

  it('defaults each new draft to private and keeps public outside More options', () => {
    const { fixture, host } = render();
    expect(
      host.querySelector<HTMLInputElement>('input[value="private"]')?.checked,
    ).toBe(true);
    expect(fixture.componentInstance.draft()).toEqual({
      name: '',
      ownerChoiceId: '',
      description: '',
      visibility: 'private',
    });
    expect(
      host.querySelector('input[value="public"]')?.closest('[hidden]'),
    ).toBeNull();
    expect(
      host
        .querySelector('button[aria-expanded]')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    host.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click();
    fixture.detectChanges();
    expect(
      host
        .querySelector('button[aria-expanded]')
        ?.getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it.each(['private', 'public'])(
    'marks the controlled %s visibility with the existing primary border',
    (visibility) => {
      const { fixture, host } = render();
      fixture.componentRef.setInput('draft', { ...draft, visibility });
      fixture.detectChanges();
      const selected = host.querySelector<HTMLInputElement>(
        `input[value="${visibility}"]`,
      );
      expect(selected?.checked).toBe(true);
      expect(
        selected?.closest('label')?.classList.contains('border-primary'),
      ).toBe(true);
      expect(host.querySelectorAll('label.border-primary')).toHaveLength(1);
    },
  );

  it('shows review and retained values without mutating an input draft', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('draft', draft);
    fixture.componentRef.setInput('childPath', '/projects/notes');
    fixture.detectChanges();
    expect(host.textContent).toContain('sample-user/notes');
    expect(host.textContent).toContain('on GitHub, then clones it.');
    expect(
      host.querySelector('form > p.text-sm')?.classList.contains('leading-5'),
    ).toBe(true);
    const changed = jest.fn();
    fixture.componentInstance.draftChange.subscribe(changed);
    const name = host.querySelector<HTMLInputElement>('input[type="text"]');
    if (!name) throw new Error('Name input missing');
    name.value = 'next-notes';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    expect(changed).toHaveBeenCalledWith({ ...draft, name: 'next-notes' });
    expect(fixture.componentInstance.draft()).toBe(draft);
  });

  it('emits owner, description and explicit public changes', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('draft', draft);
    fixture.detectChanges();
    const changed = jest.fn();
    fixture.componentInstance.draftChange.subscribe(changed);
    host.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click();
    fixture.detectChanges();
    const owner = host.querySelector('select');
    const description =
      host.querySelectorAll<HTMLInputElement>('input[type="text"]')[1];
    if (!owner) throw new Error('Owner field missing');
    owner.value = owners[1].ownerChoiceId;
    owner.dispatchEvent(new Event('change', { bubbles: true }));
    description.value = 'Synthetic example';
    description.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLInputElement>('input[value="public"]')?.click();
    expect(changed.mock.calls.map((call) => call[0])).toEqual([
      { ...draft, ownerChoiceId: owners[1].ownerChoiceId },
      { ...draft, description: 'Synthetic example' },
      { ...draft, visibility: 'public' },
    ]);
  });

  it('keeps the account owner available after organizations fail and emits Retry', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('owners', [owners[0]]);
    fixture.componentRef.setInput('organizationsFailed', true);
    host.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click();
    fixture.detectChanges();
    const retry = jest.fn();
    fixture.componentInstance.retryOwners.subscribe(retry);
    host
      .querySelector<HTMLButtonElement>(
        '[aria-label="Load organizations again"]',
      )
      ?.click();
    expect(host.textContent).toContain(
      'Organizations did not load. Your account still works.',
    );
    expect(
      Array.from(host.querySelectorAll('option:not([disabled])'), (option) =>
        option.textContent?.trim(),
      ),
    ).toEqual(['sample-user']);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['name', 'Enter a name.'],
    [
      'name',
      'Use letters, numbers, dot, hyphen or underscore. Do not start with a hyphen.',
    ],
    ['name', "This name can't be used on this computer."],
    ['name', 'You already have a repository with this name.'],
    ['visibility', 'This organization does not allow public repositories.'],
    [
      'owner',
      "You can't create repositories in this organization. Choose another owner.",
    ],
    ['destination', 'Choose a folder.'],
    ['destination', 'Choose a writable folder.'],
    ['description', 'Description is too long.'],
  ])('connects and focuses the %s error: %s', (field, message) => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('draft', draft);
    fixture.componentRef.setInput('errors', { [field]: message });
    fixture.detectChanges();
    document.body.appendChild(host);
    fixture.componentInstance.focusFirstError();
    fixture.detectChanges();
    const invalid = host.querySelector<HTMLElement>('[aria-invalid="true"]');
    expect(document.activeElement).toBe(invalid);
    const errorId = invalid?.getAttribute('aria-describedby')?.split(' ')[0];
    expect(errorId).toBeTruthy();
    expect(host.querySelector(`[id="${errorId}"]`)?.textContent?.trim()).toBe(
      message,
    );
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(fixture.componentInstance.draft()).toBe(draft);
    if (field === 'owner' || field === 'description')
      expect(
        host
          .querySelector('button[aria-expanded]')
          ?.getAttribute('aria-expanded'),
      ).toBe('true');
    host.remove();
  });

  it('focuses the first wrong field when several inputs are invalid', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('errors', {
      name: 'Enter a name.',
      owner: 'Choose another owner.',
    });
    fixture.detectChanges();
    document.body.appendChild(host);
    fixture.componentInstance.focusFirstError();
    expect(document.activeElement).toBe(
      host.querySelector('input[type="text"]'),
    );
    host.remove();
  });

  it('shows the changed repository and full new path and waits for a fresh press', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('draft', draft);
    fixture.componentRef.setInput('childPath', '/projects/old');
    const submitted = jest.fn();
    fixture.componentInstance.submitted.subscribe(submitted);
    const childPath = '/projects/' + 'long-name/'.repeat(50);
    fixture.componentRef.setInput('targetChanged', {
      code: 'target-changed',
      repository: { owner: 'sample-org', name: 'renamed' },
      childPath,
    });
    fixture.detectChanges();
    expect(submitted).not.toHaveBeenCalled();
    expect(host.textContent).toContain('sample-org/renamed');
    expect(
      host
        .querySelector('[role="alert"]')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
    ).toBe(
      `The target changed to sample-org/renamed in ${childPath}. Review it, then press Create again.`,
    );
    expect(host.textContent).not.toContain('/projects/old');
    expect(host.querySelector('[title]')?.getAttribute('title')).toBe(
      childPath,
    );
    host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
    expect(submitted).toHaveBeenCalledTimes(1);
  });

  it('submits once for a click and once for a form submit, and not while busy', () => {
    const { fixture, host } = render();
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
    fixture.componentRef.setInput('refusal', 'Another copy is running.');
    fixture.detectChanges();
    const alerts = host.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent?.trim()).toBe('Another copy is running.');
    expect(host.querySelector('button[type="submit"]')).not.toBeNull();
  });

  it('gives two instances independent IDs and radio groups', () => {
    const first = render();
    const second = render();
    const ids = [first.host, second.host].flatMap((host) =>
      Array.from(host.querySelectorAll('[id]'), (el) => el.id),
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      first.host.querySelector('input[type="radio"]')?.getAttribute('name'),
    ).not.toBe(
      second.host.querySelector('input[type="radio"]')?.getAttribute('name'),
    );
  });

  it.each(['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'])(
    'selects public explicitly using %s',
    (key) => {
      const { fixture, host } = render();
      const changed = jest.fn();
      fixture.componentInstance.draftChange.subscribe(changed);
      document.body.appendChild(host);
      host.querySelector('input[value="private"]')?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(changed).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledWith(
        expect.objectContaining({ visibility: 'public' }),
      );
      expect(document.activeElement).toBe(
        host.querySelector('input[value="public"]'),
      );
      host.remove();
    },
  );

  const orgDraft = { ...draft, ownerChoiceId: owners[1].ownerChoiceId };
  it.each([
    ['panel created again', { draft: orgDraft, owners }],
    ['owners late', { draft: orgDraft }, { owners }],
    ['draft late', { owners }, { draft: orgDraft }],
    ['draft changed', { owners, draft }, { draft: orgDraft }],
    [
      'organizations loaded again',
      { owners, draft: orgDraft },
      { owners: [owners[0]] },
      { owners },
    ],
  ])(
    'shows the owner of the draft in the select and the review line: %s',
    (_order, ...steps) => {
      const fixture = TestBed.createComponent(CreatePanelComponent);
      const host = fixture.nativeElement as HTMLElement;
      fixture.componentRef.setInput('childPath', '/projects/notes');
      for (const step of steps) {
        for (const [name, value] of Object.entries(step))
          fixture.componentRef.setInput(name, value);
        fixture.detectChanges();
      }
      const select = host.querySelector('select');
      expect(select?.value).toBe(
        fixture.componentInstance.draft().ownerChoiceId,
      );
      expect(select?.selectedOptions[0]?.textContent?.trim()).toBe(
        'sample-org',
      );
      expect(host.textContent).toContain('sample-org/notes');
      expect(host.querySelectorAll('option')).toHaveLength(owners.length);
    },
  );

  it.each(['', 'stale-choice'])(
    'shows no account as the owner when the draft owner is not in the list: "%s"',
    (ownerChoiceId) => {
      const { fixture, host } = render();
      fixture.componentRef.setInput('draft', { ...draft, ownerChoiceId });
      fixture.componentRef.setInput('childPath', '/projects/notes');
      fixture.detectChanges();
      const select = host.querySelector('select');
      expect(select?.value).toBe('');
      expect(select?.selectedOptions[0]?.textContent?.trim()).toBe(
        'Choose an owner',
      );
      expect(host.textContent).not.toContain('on GitHub, then clones it.');
    },
  );

  it('keeps the owner of the draft when the parent does not take the change', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('draft', draft);
    fixture.detectChanges();
    const select = host.querySelector('select');
    if (!select) throw new Error('Owner field missing');
    select.value = owners[1].ownerChoiceId;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    fixture.detectChanges();
    expect(select.value).toBe(owners[0].ownerChoiceId);
    fixture.componentRef.setInput('draft', orgDraft);
    fixture.detectChanges();
    expect(select.value).toBe(owners[1].ownerChoiceId);
  });

  it.each(['private', 'public'])(
    'names the %s visibility in the submit button, also after an error',
    (visibility) => {
      const { fixture, host } = render();
      fixture.componentRef.setInput('draft', { ...draft, visibility });
      fixture.componentRef.setInput('errors', { name: 'Enter a name.' });
      fixture.componentRef.setInput('refusal', 'Another copy is running.');
      fixture.detectChanges();
      expect(
        host.querySelector('button[type="submit"]')?.textContent?.trim(),
      ).toBe(`Create ${visibility} repository`);
    },
  );

  it('keeps the focus and refuses each change while busy', () => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('draft', draft);
    fixture.componentRef.setInput('organizationsFailed', true);
    host.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click();
    fixture.detectChanges();
    document.body.appendChild(host);
    const emitted = jest.fn();
    const panel = fixture.componentInstance;
    panel.draftChange.subscribe(emitted);
    panel.retryOwners.subscribe(emitted);
    panel.chooseFolder.subscribe(emitted);
    panel.submitted.subscribe(emitted);
    const controls = Array.from(
      host.querySelectorAll<
        HTMLInputElement | HTMLButtonElement | HTMLSelectElement
      >('input, select, button:not([aria-expanded])'),
    );
    expect(controls).toHaveLength(8);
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
      for (const key of ['ArrowDown', 'Tab']) {
        const press = new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
        });
        control.dispatchEvent(press);
        if (control.type === 'radio' || control instanceof HTMLSelectElement)
          expect(press.defaultPrevented).toBe(key === 'ArrowDown');
      }
    }
    const select = host.querySelector('select');
    if (!select) throw new Error('Owner field missing');
    select.value = owners[1].ownerChoiceId;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(select.value).toBe(owners[0].ownerChoiceId);
    expect(emitted).not.toHaveBeenCalled();
    host.remove();
  });

  it('lets the hidden attribute close More options', () => {
    const { fixture, host } = render();
    const options = host.querySelector('select')?.closest('div');
    expect(options?.hidden).toBe(true);
    expect(options?.classList.contains('grid')).toBe(false);
    host.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click();
    fixture.detectChanges();
    expect(options?.hidden).toBe(false);
    expect(options?.classList.contains('grid')).toBe(true);
  });

  it('names the repository in More options and Change folder', () => {
    const { fixture, host } = render();
    const names = () =>
      Array.from(host.querySelectorAll('button[aria-label]'), (button) =>
        button.getAttribute('aria-label'),
      );
    expect(names()).toEqual([
      'More options for the new repository',
      'Choose folder',
    ]);
    fixture.componentRef.setInput('draft', draft);
    fixture.componentRef.setInput('childPath', '/projects/notes');
    fixture.detectChanges();
    expect(names()).toEqual([
      'More options for notes',
      'Change folder for notes',
    ]);
  });

  it('focuses the owner, the destination and the submit button on request', () => {
    const { fixture, host } = render();
    document.body.appendChild(host);
    fixture.componentInstance.focusOwner();
    expect(document.activeElement).toBe(host.querySelector('select'));
    expect(document.activeElement?.closest('[hidden]')).toBeNull();
    fixture.componentInstance.focusDestination();
    expect(document.activeElement?.textContent?.trim()).toBe('Choose folder');
    fixture.componentInstance.focusSubmit();
    expect(document.activeElement?.getAttribute('type')).toBe('submit');
    host.remove();
  });
});
