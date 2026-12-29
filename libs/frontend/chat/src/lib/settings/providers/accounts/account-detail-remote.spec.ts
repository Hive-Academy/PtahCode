import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import { AccountDetailViewComponent } from './account-detail-view.component';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';

describe('Account details on a remote client', () => {
  const render = (available: boolean) => {
    const call = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        SettingsSaveFeedbackService,
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: VSCodeService,
          useValue: { isElectron: true, isAvailableRemotely: () => available },
        },
      ],
    });
    const fixture = TestBed.createComponent(AccountDetailViewComponent);
    fixture.componentRef.setInput('account', {
      profileId: 'p1',
      label: 'Work',
      state: 'signed-out',
    });
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    return {
      call,
      find: (id: string) =>
        host.querySelector<HTMLElement>(`[data-testid="${id}"]`),
    };
  };

  it('keeps the status check and hides sign-in, with the reason', () => {
    const { find, call } = render(false);
    expect(find('account-detail-desktop-only')?.textContent).toContain(
      'desktop app',
    );
    expect(find('account-detail-sign-in')).toBeNull();
    expect(find('account-detail-check-status')).not.toBeNull();
    find('account-detail-remove')?.click();
    expect(find('account-detail-remove-cancel')).toBeNull();
    expect(
      call.mock.calls.filter(([method]) => method.startsWith('provider:')),
    ).toEqual([]);
  });

  it('shows no notice on the desktop', () => {
    const { find } = render(true);
    expect(find('account-detail-desktop-only')).toBeNull();
    expect(find('account-detail-sign-in')).not.toBeNull();
    expect(
      find('account-detail-remove')?.getAttribute('aria-disabled'),
    ).toBeNull();
  });
});
