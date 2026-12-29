import { Clipboard } from '@angular/cdk/clipboard';
import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  ClaudeRpcService,
  type ProviderAccountActionKind,
} from '@ptah-extension/core';
import type {
  ProviderAccountOperation,
  ProviderAccountSignInFallback,
  ProviderAccountState,
  ProviderAccountSummary,
} from '@ptah-extension/shared';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { ACCOUNT_COPY } from './account-presentation';
import {
  AccountDetailViewComponent,
  type AccountRenameRequest,
} from './account-detail-view.component';

const account = (
  state: ProviderAccountState = 'signed-in',
  overrides: Partial<ProviderAccountSummary> = {},
): ProviderAccountSummary => ({
  profileId: 'p-work-7c2a',
  label: 'Work',
  provider: 'claude',
  state,
  owner: 'verified',
  revision: 1,
  activeRunCount: 0,
  ...overrides,
});

const OTHER = account('signed-in', { profileId: 'p-team', label: 'Team plan' });
const SIGN_IN_OP = {
  kind: 'sign-in',
  operationId: 'op-1',
} as unknown as ProviderAccountOperation;
const SCRIPT = {
  platform: 'posix',
  script: 'claude login --profile work',
} as ProviderAccountSignInFallback;

@Component({
  standalone: true,
  imports: [AccountDetailViewComponent],
  template: `
    @if (shown()) {
      <ptah-account-detail-view
        [account]="account()"
        [accounts]="accounts()"
        [operation]="operation()"
        [fallback]="fallback()"
        [busy]="busy()"
        (back)="events.push('back')"
        (signIn)="events.push('sign-in:' + $event)"
        (cancelSignIn)="events.push('cancel-sign-in:' + $event)"
        (signOut)="events.push('sign-out:' + $event)"
        (checkStatus)="events.push('check-status:' + $event)"
        (rename)="renames.push($event)"
        (remove)="events.push('remove:' + $event)"
      />
    }
    <button type="button" data-testid="elsewhere">Elsewhere</button>
  `,
})
class Host {
  readonly shown = signal(true);
  readonly account = signal(account('not-signed-in'));
  readonly accounts = signal<readonly ProviderAccountSummary[]>([]);
  readonly operation = signal<ProviderAccountOperation | null>(null);
  readonly fallback = signal<ProviderAccountSignInFallback | null>(null);
  readonly busy = signal<ProviderAccountActionKind | null>(null);
  readonly events: string[] = [];
  readonly renames: AccountRenameRequest[] = [];
}

