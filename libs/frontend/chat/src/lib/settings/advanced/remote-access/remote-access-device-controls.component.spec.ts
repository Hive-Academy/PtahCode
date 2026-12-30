import { ComponentFixture, TestBed } from '@angular/core/testing';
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
  ])('keeps Working for transport termination: %s', async (error) => {
    await create(capable);
    call.mockResolvedValue(rpcError(error));
    await click('device-turn-off');
    await click('device-action-confirm');
    expect(root().textContent).toContain('Working...');
    expect(root().querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps Working when the transport rejects', async () => {
    await create(capable);
    call.mockRejectedValue(new Error('transport ended'));
    await click('device-sign-out');
    await click('device-action-confirm');
    expect(root().textContent).toContain('Working...');
    expect(root().querySelector('[role="alert"]')).toBeNull();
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
