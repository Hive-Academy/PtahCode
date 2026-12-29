import { signal, type Signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { resolveMachineSecurityProfile } from '@ptah-extension/shared';
import {
  MachinesStore,
  type MachineSecurityViewModel,
  type MachinesError,
  type RemoteMachine,
} from '../../services/machines-store';
import { MachineListComponent } from './machine-list.component';

const HORUS: RemoteMachine = {
  machineId: 'm1',
  alias: 'horus',
  displayName: 'Horus',
  state: 'connected',
  versions: {
    local: { ptahVersion: '0.1.70', protocol: { min: 3, max: 3 } },
    remote: { ptahVersion: '0.1.70', protocol: { min: 3, max: 3 } },
  },
};
const ANUBIS: RemoteMachine = {
  machineId: 'm2',
  alias: 'anubis',
  displayName: 'Anubis',
  state: 'reconnecting',
  lastSeenAt: 88_000,
};
const CHAPPIE: RemoteMachine = {
  machineId: 'm3',
  alias: 'chappie',
  displayName: 'Chappie',
  state: 'version-mismatch',
};

function render(
  inputs: Partial<{
    machines: readonly RemoteMachine[];
    selectedId: string | null;
    loading: boolean;
    error: MachinesError | null;
    now: number;
  }> = {},
  store: {
    machineSecurity: (
      machineId: string,
    ) => Signal<MachineSecurityViewModel | null>;
  } = { machineSecurity: () => signal(null) },
): ComponentFixture<MachineListComponent> {
  TestBed.configureTestingModule({
    imports: [MachineListComponent],
    providers: [{ provide: MachinesStore, useValue: store }],
  });
  const fixture = TestBed.createComponent(MachineListComponent);
  fixture.componentRef.setInput('machines', inputs.machines ?? []);
  for (const [key, value] of Object.entries(inputs)) {
    if (key !== 'machines') fixture.componentRef.setInput(key, value);
  }
  fixture.detectChanges();
  return fixture;
}

const el = (fixture: ComponentFixture<MachineListComponent>) =>
  fixture.nativeElement as HTMLElement;
const rows = (fixture: ComponentFixture<MachineListComponent>) =>
  Array.from(
    el(fixture).querySelectorAll<HTMLButtonElement>(
      '[data-testid="machine-row"]',
    ),
  );
const search = (fixture: ComponentFixture<MachineListComponent>) =>
  el(fixture).querySelector<HTMLInputElement>(
    '[data-testid="machine-list-search"]',
  )!;
const type = (
  fixture: ComponentFixture<MachineListComponent>,
  text: string,
) => {
  const input = search(fixture);
  input.value = text;
  input.dispatchEvent(new Event('input'));
  fixture.detectChanges();
};

describe('MachineListComponent', () => {
  it('empty: says so, and the pane has no add control or footer', () => {
    const fixture = render();
    expect(el(fixture).textContent).toContain('No machines yet.');
    expect(el(fixture).textContent).not.toContain(
      'This machine stays in Chat.',
    );
    expect(
      el(fixture).querySelector('[data-testid="machine-list-add"]'),
    ).toBeNull();
  });

  it('loading: announces a busy status with three skeleton rows', () => {
    const host = el(render({ loading: true }));
    const status = host.querySelector('[data-testid="machine-list-loading"]');
    expect(status?.getAttribute('role')).toBe('status');
    expect(status?.getAttribute('aria-busy')).toBe('true');
    expect(status?.querySelectorAll('.skeleton')).toHaveLength(3);
  });

  it('error: shows the sanitised message and a retry', () => {
    const fixture = render({
      error: { message: 'boom‮', code: 'MACHINE_UNREACHABLE' },
    });
    const retries: void[] = [];
    fixture.componentInstance.retryLoad.subscribe(() =>
      retries.push(undefined),
    );
    const alert = el(fixture).querySelector(
      '[data-testid="machine-list-error"]',
    );
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('boom');
    expect(alert?.textContent).not.toContain('‮');
    el(fixture)
      .querySelector<HTMLButtonElement>('[data-testid="machine-list-retry"]')
      ?.click();
    expect(retries).toHaveLength(1);
  });

  it('lists machines as listbox options with a name line and a state · last-seen line', () => {
    const fixture = render({
      machines: [HORUS, ANUBIS, CHAPPIE],
      selectedId: 'm1',
      now: 100_000,
    });
    const listbox = el(fixture).querySelector('[role="listbox"]');
    expect(listbox?.getAttribute('aria-label')).toBe('Machine list');
    const [horus, anubis, chappie] = rows(fixture);
    expect(horus.textContent).toContain('Horus');
    // The prototype row shows the name only; the alias stays in the detail.
    expect(horus.textContent).not.toContain('horus');
    expect(horus.textContent).toContain('Connected');
    expect(horus.textContent).not.toContain('ptah 0.1.70');
    expect(anubis.textContent).toContain('Reconnecting');
    expect(
      anubis.querySelector('[data-testid="machine-row-meta"]')?.textContent,
    ).toContain('12 s ago');
    expect(chappie.textContent).toContain('Version mismatch');
    expect(chappie.textContent).not.toContain('Not connected');
    expect(
      el(fixture).querySelector('[data-testid="machine-list-add"]'),
    ).toBeNull();
  });

  it('marks the selected row and keeps one Tab stop', () => {
    const fixture = render({ machines: [HORUS, ANUBIS], selectedId: 'm2' });
    const [horus, anubis] = rows(fixture);
    expect(anubis.getAttribute('aria-current')).toBe('true');
    expect(horus.getAttribute('aria-current')).toBeNull();
    expect(anubis.getAttribute('aria-selected')).toBe('true');
    expect(horus.getAttribute('aria-selected')).toBe('false');
    expect(anubis.getAttribute('tabindex')).toBe('0');
    expect(horus.getAttribute('tabindex')).toBe('-1');
  });

  it('moves focus with arrow keys and selects on click', () => {
    const fixture = render({ machines: [HORUS, ANUBIS, CHAPPIE] });
    const picked: string[] = [];
    fixture.componentInstance.selected.subscribe((id) => picked.push(id));
    document.body.appendChild(el(fixture));
    const key = (index: number, name: string) =>
      rows(fixture)[index].dispatchEvent(
        new KeyboardEvent('keydown', { key: name, cancelable: true }),
      );

    key(0, 'ArrowDown');
    fixture.detectChanges();
    expect(document.activeElement).toBe(rows(fixture)[1]);
    expect(rows(fixture)[1].getAttribute('tabindex')).toBe('0');

    key(1, 'End');
    fixture.detectChanges();
    expect(document.activeElement).toBe(rows(fixture)[2]);

    key(2, 'Home');
    fixture.detectChanges();
    expect(document.activeElement).toBe(rows(fixture)[0]);

    rows(fixture)[2].click();
    expect(picked).toEqual(['m3']);
    fixture.detectChanges();
    expect(rows(fixture)[2].tabIndex).toBe(0);
    expect(rows(fixture)[0].tabIndex).toBe(-1);
    el(fixture).remove();
  });

  it('search filters rows by name and alias, and says so when nothing matches', () => {
    const fixture = render({ machines: [HORUS, ANUBIS, CHAPPIE] });

    type(fixture, 'anu');
    expect(rows(fixture)).toHaveLength(1);
    expect(rows(fixture)[0].textContent).toContain('Anubis');

    type(fixture, 'HOR');
    expect(rows(fixture)).toHaveLength(1);
    expect(rows(fixture)[0].textContent).toContain('Horus');

    type(fixture, 'zzz');
    expect(rows(fixture)).toHaveLength(0);
    const noMatch = el(fixture).querySelector(
      '[data-testid="machine-list-no-match"]',
    );
    expect(noMatch?.textContent).toContain('No machine matches "zzz".');

    type(fixture, '');
    expect(rows(fixture)).toHaveLength(3);
  });

  it('keeps one tabbable match and roves focus without selecting when search hides the selected machine', () => {
    const fixture = render({
      machines: [
        HORUS,
        { ...ANUBIS, alias: 'lab-1' },
        { ...CHAPPIE, alias: 'lab-2' },
      ],
      selectedId: 'm1',
      now: 100_000,
    });
    const picked: string[] = [];
    fixture.componentInstance.selected.subscribe((id) => picked.push(id));
    document.body.append(el(fixture));

    // Leave a previous roving position at an index still in range after filtering.
    rows(fixture)[1].focus();
    fixture.detectChanges();
    search(fixture).focus();
    type(fixture, 'LAB');
    expect(document.activeElement).toBe(search(fixture));
    const [first, last] = rows(fixture);
    expect(first.textContent).toContain('Anubis');
    expect(first.textContent).toContain('12 s ago');
    expect(last.textContent).toContain('Chappie');
    expect(rows(fixture).map((row) => row.tabIndex)).toEqual([0, -1]);
    expect(
      rows(fixture).every(
        (row) => row.getAttribute('aria-selected') === 'false',
      ),
    ).toBe(true);

    first.focus();
    for (const [from, key, to] of [
      [first, 'ArrowDown', last],
      [last, 'ArrowUp', first],
      [first, 'End', last],
      [last, 'Home', first],
    ] as const) {
      from.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      fixture.detectChanges();
      expect(document.activeElement).toBe(to);
      expect(rows(fixture).filter((row) => row.tabIndex === 0)).toEqual([to]);
    }
    expect(picked).toEqual([]);
    last.click();
    expect(picked).toEqual(['m3']);

    type(fixture, '');
    expect(rows(fixture).filter((row) => row.tabIndex === 0)).toEqual([
      rows(fixture)[0],
    ]);
    expect(rows(fixture)[0].getAttribute('aria-selected')).toBe('true');
    el(fixture).remove();
  });

  it('renders wrapping profile and risk metadata from the frozen security accessor', () => {
    const profile = {
      preset: 'strict',
      overrides: { tunnelKey: 'offered' },
    } as const;
    const machine: RemoteMachine = {
      ...HORUS,
      displayName: 'LongUnbrokenMachineNameForNarrowPanels',
      lastSeenAt: 88_000,
      security: {
        revision: 1,
        profile,
        profileState: 'configured',
        pairing: 'paired',
        trust: 'changed',
        tunnel: 'not-hardened',
        keyring: 'unavailable',
        credentialStorage: 'plaintext',
      },
    };
    const security = signal<MachineSecurityViewModel | null>({
      machine,
      profile,
      effectiveProfile: resolveMachineSecurityProfile(profile),
      revision: 1,
      hostTrust: 'changed',
      fingerprint: null,
      tunnelKey: 'not-hardened',
      cleanupOperationId: null,
      credentialStorage: { keyring: 'unavailable', protection: 'plaintext' },
      connectivity: 'blocked',
      pairing: 'paired',
      currentGrant: null,
    });
    const machineSecurity = jest.fn(() => security);
    const fixture = render(
      { machines: [machine, ANUBIS], now: 100_000 },
      { machineSecurity },
    );
    const [row, legacy] = rows(fixture);
    const metadata = row.querySelector('[data-testid="machine-row-security"]');

    expect(machineSecurity).toHaveBeenCalledWith(machine.machineId);
    expect(row.textContent).toContain(machine.displayName);
    expect(row.textContent).toContain('Blocked');
    expect(row.textContent).not.toContain('Connected');
    expect(row.textContent).toContain('12 s ago');
    expect(metadata?.textContent).toContain('Custom (based on Strict)');
    expect(metadata?.textContent).toContain('Host key changed');
    expect(metadata?.textContent).toContain('Not hardened');
    expect(metadata?.textContent).toContain('Keyring unavailable');
    expect(metadata?.textContent).toContain('Plaintext credential storage');
    expect(metadata?.classList.contains('flex-wrap')).toBe(true);
    expect(
      row.querySelector('span')?.classList.contains('[overflow-wrap:anywhere]'),
    ).toBe(true);
    expect(
      legacy.querySelector('[data-testid="machine-row-security"]'),
    ).toBeNull();

    security.update(
      (current) =>
        current && {
          ...current,
          connectivity: 'connected',
          hostTrust: 'verified',
          tunnelKey: 'verified',
          credentialStorage: { keyring: 'available', protection: 'keyring' },
        },
    );
    fixture.detectChanges();
    expect(row.textContent).toContain('Connected');
    expect(metadata?.textContent).not.toContain('Host key changed');
  });

  it('sanitises worker-supplied names', () => {
    const fixture = render({
      machines: [{ ...HORUS, displayName: 'Ho‮rus\n' + 'x'.repeat(120) }],
    });
    const name = rows(fixture)[0].querySelector('.font-medium');
    expect(name?.textContent).not.toContain('‮');
    expect(Array.from(name?.textContent ?? '').length).toBeLessThanOrEqual(80);
  });
});
