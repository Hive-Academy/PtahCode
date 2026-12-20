import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  createMockRpcService,
  rpcError,
  rpcSuccess,
  type MockRpcService,
} from '@ptah-extension/core/testing';
import type {
  BrowserPolicyView,
  BrowserProfileSaveResult,
  BrowserProfileStateView,
} from '@ptah-extension/shared';
import { BrowserProfilesPageComponent } from './browser-profiles-page.component';
import { withProfile } from './browser-profiles-policy';
import {
  BrowserProfilesStore,
  NO_ANSWER,
  STALE_SETTINGS,
} from './browser-profiles.store';
import {
  policyFixture,
  stateFixture,
  workPolicyFixture,
} from './browser-profiles.testing';

type Answer = BrowserProfileSaveResult | 'transport-error';
const WIDENINGS = [
  'browser.realProfile.enabled: false -> true',
  'browser.profile.work.actOrigins: added https://example.com',
];

describe('BrowserProfilesPageComponent', () => {
  let rpc: MockRpcService;
  let fixture: ComponentFixture<BrowserProfilesPageComponent>;
  let store: BrowserProfilesStore;
  /** Answers for each method, in order. The last one repeats. */
  let answers: Record<string, Answer[]>;

  const ok = (state: BrowserProfileStateView): Answer => ({
    success: true,
    state,
  });
  const calls = (method: string): unknown[] =>
    rpc.call.mock.calls
      .filter(([name]) => name === method)
      .map(([, params]) => params);
  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  /** The dialog renders in an overlay, outside the component. */
  const find = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    document.querySelector<T>(`[data-testid="${id}"]`);
  const text = (id: string): string =>
    find(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  async function settle(): Promise<void> {
    for (let pass = 0; pass < 4; pass += 1) {
      await fixture.whenStable();
      fixture.detectChanges();
    }
  }
  async function click(id: string): Promise<void> {
    const button = find<HTMLButtonElement>(id);
    if (!button) throw new Error(`Missing ${id}`);
    button.click();
    await settle();
  }
  async function render(
    state: BrowserProfileStateView,
    more: Record<string, Answer[]> = {},
  ): Promise<void> {
    answers = { 'browserProfile:getState': [ok(state)], ...more };
    fixture = TestBed.createComponent(BrowserProfilesPageComponent);
    store = TestBed.inject(BrowserProfilesStore);
    await settle();
  }
  const edit = (
    change: (policy: BrowserPolicyView) => BrowserPolicyView,
  ): Promise<void> => {
    store.edit(change);
    return settle();
  };

  beforeEach(() => {
    rpc = createMockRpcService();
    rpc.call.mockImplementation((async (method: string) => {
      const queue = answers[method] ?? ['transport-error'];
      const answer = queue.length > 1 ? queue.shift() : queue[0];
      return answer === undefined || answer === 'transport-error'
        ? rpcError('RPC timeout: secret host text')
        : rpcSuccess(answer);
    }) as unknown as MockRpcService['call']);
    TestBed.configureTestingModule({
      providers: [{ provide: ClaudeRpcService, useValue: rpc }],
    });
  });

  afterEach(() => fixture.destroy());

  describe('default state', () => {
    it('shows that access is off, the risk, and no Revoke button', async () => {
      await render(stateFixture(policyFixture()));
      expect(text('browser-profiles-effective')).toBe('Off now');
      expect(text('browser-profiles-risk')).toContain(
        'Agents act with your signed-in identity',
      );
      expect(text('browser-profiles-risk')).toContain(
        'can go around these limits',
      );
      expect(find('browser-profiles-revoke')).toBeNull();
      expect(find<HTMLButtonElement>('browser-profiles-save')?.disabled).toBe(
        true,
      );
    });

    it('says for unattended work that nobody can answer an approval', async () => {
      await render(stateFixture(policyFixture()));
      expect(text('browser-unattended-note')).toBe(
        'Nobody can answer an approval here, so Ptah refuses an action that needs one.',
      );
    });
  });

  describe('save', () => {
    it('saves the whole policy with the fingerprint that the user saw', async () => {
      const saved = workPolicyFixture({ auditRetentionDays: 7 });
      await render(stateFixture(workPolicyFixture()), {
        'browserProfile:save': [ok(stateFixture(saved, { fingerprint: 'f2' }))],
      });
      await edit((policy) => ({ ...policy, auditRetentionDays: 7 }));
      expect(root().textContent).toContain('Unsaved changes');
      await click('browser-profiles-save');
      expect(calls('browserProfile:save')).toEqual([
        { policy: saved, seenFingerprint: 'f1' },
      ]);
      expect(find('browser-rights-dialog')).toBeNull();
      expect(text('browser-profile-message')).toBe('Saved.');
      expect(store.dirty()).toBe(false);
    });

    it('lists the new rights word for word and sends exactly that list after the confirmation', async () => {
      const wanted = workPolicyFixture();
      await render(stateFixture(policyFixture()), {
        'browserProfile:save': [
          { success: false, widenings: WIDENINGS },
          ok(stateFixture(wanted, { fingerprint: 'f2' })),
        ],
      });
      await edit(() => wanted);
      await click('browser-profiles-save');
      expect(
        Array.from(
          find('browser-rights-dialog')?.querySelectorAll('li') ?? [],
          (item) => item.textContent,
        ),
      ).toEqual(WIDENINGS);
      await click('browser-rights-confirm');
      expect(calls('browserProfile:save')).toEqual([
        { policy: wanted, seenFingerprint: 'f1' },
        {
          policy: wanted,
          seenFingerprint: 'f1',
          confirmedWidenings: WIDENINGS,
        },
      ]);
      expect(text('browser-profiles-effective')).toBe('On now');
    });

    it('sends nothing more when the user cancels, and keeps the edits', async () => {
      await render(stateFixture(policyFixture()), {
        'browserProfile:save': [{ success: false, widenings: WIDENINGS }],
      });
      await edit(() => workPolicyFixture());
      await click('browser-profiles-save');
      await click('browser-rights-cancel');
      expect(calls('browserProfile:save')).toHaveLength(1);
      expect(find('browser-rights-dialog')).toBeNull();
      expect(store.dirty()).toBe(true);
    });

    it('keeps the edits, reloads and explains a stale fingerprint', async () => {
      const newer = workPolicyFixture({ chromePath: '/opt/chrome' });
      await render(stateFixture(workPolicyFixture()), {
        'browserProfile:save': [{ success: false, error: 'changed' }],
      });
      answers['browserProfile:getState'] = [
        ok(stateFixture(newer, { fingerprint: 'f2' })),
      ];
      await edit((policy) => ({ ...policy, auditRetentionDays: 7 }));
      await click('browser-profiles-save');
      expect(text('browser-profile-message')).toBe(STALE_SETTINGS);
      expect(store.draft()).toEqual({ ...newer, auditRetentionDays: 7 });
      await click('browser-profiles-save');
      expect(calls('browserProfile:save')[1]).toMatchObject({
        seenFingerprint: 'f2',
      });
    });

    it('shows the reason of the host near Save', async () => {
      await render(stateFixture(workPolicyFixture()), {
        'browserProfile:save': [
          { success: false, error: 'This origin includes a sign-in page.' },
        ],
      });
      await edit((policy) => ({ ...policy, auditRetentionDays: 7 }));
      await click('browser-profiles-save');
      expect(text('browser-profile-message')).toBe(
        'This origin includes a sign-in page.',
      );
      expect(store.dirty()).toBe(true);
    });

    it('does not show transport text when the host gives no answer', async () => {
      await render(stateFixture(workPolicyFixture()), {
        'browserProfile:save': ['transport-error'],
      });
      await edit((policy) => ({ ...policy, auditRetentionDays: 7 }));
      await click('browser-profiles-save');
      expect(text('browser-profile-message')).toBe(NO_ANSWER);
    });

    it('resets the edits', async () => {
      await render(stateFixture(workPolicyFixture()));
      await edit((policy) => withProfile(policy, 'shop'));
      await click('browser-profiles-reset');
      expect(store.draft()).toEqual(workPolicyFixture());
    });

    it('does not save an invalid number of days', async () => {
      await render(stateFixture(workPolicyFixture()));
      await edit((policy) => ({ ...policy, auditRetentionDays: 0 }));
      expect(find<HTMLButtonElement>('browser-profiles-save')?.disabled).toBe(
        true,
      );
      expect(text('browser-profiles-invalid')).toContain('number of days');
    });
  });

  describe('pending rights of the settings file', () => {
    const pending = stateFixture(workPolicyFixture(), {
      effective: policyFixture(),
      pendingWidenings: WIDENINGS,
    });

    it('lists every right, and does not focus the allow button', async () => {
      await render(pending);
      expect(
        Array.from(
          find('browser-profiles-pending')?.querySelectorAll('li') ?? [],
          (item) => item.textContent,
        ),
      ).toEqual(WIDENINGS);
      expect(document.activeElement).not.toBe(find('browser-pending-allow'));
      expect(text('browser-profiles-effective')).toBe('Off now');
    });

    it('allows them with the fingerprint that the user saw', async () => {
      await render(pending, {
        'browserProfile:confirmPending': [
          ok(stateFixture(workPolicyFixture())),
        ],
      });
      await click('browser-pending-allow');
      expect(calls('browserProfile:confirmPending')).toEqual([
        { seenFingerprint: 'f1' },
      ]);
      expect(find('browser-profiles-pending')).toBeNull();
      expect(text('browser-profiles-effective')).toBe('On now');
    });

    it('discards them', async () => {
      await render(pending, {
        'browserProfile:discardPending': [
          ok(stateFixture(policyFixture(), { fingerprint: 'f2' })),
        ],
      });
      await click('browser-pending-discard');
      expect(calls('browserProfile:discardPending')).toEqual([
        { seenFingerprint: 'f1' },
      ]);
      expect(find('browser-profiles-pending')).toBeNull();
      expect(store.dirty()).toBe(false);
    });

    it('shows the new list when the file changed again', async () => {
      await render(pending, {
        'browserProfile:confirmPending': [
          {
            success: false,
            error: 'stale',
            state: {
              ...pending,
              fingerprint: 'f2',
              pendingWidenings: ['browser.profiles: added shop'],
            },
          },
        ],
      });
      await click('browser-pending-allow');
      expect(text('browser-profiles-pending')).toContain(
        'browser.profiles: added shop',
      );
      expect(text('browser-profile-message')).toContain(
        'the settings file changed again',
      );
    });
  });

  describe('revoke', () => {
    it('works in one click, and a later save does not turn access on again', async () => {
      await render(stateFixture(workPolicyFixture()), {
        'browserProfile:revoke': [
          ok(
            stateFixture(workPolicyFixture({ enabled: false }), {
              fingerprint: 'f2',
            }),
          ),
        ],
      });
      await edit((policy) => ({ ...policy, auditRetentionDays: 7 }));
      await click('browser-profiles-revoke');
      expect(calls('browserProfile:revoke')).toEqual([{}]);
      expect(text('browser-profiles-effective')).toBe('Off now');
      expect(store.draft()).toMatchObject({
        enabled: false,
        auditRetentionDays: 7,
      });
      expect(document.activeElement).toBe(find('browser-profiles-enabled'));
    });

    it('does not wait for another call, and its result wins', async () => {
      await render(stateFixture(workPolicyFixture()));
      const off = stateFixture(workPolicyFixture({ enabled: false }), {
        fingerprint: 'f2',
      });
      let finishSignIn: (() => void) | undefined;
      rpc.call.mockImplementation(((method: string) =>
        method === 'browserProfile:signIn'
          ? new Promise((resolve) => {
              finishSignIn = () =>
                resolve(
                  rpcSuccess({
                    success: true,
                    state: stateFixture(workPolicyFixture()),
                  }),
                );
            })
          : Promise.resolve(
              rpcSuccess({ success: true, state: off }),
            )) as unknown as MockRpcService['call']);
      void store.signIn('work');
      await store.revoke();
      finishSignIn?.();
      await settle();
      expect(store.state()?.effective.enabled).toBe(false);
    });
  });

  describe('profiles', () => {
    async function type(selector: string, value: string): Promise<void> {
      const input = root().querySelector<HTMLInputElement>(selector);
      if (!input) throw new Error(`Missing ${selector}`);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
      await settle();
    }

    it('adds a valid profile with no rights, and refuses an invalid name', async () => {
      await render(stateFixture(policyFixture()));
      await type('[data-testid="browser-profile-id"]', 'My work');
      expect(text('browser-profile-id-error')).toContain('1 to 32 characters');
      await type('[data-testid="browser-profile-id"]', 'work');
      expect(store.draft()?.profiles).toEqual(['work']);
      const card = find('browser-profile-work');
      expect(
        card?.querySelectorAll('[data-testid="browser-site-list-empty"]'),
      ).toHaveLength(3);
      expect(
        card
          ?.querySelector('[data-testid="browser-site-list-empty"]')
          ?.textContent?.trim(),
      ).toBe('Nothing is allowed');
      expect(text('browser-profile-unsaved')).toContain(
        'Save this page before you sign in',
      );
    });

    it('adds and removes one site, and refuses text that is not a site', async () => {
      await render(stateFixture(workPolicyFixture()));
      const field = '[data-testid="browser-sites-actOrigins"] input';
      await type(field, 'example.com/path');
      expect(text('browser-sites-actOrigins')).toContain(
        'Enter only the scheme and the host',
      );
      await type(field, 'https://*.example.com');
      expect(store.draft()?.profile['work'].actOrigins).toEqual([
        'https://*.example.com',
      ]);
      root()
        .querySelector<HTMLButtonElement>(
          '[aria-label="Remove https://example.com from Read for work"]',
        )
        ?.click();
      await settle();
      expect(store.draft()?.profile['work'].readOrigins).toEqual([]);
    });

    it('explains an open sign-in window', async () => {
      await render(
        stateFixture(workPolicyFixture(), {
          windows: { work: 'sign-in-window' },
        }),
      );
      expect(text('browser-profile-work')).toContain(
        'Agents cannot use this profile until you close that window.',
      );
    });

    it('erases only after a confirmation that names what is lost', async () => {
      await render(stateFixture(workPolicyFixture()), {
        'browserProfile:erase': [ok(stateFixture(workPolicyFixture()))],
      });
      root()
        .querySelector<HTMLButtonElement>(
          '[aria-label="Erase data of profile work"]',
        )
        ?.click();
      await settle();
      expect(calls('browserProfile:erase')).toHaveLength(0);
      expect(text('browser-profile-work')).toContain(
        'sign-ins, cookies, history, saved passwords and extensions',
      );
      await click('browser-profile-erase-confirm');
      expect(calls('browserProfile:erase')).toEqual([{ profileId: 'work' }]);
    });

    it('shows a sign-in failure on the profile', async () => {
      await render(stateFixture(workPolicyFixture()), {
        'browserProfile:signIn': [
          { success: false, error: 'Chrome was not found.' },
        ],
      });
      root()
        .querySelector<HTMLButtonElement>(
          '[aria-label="Sign in to profile work"]',
        )
        ?.click();
      await settle();
      expect(text('browser-profile-work')).toContain('Chrome was not found.');
    });
  });

  describe('problems', () => {
    it('shows a load error and loads again', async () => {
      await render(stateFixture(policyFixture()), {
        'browserProfile:getState': [
          'transport-error',
          ok(stateFixture(policyFixture())),
        ],
      });
      expect(text('browser-profiles-load-error')).toContain(
        'Could not load the browser profile settings.',
      );
      find('browser-profiles-load-error')?.querySelector('button')?.click();
      await settle();
      expect(find('browser-profiles-load-error')).toBeNull();
      expect(find('browser-profiles-enabled')).not.toBeNull();
    });

    it('only reduces rights when the keyring is not available', async () => {
      await render(
        stateFixture(workPolicyFixture(), {
          effective: policyFixture(),
          pendingWidenings: WIDENINGS,
          canConfirm: false,
        }),
        { 'browserProfile:save': [{ success: false, widenings: WIDENINGS }] },
      );
      expect(text('browser-profiles-cannot-confirm')).toContain(
        'you can only reduce rights',
      );
      expect(find<HTMLButtonElement>('browser-pending-allow')?.disabled).toBe(
        true,
      );
      await edit((policy) => ({ ...policy, auditRetentionDays: 7 }));
      await click('browser-profiles-save');
      expect(find('browser-rights-dialog')).toBeNull();
      expect(text('browser-profile-message')).toContain(WIDENINGS[0]);
    });

    it('shows the confirmation error and each rejected entry near its cause', async () => {
      await render(
        stateFixture(workPolicyFixture(), {
          confirmationError: 'The stored value is damaged.',
          rejectedEntries: [
            {
              key: 'browser.profile.work.readOrigins',
              value: '"example"',
              reason: 'Expected scheme and host.',
            },
            {
              key: 'browser.access.main.profile',
              value: '"gone"',
              reason: 'This profile is not in browser.profiles.',
            },
          ],
        }),
      );
      expect(text('browser-profiles-confirmation-error')).toContain(
        'The stored value is damaged.',
      );
      expect(text('browser-sites-readOrigins')).toContain(
        'Ignored: "example". Expected scheme and host.',
      );
      expect(text('browser-profiles-rejected')).toContain(
        'browser.access.main.profile',
      );
      expect(text('browser-profiles-rejected')).not.toContain('readOrigins');
    });
  });
});
