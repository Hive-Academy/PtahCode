import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  viewChildren,
  type ElementRef,
} from '@angular/core';
import {
  InboxRowDirective,
  PtahButtonDirective,
  PtahInputDirective,
} from '@ptah-extension/ui';
import type { MachineSecurityPreset } from '@ptah-extension/shared';
import {
  MachinesStore,
  type MachineSecurityViewModel,
  type MachinesError,
  type RemoteMachine,
} from '../../services/machines-store';
import { DisplayTextPipe, displayText } from '../../utils/display-text';
import { durationText } from '../../utils/machine-copy';
import {
  MACHINE_STATE_INK,
  MachineStatusComponent,
} from '../machine-status/machine-status.component';

const PROFILE_LABELS: Readonly<Record<MachineSecurityPreset, string>> = {
  'trusted-lan': 'Trusted LAN',
  'remote-vps': 'Remote / VPS',
  strict: 'Strict',
};

interface MachineRow {
  readonly machineId: string;
  readonly machine: RemoteMachine;
  /** Accessible name and visible name, display-safe. */
  readonly name: string;
  readonly meta: string;
  readonly connectivity: MachineSecurityViewModel['connectivity'];
  readonly profileLabel: string | null;
  readonly securityHints: readonly string[];
}

/**
 * The list pane of the Machines page (approved option A): the pane heading,
 * the client-side search, and the machine rows inside a `role="listbox"`.
 * The `ptah-inbox-layout` shell owns the pane surface, padding and scroll;
 * this component only fills the `[inboxList]` slot. "Add machine" lives in
 * the page header only, not in this pane, and the footer line is gone
 * (machines-ux.md: the static footer carried no action).
 *
 * Each row starts with the machine name
 * (the SSH alias stays in the detail pane, and the search still matches it),
 * then one line in the state's ink with the state marker, its label and the
 * last-seen text ("now", "12 s ago"). The state label is never truncated, and
 * state is never shown by colour alone.
 *
 * Keyboard (design 5): the list is one Tab stop. Up/Down/Home/End move focus
 * between the rows that match the search (roving `tabindex`); Enter or click
 * selects. The selected row carries `aria-selected` (from the row directive)
 * and `aria-current="true"`.
 */
