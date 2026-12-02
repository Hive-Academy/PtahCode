import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  resolveMachineSecurityProfile,
  type MachineSecurityField,
  type MachineSecuritySettings,
} from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahDescriptionItemComponent,
  PtahDescriptionListComponent,
  PtahStatusComponent,
} from '@ptah-extension/ui';
import type {
  MachineSecurityViewModel,
  RemoteMachine,
} from '../../services/machines-store';

type Status = readonly [
  label: string,
  status: ReturnType<PtahStatusComponent['status']>,
];

const UNKNOWN: Status = ['Unknown', 'pending'];
const CONNECTION: Record<MachineSecurityViewModel['connectivity'], Status> = {
  connected: ['Connected', 'online'],
  offline: ['Offline', 'offline'],
  reconnecting: ['Reconnecting', 'running'],
  'version-mismatch': ['Version mismatch', 'warning'],
  unpaired: ['Unpaired', 'pending'],
  blocked: ['Blocked', 'failed'],
};
const TRUST: Record<
  NonNullable<MachineSecurityViewModel['hostTrust']>,
  Status
> = {
  unverified: ['Unverified', 'warning'],
  'pending-first-connect': ['Pin pending first connection', 'pending'],
  verified: ['Verified', 'completed'],
  changed: ['Host key changed', 'failed'],
};
const TUNNEL: Record<
  NonNullable<MachineSecurityViewModel['tunnelKey']>,
  Status
> = {
  normal: ['Normal SSH key', 'pending'],
  'not-hardened': ['Not hardened', 'warning'],
  verified: ['Verified tunnel-only key', 'completed'],
  'cleanup-pending': ['Cleanup pending', 'warning'],
};
type Protection = NonNullable<
  MachineSecurityViewModel['credentialStorage']
>['protection'];
const STORAGE: Record<Protection, Status> = {
  keyring: ['OS keyring', 'completed'],
  plaintext: ['Plaintext fallback', 'warning'],
  unknown: UNKNOWN,
  none: ['No stored credential', 'pending'],
};

const SETTINGS: {
  [K in MachineSecurityField]: {
    label: string;
    scope:
      | 'Current connection'
      | 'Future enrollment'
      | 'Saved — enforced in a later update';
    values: Record<MachineSecuritySettings[K], string>;
  };
} = {
  hostKey: {
    label: 'SSH host key',
    scope: 'Current connection',
    values: {
      'auto-pin': 'Pin on first connection',
      confirm: 'Confirm fingerprint',
      paste: 'Match a pasted fingerprint',
    },
  },
  tunnelKey: {
    label: 'SSH tunnel key',
    scope: 'Current connection',
    values: { optional: 'Optional', offered: 'Offered', required: 'Required' },
  },
  tokenStorage: {
    label: 'Token storage',
    scope: 'Current connection',
    values: {
      'keyring-preferred': 'OS keyring preferred',
      'keyring-required': 'OS keyring required',
    },
  },
  workspaceScope: {
    label: 'Workspace scope',
    scope: 'Future enrollment',
    values: {
      'all-allowed': 'Allow explicit All',
      selected: 'Selected workspaces only',
    },
  },
  workspaceAccess: {
    label: 'Workspace access mode',
    scope: 'Saved — enforced in a later update',
    values: { 'read-write': 'Read/write', 'read-only': 'Read-only' },
  },
  permissionCeiling: {
    label: 'Remote permission ceiling',
    scope: 'Saved — enforced in a later update',
    values: { yolo: 'YOLO', 'auto-edit': 'Auto-edit', ask: 'Ask' },
  },
  tokenLifetime: {
    label: 'Token lifetime',
    scope: 'Saved — enforced in a later update',
    values: {
      'no-expiry': 'No expiry',
      '90-days': '90 days',
      '5-min-30-days': '5-minute access, 30-day refresh',
      '5-min-7-days': '5-minute access, 7-day refresh',
    },
  },
  auditRetention: {
    label: 'Audit retention',
    scope: 'Saved — enforced in a later update',
    values: { off: 'Off', '30-days': '30 days', '90-days': '90 days' },
  },
};
const PRESET_LABELS = {
  'trusted-lan': 'Trusted LAN',
  'remote-vps': 'Remote / VPS',
  strict: 'Strict',
} as const;

function settingRow<Field extends MachineSecurityField>(
  field: Field,
  effective: MachineSecuritySettings,
) {
  const { label, scope, values } = SETTINGS[field];
  return { field, label, scope, value: values[effective[field]] };
}

