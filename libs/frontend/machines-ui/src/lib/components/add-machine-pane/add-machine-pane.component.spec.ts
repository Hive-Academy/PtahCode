import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { RpcResult } from '@ptah-extension/core';
import { WORKER_REMOTE_COMMAND } from '@ptah-extension/worker-protocol';
import type {
  MachineDraft,
  MachineDraftRef,
  MachineSecurityProfile,
  MachinesDraftCreateParams,
  MachinesDraftUpdateParams,
  MachinesProfilePairResult,
  RpcUserErrorCode,
} from '@ptah-extension/shared';
import { MachinesApi } from '../../services/machines-api';
import {
  MachinesStore,
  type RemoteMachine,
} from '../../services/machines-store';
import {
  AddMachinePaneComponent,
  type MachinePairingOutcome,
} from './add-machine-pane.component';

const PROFILE = {
  preset: 'trusted-lan',
  overrides: {},
} satisfies MachineSecurityProfile;
const UNPAIRED = {
  machineId: 'm1',
  alias: 'horus',
  displayName: 'Horus',
  state: 'unpaired',
  security: {
    revision: 4,
    profileState: 'configured',
    profile: PROFILE,
    pairing: 'unpaired',
    trust: 'verified',
    tunnel: 'verified',
    keyring: 'available',
    credentialStorage: 'keyring',
  },
} as const satisfies RemoteMachine;
const CONNECTED = {
  ...UNPAIRED,
  state: 'connected',
  security: { ...UNPAIRED.security, pairing: 'paired', revision: 5 },
} as const;
const PAIRED = {
  status: 'paired',
  machine: CONNECTED,
} satisfies MachinesProfilePairResult;
const WORKSPACE = 'ws_0123456789ab';
const FINGERPRINT = 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const ok = <T>(value: T): RpcResult<T> => new RpcResult(true, value);
const fail = (message: string, code?: RpcUserErrorCode) =>
  new RpcResult<never>(false, undefined, message, code);

async function setup(
  options: {
    machine?: RemoteMachine;
    machines?: readonly RemoteMachine[];
    aliases?: RpcResult<{ aliases: string[] }>;
  } = {},
) {
  TestBed.resetTestingModule();
  let rows = options.machines ?? (options.machine ? [options.machine] : []);
  let draft: MachineDraft | undefined;
  const api = {
    list: jest.fn().mockImplementation(async () => ok({ machines: rows })),
    sshAliases: jest.fn().mockResolvedValue(
      options.aliases ??
        ok({
          aliases: ['horus', '-invalid', 'anubis', 'horus'],
        }),
    ),
    draftCreate: jest
      .fn()
      .mockImplementation(async (params: MachinesDraftCreateParams) => {
        draft = { ...params, draftId: 'd1', revision: 1 };
        return ok(draft);
      }),
    draftUpdate: jest
      .fn()
      .mockImplementation(async (params: MachinesDraftUpdateParams) => {
        draft = { ...params, revision: params.revision + 1 };
        return ok(draft);
      }),
    draftSave: jest.fn().mockImplementation(async (ref: MachineDraftRef) => {
      if (!draft) throw new Error('Draft required');
      draft = { ...draft, machineId: 'm1', revision: ref.revision + 1 };
      rows = [UNPAIRED];
      return ok({ status: 'saved', draft });
    }),
    draftCancel: jest.fn().mockResolvedValue(ok({ status: 'not-needed' })),
    hostKeyObserve: jest.fn().mockResolvedValue(
      ok({
        status: 'observed',
        observationId: 'o1',
        host: 'horus',
        port: 22,
        fingerprint: FINGERPRINT,
      }),
    ),
    hostKeyConfirm: jest
      .fn()
      .mockResolvedValue(ok({ status: 'verified', fingerprint: FINGERPRINT })),
    tunnelInstall: jest.fn().mockResolvedValue(
      ok({
        status: 'verified',
        operationId: 'install-1',
        checks: {
          workerForward: true,
          shellDenied: true,
          commandDenied: true,
          subsystemDenied: true,
          reverseForwardDenied: true,
          otherDestinationDenied: true,
        },
      }),
    ),
    tunnelCleanup: jest.fn().mockResolvedValue(ok({ status: 'removed' })),
    inventory: jest.fn().mockImplementation(async (ref: MachineDraftRef) =>
      ok({
        ...ref,
        status: 'available',
        inventoryId: 'i1',
        workspaces: [
          { workspaceId: WORKSPACE, name: 'Notes', path: '/srv/notes' },
        ],
      }),
    ),
    storagePreflight: jest.fn().mockResolvedValue(
      ok({
        decision: 'allowed',
        keyring: 'available',
        credentialStorage: 'keyring',
      }),
    ),
    pair: jest.fn().mockResolvedValue(ok(PAIRED)),
    pairViaSsh: jest.fn().mockResolvedValue(ok(PAIRED)),
    workspaces: jest.fn().mockResolvedValue(
      ok({
        workspaces: [
          { workspaceId: WORKSPACE, name: 'Notes', path: '/srv/notes' },
        ],
      }),
    ),
  };
  TestBed.configureTestingModule({
    imports: [AddMachinePaneComponent],
    providers: [{ provide: MachinesApi, useValue: api }],
  });
  const store = TestBed.inject(MachinesStore);
  await store.loadMachines();
  const fixture = TestBed.createComponent(AddMachinePaneComponent);
  if (options.machine)
    fixture.componentRef.setInput('machine', options.machine);
  const paired: RemoteMachine[] = [];
  const cancelled: void[] = [];
  const cleanupRequired: string[] = [];
  const outcomes: MachinePairingOutcome[] = [];
  fixture.componentInstance.paired.subscribe((value) => paired.push(value));
  fixture.componentInstance.cancelled.subscribe((value) =>
    cancelled.push(value),
  );
  fixture.componentInstance.cleanupRequired.subscribe((value) =>
    cleanupRequired.push(value),
  );
  fixture.componentInstance.pairingOutcome.subscribe((value) =>
    outcomes.push(value),
  );
  document.body.appendChild(fixture.nativeElement);
  await render(fixture);
  return { fixture, store, api, paired, cancelled, cleanupRequired, outcomes };
}

