import { Clipboard } from '@angular/cdk/clipboard';
import { signal, type WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { VSCodeService } from '@ptah-extension/core';
import type { RemoteAccessStatusView, TailscaleState } from '@ptah-extension/shared';
import { PTAH_CLOCK } from '@ptah-extension/ui';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { RemoteAccessSectionComponent } from './remote-access-section.component';
import { RemoteAccessStore, type PairingCodeEnded, type RemoteAccessLoad } from './remote-access.store';
import {
  DUMMY_CODE,
  fakeClock,
  makeStatus,
  offStatus,
  suspendedStatus,
} from './testing/remote-access-status.fixture';

describe('RemoteAccessSectionComponent (U1)', () => {
  let fixture: ComponentFixture<RemoteAccessSectionComponent>;
  let element: HTMLElement;
  let status: WritableSignal<RemoteAccessStatusView | null>;
  let load: WritableSignal<RemoteAccessLoad>;
  let store: Record<string, jest.Mock | WritableSignal<unknown>>;
  let copy: jest.Mock<boolean, [string]>;

  async function mount(initial: RemoteAccessStatusView | null, initialLoad: RemoteAccessLoad = 'ready'): Promise<void> {
    status = signal(initial);
    load = signal(initialLoad);
    copy = jest.fn((_text: string) => true);
    store = {
      status,
      load,
      pairingEnded: signal<PairingCodeEnded | null>(null),
      lastPairedLabel: signal<string | null>(null),
      refresh: jest.fn(async () => undefined),
      enable: jest.fn(async () => ({ ok: true })),
      disable: jest.fn(async () => ({ ok: true })),
      createPairingCode: jest.fn(async () => null),
      cancelPairingCode: jest.fn(async () => true),
      resumePairing: jest.fn(async () => true),
      signOutAllDevices: jest.fn(async () => ({ ok: true })),
      setManualOrigin: jest.fn(async () => ({ ok: true })),
      recheckManualMapping: jest.fn(async () => null),
      confirmManualMappingTarget: jest.fn(async () => ({ ok: true, offCommand: 'OFF-CMD' })),
    };
    TestBed.configureTestingModule({
      imports: [RemoteAccessSectionComponent],
      providers: [
        { provide: RemoteAccessStore, useValue: store },
        { provide: VSCodeService, useValue: { isElectron: true, config: () => ({ platform: 'linux' }) } },
        { provide: Clipboard, useValue: { copy } },
        { provide: SettingsSaveFeedbackService, useValue: { announce: jest.fn() } },
        { provide: PTAH_CLOCK, useValue: fakeClock() },
      ],
    });
    fixture = TestBed.createComponent(RemoteAccessSectionComponent);
    element = fixture.nativeElement as HTMLElement;
    document.body.appendChild(element);
    fixture.detectChanges();
    await settle();
  }

  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function push(next: RemoteAccessStatusView): Promise<void> {
    status.set({ ...next, revision: (status()?.revision ?? 0) + 1 });
    await settle();
  }

  const q = <T extends Element = HTMLElement>(testId: string) =>
    element.querySelector<T & Element>(`[data-testid="${testId}"]`);
  const text = () => element.textContent ?? '';
  const statusLine = () => q('remote-access-status-line')?.textContent?.trim();
  const switchInput = () => q<HTMLInputElement>('remote-access-switch') as HTMLInputElement;
  const mock = (name: string) => store[name] as jest.Mock;

  async function toggle(checked: boolean): Promise<void> {
    const input = switchInput();
    input.checked = checked;
    input.dispatchEvent(new Event('change'));
    await settle();
  }

  async function clickTestId(testId: string): Promise<void> {
    q<HTMLButtonElement>(testId)?.click();
    await settle();
  }

  afterEach(() => {
    fixture?.destroy();
    element?.remove();
    TestBed.resetTestingModule();
  });

  it('reads the status on open, shows L0 and then L1 with Try again', async () => {
    await mount(null, 'loading');
    expect(mock('refresh')).toHaveBeenCalledTimes(1);
    expect(statusLine()).toBe('Loading remote access status...');
    expect(switchInput().disabled).toBe(true);
    load.set('error');
    await settle();
    expect(text()).toContain('Could not read the remote access status.');
    await clickTestId('remote-access-retry');
    expect(mock('refresh')).toHaveBeenCalledTimes(2);
  });

  it('shows S0 with the switch off and no Devices row', async () => {
    await mount(offStatus());
    expect(statusLine()).toBe('Off. Nothing is listening for remote devices.');
    expect(switchInput().checked).toBe(false);
    expect(switchInput().getAttribute('role')).toBe('switch');
    expect(q('remote-access-devices')).toBeNull();
  });

  it('turns on at once with the UI-local Starting state', async () => {
    await mount(offStatus());
    let finish: () => void = () => undefined;
    mock('enable').mockImplementation(() => new Promise((resolve) => (finish = () => resolve({ ok: true }))));
    await toggle(true);
    expect(mock('enable')).toHaveBeenCalledTimes(1);
    expect(statusLine()).toBe('Starting. Checking Tailscale and your tailnet address...');
    expect(q('remote-access-status')?.getAttribute('aria-busy')).toBe('true');
    finish();
    await push(makeStatus());
    expect(statusLine()).toBe('Tailscale is ready.');
  });

  it('shows S11 with the configured port after a failed enable', async () => {
    await mount(offStatus({ ports: { local: 51999, tailnet: 8443 } }));
    mock('enable').mockResolvedValue({ ok: false, cause: { kind: 'port-in-use', port: 51999 } });
    await toggle(true);
    expect(q('remote-access-port-in-use')?.textContent).toContain(
      'Port 51999 is in use. Remote access did not start.',
    );
    expect(switchInput().checked).toBe(false);
  });

  it('always confirms a switch off, also with zero devices, and keeps the switch on meanwhile (S13)', async () => {
    await mount(makeStatus());
    await toggle(false);
    expect(mock('disable')).not.toHaveBeenCalled();
    expect(switchInput().checked).toBe(true);
    expect(text()).toContain('Turning off remote access signs out all paired devices.');
    expect(text()).toContain(
      'Quitting keeps tailnet devices paired. Browsers paired through ‘This computer only’ must pair again.',
    );
    expect(switchInput().getAttribute('aria-describedby')).toContain('remote-access-off-confirm');
    await clickTestId('remote-access-off-confirm-button');
    expect(mock('disable')).toHaveBeenCalledTimes(1);
  });

  it('shows the S3 address, the Devices row and opens the pairing panel', async () => {
    await mount(makeStatus({ counts: { connectedSockets: 1, pairedDevices: 2 } }));
    expect(q('remote-access-status-badge')?.textContent).toContain('Available on your tailnet');
    expect(q('remote-access-tailnet-url')?.textContent).toBe('https://my-laptop.tail1234.ts.net:8443');
    expect(q('remote-access-loopback-url')?.textContent).toBe('http://127.0.0.1:51901');
    expect(q('remote-access-device-counts')?.textContent?.trim()).toBe('2 paired, 1 connected now.');
    expect(q('remote-access-device-counts')?.closest('[role="status"], [aria-live]')).toBeNull();
    await clickTestId('remote-access-copy-tailnet-url');
    expect(copy).toHaveBeenCalledWith('https://my-laptop.tail1234.ts.net:8443');
    expect(q('remote-access-copy-tailnet-url')?.textContent).toContain('Copied');

    await clickTestId('remote-access-pair-device');
    expect(q('remote-access-pairing-panel')).not.toBeNull();
    expect(q('remote-access-pair-device')).toBeNull();
    expect(mock('createPairingCode')).toHaveBeenCalledTimes(1);
  });

  it('shows Resume pairing and the pause line during a pause', async () => {
    await mount(makeStatus({ pause: { resumesAt: Date.now() + 600_000 } }));
    expect(q('remote-access-pause-line')?.textContent).toContain('Pairing is paused until');
    await clickTestId('remote-access-resume-pairing');
    expect(mock('resumePairing')).toHaveBeenCalledTimes(1);
  });

  it('shows "Suspended" for the host S10 shape: local-only, paused, no tailnet URL (S10)', async () => {
    await mount(suspendedStatus());
    expect(q('remote-access-status-badge')?.textContent).toContain('Suspended');
    expect(statusLine()).toBe('New connections are paused. Existing connections stay open.');
    expect(q('remote-access-s10')).not.toBeNull();
    expect(q('remote-access-tailnet-block')).toBeNull();
    expect(q('remote-access-manual-steps')).toBeNull();
    expect(q('remote-access-devices')).not.toBeNull();
  });

  describe('S13 with an open pairing panel (R-P1-02)', () => {
    const okCode = {
      ok: true as const,
      code: DUMMY_CODE,
      expiresAt: Date.now() + 300_000,
      kind: 'tailnet' as const,
      url: 'https://my-laptop.tail1234.ts.net:8443/pair',
    };

    it.each(['cancel', 'escape'])('keeps the code and makes no RPC when the user leaves S13 with %s', async (how) => {
      await mount(makeStatus());
      mock('createPairingCode').mockResolvedValue(okCode);
      await clickTestId('remote-access-pair-device');
      await settle();
      expect(q('remote-access-pairing-code')?.textContent).toBe(DUMMY_CODE);
      await toggle(false);
      expect(q('remote-access-pairing-panel')).not.toBeNull();
      expect(mock('cancelPairingCode')).not.toHaveBeenCalled();
      if (how === 'cancel') {
        await clickTestId('remote-access-off-cancel-button');
      } else {
        q('remote-access-off-confirm')
          ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await settle();
      }
      expect(q('remote-access-off-confirm')).toBeNull();
      expect(q('remote-access-pairing-code')?.textContent).toBe(DUMMY_CODE);
      expect(mock('createPairingCode')).toHaveBeenCalledTimes(1);
      expect(mock('cancelPairingCode')).not.toHaveBeenCalled();
    });
  });

  it('offers one Resume action while the panel shows P6 and closes P6 when the pause ends', async () => {
    await mount(makeStatus({ pause: { resumesAt: Date.now() + 600_000 } }));
    mock('createPairingCode').mockResolvedValue({ ok: false, reason: 'paused' });
    await clickTestId('remote-access-pair-device');
    await settle();
    expect(q('remote-access-pairing-panel')?.getAttribute('data-phase')).toBe('paused');
    expect(q('remote-access-pair-resume')).not.toBeNull();
    expect(q('remote-access-resume-pairing')).toBeNull();
    await push(makeStatus({ pause: null }));
    await settle();
    expect(q('remote-access-pairing-panel')).toBeNull();
    expect(q('remote-access-pair-device')).not.toBeNull();
  });

  it('signs out all devices only after the confirm, with success after the save (S14)', async () => {
    await mount(makeStatus());
    await clickTestId('remote-access-sign-out');
    expect(text()).toContain('Sign out all devices?');
    expect(mock('signOutAllDevices')).not.toHaveBeenCalled();
    await clickTestId('remote-access-sign-out-confirm-button');
    expect(mock('signOutAllDevices')).toHaveBeenCalledWith(false);
    expect(q('remote-access-signed-out-done')?.textContent).toContain('All devices were signed out.');
  });

  it.each<[TailscaleState, string]>([
    ['not-installed', 'Install or update Tailscale to 1.52 or later.'],
    ['version-too-old', 'Install or update Tailscale to 1.52 or later.'],
    ['not-running', 'Start Tailscale on this computer.'],
    ['logged-out', 'Sign in to Tailscale on this computer.'],
    ['needs-machine-auth', 'Approve this computer in the Tailscale admin console.'],
    ['permission-denied', 'Allow your account to control Tailscale. Run this in a terminal:'],
    ['https-disabled', 'Turn on HTTPS certificates in the Tailscale admin console.'],
    ['unknown', 'Check that Tailscale works, or set it up by hand with the steps below.'],
  ])('shows the manual steps for %s with the command after step 1 and no off command', async (reason, fix) => {
    await mount(
      makeStatus({
        state: 'local-only',
        mode: null,
        urls: { tailnet: null, loopback: 'http://127.0.0.1:51901' },
        tailscale: { state: reason, version: null, consentUrl: null },
      }),
    );
    const fixStep = q('remote-access-step-fix');
    const commandStep = q('remote-access-step-command');
    expect(fixStep?.textContent).toContain(fix);
    expect(commandStep?.textContent).toContain('tailscale serve --bg --https=8443 http://127.0.0.1:51901');
    expect(fixStep?.compareDocumentPosition(commandStep as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(q('remote-access-command-off')).toBeNull();
    expect(q('remote-access-download-link') !== null).toBe(
      reason === 'not-installed' || reason === 'version-too-old',
    );
    if (reason === 'permission-denied') {
      expect(q('remote-access-command-operator')?.textContent).toBe('sudo tailscale set --operator=$USER');
    }
    expect(q('remote-access-devices')).not.toBeNull();
  });

  it('validates the tailnet address and confirms its canonical form with exclusive use (R-P1-29)', async () => {
    await mount(
      makeStatus({
        state: 'local-only',
        mode: null,
        tailscale: { state: 'not-running', version: null, consentUrl: null },
      }),
    );
    const input = q<HTMLInputElement>('remote-access-address-input') as HTMLInputElement;
    const exclusive = q<HTMLInputElement>('remote-access-exclusive') as HTMLInputElement;
    const confirmButton = q<HTMLButtonElement>('remote-access-confirm-address') as HTMLButtonElement;
    expect(text()).toContain('Enter the tailnet address to allow remote browsers.');

    input.value = 'https://100.64.0.1:8443';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(q('remote-access-address-error')?.textContent).toContain('Use the Tailscale name, not an IP address.');
    expect(exclusive.disabled).toBe(true);

    input.value = 'https://my-laptop.tail1234.ts.net:443';
    input.dispatchEvent(new Event('input'));
    await settle();
    expect(q('remote-access-canonical')?.textContent).toContain('Ptah will use: https://my-laptop.tail1234.ts.net');
    expect(q('remote-access-exclusive-text')?.textContent).toContain(
      'Port 443 on my-laptop.tail1234.ts.net serves only Ptah.',
    );
    expect(exclusive.disabled).toBe(false);
    expect(confirmButton.disabled).toBe(true);

    exclusive.checked = true;
    exclusive.dispatchEvent(new Event('change'));
    await settle();
    expect(confirmButton.disabled).toBe(false);

    // Any edit unchecks the box.
    input.value = 'https://my-laptop.tail1234.ts.net:8443';
    input.dispatchEvent(new Event('input'));
    await settle();
    expect(exclusive.checked).toBe(false);
    exclusive.checked = true;
    exclusive.dispatchEvent(new Event('change'));
    await settle();

    await clickTestId('remote-access-confirm-address');
    expect(mock('setManualOrigin')).toHaveBeenCalledWith('https://my-laptop.tail1234.ts.net:8443', true);
  });

  it('keeps S8 inspection-only: status command, no removal command', async () => {
    await mount(
      makeStatus({
        state: 'exposure-unresolved',
        exposure: { tailnetPort: 8443, localPort: 51901, whileOff: false },
      }),
    );
    const alert = q('remote-access-s8');
    expect(alert?.textContent).toContain('Unresolved exposure: tailnet port 8443 may still forward to this computer');
    expect(q('remote-access-command-serve-status')?.textContent).toBe('tailscale serve status');
    expect(q('remote-access-command-off')).toBeNull();
    expect(alert?.textContent).toContain('Ptah shows no removal command here');
    expect(q('remote-access-recheck')).toBeNull();
  });

  describe('removal recheck (S5R)', () => {
    const manual = () =>
      makeStatus({
        mode: 'manual',
        manual: {
          origin: 'https://my-laptop.tail1234.ts.net:8443',
          exclusiveConfirmed: true,
          discovered: null,
          serveCommand: null,
        },
      });

    it('shows no off command before a recheck', async () => {
      await mount(manual());
      expect(statusLine()).toBe('Using the address you confirmed.');
      expect(text()).toContain('To remove the mapping you added, check it first.');
      expect(q('remote-access-command-off')).toBeNull();
    });

    it('shows the off command for a matching recheck (R1) and clears it on a later push', async () => {
      await mount(manual());
      mock('recheckManualMapping').mockResolvedValue({
        result: 'match',
        port: 8443,
        target: 'http://127.0.0.1:51901',
        revision: 1,
        offCommand: 'tailscale serve --bg --https=8443 http://127.0.0.1:51901 off',
      });
      await clickTestId('remote-access-recheck');
      expect(q('remote-access-recheck-match')?.textContent).toContain(
        'port 8443 forwards only to http://127.0.0.1:51901',
      );
      expect(q('remote-access-command-off')?.textContent).toBe(
        'tailscale serve --bg --https=8443 http://127.0.0.1:51901 off',
      );
      await push(manual());
      expect(q('remote-access-command-off')).toBeNull();
    });

    it('shows the off command for an unreadable status only after the user check (R2)', async () => {
      await mount(manual());
      mock('recheckManualMapping').mockResolvedValue({
        result: 'unreadable',
        port: 8443,
        target: 'http://127.0.0.1:51901',
        revision: 1,
        inspectCommand: 'tailscale serve status',
      });
      await clickTestId('remote-access-recheck');
      expect(q('remote-access-command-off')).toBeNull();
      const box = q<HTMLInputElement>('remote-access-recheck-confirm') as HTMLInputElement;
      box.checked = true;
      box.dispatchEvent(new Event('change'));
      await settle();
      expect(mock('confirmManualMappingTarget')).toHaveBeenCalledWith(8443, 'http://127.0.0.1:51901', 1);
      expect(q('remote-access-command-off')?.textContent).toBe('OFF-CMD');
    });

    it('shows no off command for a changed target (R3)', async () => {
      await mount(manual());
      mock('recheckManualMapping').mockResolvedValue({
        result: 'changed',
        port: 8443,
        inspectCommand: 'tailscale serve status',
      });
      await clickTestId('remote-access-recheck');
      expect(q('remote-access-recheck-changed')?.textContent).toContain('The mapping changed. Check it in Tailscale.');
      expect(q('remote-access-command-off')).toBeNull();
    });

    it('ignores a recheck reply that arrives after a newer status (plan 4.9.4)', async () => {
      await mount(manual());
      let reply: (value: unknown) => void = () => undefined;
      mock('recheckManualMapping').mockImplementation(() => new Promise((resolve) => (reply = resolve)));
      await clickTestId('remote-access-recheck');
      await push(manual());
      reply({
        result: 'match',
        port: 8443,
        target: 'http://127.0.0.1:51901',
        revision: 1,
        offCommand: 'tailscale serve --bg --https=8443 http://127.0.0.1:51901 off',
      });
      await settle();
      expect(q('remote-access-recheck-match')).toBeNull();
      expect(q('remote-access-command-off')).toBeNull();
    });

    it('shows no removal command when a conflict push arrives during the recheck', async () => {
      await mount(manual());
      let reply: (value: unknown) => void = () => undefined;
      mock('recheckManualMapping').mockImplementation(() => new Promise((resolve) => (reply = resolve)));
      await clickTestId('remote-access-recheck');
      await push(
        makeStatus({
          state: 'local-only',
          mode: 'manual',
          conflict: { port: 8443 },
          urls: { tailnet: null, loopback: 'http://127.0.0.1:51901' },
          manual: manual().manual,
        }),
      );
      reply({
        result: 'match',
        port: 8443,
        target: 'http://127.0.0.1:51901',
        revision: 1,
        offCommand: 'tailscale serve --bg --https=8443 http://127.0.0.1:51901 off',
      });
      await settle();
      expect(q('remote-access-s10c')).not.toBeNull();
      expect(q('remote-access-command-off')).toBeNull();
    });

    it.each([
      ['change', 'remote-access-change-address', 'change-address'],
      ['withdraw', 'remote-access-withdraw', 'withdraw'],
      ['clear', 'remote-access-clear-address', 'clear-address'],
    ])('returns focus to the %s opener on Cancel and on Escape (design 3.7)', async (_kind, opener, key) => {
      await mount(manual());
      for (const how of ['cancel', 'escape']) {
        q<HTMLButtonElement>(opener)?.focus();
        await clickTestId(opener);
        const group = element.querySelector('[data-testid="remote-access-address-actions"] ptah-inline-confirm');
        expect(group).not.toBeNull();
        if (how === 'cancel') {
          (group?.querySelectorAll('button')[1] as HTMLButtonElement).click();
        } else {
          group?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        }
        await settle();
        expect(document.activeElement?.getAttribute('data-focus-key')).toBe(key);
      }
    });

    it('focuses the address field after "Change and sign out"', async () => {
      await mount(manual());
      await clickTestId('remote-access-change-address');
      await clickTestId('remote-access-change-confirm-button');
      await settle();
      expect(document.activeElement?.getAttribute('data-testid')).toBe('remote-access-address-input');
    });

    it('withdraws the confirmation only after the sign-out warning (S5C)', async () => {
      await mount(manual());
      await clickTestId('remote-access-withdraw');
      expect(text()).toContain(
        'Withdrawing this confirmation signs out all paired devices and stops tailnet access.',
      );
      expect(mock('setManualOrigin')).not.toHaveBeenCalled();
      await clickTestId('remote-access-withdraw-confirm-button');
      expect(mock('setManualOrigin')).toHaveBeenCalledWith('https://my-laptop.tail1234.ts.net:8443', false);
    });
  });

  it.each(['cancel', 'escape'])('returns focus to "Sign out all devices" on %s and after the sign-out (design 3.7)', async (how) => {
    await mount(makeStatus());
    q<HTMLButtonElement>('remote-access-sign-out')?.focus();
    await clickTestId('remote-access-sign-out');
    const group = q('remote-access-sign-out-confirm');
    if (how === 'cancel') {
      (group?.querySelectorAll('button')[1] as HTMLButtonElement).click();
    } else {
      group?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }
    await settle();
    expect(document.activeElement?.getAttribute('data-focus-key')).toBe('sign-out');

    await clickTestId('remote-access-sign-out');
    await clickTestId('remote-access-sign-out-confirm-button');
    await settle();
    expect(document.activeElement?.getAttribute('data-focus-key')).toBe('sign-out');
  });

  it('drops the exclusive-use check after a save, a withdrawal and a clear (R-P1-29, S4 → S5 → S5C)', async () => {
    const origin = 'https://my-laptop.tail1234.ts.net:8443';
    const unconfirmed = (manualOrigin: string | null) =>
      makeStatus({
        state: 'local-only',
        mode: null,
        urls: { tailnet: null, loopback: 'http://127.0.0.1:51901' },
        tailscale: { state: 'not-running', version: null, consentUrl: null },
        manual: { origin: manualOrigin, exclusiveConfirmed: false, discovered: null, serveCommand: null },
      });
    const confirmed = () =>
      makeStatus({
        mode: 'manual',
        manual: { origin, exclusiveConfirmed: true, discovered: null, serveCommand: null },
      });
    const input = () => q<HTMLInputElement>('remote-access-address-input') as HTMLInputElement;
    const exclusive = () => q<HTMLInputElement>('remote-access-exclusive') as HTMLInputElement;
    const confirmButton = () => q<HTMLButtonElement>('remote-access-confirm-address') as HTMLButtonElement;
    async function confirmAddress(): Promise<void> {
      input().value = origin;
      input().dispatchEvent(new Event('input'));
      await settle();
      exclusive().checked = true;
      exclusive().dispatchEvent(new Event('change'));
      await settle();
      await clickTestId('remote-access-confirm-address');
      await push(confirmed());
    }

    await mount(unconfirmed(null));
    await confirmAddress();
    expect(statusLine()).toBe('Using the address you confirmed.');

    // Withdraw: the address comes back from the host, the check does not.
    await clickTestId('remote-access-withdraw');
    await clickTestId('remote-access-withdraw-confirm-button');
    await push(unconfirmed(origin));
    expect(input().value).toBe(origin);
    expect(exclusive().checked).toBe(false);
    expect(confirmButton().disabled).toBe(true);

    // Clear: no draft and no check survive.
    await confirmAddress();
    await clickTestId('remote-access-clear-address');
    await clickTestId('remote-access-clear-confirm-button');
    await push(unconfirmed(null));
    expect(input().value).toBe('');
    expect(exclusive().checked).toBe(false);
    expect(confirmButton().disabled).toBe(true);
    expect(mock('setManualOrigin')).toHaveBeenCalledTimes(4);
  });

  it('shows S9C without steps and with the switch off', async () => {
    await mount(makeStatus({ state: 'blocked', blockedReason: 'root' }));
    expect(q('remote-access-s9c')?.textContent).toContain('Remote access cannot start as root. Run Ptah as a regular user.');
    expect(switchInput().checked).toBe(false);
    expect(q('remote-access-devices')).toBeNull();
  });

  it('disables the switch when both saves failed (S15C)', async () => {
    await mount(
      offStatus({
        storeError: {
          kind: 'signout-and-settings-not-saved',
          devicesPath: '/x/devices.json',
          settingsPath: '/x/settings.json',
        },
      }),
    );
    expect(q('remote-access-s15c')?.textContent).toContain('/x/devices.json');
    expect(switchInput().disabled).toBe(true);
  });

  it('replaces an unreadable store only after the S14R confirm', async () => {
    await mount(
      makeStatus({
        state: 'blocked',
        blockedReason: 'store-unreadable',
        storeError: { kind: 'devices-unreadable', path: '/x/devices.json' },
      }),
    );
    expect(q('remote-access-store-path')?.textContent).toBe('/x/devices.json');
    await clickTestId('remote-access-replace-store');
    expect(mock('signOutAllDevices')).not.toHaveBeenCalled();
    await clickTestId('remote-access-replace-confirm-button');
    expect(mock('signOutAllDevices')).toHaveBeenCalledWith(true);
  });

  it('shows the signed-out notice with its reason and lets the user dismiss it (S12)', async () => {
    await mount(
      makeStatus({
        state: 'local-only',
        conflict: { port: 8443 },
        urls: { tailnet: null, loopback: 'http://127.0.0.1:51901' },
        notice: { kind: 'devices-signed-out', reason: 'foreign-handler', at: 5 },
      }),
    );
    expect(q('remote-access-s10c')?.textContent).toContain('Something else is serving on port 8443');
    expect(q('remote-access-tailnet-block')).toBeNull();
    expect(q('remote-access-signed-out')?.textContent).toContain(
      'Devices were signed out: something else is serving on port 8443',
    );
    await clickTestId('remote-access-signed-out-dismiss');
    expect(q('remote-access-signed-out')).toBeNull();
  });

  it('opens the panel on P1H when a code is active after a reload', async () => {
    await mount(
      makeStatus({
        pairing: { state: 'active', kind: 'tailnet', expiresAt: Date.now() + 120_000, canceledBy: null, storePath: null },
      }),
    );
    expect(q('remote-access-pairing-panel')?.getAttribute('data-phase')).toBe('hidden');
    expect(mock('createPairingCode')).not.toHaveBeenCalled();
  });

  it('scopes the DS-9 danger pair and its edge to its own host', () => {
    const css = readFileSync(resolve(__dirname, 'remote-access-section.component.css'), 'utf8');
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((rule) => rule.trim()).filter(Boolean);
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      const selector = rule.slice(0, rule.indexOf('{'));
      if (selector.trim().startsWith('@media')) continue;
      expect(selector).toContain('ptah-remote-access-setting');
    }
    expect(css).toContain('--ptah-btn-danger-bg: oklch(50.54% 0.1905 27.52)');
    expect(css).toMatch(/\.btn-error \{\s*border-color: var\(--ptah-state-err\) !important;/);
  });
});