@Component({
  selector: 'ptah-machine-summary-step',
  standalone: true,
  imports: [
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahDescriptionItemComponent,
    PtahDescriptionListComponent,
    PtahStatusComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-w-0 flex-col gap-3' },
  template: `
    <p class="break-words text-sm">
      <strong>{{ machine().displayName }}</strong>
      <code class="break-all text-base-content-muted">{{
        machine().alias
      }}</code>
    </p>

    <ptah-description-list ariaLabel="Enrollment result">
      <div ptahDescriptionItem term="Connectivity">
        <ptah-status [status]="connection()[1]" [label]="connection()[0]" />
      </div>
      <div ptahDescriptionItem term="Host trust">
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <ptah-status [status]="trust()[1]" [label]="trust()[0]" />
          @if (fingerprint(); as value) {
            <code class="min-w-0 break-all">{{ value }}</code>
          }
        </div>
      </div>
      <div ptahDescriptionItem term="Tunnel key">
        <ptah-status [status]="tunnel()[1]" [label]="tunnel()[0]" />
      </div>
      <div ptahDescriptionItem term="Credential storage">
        <ptah-status [status]="storage()[1]" [label]="storage()[0]" />
      </div>
      <div ptahDescriptionItem term="Current workspace grant">
        @if (grant(); as workspaces) {
          @if (workspaces.length) {
            <ul class="flex flex-col gap-1" aria-label="Granted workspaces">
              @for (row of workspaces; track row.workspaceId) {
                <li class="min-w-0 break-words">
                  {{ row.name }}
                  <code class="break-all">{{ row.workspaceId }}</code>
                </li>
              }
            </ul>
          } @else {
            No workspaces in the current grant.
          }
        } @else {
          Current grant unavailable.
        }
      </div>
      <div ptahDescriptionItem term="Pairing code window">
        The pairing code expires after 10 minutes. Issued grants have no
        automatic expiry.
      </div>
    </ptah-description-list>

    @if (effectiveProfile(); as resolved) {
      <ptah-description-list ariaLabel="Effective settings">
        <div ptahDescriptionItem term="Security profile">
          {{
            resolved.custom
              ? 'Custom (based on ' + presetLabel() + ')'
              : presetLabel()
          }}
        </div>
        @for (row of settings(); track row.field) {
          <div ptahDescriptionItem [term]="row.label">
            <div class="flex flex-wrap items-center gap-2">
              {{ row.value }}
              <span ptahBadge>{{ row.scope }}</span>
            </div>
          </div>
        }
      </ptah-description-list>
      @if (resolved.effective.workspaceAccess === 'read-only') {
        <p class="text-sm text-base-content-muted">
          The current grant still allows read/write access.
        </p>
      }
    }

    @if (tunnelState() === 'not-hardened') {
      <ptah-alert tone="warning" title="Not hardened" [compact]="true">
        This machine has no verified tunnel-only key. Use Fix in Machines to set
        one up.
      </ptah-alert>
    }
    @if (relaxedTunnelPolicy()) {
      <ptah-alert
        tone="warning"
        title="Changed policy: tunnel key is no longer required"
        [compact]="true"
      >
        The effective settings allow a connection without a verified tunnel-only
        key.
      </ptah-alert>
    }

    <div>
      <button
        type="button"
        ptahButton
        (click)="openInMachines.emit(summary().machineId)"
      >
        Open in Machines
      </button>
    </div>
  `,
})
export class MachineSummaryStepComponent {
  /** The accepted row from the enrollment result. */
  public readonly summary = input.required<RemoteMachine>();
  /** Live state and authoritative grant for the accepted row. */
  public readonly security = input<MachineSecurityViewModel | null>(null);

  public readonly openInMachines = output<string>();

  private readonly current = computed(() => {
    const security = this.security();
    return security?.machine.machineId === this.summary().machineId
      ? security
      : null;
  });
  protected readonly machine = computed(
    () => this.current()?.machine ?? this.summary(),
  );
  private readonly snapshot = computed(() => this.machine().security);
  protected readonly connection = computed(
    () => CONNECTION[this.current()?.connectivity ?? this.machine().state],
  );
  protected readonly trust = computed(() => {
    const value = this.current()?.hostTrust ?? this.snapshot()?.trust;
    return value ? TRUST[value] : UNKNOWN;
  });
  protected readonly fingerprint = computed(
    () => this.current()?.fingerprint ?? this.snapshot()?.fingerprint,
  );
  protected readonly tunnelState = computed(
    () => this.current()?.tunnelKey ?? this.snapshot()?.tunnel,
  );
  protected readonly tunnel = computed(() => {
    const value = this.tunnelState();
    return value ? TUNNEL[value] : UNKNOWN;
  });
  protected readonly storage = computed(() => {
    const value =
      this.current()?.credentialStorage?.protection ??
      this.snapshot()?.credentialStorage;
    return value ? STORAGE[value] : UNKNOWN;
  });
  protected readonly grant = computed(
    () => this.current()?.currentGrant ?? null,
  );
  private readonly profile = computed(
    () => this.current()?.profile ?? this.snapshot()?.profile,
  );
  protected readonly effectiveProfile = computed(() => {
    const profile = this.profile();
    return (
      this.current()?.effectiveProfile ??
      (profile ? resolveMachineSecurityProfile(profile) : null)
    );
  });
  protected readonly presetLabel = computed(() => {
    const profile = this.profile();
    return profile ? PRESET_LABELS[profile.preset] : '';
  });
  protected readonly settings = computed(() => {
    const effective = this.effectiveProfile()?.effective;
    return effective
      ? (Object.keys(SETTINGS) as MachineSecurityField[]).map((field) =>
          settingRow(field, effective),
        )
      : [];
  });
  protected readonly relaxedTunnelPolicy = computed(
    () =>
      this.profile()?.preset === 'strict' &&
      this.effectiveProfile()?.effective.tunnelKey !== 'required',
  );
}
