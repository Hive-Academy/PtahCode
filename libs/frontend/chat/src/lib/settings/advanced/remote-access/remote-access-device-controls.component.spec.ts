import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { PtahInlineConfirmComponent } from '@ptah-extension/ui';
import {
  ClaudeRpcService,
  VSCodeService,
  type WebviewConfig,
} from '@ptah-extension/core';
import { rpcError, rpcSuccess } from '@ptah-extension/core/testing';
import { RemoteAccessDeviceControlsComponent } from './remote-access-device-controls.component';

const capable = {
  v: 2,
  permissionCeiling: 'yolo',
  alwaysAllow: true,
  unavailable: [],
} as const;
const degraded = {
  incomplete: true,
  permissionCeiling: 'auto-edit',
  alwaysAllow: false,
} as const;

describe('RemoteAccessDeviceControlsComponent', () => {
  let fixture: ComponentFixture<RemoteAccessDeviceControlsComponent>;
  let call: jest.Mock;
  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const button = (id: string): HTMLButtonElement => {
    const element = root().querySelector<HTMLButtonElement>(
      `[data-testid="${id}"]`,
    );
    if (!element) throw new Error(`Missing button: ${id}`);
    return element;
  };
  const click = async (id: string): Promise<void> => {
    button(id).click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  async function create(
    snapshot: WebviewConfig['remoteCapabilities'],
  ): Promise<void> {
    call = jest.fn().mockResolvedValue(rpcSuccess({ ok: true }));
    TestBed.configureTestingModule({
      imports: [RemoteAccessDeviceControlsComponent],
      providers: [{ provide: ClaudeRpcService, useValue: { call } }],
    });
    const vscode = TestBed.inject(VSCodeService);
    jest.spyOn(vscode, 'isRemoteClient', 'get').mockReturnValue(true);
    jest.spyOn(vscode, 'remoteCapabilities', 'get').mockReturnValue(snapshot);
    fixture = TestBed.createComponent(RemoteAccessDeviceControlsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
  }
  afterEach(() => {
    fixture?.destroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([
    ['device-sign-out', 'remoteAccess:signOutAllDevices'],
    ['device-turn-off', 'remoteAccess:disable'],
  ])(
    'requires confirmation for %s and sends only its method with empty params',
    async (id, method) => {
      await create(capable);
      expect(call).not.toHaveBeenCalled();
      button(id).focus();
      await click(id);
      expect(call).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(button('device-action-cancel'));
      await click('device-action-cancel');
      expect(call).not.toHaveBeenCalled();
      await click(id);
      await click('device-action-confirm');
      expect(call.mock.calls).toEqual([[method, {}]]);
      expect(root().textContent).toContain('Working...');
      expect(root().querySelector('[role="alert"]')).toBeNull();
    },
  );

  it.each([
    [
      'device-sign-out',
      'Sign out all devices?',
      'Each device shows the pairing page and needs a new code. This device is signed out too.',
      'Sign out all devices',
    ],
    [
      'device-turn-off',
      'Turning off remote access signs out all paired devices.',
      'This device loses its connection, and remote access must be turned on again in Ptah on the computer.',
      'Turn off and sign out',
    ],
  ])(
    'uses device confirmation copy for %s',
    async (id, title, detail, label) => {
      await create(capable);
      await click(id);
      const confirm = fixture.debugElement.query(
        By.directive(PtahInlineConfirmComponent),
      ).componentInstance as PtahInlineConfirmComponent;
      expect(confirm.message()).toBe(title);
      expect(confirm.detail()).toBe(detail);
      if (id === 'device-turn-off') {
        expect(confirm.message() + ' ' + confirm.detail()).toBe(
          'Turning off remote access signs out all paired devices. This device loses its connection, and remote access must be turned on again in Ptah on the computer.',
        );
      }
      expect(button('device-action-confirm').textContent?.trim()).toBe(label);
      expect(root().textContent).toContain(detail);
      expect(root().textContent).not.toContain(
        'Quitting keeps tailnet devices paired',
      );
      expect(root().textContent).not.toContain(
        'A pairing code that is still active',
      );
    },
  );

  it.each([
    degraded,
    undefined,
    {
      ...capable,
      unavailable: [
        { method: 'remoteAccess:disable', reason: 'desktop-admin' },
      ],
    },
    {
      ...capable,
      unavailable: [
        { method: 'remoteAccess:signOutAllDevices', reason: 'desktop-admin' },
      ],
    },
  ] as WebviewConfig['remoteCapabilities'][])(
    'shows only the hint without both capabilities: %j',
    async (snapshot) => {
      await create(snapshot);
      expect(
        root().querySelector('[data-testid="remote-access-remote-hint"]'),
      ).not.toBeNull();
      expect(root().querySelector('button')).toBeNull();
      expect(call).not.toHaveBeenCalled();
    },
  );

  it.each([
    'Remote connection lost',
    'RPC timeout: remoteAccess:disable',
    'RPC aborted: remoteAccess:disable',
    'thrown',
  ])('recovers after ten seconds when transport fails: %s', async (error) => {
    await create(capable);
    await click('device-turn-off');
    jest.useFakeTimers();
    if (error === 'thrown')
      call.mockRejectedValue(new Error('transport ended'));
    else call.mockResolvedValue(rpcError(error));
    button('device-action-confirm').click();
    await Promise.resolve();
    fixture.detectChanges();
    jest.advanceTimersByTime(9_999);
    fixture.detectChanges();
    expect(root().textContent).toContain('Working...');
    expect(button('device-turn-off').disabled).toBe(true);
    expect(root().querySelector('[role="alert"]')).toBeNull();
    jest.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(root().textContent).not.toContain('Working...');
    expect(root().querySelector('[role="alert"]')?.textContent?.trim()).toBe(
      'The host could not complete the request. Try again.',
    );
    expect(
      root().querySelector('[data-testid="device-action-confirm"]'),
    ).toBeNull();
    expect(button('device-turn-off').disabled).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    button('device-sign-out').click();
    fixture.detectChanges();
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });

  it('clears the transport failure timer on destroy', async () => {
    await create(capable);
    await click('device-turn-off');
    jest.useFakeTimers();
    call.mockResolvedValue(rpcError('Remote connection lost'));
    button('device-action-confirm').click();
    await Promise.resolve();
    jest.advanceTimersByTime(100);
    expect(jest.getTimerCount()).toBe(1);
    fixture.destroy();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not schedule a timer when a transport rejects after destroy', async () => {
    await create(capable);
    await click('device-turn-off');
    jest.useFakeTimers();
    let reject!: (error: Error) => void;
    call.mockReturnValue(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    button('device-action-confirm').click();
    fixture.destroy();
    jest.advanceTimersByTime(100);
    reject(new Error('transport ended'));
    await Promise.resolve();
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([
    rpcError('private host detail'),
    rpcSuccess({ ok: false, cause: 'signout-not-saved' }),
  ])('shows only fixed text for an explicit refusal', async (result) => {
    await create(capable);
    call.mockResolvedValue(result);
    await click('device-turn-off');
    await click('device-action-confirm');
    expect(root().querySelector('[role="alert"]')?.textContent?.trim()).toBe(
      'The host could not complete the request. Try again.',
    );
    expect(root().textContent).not.toContain('private host detail');
    expect(root().textContent).not.toContain('Working...');
  });

  it('ignores repeated confirmations and cancel while the host is working', async () => {
    await create(capable);
    call.mockReturnValue(new Promise(() => undefined));
    await click('device-sign-out');
    button('device-action-confirm').click();
    fixture.detectChanges();
    button('device-action-confirm').click();
    button('device-action-cancel').click();
    fixture.detectChanges();
    expect(call.mock.calls).toEqual([['remoteAccess:signOutAllDevices', {}]]);
    expect(root().textContent).toContain('Working...');
  });
});
