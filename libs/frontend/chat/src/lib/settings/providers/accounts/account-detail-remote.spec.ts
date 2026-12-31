import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import type { ProviderAccountState } from '@ptah-extension/shared';
import { AccountDetailViewComponent } from './account-detail-view.component';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';

describe('Account details on a remote client', () => {
  const removeDialog = () => document.querySelector('.cdk-dialog-container');

  const render = (
    unavailable: readonly string[] | 'all',
    state: ProviderAccountState = 'signed-out',
  ) => {
    const call = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        SettingsSaveFeedbackService,
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: VSCodeService,
          useValue: {
            isElectron: true,
            isAvailableRemotely: (method: string) =>
              unavailable !== 'all' && !unavailable.includes(method),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(AccountDetailViewComponent);
    fixture.componentRef.setInput('account', {
      profileId: 'p1',
      label: 'Work',
      state,
    });
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    return {
      call,
      askRemove: () => {
        host
          .querySelector<HTMLElement>('[data-testid="account-detail-remove"]')
          ?.click();
        fixture.detectChanges();
      },
      find: (id: string) =>
        host.querySelector<HTMLElement>(`[data-testid="${id}"]`),
    };
  };

  it('keeps the status check and hides sign-in, with the reason', () => {
    const { find, call, askRemove } = render('all');
    expect(find('account-detail-desktop-only')?.textContent).toContain(
      'Sign in to this account in the desktop app.',
    );
    expect(find('account-detail-sign-in')).toBeNull();
    expect(find('account-detail-check-status')).not.toBeNull();
    askRemove();
    expect(removeDialog()).toBeNull();
    expect(
      call.mock.calls.filter(([method]) => method.startsWith('provider:')),
    ).toEqual([]);
  });

  it('gives a paired device every action except sign-in', () => {
    const { find, askRemove } = render(
      ['provider:startAccountSignIn'],
      'signed-in',
    );
    expect(find('account-detail-desktop-only')).toBeNull();
    expect(find('account-detail-sign-out')).not.toBeNull();
    expect(find('account-email-toggle')).not.toBeNull();
    expect(
      find('account-detail-remove')?.getAttribute('aria-disabled'),
    ).toBeNull();
    askRemove();
    expect(removeDialog()).not.toBeNull();
  });

  it('lets a paired device cancel a pending sign-in but not start one', () => {
    const { find } = render(['provider:startAccountSignIn'], 'pending');
    expect(find('account-detail-cancel-sign-in')).not.toBeNull();
    expect(find('account-detail-desktop-only')).toBeNull();
    expect(find('account-detail-sign-in')).toBeNull();
  });

  it('shows no notice on the desktop', () => {
    const { find } = render([]);
    expect(find('account-detail-desktop-only')).toBeNull();
    expect(find('account-detail-sign-in')).not.toBeNull();
    expect(
      find('account-detail-remove')?.getAttribute('aria-disabled'),
    ).toBeNull();
  });
});