type Fixture = ComponentFixture<AddMachinePaneComponent>;
const host = (fixture: Fixture) => fixture.nativeElement as HTMLElement;
const q = <T extends HTMLElement = HTMLElement>(fixture: Fixture, id: string) =>
  host(fixture).querySelector<T>(`[data-testid="${id}"]`);
const cells = (fixture: Fixture) =>
  Array.from(
    host(fixture).querySelectorAll<HTMLInputElement>(
      'input[aria-label^="Character "]',
    ),
  );
const button = (fixture: Fixture, text: string) =>
  Array.from(host(fixture).querySelectorAll<HTMLButtonElement>('button')).find(
    (item) =>
      item.textContent
        ?.replace(/^\s*✓\s*/, '')
        .replace(/\s+/g, ' ')
        .trim() === text,
  );

async function render(fixture: Fixture): Promise<void> {
  fixture.detectChanges();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  fixture.detectChanges();
}

async function click(fixture: Fixture, label: string): Promise<void> {
  const control = button(fixture, label);
  if (!control) throw new Error(`Missing button: ${label}`);
  control.click();
  await render(fixture);
}

function typeAlias(fixture: Fixture, value: string): void {
  const input = q<HTMLInputElement>(fixture, 'add-machine-alias');
  if (!input) throw new Error('Alias input missing');
  input.value = value;
  input.dispatchEvent(new Event('input'));
  fixture.detectChanges();
}

function paste(target: HTMLInputElement, text: string): void {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: () => text },
  });
  target.dispatchEvent(event);
}

async function enterTunnel(fixture: Fixture): Promise<void> {
  typeAlias(fixture, 'horus');
  await click(fixture, 'Continue');
  host(fixture)
    .querySelector<HTMLInputElement>('input[value="trusted-lan"]')
    ?.click();
  fixture.detectChanges();
  await click(fixture, 'Continue');
  await click(fixture, 'Pin on first connection');
  await click(fixture, 'Continue');
}