@Component({
  selector: 'ptah-machine-list',
  standalone: true,
  imports: [
    PtahButtonDirective,
    PtahInputDirective,
    MachineStatusComponent,
    DisplayTextPipe,
    InboxRowDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-w-0 flex-col gap-4' },
  template: `
    <h2 class="text-sm font-semibold text-base-content">Machines</h2>

    <input
      type="search"
      ptahInput
      size="sm"
      class="w-full"
      aria-label="Search machines"
      placeholder="Search machines"
      data-testid="machine-list-search"
      [value]="query()"
      (input)="onSearch($event)"
    />

    @if (loading() && rows().length === 0) {
      <p
        class="flex flex-col gap-2"
        role="status"
        aria-busy="true"
        data-testid="machine-list-loading"
      >
        <span class="sr-only">Loading machines…</span>
        <span
          class="skeleton h-10 rounded-xl motion-reduce:animate-none"
          aria-hidden="true"
        ></span>
        <span
          class="skeleton h-10 rounded-xl motion-reduce:animate-none"
          aria-hidden="true"
        ></span>
        <span
          class="skeleton h-10 rounded-xl motion-reduce:animate-none"
          aria-hidden="true"
        ></span>
      </p>
    } @else if (error(); as failure) {
      <div
        class="rounded-box border border-state-err p-3 text-xs"
        role="alert"
        data-testid="machine-list-error"
      >
        <p class="text-sm font-semibold text-state-err">
          Machines could not be loaded
        </p>
        <p class="mt-1 text-base-content-muted">
          {{ failure.message | displayText }}
        </p>
        <button
          type="button"
          ptahButton
          variant="primary"
          class="mt-2"
          data-testid="machine-list-retry"
          (click)="retryLoad.emit()"
        >
          Try again
        </button>
      </div>
    } @else if (rows().length === 0) {
      <p
        class="text-xs text-base-content-muted"
        data-testid="machine-list-empty"
      >
        No machines yet.
      </p>
    } @else if (visibleRows().length === 0) {
      <p
        class="text-xs text-base-content-muted"
        role="status"
        data-testid="machine-list-no-match"
      >
        No machine matches "{{ query() }}".
      </p>
    }

    @if (visibleRows().length > 0) {
      <div class="flex flex-col gap-1" role="listbox" aria-label="Machine list">
        @for (row of visibleRows(); track row.machineId; let i = $index) {
          <button
            #rowButton
            ptahInboxRow
            class="compact:min-h-11 compact:min-w-11"
            [selected]="row.machineId === selectedId()"
            [attr.aria-current]="row.machineId === selectedId() ? 'true' : null"
            [attr.tabindex]="i === focusIndex() ? 0 : -1"
            [attr.data-machine-id]="row.machineId"
            data-testid="machine-row"
            (focus)="activeId.set(row.machineId)"
            (keydown)="onKeydown($event)"
            (click)="activeId.set(row.machineId); selected.emit(row.machineId)"
          >
            <span
              class="block text-sm font-medium text-base-content [overflow-wrap:anywhere]"
              >{{ row.name }}</span
            >
            <span
              class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
              [class]="
                row.connectivity === 'blocked'
                  ? 'text-state-err'
                  : stateInk[row.connectivity]
              "
            >
              <ptah-machine-status
                [state]="
                  row.connectivity === 'blocked' ? 'unpaired' : row.connectivity
                "
                [label]="row.connectivity === 'blocked' ? 'Blocked' : null"
                class="shrink-0"
              />
              @if (row.meta) {
                <span data-testid="machine-row-meta">· {{ row.meta }}</span>
              }
            </span>
            @if (row.profileLabel || row.securityHints.length) {
              <span
                class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-base-content-muted [overflow-wrap:anywhere]"
                data-testid="machine-row-security"
              >
                @if (row.profileLabel) {
                  <span>{{ row.profileLabel }}</span>
                }
                @for (hint of row.securityHints; track hint) {
                  <span class="font-semibold text-base-content">{{
                    hint
                  }}</span>
                }
              </span>
            }
          </button>
        }
      </div>
    }
  `,
})
export class MachineListComponent {
  public readonly machines = input.required<readonly RemoteMachine[]>();
  public readonly selectedId = input<string | null>(null);
  public readonly loading = input(false);
  public readonly error = input<MachinesError | null>(null);
  /** Epoch ms used for "last seen"; the view owns the clock. */
  public readonly now = input(0);

  public readonly selected = output<string>();
  public readonly retryLoad = output<void>();

  protected readonly stateInk = MACHINE_STATE_INK;
  protected readonly activeId = signal<string | null>(null);

  private readonly store = inject(MachinesStore);

  /** The client-side filter text over name and SSH alias. */
  protected readonly query = signal('');

  private readonly rowButtons =
    viewChildren<ElementRef<HTMLButtonElement>>('rowButton');

  protected readonly rows = computed<readonly MachineRow[]>(() =>
    this.machines().map((machine) => {
      // Legacy rows can lack a security snapshot.
      const security = machine.security
        ? this.store.machineSecurity(machine.machineId)()
        : null;
      const profile = security?.profile;
      const presetLabel = profile ? PROFILE_LABELS[profile.preset] : null;
      const profileLabel =
        presetLabel && security?.effectiveProfile?.custom
          ? `Custom (based on ${presetLabel})`
          : presetLabel;

      return {
        machineId: machine.machineId,
        machine,
        name: displayText(machine.displayName) || displayText(machine.alias),
        meta: this.metaLine(machine),
        connectivity: security?.connectivity ?? machine.state,
        profileLabel,
        securityHints: security ? this.securityHints(security) : [],
      };
    }),
  );

  protected readonly visibleRows = computed<readonly MachineRow[]>(() => {
    const needle = this.query().trim().toLowerCase();
    if (needle === '') return this.rows();
    return this.rows().filter(
      (row) =>
        row.name.toLowerCase().includes(needle) ||
        displayText(row.machine.alias).toLowerCase().includes(needle),
    );
  });

  /** The row holding the list's single Tab stop. */
  protected readonly focusIndex = computed(() => {
    const visible = this.visibleRows();
    if (visible.length === 0) return -1;
    const active = visible.findIndex(
      (row) => row.machineId === this.activeId(),
    );
    if (active !== -1) return active;
    const selected = visible.findIndex(
      (row) => row.machineId === this.selectedId(),
    );
    return selected === -1 ? 0 : selected;
  });

  protected onSearch(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.value !== this.query()) {
      this.activeId.set(null);
      this.query.set(target.value);
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    const count = this.visibleRows().length;
    const current = this.focusIndex();
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = Math.min(current + 1, count - 1);
        break;
      case 'ArrowUp':
        next = Math.max(current - 1, 0);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = count - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.rowButtons()[next]?.nativeElement.focus();
  }

  private securityHints(security: MachineSecurityViewModel): readonly string[] {
    const hints: string[] = [];
    if (security.hostTrust === 'changed') hints.push('Host key changed');
    if (security.hostTrust === 'unverified') hints.push('Host key not trusted');
    if (security.hostTrust === 'pending-first-connect')
      hints.push('Auto-pin pending');
    if (security.tunnelKey === 'cleanup-pending') hints.push('Cleanup pending');
    if (security.tunnelKey === 'not-hardened') hints.push('Not hardened');
    if (security.credentialStorage?.keyring === 'unavailable') {
      hints.push('Keyring unavailable');
    }
    if (security.credentialStorage?.protection === 'plaintext') {
      hints.push('Plaintext credential storage');
    }
    return hints;
  }

  /** The prototype's second line: last seen, or the state's own hint. */
  private metaLine(machine: RemoteMachine): string {
    switch (machine.state) {
      case 'connected':
      case 'offline':
      case 'reconnecting':
        return this.lastSeenText(machine);
      case 'unpaired':
        return 'Pair to connect';
      case 'version-mismatch':
        return '';
    }
  }

  /** "now" or "12 s ago"; machines without a last-seen time say so. */
  private lastSeenText(machine: RemoteMachine): string {
    const seen = machine.lastSeenAt;
    const now = this.now();
    if (seen === undefined || now === 0) {
      return machine.state === 'connected' ? '' : 'Not connected';
    }
    if (now - seen < 10_000) return 'now';
    return `${durationText(seen, now)} ago`;
  }
}
