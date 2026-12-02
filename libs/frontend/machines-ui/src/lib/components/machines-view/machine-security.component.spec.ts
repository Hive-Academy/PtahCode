import { TestBed } from '@angular/core/testing';
import { RpcResult } from '@ptah-extension/core';
import {
  MESSAGE_TYPES,
  resolveMachineSecurityProfile,
  type MachineDraft,
  type MachineSecurityProfile,
  type MachineSecurityState,
  type MachineSummary,
  type MachinesProfileApplyResult,
  type MachinesProfileRemoveResult,
  type MachinesStatePayload,
  type MachinesStoragePreflightResult,
  type MachinesTunnelInstallResult,
} from '@ptah-extension/shared';
import { MachinesApi } from '../../services/machines-api';
import { MachinesFeed } from '../../services/machines-feed';
import {
  MachinesStore,
  type MachineSecurityViewModel,
} from '../../services/machines-store';
import {
  MachineOverviewComponent,
  machineRemovalMessage,
  type MachineRemovalNotice,
} from './machine-overview.component';
import { MachineSecurityComponent } from './machine-security.component';

const LAN: MachineSecurityProfile = { preset: 'trusted-lan', overrides: {} };
const REMOTE: MachineSecurityProfile = { preset: 'remote-vps', overrides: {} };
const FINGERPRINT = 'SHA256:abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const SAVED: MachineSecurityState = {
  revision: 1,
  profileState: 'configured',
  profile: REMOTE,
  pairing: 'paired',
  trust: 'verified',
  fingerprint: FINGERPRINT,
  tunnel: 'not-hardened',
  keyring: 'available',
  credentialStorage: 'keyring',
};
const FIRST: MachineSummary = {
  machineId: 'first',
  displayName: 'First',
  alias: 'first',
  state: 'offline',
  security: SAVED,
};
const SECOND: MachineSummary = {
  ...FIRST,
  machineId: 'second',
  alias: 'second',
  displayName: 'Second',
};
const VIEW: MachineSecurityViewModel = {
  machine: FIRST,
  revision: 1,
  profile: REMOTE,
  effectiveProfile: resolveMachineSecurityProfile(REMOTE),
  hostTrust: 'verified',
  fingerprint: FINGERPRINT,
  tunnelKey: 'not-hardened',
  cleanupOperationId: null,
  credentialStorage: { protection: 'keyring', keyring: 'available' },
  connectivity: 'offline',
  pairing: 'paired',
  currentGrant: null,
};