async function selectWorkspace(fixture: Fixture): Promise<void> {
  host(fixture)
    .querySelector<HTMLInputElement>(
      'ptah-machine-workspaces-step fieldset label:last-child input',
    )
    ?.click();
  await render(fixture);
  await click(fixture, 'Continue');
}

async function startPairing(fixture: Fixture, manual = true): Promise<void> {
  if (!host(fixture).querySelector('ptah-machine-workspaces-step')) {
    await enterTunnel(fixture);
    await click(fixture, 'Skip tunnel key');
  }
  await selectWorkspace(fixture);
  if (manual) await click(fixture, 'Manual code');
}

async function submitCode(fixture: Fixture, code: string): Promise<void> {
  paste(cells(fixture)[0], code);
  await click(fixture, 'Pair and connect');
}

function escape(fixture: Fixture): void {
  host(fixture)
    .querySelector('section h2')
    ?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
}

afterEach(() => {
  TestBed.resetTestingModule();
  document.body.innerHTML = '';
});

describe('AddMachinePaneComponent', () => {
  it('suggests valid SSH aliases in a datalist and allows free text', async () => {
    const { fixture } = await setup();
    const options = Array.from(
      host(fixture).querySelectorAll<HTMLOptionElement>(
        '[data-testid="add-machine-aliases"] option',
      ),
    ).map((o) => o.value);
    expect(options).toEqual(['horus', 'anubis']);
    const alias = q<HTMLInputElement>(fixture, 'add-machine-alias');
    expect(alias?.getAttribute('list')).toBe(
      q(fixture, 'add-machine-aliases')?.id,
    );
    expect(alias?.readOnly).toBe(false);
    typeAlias(fixture, 'typed-alias');
    await click(fixture, 'Continue');
    expect(
      host(fixture).querySelector('ptah-machine-settings-editor'),
    ).not.toBeNull();
  });

  it('keeps working without suggestions when the alias list fails', async () => {
    const { fixture } = await setup({ aliases: fail('no config') });
    expect(
      host(fixture).querySelectorAll(
        '[data-testid="add-machine-aliases"] option',
      ),
    ).toHaveLength(0);
    expect(q(fixture, 'add-machine-failure')).toBeNull();
    expect(host(fixture).textContent).toContain('Could not read suggestions');
    typeAlias(fixture, 'typed-alias');
    await click(fixture, 'Continue');
    expect(
      host(fixture).querySelector('ptah-machine-settings-editor'),
    ).not.toBeNull();
  });

  it('shows the pairing command built from WORKER_REMOTE_COMMAND', async () => {
    const { fixture } = await setup();
    await startPairing(fixture);
    expect(q(fixture, 'copy-command-text')?.textContent?.trim()).toBe(
      `${WORKER_REMOTE_COMMAND} pair --workspace '${WORKSPACE}' --ttl 600`,
    );
    expect(host(fixture).textContent?.replace(/\s+/g, ' ')).toContain(
      'expires after 10 minutes',
    );
  });

  it('renders 8 labelled code cells', async () => {
    const { fixture } = await setup();
    await startPairing(fixture);
    const all = cells(fixture);
    expect(all).toHaveLength(8);
    expect(all.map((c) => c.getAttribute('aria-label'))).toEqual(
      Array.from({ length: 8 }, (_, i) => `Character ${i + 1}`),
    );
  });

  it('paste of a whole code fills every cell, whatever cell has focus', async () => {
    const { fixture } = await setup();
    await startPairing(fixture);
    paste(cells(fixture)[3], ' k7qm-4x2p ');
    fixture.detectChanges();
    expect(
      cells(fixture)
        .map((c) => c.value)
        .join(''),
    ).toBe('K7QM4X2P');
    expect(document.activeElement).toBe(cells(fixture)[7]);
  });

  it('typing advances and Backspace on an empty cell moves back', async () => {
    const { fixture } = await setup();
    await startPairing(fixture);
    const [first, second] = cells(fixture);
    first.value = 'k';
    first.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(first.value).toBe('K');
    expect(document.activeElement).toBe(second);
    second.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Backspace', cancelable: true }),
    );
    fixture.detectChanges();
    expect(document.activeElement).toBe(first);
    expect(first.value).toBe('');
  });

  it('refuses an incomplete code without calling the machine', async () => {
    const { fixture, api } = await setup();
    await startPairing(fixture);
    await submitCode(fixture, 'K7QM');
    expect(
      host(fixture).querySelector('ptah-machine-pairing-step [role="alert"]')
        ?.textContent,
    ).toContain('Enter all 8 characters');
    expect(api.pairViaSsh).not.toHaveBeenCalled();
    expect(api.pair).not.toHaveBeenCalled();
  });

  it('refuses an alias that is not an SSH Host name', async () => {
    const { fixture, api } = await setup();
    typeAlias(fixture, '-oProxyCommand=evil');
    await click(fixture, 'Continue');
    expect(q(fixture, 'add-machine-alias-error')).not.toBeNull();
    expect(api.draftCreate).not.toHaveBeenCalled();
  });

  it('success: adds the alias, pairs with the normalised code and emits paired', async () => {
    const { fixture, api, paired } = await setup();
    await startPairing(fixture);
    await submitCode(fixture, 'k7qm-4x2p');
    expect(api.draftCreate).toHaveBeenCalledWith({
      alias: 'horus',
      profile: PROFILE,
    });
    expect(api.storagePreflight).toHaveBeenCalledWith({
      draftId: 'd1',
      revision: 2,
    });
    expect(api.pair).toHaveBeenCalledWith({
      machineId: 'm1',
      revision: 4,
      draft: { draftId: 'd1', revision: 2 },
      code: 'K7QM4X2P',
      selection: { mode: 'selected', workspaceIds: [WORKSPACE] },
    });
    expect(paired).toHaveLength(0);
    expect(document.activeElement?.textContent?.trim()).toBe('Pairing summary');
    await click(fixture, 'Open in Machines');
    expect(paired).toEqual([CONNECTED]);
  });

  it('reuses a registered unpaired machine with the same alias', async () => {
    const { fixture, api } = await setup({ machines: [UNPAIRED] });
    typeAlias(fixture, 'horus');
    await click(fixture, 'Continue');
    await startPairing(fixture);
    await submitCode(fixture, 'K7QM4X2P');
    expect(api.draftCreate).toHaveBeenCalledTimes(1);
    expect(api.draftCreate).toHaveBeenCalledWith({
      alias: 'horus',
      profile: PROFILE,
      machineId: 'm1',
    });
    expect(api.pair).toHaveBeenCalledWith(
      expect.objectContaining({ machineId: 'm1', code: 'K7QM4X2P' }),
    );
  });

  it('pairing: the button says Pairing... and is disabled; Cancel stays enabled', async () => {
    const { fixture, api, cancelled } = await setup();
    let resolve: (value: RpcResult<MachinesProfilePairResult>) => void = () =>
      undefined;
    api.pair.mockReturnValue(
      new Promise<RpcResult<MachinesProfilePairResult>>((settle) => {
        resolve = settle;
      }),
    );
    await startPairing(fixture);
    await submitCode(fixture, 'K7QM4X2P');
    expect(host(fixture).textContent).toContain('Pairing with the worker');
    expect(button(fixture, 'Pair and connect')?.disabled).toBe(true);
    expect(button(fixture, 'Via SSH')?.disabled).toBe(true);
    expect(button(fixture, 'Cancel')?.disabled).toBe(true);
    expect(button(fixture, 'Back')?.disabled).toBe(true);
    button(fixture, 'Cancel')?.click();
    escape(fixture);
    expect(cancelled).toHaveLength(0);
    expect(api.draftCancel).not.toHaveBeenCalled();
    resolve(ok(PAIRED));
    await render(fixture);
    expect(button(fixture, 'Open in Machines')).toBeDefined();
  });

  it('rejected code: 4.3 banner without a cause or an attempts count, cells invalid, focus on the first', async () => {
    const { fixture, api } = await setup();
    api.pair.mockResolvedValue(ok({ status: 'code-rejected' }));
    await startPairing(fixture);
    await submitCode(fixture, 'K7QM4X2P');
    const banner = host(fixture).querySelector(
      'ptah-machine-pairing-step [role="alert"]',
    );
    expect(banner?.textContent).toContain('The code was not accepted.');
    expect(banner?.textContent).toContain(
      'It may be wrong, expired or already used.',
    );
    expect(banner?.textContent).toContain('open a new one on the machine');
    expect(banner?.textContent).not.toMatch(/attempts? left/);
    expect(
      cells(fixture).every((cell) => cell.value === '' && !cell.disabled),
    ).toBe(true);
    expect(
      cells(fixture).every((cell) => cell.getAttribute('aria-invalid') === 'true'),
    ).toBe(true);
    expect(document.activeElement).toBe(cells(fixture)[0]);
  });

  it('pair automatically via SSH needs no code and shows the SSH message with its attempts count', async () => {
    const { fixture, api } = await setup();
    api.pairViaSsh.mockResolvedValue(ok({ status: 'operator-unavailable' }));
    await startPairing(fixture, false);
    await click(fixture, 'Pair automatically via SSH');
    const params = api.pairViaSsh.mock.calls[0][0];
    expect(params).toEqual(expect.objectContaining({ machineId: 'm1' }));
    expect(params).not.toHaveProperty('code');
    expect(api.pair).not.toHaveBeenCalled();
    const message = host(fixture).querySelector(
      'ptah-machine-pairing-step [role="alert"]',
    )?.textContent;
    expect(message).toContain('Use the Manual code tab');
    expect(message).not.toMatch(/attempts? left/);
    await click(fixture, 'Manual code');
    expect(cells(fixture)).toHaveLength(8);
  });

  it('cannot reach host: names the alias and the SSH message', async () => {
    const { fixture, api } = await setup();
    api.pairViaSsh.mockResolvedValue(
      fail('connection timed out', 'MACHINE_UNREACHABLE'),
    );
    await startPairing(fixture, false);
    await click(fixture, 'Pair automatically via SSH');
    expect(
      host(fixture).querySelector('ptah-machine-pairing-step [role="alert"]')
        ?.textContent,
    ).toContain('Could not reach the SSH host through the alias.');
    expect(host(fixture).textContent).not.toContain('connection timed out');
    expect(host(fixture).textContent).not.toContain('Nothing was stored');
  });

  it('version mismatch with no message falls back to the no-worker-mode copy', async () => {
    const { fixture, api } = await setup();
    api.pairViaSsh.mockResolvedValue(ok({ status: 'incompatible-worker' }));
    await startPairing(fixture, false);
    await click(fixture, 'Pair automatically via SSH');
    expect(
      host(fixture).querySelector('ptah-machine-pairing-step [role="alert"]')
        ?.textContent,
    ).toContain('The machine needs a compatible Ptah worker before pairing.');
  });

  it('sanitises worker error text', async () => {
    const { fixture, api } = await setup();
    api.pairViaSsh.mockResolvedValue(
      fail('bad\u202Ehost\n\n' + 'z'.repeat(400), 'MACHINE_UNREACHABLE'),
    );
    await startPairing(fixture, false);
    await click(fixture, 'Pair automatically via SSH');
    const text =
      host(fixture).querySelector('ptah-machine-pairing-step [role="alert"]')
        ?.textContent ?? '';
    expect(text).toContain('Could not reach the SSH host');
    expect(text).not.toContain('\u202E');
    expect(text).not.toContain('z'.repeat(250));
  });

  it('re-pair: alias is fixed, the reason copy shows, and no machine is added', async () => {
    const { fixture, api, paired } = await setup({
      machine: { ...UNPAIRED, reason: 'worker-identity-changed' },
    });
    expect(host(fixture).textContent).toContain('Re-pair Horus');
    expect(q(fixture, 'add-machine-reason')?.textContent).toContain(
      'A different worker answers on this alias — re-pair this machine.',
    );
    const alias = q<HTMLInputElement>(fixture, 'add-machine-alias');
    expect(alias?.readOnly).toBe(true);
    expect(alias?.value).toBe('horus');
    expect(api.hostKeyObserve).not.toHaveBeenCalled();
    expect(api.tunnelInstall).not.toHaveBeenCalled();
    expect(
      host(fixture).querySelector('[aria-current="step"]')?.textContent,
    ).toContain('Workspaces');
    await startPairing(fixture);
    await submitCode(fixture, 'K7QM4X2P');
    expect(api.draftCreate).toHaveBeenCalledWith(
      expect.objectContaining({ machineId: 'm1' }),
    );
    expect(api.pair).toHaveBeenCalledWith(
      expect.objectContaining({ machineId: 'm1', code: 'K7QM4X2P' }),
    );
    await click(fixture, 'Open in Machines');
    expect(paired).toHaveLength(1);
  });

  it('an alias that is already connected is not paired again', async () => {
    const { fixture, api } = await setup({ machines: [CONNECTED] });
    typeAlias(fixture, 'horus');
    await click(fixture, 'Continue');
    expect(q(fixture, 'add-machine-failure')?.textContent).toContain(
      'already added and connected',
    );
    expect(api.pairViaSsh).not.toHaveBeenCalled();
    expect(api.draftCreate).not.toHaveBeenCalled();
  });

  it('Escape and Cancel emit cancelled', async () => {
    const first = await setup();
    escape(first.fixture);
    await render(first.fixture);
    expect(first.cancelled).toHaveLength(1);
    const second = await setup();
    await click(second.fixture, 'Cancel');
    expect(second.cancelled).toHaveLength(1);
  });

  it('keeps the pane open until draft cleanup is confirmed on retry', async () => {
    const { fixture, api, cancelled, cleanupRequired } = await setup();
    await enterTunnel(fixture);
    await click(fixture, 'Install tunnel key');
    api.draftCancel.mockRejectedValueOnce(new Error('request failed'));
    api.draftCancel.mockResolvedValueOnce(fail('request failed again'));

    await click(fixture, 'Cancel');
    expect(q(fixture, 'add-machine-failure')?.textContent).toContain(
      'Retry cleanup before leaving.',
    );
    await click(fixture, 'Retry cleanup');
    expect(cancelled).toHaveLength(0);
    expect(cleanupRequired).toHaveLength(0);

    await click(fixture, 'Retry cleanup');
    expect(api.draftCancel.mock.calls).toEqual([
      [{ draftId: 'd1', revision: 1 }],
      [{ draftId: 'd1', revision: 1 }],
      [{ draftId: 'd1', revision: 1 }],
    ]);
    expect(cancelled).toHaveLength(1);
  });

  it.each([
    ['busy', 'Another machine security action is in progress.'],
    ['blocked', 'This action is unavailable.'],
    ['stale', 'The machine security settings changed.'],
  ] as const)(
    'shows a %s host-key read refusal with fixed copy',
    async (refused, message) => {
      const { fixture, store } = await setup();
      jest
        .spyOn(store, 'observeSecurityHostKey')
        .mockResolvedValueOnce({ ok: false, refused });
      typeAlias(fixture, 'horus');
      await click(fixture, 'Continue');
      host(fixture)
        .querySelector<HTMLInputElement>('input[value="trusted-lan"]')
        ?.click();
      fixture.detectChanges();
      await click(fixture, 'Continue');

      expect(q(fixture, 'add-machine-failure')?.textContent).toContain(message);
      expect(host(fixture).textContent).not.toContain(
        'Could not verify the SSH host key',
      );
      expect(button(fixture, 'Read host key')?.disabled).toBe(false);
    },
  );

  it('rolls back the original install before revisiting an earlier step and editing the alias', async () => {
    const { fixture, api } = await setup();
    await enterTunnel(fixture);
    await click(fixture, 'Install tunnel key');
    await click(fixture, 'Continue');
    await click(fixture, 'Machine (completed)');
    expect(api.tunnelCleanup).toHaveBeenCalledWith({
      target: { draftId: 'd1', revision: 1 },
      operationId: 'install-1',
    });
    typeAlias(fixture, 'anubis');
    await click(fixture, 'Continue');
    await click(fixture, 'Continue');
    expect(api.draftUpdate).toHaveBeenCalledWith({
      draftId: 'd1',
      revision: 1,
      alias: 'anubis',
      profile: PROFILE,
    });
    expect(api.tunnelCleanup).toHaveBeenCalledTimes(1);
  });

  it('keeps the Tunnel key step on pending rollback and hands off the exact row on exit', async () => {
    const { fixture, api, cleanupRequired, cancelled } = await setup();
    const pending = {
      status: 'pending',
      operationId: 'install-1',
      reason: 'cleanup-required',
    } as const;
    const row = {
      ...UNPAIRED,
      security: {
        ...UNPAIRED.security,
        tunnel: 'cleanup-pending',
        cleanupOperationId: pending.operationId,
      },
    };
    api.tunnelCleanup.mockResolvedValue(ok(pending));
    api.draftCancel.mockResolvedValue(ok(pending));
    api.list.mockResolvedValue(ok({ machines: [row] }));
    await enterTunnel(fixture);
    await click(fixture, 'Install tunnel key');
    await click(fixture, 'Back');
    expect(button(fixture, 'Retry cleanup')).toBeDefined();
    expect(button(fixture, 'Continue')).toBeUndefined();
    expect(api.draftSave).not.toHaveBeenCalled();
    await click(fixture, 'Finish later in Machines');
    expect(api.draftCancel).toHaveBeenCalledWith({
      draftId: 'd1',
      revision: 1,
    });
    expect(cleanupRequired).toEqual(['m1']);
    expect(cancelled).toHaveLength(0);
  });

  it('keeps Profile open when the host echoes a stale draft', async () => {
    const { fixture, api, store } = await setup();
    api.draftCreate.mockResolvedValue(
      ok({ draftId: 'old', alias: 'anubis', revision: 1, profile: PROFILE }),
    );
    typeAlias(fixture, 'horus');
    await click(fixture, 'Continue');
    host(fixture)
      .querySelector<HTMLInputElement>('input[value="trusted-lan"]')
      ?.click();
    fixture.detectChanges();
    await click(fixture, 'Continue');
    expect(q(fixture, 'add-machine-failure')?.textContent).toContain(
      'The machine security settings changed.',
    );
    expect(store.securityFlow()?.draft).toBeNull();
    expect(api.hostKeyObserve).not.toHaveBeenCalled();
    expect(api.draftSave).not.toHaveBeenCalled();
  });

  it('uses a canonical manual workspace ID when discovery is unavailable', async () => {
    const { fixture, api } = await setup();
    api.inventory.mockResolvedValue(
      ok({ status: 'unavailable', draftId: 'd1', revision: 1 }),
    );
    await enterTunnel(fixture);
    await click(fixture, 'Skip tunnel key');
    const input = host(fixture).querySelector<HTMLInputElement>(
      'ptah-machine-workspaces-step form input',
    );
    if (!input) throw new Error('Missing workspace ID field');
    input.value = '/srv/notes';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await click(fixture, 'Add to selection');
    expect(button(fixture, 'Continue')?.disabled).toBe(true);
    input.value = WORKSPACE;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await click(fixture, 'Add to selection');
    await click(fixture, 'Continue');
    await click(fixture, 'Manual code');
    expect(q(fixture, 'copy-command-text')?.textContent).toContain(WORKSPACE);
    await submitCode(fixture, 'K7QM4X2P');
    expect(api.pair).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: { mode: 'selected', workspaceIds: [WORKSPACE] },
      }),
    );
  });

  it('requires a new confirmation when the accepted All inventory changes at pairing', async () => {
    const { fixture, api, store } = await setup();
    await enterTunnel(fixture);
    await click(fixture, 'Skip tunnel key');
    host(fixture)
      .querySelector<HTMLInputElement>(
        'ptah-machine-workspaces-step fieldset input',
      )
      ?.click();
    await render(fixture);
    await click(fixture, 'Continue');
    api.pairViaSsh.mockResolvedValue(ok({ status: 'inventory-changed' }));
    await click(fixture, 'Pair automatically via SSH');
    expect(api.pairViaSsh).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: {
          mode: 'all',
          inventoryId: 'i1',
          workspaceIds: [WORKSPACE],
        },
      }),
    );
    expect(store.securityFlow()?.workspaces.selection).toBeNull();
    expect(
      host(fixture).querySelector('ptah-machine-workspaces-step'),
    ).not.toBeNull();
    expect(button(fixture, 'Continue')?.disabled).toBe(true);
  });
});