describe('AccountDetailViewComponent (flat panel)', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let copy: jest.Mock<boolean, [string]>;
  let announce: jest.Mock<void, [string, 'status' | 'alert']>;
  const el = () => fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(id: string) =>
    (el().querySelector(`[data-testid="${id}"]`) ??
      document.querySelector(`[data-testid="${id}"]`)) as T | null;
  const btn = (id: string) => q<HTMLButtonElement>(id) as HTMLButtonElement;
  const nameInput = () =>
    q<HTMLInputElement>('account-detail-rename-input') as HTMLInputElement;
  const text = () => el().textContent?.replace(/\s+/g, ' ') ?? '';
  const render = () => fixture.detectChanges();
  /** Pattern hooks of `ptah-editable-section` (the Details section). */
  const part = (hook: string) =>
    el().querySelector<HTMLButtonElement>(
      `[data-testid="account-detail-details"] [data-ptah-editable-${hook}]`,
    );
  const editButton = () => part('edit') as HTMLButtonElement;
  const saveButton = () => part('save') as HTMLButtonElement;
  const openEdit = () => {
    render();
    editButton().click();
    render();
  };
  const type = (value: string) => {
    nameInput().value = value;
    nameInput().dispatchEvent(new Event('input'));
    render();
  };
  const setAccount = (summary: ProviderAccountSummary) => {
    host.account.set(summary);
    render();
  };
  const openTerminal = () => {
    host.account.set(account('pending'));
    host.operation.set(SIGN_IN_OP);
    host.fallback.set(SCRIPT);
    render();
    btn('account-detail-terminal-toggle').click();
    render();
  };

  beforeAll(() => {
    // jsdom has no <dialog> modal API.
    HTMLDialogElement.prototype.showModal ??= function (
      this: HTMLDialogElement,
    ) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
  });

  beforeEach(async () => {
    copy = jest.fn<boolean, [string]>(() => true);
    announce = jest.fn<void, [string, 'status' | 'alert']>();
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        { provide: Clipboard, useValue: { copy } },
        { provide: SettingsSaveFeedbackService, useValue: { announce } },
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
  });

  afterEach(() => {
    fixture.destroy();
    (fixture.nativeElement as HTMLElement).remove();
  });

  describe('header', () => {
    it('focuses the h3 heading on open and shows avatar, dot and state word', () => {
      render();
      const heading = q('account-detail-heading') as HTMLElement;
      expect(heading.tagName).toBe('H3');
      expect(heading.getAttribute('tabindex')).toBe('-1');
      expect(heading.getAttribute('title')).toBe('Work');
      expect(document.activeElement).toBe(heading);
      expect(q('account-detail-state')?.textContent?.trim()).toBe(
        'Not signed in',
      );
      expect(
        q('account-detail-state')?.querySelector('.rounded-full.bg-state-idle'),
      ).not.toBeNull();
      // Layout spacing comes from the pattern tokens, not raw spacing utilities.
      expect(q('account-detail')?.className).toContain(
        'gap-[var(--ptah-gap-group)]',
      );
      expect(q('account-detail')?.className).not.toMatch(
        /(^|\s)(space-[xy]|gap|p[xytrbl]?|m[xytrbl]?)-\d/,
      );
    });

    it('emits back from "← Accounts"', () => {
      render();
      expect(
        btn('account-detail-back').textContent?.replace(/\s+/g, ' ').trim(),
      ).toBe('← Accounts');
      btn('account-detail-back').click();
      expect(host.events).toEqual(['back']);
    });

    it('shows "Waiting for Claude window" with a spinner while sign-in is pending', () => {
      setAccount(account('pending'));
      expect(q('account-detail-state')?.textContent?.trim()).toBe(
        'Waiting for Claude window',
      );
      expect(
        q('account-detail-state')?.querySelector('.loading-spinner'),
      ).not.toBeNull();
    });

    it('points to the terminal while a pending sign-in opened no window (a fallback script was sent)', () => {
      host.operation.set(SIGN_IN_OP);
      host.fallback.set(SCRIPT);
      setAccount(account('pending'));
      expect(q('account-detail-state')?.textContent?.trim()).toBe(
        'Waiting for sign-in: use terminal',
      );
      expect(
        q('account-detail-state')?.querySelector('.loading-spinner'),
      ).not.toBeNull();
    });

    it('marks failed and disconnected with the attention bar', () => {
      setAccount(account('failed'));
      expect(q('account-detail-state')?.textContent?.trim()).toBe(
        'Sign-in failed',
      );
      expect(el().querySelector('.border-l-state-err')).not.toBeNull();
      setAccount(account('signed-in'));
      expect(el().querySelector('.border-l-state-err')).toBeNull();
    });

    it('shows the running badge only for bound runs', () => {
      setAccount(account('signed-in'));
      expect(q('account-detail-runs')).toBeNull();
      setAccount(account('signed-in', { activeRunCount: 2 }));
      expect(q('account-detail-runs')?.textContent?.trim()).toBe('2 running');
      expect(q('account-detail-resume-unavailable')).toBeNull();
    });

    it('shows "Cannot resume" with the full sentence as title and sr-only text when not signed in with bound runs', () => {
      setAccount(account('signed-out', { activeRunCount: 1 }));
      const badge = q('account-detail-resume-unavailable') as HTMLElement;
      expect(badge.textContent).toContain('Cannot resume');
      expect(badge.getAttribute('title')).toBe(ACCOUNT_COPY.resumeUnavailable);
      expect(badge.querySelector('.sr-only')?.textContent).toBe(
        ACCOUNT_COPY.resumeUnavailable,
      );
    });

    it('is one flat panel: no tabs, live line, helper sentences, profile id or "Set as default"', () => {
      for (const state of [
        'signed-in',
        'pending',
        'failed',
        'not-signed-in',
      ] as const) {
        setAccount(account(state));
        for (const id of [
          'tablist',
          'live',
          'access-copy',
          'no-runs',
          'held',
          'refusal',
          'copy-status',
          'overview-state',
          'remove-copy',
          'pending',
        ]) {
          expect(q(`account-detail-${id}`)).toBeNull();
        }
        // The only live region is the (empty) dirty status of the sign-in action bar from ptah-form-actions.
        expect(
          el().querySelectorAll(
            '[role="tab"], [role="tabpanel"], [aria-live]:not([data-ptah-form-actions-status])',
          ),
        ).toHaveLength(0);
        expect(text()).not.toMatch(
          /p-work-7c2a|verified|Set as default|Credentials|No runs are bound|Only you see|Waiting for you/,
        );
      }
    });
  });

  describe('actions', () => {
    it('offers Sign in, or Try again after a failure, plus Check status', () => {
      setAccount(account('not-signed-in'));
      expect(btn('account-detail-sign-in').textContent?.trim()).toBe('Sign in');
      btn('account-detail-sign-in').click();
      btn('account-detail-check-status').click();
      expect(host.events).toEqual([
        'sign-in:p-work-7c2a',
        'check-status:p-work-7c2a',
      ]);
      setAccount(account('failed'));
      expect(btn('account-detail-sign-in').textContent?.trim()).toBe(
        'Try again',
      );
    });

    it('signed in: Sign out; pending: Cancel sign-in', () => {
      setAccount(account('signed-in'));
      expect(q('account-detail-sign-in')).toBeNull();
      btn('account-detail-sign-out').click();
      setAccount(account('pending'));
      btn('account-detail-cancel-sign-in').click();
      expect(host.events).toEqual([
        'sign-out:p-work-7c2a',
        'cancel-sign-in:p-work-7c2a',
      ]);
    });

    it('busy: every action is aria-disabled, stays focusable and emits nothing', () => {
      setAccount(account('signed-in'));
      host.busy.set('sign-out');
      render();
      for (const id of [
        'account-detail-sign-out',
        'account-detail-check-status',
        'account-detail-remove',
      ]) {
        const control = btn(id);
        expect(control.getAttribute('aria-disabled')).toBe('true');
        expect(control.disabled).toBe(false);
        control.focus();
        expect(document.activeElement).toBe(control);
        control.click();
      }
      expect(editButton().getAttribute('aria-disabled')).toBe('true');
      editButton().click();
      render();
      expect(nameInput()).toBeNull();
      expect(host.events).toEqual([]);
      expect(document.querySelector('.cdk-dialog-container')).toBeNull();
    });
  });

  describe('Use terminal', () => {
    it('appears only for a pending sign-in with a script and toggles the script block', () => {
      setAccount(account('pending'));
      expect(q('account-detail-terminal-toggle')).toBeNull();
      host.operation.set(SIGN_IN_OP);
      host.fallback.set(SCRIPT);
      render();
      const toggle = btn('account-detail-terminal-toggle');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(q('account-detail-fallback')).toBeNull();
      toggle.click();
      render();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      const pre = q('account-detail-fallback-script') as HTMLElement;
      expect(pre.tagName).toBe('PRE');
      expect(pre.getAttribute('tabindex')).toBe('0');
      expect(pre.getAttribute('aria-label')).toBe('Sign-in script');
      expect(pre.textContent).toBe(SCRIPT.script);
      expect(btn('account-detail-copy-script').getAttribute('aria-label')).toBe(
        'Copy script',
      );
      toggle.click();
      render();
      expect(q('account-detail-fallback')).toBeNull();
    });

    it('is hidden without a sign-in operation or once the account is not pending', () => {
      host.account.set(account('pending'));
      host.operation.set({
        kind: 'sign-out',
        operationId: 'op-2',
      } as unknown as ProviderAccountOperation);
      host.fallback.set(SCRIPT);
      render();
      expect(q('account-detail-terminal-toggle')).toBeNull();
      openTerminal();
      expect(q('account-detail-fallback')).not.toBeNull();
      setAccount(account('signed-in'));
      expect(q('account-detail-terminal-toggle')).toBeNull();
      expect(q('account-detail-fallback')).toBeNull();
    });

    it('announces the copy result as a toast ("Copied" / alert "Could not copy")', () => {
      openTerminal();
      btn('account-detail-copy-script').click();
      expect(copy).toHaveBeenCalledWith(SCRIPT.script);
      expect(announce).toHaveBeenLastCalledWith(ACCOUNT_COPY.copied, 'status');
      copy.mockReturnValue(false);
      btn('account-detail-copy-script').click();
      expect(announce).toHaveBeenLastCalledWith(
        ACCOUNT_COPY.copyFailed,
        'alert',
      );
    });
  });

  describe('rename', () => {
    beforeEach(() => {
      host.account.set(account('signed-in'));
      host.accounts.set([account('signed-in'), OTHER]);
    });

    it('the Name field floats and its label targets the input', () => {
      openEdit();
      const field = nameInput().closest('[data-ptah-field]');
      expect(field?.getAttribute('data-appearance')).toBe('floating');
      const label = field?.querySelector('label');
      expect(label?.textContent?.trim()).toBe('Name');
      expect(label?.getAttribute('for')).toBe(nameInput().id);
      expect(nameInput().id).toBe('account-detail-name');
    });

    it('Escape in the edit mode does not reach the drawer around the panel', () => {
      render();
      editButton().click();
      render();
      const outer = jest.fn();
      document.addEventListener('keydown', outer);
      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      nameInput().dispatchEvent(escape);
      document.removeEventListener('keydown', outer);
      expect(escape.defaultPrevented).toBe(true);
      expect(outer).not.toHaveBeenCalled();
    });

    it('view mode shows the facts and no Name field; Edit opens the Name field with the committed name', () => {
      render();
      expect(nameInput()).toBeNull();
      const facts = q('account-detail-facts') as HTMLElement;
      expect(facts.querySelector('dl')?.getAttribute('aria-label')).toBe(
        'Account details',
      );
      const rows = Array.from(
        facts.querySelectorAll('[data-ptah-description-row]'),
      ).map((row) => [
        row.querySelector('dt')?.textContent?.trim(),
        row.querySelector('dd')?.textContent?.trim(),
      ]);
      expect(rows).toEqual([
        ['Name', 'Work'],
        ['Status', 'Signed in'],
        ['Active runs', '0'],
      ]);
      expect(editButton().getAttribute('aria-label')).toBe('Edit Details');
      editButton().click();
      render();
      expect(nameInput().value).toBe('Work');
      expect(
        el()
          .querySelector('label[for="account-detail-name"]')
          ?.textContent?.trim(),
      ).toBe('Name');
      expect(document.activeElement).toBe(nameInput());
    });

    it('enables Save only once the name is edited', () => {
      openEdit();
      expect(saveButton().textContent?.trim()).toBe('Save');
      expect(saveButton().disabled).toBe(true);
      type('  Work  ');
      expect(saveButton().disabled).toBe(true);
      type('   ');
      expect(saveButton().disabled).toBe(true);
      type('Personal');
      expect(saveButton().disabled).toBe(false);
    });

    it('emits the trimmed name, allowing a case-only change of its own name', () => {
      openEdit();
      type(' work ');
      saveButton().click();
      expect(host.renames).toEqual([
        { profileId: 'p-work-7c2a', label: 'work' },
      ]);
      expect(announce).not.toHaveBeenCalled();
    });

    it('shows a duplicate as the section alert "That name is already used." and emits nothing', () => {
      openEdit();
      type('team PLAN');
      saveButton().click();
      render();
      expect(host.renames).toEqual([]);
      expect(announce).not.toHaveBeenCalled();
      expect(part('error')?.textContent?.trim()).toBe(ACCOUNT_COPY.nameTaken);
      type('Personal');
      expect(part('error')).toBeNull();
    });

    it('marks the section busy while the rename is in flight', () => {
      openEdit();
      type('Personal');
      host.busy.set('rename');
      render();
      expect(
        saveButton().getAttribute('aria-busy') ??
          saveButton().getAttribute('aria-disabled'),
      ).toBe('true');
      expect(
        el()
          .querySelector('[data-ptah-editable-form]')
          ?.getAttribute('aria-busy'),
      ).toBe('true');
      saveButton().click();
      expect(host.renames).toEqual([]);
    });

    it('a landed rename closes edit mode and shows the committed name', () => {
      openEdit();
      type('Personal');
      setAccount(account('signed-in', { label: 'Personal', revision: 2 }));
      render();
      expect(nameInput()).toBeNull();
      expect(q('account-detail-heading')?.textContent?.trim()).toBe('Personal');
      expect(q('account-detail-facts')?.textContent).toContain('Personal');
      editButton().click();
      render();
      expect(nameInput().value).toBe('Personal');
    });

    it('Cancel with a clean draft returns to view mode; with a dirty draft it asks first', () => {
      openEdit();
      part('cancel')?.click();
      render();
      expect(nameInput()).toBeNull();
      openEdit();
      type('Personal');
      part('cancel')?.click();
      render();
      expect(
        document.querySelector('[data-ptah-editable-confirm-body]')
          ?.textContent,
      ).toContain('Details');
      (
        document.querySelector(
          '[data-ptah-editable-discard]',
        ) as HTMLButtonElement
      ).click();
      render();
      expect(nameInput()).toBeNull();
      expect(host.renames).toEqual([]);
      openEdit();
      expect(nameInput().value).toBe('Work');
    });
  });

  describe('pending lock', () => {
    it('holds Edit while pending, with the lock icon and the reason as title', () => {
      setAccount(account('pending'));
      expect(editButton().getAttribute('aria-disabled')).toBe('true');
      expect(editButton().getAttribute('title')).toBe(
        ACCOUNT_COPY.signInLocked,
      );
      editButton().click();
      render();
      expect(nameInput()).toBeNull();
      expect(q('account-detail-locked')?.getAttribute('title')).toBe(
        ACCOUNT_COPY.signInLocked,
      );
    });

    it('a sign-in that starts during edit makes Name readonly and Remove aria-disabled, both described by the sr-only lock reason', () => {
      openEdit();
      setAccount(account('pending'));
      const input = nameInput();
      const remove = btn('account-detail-remove');
      expect(input.readOnly).toBe(true);
      expect(input.disabled).toBe(false);
      expect(input.getAttribute('aria-disabled')).toBe('true');
      expect(remove.getAttribute('aria-disabled')).toBe('true');
      expect(remove.disabled).toBe(false);
      const reasonId = remove.getAttribute('aria-describedby') as string;
      expect(reasonId).toBeTruthy();
      expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(
        reasonId,
      );
      const reason = el().querySelector(`#${reasonId}`) as HTMLElement;
      expect(reason.classList.contains('sr-only')).toBe(true);
      expect(reason.textContent).toBe(ACCOUNT_COPY.signInLocked);
      expect(q('account-detail-locked')?.getAttribute('title')).toBe(
        ACCOUNT_COPY.signInLocked,
      );
      remove.click();
      render();
      expect(document.querySelector('.cdk-dialog-container')).toBeNull();
    });

    it('drops the lock when the sign-in ends', () => {
      openEdit();
      setAccount(account('pending'));
      setAccount(account('signed-in'));
      expect(nameInput().readOnly).toBe(false);
      expect(nameInput().getAttribute('aria-describedby') ?? '').not.toContain(
        'account-detail-lock-reason',
      );
      expect(
        btn('account-detail-remove').getAttribute('aria-disabled'),
      ).toBeNull();
      expect(q('account-detail-locked')).toBeNull();
    });
  });

  describe('remove dialog', () => {
    const openDialog = () => {
      render();
      btn('account-detail-remove').click();
      render();
      return document.querySelector('.cdk-dialog-container') as HTMLElement;
    };

    it('opens "Remove {name}?" with Cancel focused; Cancel returns focus to Remove account', () => {
      const dialog = openDialog();
      expect(dialog).not.toBeNull();
      expect(dialog.getAttribute('aria-labelledby')).toBe(
        'account-detail-remove-title',
      );
      expect(
        document
          .querySelector('#account-detail-remove-title')
          ?.textContent?.trim(),
      ).toBe('Remove Work?');
      // The body states the host remove behavior: tombstone, cleared selections, runs kept, files kept.
      const body = q('account-detail-remove-body')?.textContent?.trim();
      expect(body).toContain('Ptah forgets this account.');
      expect(body).toContain('go back to the Existing Claude login');
      expect(body).toContain('Runs that are running now are not stopped.');
      expect(body).toContain(
        'sign-in data of this account stays on this computer',
      );
      expect(document.activeElement).toBe(btn('account-detail-remove-cancel'));
      btn('account-detail-remove-cancel').click();
      render();
      expect(document.querySelector('.cdk-dialog-container')).toBeNull();
      expect(document.activeElement).toBe(btn('account-detail-remove'));
      expect(host.events).toEqual([]);
    });

    it('Escape closes only the dialog and returns focus to Remove account', () => {
      const dialog = openDialog();
      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
      });
      const outer = jest.fn();
      el().addEventListener('keydown', outer);
      dialog.dispatchEvent(escape);
      render();
      expect(outer).not.toHaveBeenCalled();
      expect(document.querySelector('.cdk-dialog-container')).toBeNull();
      expect(document.activeElement).toBe(btn('account-detail-remove'));
      expect(host.events).toEqual([]);
    });

    it('Remove emits the profile id once and assigns nothing locally (B-1)', () => {
      openDialog();
      btn('account-detail-remove-confirm').click();
      render();
      expect(document.querySelector('.cdk-dialog-container')).toBeNull();
      expect(host.events).toEqual(['remove:p-work-7c2a']);
      expect(announce).not.toHaveBeenCalled();
    });
  });

  it('a different account resets the draft, leaves edit mode, closes the disclosure and focuses its heading', () => {
    openEdit();
    type('Draft');
    openTerminal();
    btn('elsewhere').focus();
    host.operation.set(null);
    host.fallback.set(null);
    setAccount(OTHER);
    render();
    expect(nameInput()).toBeNull();
    expect(q('account-detail-fallback')).toBeNull();
    expect(document.activeElement).toBe(q('account-detail-heading'));
    editButton().click();
    render();
    expect(nameInput().value).toBe('Team plan');
  });

  describe('a push that ends the pending sign-in (B-2)', () => {
    const endSignIn = (state: ProviderAccountState) => {
      host.operation.set(null);
      host.fallback.set(null);
      setAccount(account(state));
      render();
    };

    it.each(['signed-in', 'failed'] as const)(
      'focus on Cancel sign-in moves to the heading (%s)',
      (state) => {
        setAccount(account('pending'));
        btn('account-detail-cancel-sign-in').focus();
        endSignIn(state);
        expect(q('account-detail-cancel-sign-in')).toBeNull();
        expect(document.activeElement).toBe(q('account-detail-heading'));
      },
    );

    it.each([
      'account-detail-terminal-toggle',
      'account-detail-fallback-script',
      'account-detail-copy-script',
    ])('focus on the fallback control %s moves to the heading', (id) => {
      openTerminal();
      q(id)?.focus();
      expect(document.activeElement).toBe(q(id));
      endSignIn('signed-in');
      expect(q(id)).toBeNull();
      expect(document.activeElement).toBe(q('account-detail-heading'));
    });

    it('focus outside the pending controls stays where it is', () => {
      setAccount(account('pending'));
      btn('account-detail-cancel-sign-in').focus();
      btn('elsewhere').focus();
      endSignIn('signed-in');
      expect(document.activeElement).toBe(btn('elsewhere'));
    });

    it('focus on a control that stays (Check status) is left there', () => {
      setAccount(account('pending'));
      btn('account-detail-check-status').focus();
      endSignIn('failed');
      expect(document.activeElement).toBe(btn('account-detail-check-status'));
    });

    it('moves nothing once the panel is gone', () => {
      setAccount(account('pending'));
      btn('account-detail-cancel-sign-in').focus();
      host.account.set(account('signed-in'));
      host.shown.set(false);
      render();
      render();
      expect(q('account-detail-heading')).toBeNull();
      expect(document.activeElement).toBe(document.body);
    });
  });
});