const ok = <T>(data: T) => new RpcResult(true, data);
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function button(host: HTMLElement, label: string): HTMLButtonElement {
  const match = Array.from(host.querySelectorAll('button')).find(
    (item) => item.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Missing button "${label}"`);
  return match;
}

function renderCard() {
  TestBed.configureTestingModule({ imports: [MachineSecurityComponent] });
  const fixture = TestBed.createComponent(MachineSecurityComponent);
  fixture.componentRef.setInput('security', VIEW);
  fixture.detectChanges();
  return { fixture, host: fixture.nativeElement as HTMLElement };
}

async function renderOverview(machine = FIRST) {
  const api = {
    list: jest.fn().mockResolvedValue(ok({ machines: [machine, SECOND] })),
    workspaces: jest.fn().mockResolvedValue(ok({ workspaces: [] })),
    profileApply: jest.fn(),
    hostKeyObserve: jest.fn(),
    storagePreflight: jest.fn(),
    remove: jest.fn(),
    draftCreate: jest.fn(),
    draftCancel: jest.fn().mockResolvedValue(ok({ status: 'not-needed' })),
    draftSave: jest.fn(),
    tunnelInstall: jest.fn(),
  };
  TestBed.configureTestingModule({
    imports: [MachineOverviewComponent],
    providers: [{ provide: MachinesApi, useValue: api }],
  });
  const store = TestBed.inject(MachinesStore);
  await store.loadMachines();
  const fixture = TestBed.createComponent(MachineOverviewComponent);
  fixture.componentRef.setInput('machine', machine);
  fixture.componentRef.setInput('banners', []);
  fixture.detectChanges();
  const feed = TestBed.inject(MachinesFeed);
  const push = (payload: MachinesStatePayload) =>
    feed.handleMessage({
      type: MESSAGE_TYPES.MACHINES_STATE,
      payload,
    });
  return {
    api,
    fixture,
    store,
    push,
    host: fixture.nativeElement as HTMLElement,
  };
}

describe('MachineSecurityComponent', () => {
  it('keeps host trust, tunnel, storage and connectivity independent of the current grant', () => {
    const { fixture, host } = renderCard();
    expect(host.textContent).toContain('Verified');
    expect(host.textContent).toContain('Not hardened');
    expect(host.textContent).toContain('OS keyring');
    expect(host.textContent).toContain('Offline');
    expect(host.textContent).toContain('Current grant unavailable.');

    fixture.componentRef.setInput('security', {
      ...VIEW,
      hostTrust: 'changed',
      tunnelKey: 'verified',
      connectivity: 'blocked',
      credentialStorage: { protection: 'plaintext', keyring: 'available' },
      currentGrant: [
        {
          workspaceId: 'ws_current',
          name: 'Current project',
          path: '/srv/current',
        },
      ],
    } satisfies MachineSecurityViewModel);
    fixture.detectChanges();

    expect(host.textContent).toContain('Host key changed');
    expect(host.textContent).toContain('Verified tunnel-only key');
    expect(host.textContent).toContain('Plaintext fallback');
    expect(host.textContent).toContain('Blocked');
    const grant = host.querySelector('[data-testid="machine-current-grant"]');
    expect(grant?.textContent).toContain('ws_current');
    expect(grant?.textContent).not.toContain('Selected workspaces only');
    expect(
      host.textContent?.match(/Saved — enforced in a later update/g),
    ).toHaveLength(4);
  });

  it('shows the rejected grant, actual compensation and exact revoke help only for its row', () => {
    const { fixture, host } = renderCard();
    fixture.componentRef.setInput('pairing', {
      machineId: FIRST.machineId,
      result: {
        status: 'rejected-grant',
        reason: 'workspace-mismatch',
        expectedWorkspaceIds: ['ws_expected'],
        grantedWorkspaceIds: ['ws_expected', 'ws_extra'],
        compensation: {
          remoteRevocation: { status: 'failed', tokenId: '012345ABCXYZ' },
          localCleanup: 'removed',
        },
      },
    });
    fixture.detectChanges();
    expect(host.textContent).toContain(
      'Returned workspaces · ws_expected, ws_extra',
    );
    expect(host.textContent).toContain('Worker grant revocation failed.');
    expect(host.textContent).toContain('The new local credential was removed.');
    expect(
      host
        .querySelector('[data-testid="copy-command-text"]')
        ?.textContent?.trim(),
    ).toBe("/opt/Ptah/resources/bin/ptah-worker grants revoke '012345ABCXYZ'");
    expect(
      host.querySelector('[data-testid="machine-current-grant"]')?.textContent,
    ).not.toContain('ws_extra');

    fixture.componentRef.setInput('security', { ...VIEW, machine: SECOND });
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="machine-pairing-compensation"]'),
    ).toBeNull();
  });

  it('shows confirmed revocation independently of failed local cleanup', () => {
    const { fixture, host } = renderCard();
    fixture.componentRef.setInput('pairing', {
      machineId: FIRST.machineId,
      result: {
        status: 'commit-failed',
        compensation: {
          remoteRevocation: { status: 'revoked' },
          localCleanup: 'failed',
        },
      },
    });
    fixture.detectChanges();
    expect(host.textContent).toContain(
      'The worker confirmed grant revocation.',
    );
    expect(host.textContent).toContain(
      'Local cleanup of the new credential failed.',
    );
    expect(host.querySelector('ptah-copy-command')).toBeNull();
  });

  it('shows manual revoke guidance in Machines without rendering an invalid ID', () => {
    const { fixture, host } = renderCard();
    const invalidId = 'unexpected-issued-id';
    fixture.componentRef.setInput('pairing', {
      machineId: FIRST.machineId,
      result: {
        status: 'commit-failed',
        compensation: {
          remoteRevocation: { status: 'failed', tokenId: invalidId },
          localCleanup: 'removed',
        },
      },
    });
    fixture.detectChanges();

    const cleanup = host.querySelector(
      '[data-testid="machine-pairing-compensation"]',
    );
    expect(cleanup?.textContent).toContain(
      'On the machine, list the worker grants',
    );
    expect(cleanup?.textContent).not.toContain(invalidId);
    expect(cleanup?.querySelector('ptah-copy-command')).toBeNull();
  });
});

describe('MachineOverview security mounts', () => {
  it('keeps keyring checks single-flight and focuses only the row that owns the result', async () => {
    const { api, fixture, host } = await renderOverview();
    const result = ok<MachinesStoragePreflightResult>({
      keyring: 'available',
      credentialStorage: 'keyring',
      decision: 'allowed',
    });
    let resolveFirst: (value: typeof result) => void = () => undefined;
    api.storagePreflight.mockReturnValueOnce(
      new Promise<typeof result>((resolve) => {
        resolveFirst = resolve;
      }),
    );
    const first = button(host, 'Check keyring again');
    first.click();
    first.click();
    fixture.detectChanges();
    expect(button(host, 'Checking keyring…').disabled).toBe(true);
    expect(api.storagePreflight).toHaveBeenCalledTimes(1);

    fixture.componentRef.setInput('machine', SECOND);
    fixture.detectChanges();
    const second = button(host, 'Check keyring again');
    second.focus();
    resolveFirst(result);
    await flush();
    fixture.detectChanges();
    expect(
      host.querySelector('[data-testid="machine-storage-result"]'),
    ).toBeNull();
    expect(document.activeElement).toBe(second);

    api.storagePreflight.mockResolvedValueOnce(result);
    second.click();
    await flush();
    fixture.detectChanges();
    expect(api.storagePreflight).toHaveBeenLastCalledWith({
      machineId: 'second',
      revision: 1,
    });
    expect(document.activeElement).toBe(
      host.querySelector('[data-testid="machine-storage-result"]'),
    );
  });

  it('shows a busy keyring refusal in Fix while a host-key read is pending', async () => {
    const { api, fixture, host, store } = await renderOverview();
    store.openSecurityFlow({ kind: 'fix', machineId: FIRST.machineId });
    fixture.detectChanges();
    const check = button(host, 'Check keyring again');
    api.hostKeyObserve.mockReturnValueOnce(new Promise(() => undefined));
    void store.observeSecurityHostKey();

    check.click();
    await flush();
    fixture.detectChanges();

    expect(host.textContent).toContain(
      'Another machine security action is in progress.',
    );
    expect(api.storagePreflight).not.toHaveBeenCalled();
  });

  it('requires fresh confirmation for LAN to Remote and shows reconnecting until the accepted push', async () => {
    const machine: MachineSummary = {
      ...FIRST,
      state: 'connected',
      security: { ...SAVED, profile: LAN, tunnel: 'normal' },
    };
    const { api, fixture, host, store, push } = await renderOverview(machine);
    button(host, 'Change profile').click();
    fixture.detectChanges();
    host
      .querySelector<HTMLInputElement>(
        'input[type="radio"][value="remote-vps"]',
      )
      ?.click();
    fixture.detectChanges();
    expect(store.securityEditorNeedsHostKey()).toBe(true);
    expect(button(host, 'Apply profile').disabled).toBe(true);
    expect(api.profileApply).not.toHaveBeenCalled();

    api.hostKeyObserve.mockResolvedValue(
      ok({
        status: 'observed',
        observationId: 'observation',
        endpoint: { host: 'first', port: 22 },
        fingerprint: FINGERPRINT,
      }),
    );
    button(host, 'Read host key').click();
    await flush();
    fixture.detectChanges();
    button(host, 'Confirm fingerprint').click();
    fixture.detectChanges();
    expect(button(host, 'Apply profile').disabled).toBe(false);

    const security = { ...SAVED, revision: 2 };
    api.profileApply.mockResolvedValue(
      ok<MachinesProfileApplyResult>({
        status: 'applied',
        machine: { ...FIRST, state: 'reconnecting', security },
      }),
    );
    button(host, 'Apply profile').click();
    await flush();
    fixture.detectChanges();
    expect(api.profileApply).toHaveBeenCalledWith({
      machineId: 'first',
      revision: 1,
      profile: REMOTE,
      observationId: 'observation',
    });
    expect(
      host.querySelector('header ptah-machine-status')?.textContent,
    ).toContain('Reconnecting');
    push({ machineId: 'first', state: 'connected', security });
    fixture.detectChanges();
    expect(
      host.querySelector('header ptah-machine-status')?.textContent,
    ).toContain('Connected');
  });

  it('offers local-only recovery when trust blocks remote removal and reports local and remote outcomes', async () => {
    const { api, fixture, host } = await renderOverview({
      ...FIRST,
      security: { ...SAVED, trust: 'changed', tunnel: 'verified' },
    });
    const removed = jest.fn<void, [MachineRemovalNotice]>();
    fixture.componentInstance.removed.subscribe(removed);
    fixture.componentRef.setInput('confirmingRemove', true);
    fixture.detectChanges();
    expect(document.activeElement).toBe(button(host, 'Cancel'));
    expect(
      host.querySelector<HTMLButtonElement>(
        '[data-testid="machine-remove-confirm-yes"]',
      )?.disabled,
    ).toBe(true);

    const outcome: MachinesProfileRemoveResult = {
      status: 'removed',
      hadCredential: true,
      revokeAttempted: false,
      revokedOnWorker: false,
      remoteRevocation: 'not-attempted',
      tunnelCleanup: { status: 'pending', operationId: 'cleanup' },
    };
    api.remove.mockResolvedValue(ok(outcome));
    button(host, 'Remove here, leave the line').click();
    await flush();
    fixture.detectChanges();

    expect(api.remove).toHaveBeenCalledTimes(1);
    expect(api.remove).toHaveBeenCalledWith({
      machineId: 'first',
      revision: 1,
      mode: 'local-only',
    });
    expect(removed).toHaveBeenCalledWith({
      machineId: 'first',
      name: 'First',
      outcome,
    });
    const notice = host.querySelector(
      '[data-testid="machine-removal-outcome"]',
    );
    expect(notice?.textContent).toContain('The local credential was deleted.');
    expect(notice?.textContent).toContain(
      'Worker grant revocation was not attempted.',
    );
    expect(notice?.textContent).toContain(
      'The tunnel-key line may still be authorized',
    );
  });

  it('keeps the row after pending cleanup and Escape returns focus to the invoking control', async () => {
    const { api, fixture, host, store } = await renderOverview();
    const cancel = jest.fn();
    fixture.componentInstance.cancelRemove.subscribe(cancel);
    fixture.componentRef.setInput('confirmingRemove', true);
    fixture.detectChanges();

    api.remove.mockResolvedValue(
      ok<MachinesProfileRemoveResult>({
        status: 'cleanup-pending',
        cleanup: { status: 'pending', operationId: 'cleanup' },
      }),
    );
    (
      host.querySelector(
        '[data-testid="machine-remove-confirm-yes"]',
      ) as HTMLButtonElement
    ).click();
    await flush();
    fixture.detectChanges();
    expect(store.machines().map((row) => row.machineId)).toContain('first');
    expect(button(host, 'Remove here, leave the line')).toBeTruthy();

    button(host, 'Cancel').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(
      host.querySelector('[data-testid="machine-actions"]'),
    );
  });

  it('promotes the verified Fix draft even when the saved row reports the same staged cleanup ID', async () => {
    const { api, fixture, host, push } = await renderOverview();
    const draft: MachineDraft = {
      alias: FIRST.alias,
      profile: REMOTE,
      draftId: 'draft',
      revision: 0,
      machineId: FIRST.machineId,
    };
    api.draftCreate.mockResolvedValue(ok(draft));
    api.tunnelInstall.mockResolvedValue(
      ok<MachinesTunnelInstallResult>({
        status: 'verified',
        operationId: 'stage',
        checks: {
          workerForward: true,
          shellDenied: true,
          commandDenied: true,
          subsystemDenied: true,
          reverseForwardDenied: true,
          otherDestinationDenied: true,
        },
      }),
    );
    button(host, 'Fix').click();
    fixture.detectChanges();
    button(host, 'Install tunnel key').click();
    await flush();
    push({
      machineId: FIRST.machineId,
      state: 'reconnecting',
      security: {
        ...SAVED,
        revision: 2,
        tunnel: 'cleanup-pending',
        cleanupOperationId: 'stage',
      },
    });
    fixture.detectChanges();
    expect(api.tunnelInstall).toHaveBeenCalledWith({
      draftId: 'draft',
      revision: 0,
    });
    expect(host.textContent).toContain(
      'Forwarding to other destinations is refused',
    );
    api.draftSave.mockResolvedValue(
      ok({ status: 'saved', draft: { ...draft, revision: 1 } }),
    );
    api.list.mockResolvedValue(
      ok({
        machines: [
          { ...FIRST, security: { ...SAVED, revision: 3, tunnel: 'verified' } },
          SECOND,
        ],
      }),
    );
    button(host, 'Finish Fix').click();
    await flush();
    fixture.detectChanges();
    expect(api.draftSave).toHaveBeenCalledWith({
      draftId: 'draft',
      revision: 0,
    });
    expect(host.textContent).toContain('Verified tunnel-only key');
  });

  it.each([
    [
      false,
      false,
      'not-attempted',
      'Worker grant revocation was not attempted.',
    ],
    [
      true,
      false,
      'unknown',
      'Worker grant revocation was attempted but could not be confirmed.',
    ],
    [true, true, 'revoked', 'The worker confirmed grant revocation.'],
  ] as const)(
    'reports revoke attempt %s and confirmation %s independently of local credential existence',
    (revokeAttempted, revokedOnWorker, remoteRevocation, message) => {
      const notice = machineRemovalMessage({
        machineId: 'first',
        name: 'First',
        outcome: {
          status: 'removed',
          hadCredential: false,
          revokeAttempted,
          revokedOnWorker,
          remoteRevocation,
          tunnelCleanup: { status: 'not-needed' },
        },
      });
      expect(notice).toContain('There was no local credential.');
      expect(notice).toContain(message);
    },
  );
});
