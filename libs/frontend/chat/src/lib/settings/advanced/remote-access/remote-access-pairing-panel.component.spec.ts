import { Clipboard } from '@angular/cdk/clipboard';
import { signal, type WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type {
  RemoteAccessCreatePairingCodeResult,
  RemoteAccessStatusView,
} from '@ptah-extension/shared';
import { PTAH_CLOCK } from '@ptah-extension/ui';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { RemoteAccessPairingPanelComponent } from './remote-access-pairing-panel.component';
import { RemoteAccessStore, type PairingCodeEnded } from './remote-access.store';
import { DUMMY_CODE, fakeClock, makeStatus } from './testing/remote-access-status.fixture';

describe('RemoteAccessPairingPanelComponent (U2)', () => {
  const NOW = 1_800_000_000_000;
  const EXPIRES = NOW + 300_000;
  const URL = 'https://my-laptop.tail1234.ts.net:8443/pair';

  let fixture: ComponentFixture<RemoteAccessPairingPanelComponent>;
  let element: HTMLElement;
  let status: WritableSignal<RemoteAccessStatusView | null>;
  let ended: WritableSignal<PairingCodeEnded | null>;
  let createPairingCode: jest.Mock<
    Promise<RemoteAccessCreatePairingCodeResult | null>,
    ['loopback' | 'tailnet']
  >;
  let cancelPairingCode: jest.Mock<Promise<boolean>, []>;
  let resumePairing: jest.Mock<Promise<boolean>, []>;
  let refresh: jest.Mock<Promise<void>, []>;
  let copy: jest.Mock<boolean, [string]>;
  let announce: jest.Mock;
  let closed: jest.Mock;
  let canceled: jest.Mock;

  const okReply = (overrides: Partial<{ kind: 'tailnet' | 'loopback'; expiresAt: number }> = {}) => ({
    ok: true as const,
    code: DUMMY_CODE,
    expiresAt: overrides.expiresAt ?? EXPIRES,
    kind: overrides.kind ?? ('tailnet' as const),
    url: URL,
  });

  async function mount(
    reply: RemoteAccessCreatePairingCodeResult | null = okReply(),
    mode: 'create' | 'resume' = 'create',
    statusOverrides: Partial<RemoteAccessStatusView> = {},
  ): Promise<void> {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    status = signal<RemoteAccessStatusView | null>(
      makeStatus({ revision: 1, ...statusOverrides }),
    );
    ended = signal<PairingCodeEnded | null>(null);
    createPairingCode = jest.fn(async () => reply);
    cancelPairingCode = jest.fn(async () => true);
    resumePairing = jest.fn(async () => true);
    refresh = jest.fn(async () => undefined);
    copy = jest.fn((_text: string) => true);
    announce = jest.fn();
    TestBed.configureTestingModule({
      imports: [RemoteAccessPairingPanelComponent],
      providers: [
        {
          provide: RemoteAccessStore,
          useValue: {
            status,
            pairingEnded: ended,
            lastPairedLabel: signal<string | null>(null),
            createPairingCode,
            cancelPairingCode,
            resumePairing,
            refresh,
          },
        },
        { provide: PTAH_CLOCK, useValue: fakeClock(NOW) },
        { provide: Clipboard, useValue: { copy } },
        { provide: SettingsSaveFeedbackService, useValue: { announce } },
      ],
    });
    fixture = TestBed.createComponent(RemoteAccessPairingPanelComponent);
    fixture.componentRef.setInput('mode', mode);
    closed = jest.fn();
    canceled = jest.fn();
    fixture.componentInstance.closed.subscribe(closed);
    fixture.componentInstance.canceledByPtah.subscribe(canceled);
    element = fixture.nativeElement as HTMLElement;
    document.body.appendChild(element);
    fixture.detectChanges();
    await settle();
    // A failed reply reads the host state once more before it settles.
    await settle();
  }

  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const phase = () =>
    element.querySelector('[data-testid="remote-access-pairing-panel"]')?.getAttribute('data-phase');
  const codeText = () => element.querySelector('[data-testid="remote-access-pairing-code"]')?.textContent;
  const click = (testId: string) =>
    element.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)?.click();

  async function push(next: Partial<RemoteAccessStatusView>): Promise<void> {
    const current = status();
    status.set(makeStatus({ ...current, ...next, revision: (current?.revision ?? 0) + 1 }));
    await settle();
  }

  afterEach(() => {
    fixture?.destroy();
    element?.remove();
    TestBed.resetTestingModule();
    jest.restoreAllMocks();
  });

  it('makes a code once, shows it with no copy action, and focuses the URL Copy button (P0 → P1)', async () => {
    await mount();
    expect(createPairingCode).toHaveBeenCalledTimes(1);
    expect(phase()).toBe('active');
    expect(codeText()).toBe(DUMMY_CODE);
    expect(element.textContent).toContain('On the other device, open this address and enter the code.');
    expect(
      element.querySelector('[data-testid="remote-access-pairing-code-row"]')?.getAttribute('aria-label'),
    ).toBe('Pairing code 7 K 3 M dash Q 9 X D');
    expect(element.textContent).toContain('Pairing code ready. It expires in 5 minutes.');
    const buttons = Array.from(element.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(buttons).not.toContain('Copy code');
    expect(document.activeElement?.getAttribute('data-testid')).toBe('remote-access-pair-url-copy');

    click('remote-access-pair-url-copy');
    await settle();
    expect(copy).toHaveBeenCalledWith(URL);
    expect(copy).not.toHaveBeenCalledWith(DUMMY_CODE);
    expect(announce).toHaveBeenCalledWith('Copied', 'status');
    expect(JSON.stringify(announce.mock.calls)).not.toContain(DUMMY_CODE);
  });

  it('marks the code as not selectable (design 4.1)', () => {
    const source = readFileSync(resolve(__dirname, 'remote-access-pairing-panel.component.ts'), 'utf8');
    expect(source).toMatch(/\.ra-code \{[^}]*user-select: none;/);
    expect(source).toMatch(/\.ra-code-row \{[^}]*user-select: none;/);
  });

  it('keeps the spelled code out of the selectable text: the row has only an accessible name (design 4.1)', async () => {
    await mount();
    const row = element.querySelector('[data-testid="remote-access-pairing-code-row"]') as HTMLElement;
    expect(row.classList).toContain('ra-code-row');
    expect(row.getAttribute('role')).toBe('img');
    expect(row.getAttribute('aria-label')).toBe('Pairing code 7 K 3 M dash Q 9 X D');
    // No sr-only text: the only text in the row is the hidden visual code.
    expect(row.textContent?.trim()).toBe(DUMMY_CODE);
    expect(element.textContent).not.toContain('Pairing code 7 K 3 M');
  });

  const activePairing = (expiresAt = EXPIRES) => ({
    pairing: { state: 'active' as const, kind: 'tailnet' as const, expiresAt, canceledBy: null, storePath: null },
  });

  it.each([
    ['check-unknown', { ok: false as const, reason: 'check-unknown' as const }],
    ['no reply', null],
  ])('shows P1H with Cancel code when a replacement fails (%s) and the old code stays active (R-P1-15)', async (_name, failure) => {
    await mount();
    await push(activePairing());
    createPairingCode.mockResolvedValueOnce(failure);
    click('remote-access-pair-new-code');
    await settle();
    await settle();
    if (failure === null) expect(refresh).toHaveBeenCalledTimes(1);
    expect(phase()).toBe('hidden');
    expect(element.textContent).not.toContain(DUMMY_CODE);
    expect(element.querySelector('[data-testid="remote-access-pair-close"]')).toBeNull();
    click('remote-access-pair-cancel-code');
    await settle();
    expect(cancelPairingCode).toHaveBeenCalledTimes(1);
  });

  it('never shows a code that ended while the create request was in flight (design 4.1)', async () => {
    let resolveCreate: (value: RemoteAccessCreatePairingCodeResult | null) => void = () => undefined;
    await mount(null);
    createPairingCode.mockImplementationOnce(
      () => new Promise((resolve) => (resolveCreate = resolve)),
    );
    click('remote-access-pair-try-again');
    await settle();
    expect(phase()).toBe('making');
    ended.set({ seq: 1, reason: 'consumed' });
    await push({
      pairing: { state: 'consumed', kind: 'tailnet', expiresAt: EXPIRES, canceledBy: null, storePath: null },
    });
    resolveCreate(okReply());
    await settle();
    await settle();
    expect(phase()).toBe('paired');
    expect(codeText()).toBeUndefined();
    expect(element.textContent).not.toContain(DUMMY_CODE);
  });

  it('keeps the new code when the late pushes of the replaced code arrive after the reply', async () => {
    await mount();
    await push(activePairing());
    createPairingCode.mockResolvedValueOnce(okReply({ expiresAt: EXPIRES + 60_000 }));
    click('remote-access-pair-new-code');
    await settle();
    await settle();
    expect(codeText()).toBe(DUMMY_CODE);
    ended.set({ seq: 1, reason: 'cancelled' });
    await push({
      pairing: { state: 'canceled', kind: 'tailnet', expiresAt: EXPIRES, canceledBy: 'replaced', storePath: null },
    });
    expect(phase()).toBe('active');
    expect(codeText()).toBe(DUMMY_CODE);
    await push(activePairing(EXPIRES + 60_000));
    expect(codeText()).toBe(DUMMY_CODE);
  });

  it('closes P6 when the host clears the pause elsewhere or it expires', async () => {
    await mount();
    await push({ pause: { resumesAt: NOW + 600_000 } });
    expect(phase()).toBe('paused');
    await push({ pause: null });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('shows the loopback variant with the local-only notes (P1L)', async () => {
    await mount(okReply({ kind: 'loopback' }));
    expect(element.textContent).toContain('This computer only');
    expect(element.textContent).toContain(
      'This code works only in a browser on this computer. To pair another device, set up the tailnet address first.',
    );
    expect(element.textContent).toContain(
      'A browser paired here must pair again after Ptah quits or remote access stops.',
    );
  });

  it('asks for the tailnet scope by default when a tailnet address exists (TASK_2026_2466_f5f4)', async () => {
    await mount();
    expect(createPairingCode).toHaveBeenCalledWith('tailnet');
  });

  it('asks for the loopback scope by default when no tailnet address exists (TASK_2026_2466_f5f4)', async () => {
    await mount(okReply({ kind: 'loopback' }), 'create', {
      urls: { tailnet: null, loopback: 'http://127.0.0.1:51901' },
    });
    expect(createPairingCode).toHaveBeenCalledWith('loopback');
  });

  it('hides the address switch when only one address is available (TASK_2026_2466_f5f4)', async () => {
    await mount(okReply({ kind: 'loopback' }), 'create', {
      urls: { tailnet: null, loopback: 'http://127.0.0.1:51901' },
    });
    expect(element.querySelector('[data-testid="remote-access-pair-scope-loopback"]')).toBeNull();
    expect(element.querySelector('[data-testid="remote-access-pair-scope-tailnet"]')).toBeNull();
  });

  it('switches to a new code for the other scope and shows only that code\'s own URL and instructions (TASK_2026_2466_f5f4)', async () => {
    await mount();
    expect(element.textContent).toContain('On the other device, open this address and enter the code.');
    expect(element.textContent).not.toContain('This computer only');
    expect(
      element.querySelector('[data-testid="remote-access-pair-scope-tailnet"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    const LOOPBACK_URL = 'http://127.0.0.1:51901';
    createPairingCode.mockResolvedValueOnce({
      ok: true,
      code: DUMMY_CODE,
      expiresAt: EXPIRES,
      kind: 'loopback',
      url: LOOPBACK_URL,
    });
    click('remote-access-pair-scope-loopback');
    await settle();

    expect(createPairingCode).toHaveBeenLastCalledWith('loopback');
    expect(element.textContent).toContain('This computer only');
    expect(element.textContent).not.toContain('On the other device, open this address and enter the code.');
    expect(element.querySelector('[data-testid="remote-access-pair-url"]')?.textContent).toBe(LOOPBACK_URL);
    expect(
      element.querySelector('[data-testid="remote-access-pair-scope-loopback"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('clears the code at once when the code is consumed and shows the paired device (P5)', async () => {
    await mount();
    ended.set({ seq: 1, reason: 'consumed' });
    await settle();
    expect(codeText()).toBeUndefined();
    expect(element.textContent).not.toContain(DUMMY_CODE);
    await push({
      pairing: { state: 'consumed', kind: 'tailnet', expiresAt: EXPIRES, canceledBy: null, storePath: null },
      lastPaired: { label: 'My phone' },
      counts: { connectedSockets: 1, pairedDevices: 1 },
    });
    expect(phase()).toBe('paired');
    expect(element.textContent).toContain('New device paired: My phone');
    expect(element.textContent).toContain('1 paired, 1 connected now.');
  });

  it('shows P1H when another code replaced the shown one', async () => {
    await mount();
    await push({
      pairing: { state: 'active', kind: 'tailnet', expiresAt: EXPIRES + 1_000, canceledBy: null, storePath: null },
    });
    expect(phase()).toBe('hidden');
    expect(element.textContent).not.toContain(DUMMY_CODE);
    expect(element.textContent).toContain('A code is active, but Ptah shows each code only once');
  });

  it('keeps the code on a status push for the same code', async () => {
    await mount();
    await push({
      pairing: { state: 'active', kind: 'tailnet', expiresAt: EXPIRES, canceledBy: null, storePath: null },
      counts: { connectedSockets: 0, pairedDevices: 3 },
    });
    expect(codeText()).toBe(DUMMY_CODE);
  });

  it('switches to the pause state and clears the code (P6)', async () => {
    await mount();
    await push({ pause: { resumesAt: NOW + 600_000 } });
    expect(phase()).toBe('paused');
    expect(element.textContent).not.toContain(DUMMY_CODE);
    click('remote-access-pair-resume');
    await settle();
    expect(resumePairing).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('reports a code canceled by Ptah to the parent (P10)', async () => {
    await mount();
    await push({
      pairing: { state: 'canceled', kind: 'tailnet', expiresAt: EXPIRES, canceledBy: 'trust-lost', storePath: null },
    });
    expect(canceled).toHaveBeenCalledTimes(1);
    expect(element.textContent).not.toContain(DUMMY_CODE);
  });

  it('clears the code when remote access stops', async () => {
    await mount();
    await push({ state: 'stopped', enabled: false });
    expect(canceled).toHaveBeenCalledTimes(1);
    expect(codeText()).toBeUndefined();
  });

  it('shows the device store path when the save fails (P8)', async () => {
    await mount();
    await push({
      pairing: { state: 'save-failed', kind: 'tailnet', expiresAt: EXPIRES, canceledBy: null, storePath: '/home/u/.ptah/devices.json' },
    });
    expect(phase()).toBe('save-failed');
    expect(element.textContent).toContain('Pairing failed: the device store cannot be written');
    expect(element.textContent).toContain('/home/u/.ptah/devices.json');
  });

  it.each([
    [{ ok: false as const, reason: 'not-exclusive' as const }, 'Ptah could not confirm that port 8443 serves only Ptah.'],
    [{ ok: false as const, reason: 'check-unknown' as const }, "Ptah could not read Tailscale's status, so it made no code"],
    [{ ok: false as const, reason: 'manual-unconfirmed' as const }, 'Confirm the tailnet address and that it serves only Ptah'],
    [
      { ok: false as const, reason: 'already-paired' as const },
      'One device is already paired. Sign out all devices first to pair a new one.',
    ],
    [{ ok: false as const, reason: 'not-running' as const }, 'Ptah could not make a code. Try again.'],
    [null, 'Ptah could not make a code. Try again.'],
  ])('shows P7 with the body for %j', async (reply, body) => {
    await mount(reply);
    expect(phase()).toBe('no-code');
    expect(element.textContent).toContain('No code was made');
    expect(element.querySelector('[data-testid="remote-access-pair-no-code-body"]')?.textContent).toContain(body);
    expect(document.activeElement?.getAttribute('data-testid')).toBe('remote-access-pair-try-again');
  });

  it('turns a paused create reply into P6', async () => {
    await mount({ ok: false, reason: 'paused' });
    expect(phase()).toBe('paused');
  });

  it('opens on P1H without making a code in resume mode', async () => {
    await mount(okReply(), 'resume');
    expect(createPairingCode).not.toHaveBeenCalled();
    expect(phase()).toBe('hidden');
    click('remote-access-pair-cancel-code');
    await settle();
    expect(cancelPairingCode).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('cancels the code on the host when the user cancels', async () => {
    await mount();
    click('remote-access-pair-cancel');
    await settle();
    expect(cancelPairingCode).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(element.textContent).not.toContain(DUMMY_CODE);
  });

  it('cancels a shown code when the panel is destroyed', async () => {
    await mount();
    fixture.destroy();
    expect(cancelPairingCode).toHaveBeenCalledTimes(1);
  });
});
