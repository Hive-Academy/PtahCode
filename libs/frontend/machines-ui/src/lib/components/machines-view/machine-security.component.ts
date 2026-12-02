import {
  ChangeDetectionStrategy,
  Component,
  afterRenderEffect,
  computed,
  input,
  output,
  signal,
  viewChild,
  type ElementRef,
} from '@angular/core';
import type {
  MachineSecurityField,
  MachineSecuritySettings,
  MachinesProfilePairResult,
  MachinesStoragePreflightResult,
} from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahDescriptionItemComponent,
  PtahDescriptionListComponent,
  PtahStatusComponent,
  SurfaceCardComponent,
} from '@ptah-extension/ui';
import type {
  MachineSecurityFocusIntent,
  MachineSecurityViewModel,
} from '../../services/machines-store';
import { DisplayTextPipe } from '../../utils/display-text';
import {
  MachineCommandValidationError,
  REVOKE_FALLBACK_COPY,
  buildRevokeCommand,
} from '../../utils/machine-copy';
import { CopyCommandComponent } from '../copy-command/copy-command.component';
import { MachineStatusComponent } from '../machine-status/machine-status.component';

type Status = readonly [
  label: string,
  status: 'pending' | 'completed' | 'failed' | 'warning',
];
const UNKNOWN: Status = ['Unknown', 'pending'];
const TRUST = {
  unverified: ['Initial trust required', 'warning'],
  'pending-first-connect': ['Pin pending first connection', 'pending'],
  verified: ['Verified', 'completed'],
  changed: ['Host key changed', 'failed'],
} as const satisfies Record<
  NonNullable<MachineSecurityViewModel['hostTrust']>,
  Status
>;
const TUNNEL = {
  normal: ['Normal SSH key', 'pending'],
  'not-hardened': ['Not hardened', 'warning'],
  verified: ['Verified tunnel-only key', 'completed'],
  'cleanup-pending': ['Cleanup pending', 'warning'],
} as const satisfies Record<
  NonNullable<MachineSecurityViewModel['tunnelKey']>,
  Status
>;
const STORAGE = {
  keyring: ['OS keyring', 'completed'],
  plaintext: ['Plaintext fallback', 'warning'],
  none: ['No stored credential', 'pending'],
  unknown: UNKNOWN,
} as const satisfies Record<
  NonNullable<MachineSecurityViewModel['credentialStorage']>['protection'],
  Status
>;
const KEYRING = {
  available: 'OS keyring available.',
  unavailable: 'OS keyring unavailable.',
  unknown: 'OS keyring availability unknown.',
} as const;
const PRESETS = {
  'trusted-lan': 'Trusted LAN',
  'remote-vps': 'Remote / VPS',
  strict: 'Strict',
} as const;
const REVOKE = {
  'not-attempted': 'Worker grant revocation was not attempted.',
  revoked: 'The worker confirmed grant revocation.',
  failed: 'Worker grant revocation failed.',
  unknown: 'Worker grant revocation could not be confirmed.',
} as const;
const LOCAL_CLEANUP = {
  'not-needed': 'No local credential cleanup was needed.',
  removed: 'The new local credential was removed.',
  failed: 'Local cleanup of the new credential failed.',
} as const;
const SETTINGS: {
  [Field in MachineSecurityField]: {
    readonly label: string;
    readonly scope: string;
    readonly values: Record<MachineSecuritySettings[Field], string>;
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
    label: 'Credential storage',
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
    label: 'Token lifetime preference',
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

function settingRow<Field extends MachineSecurityField>(
  field: Field,
  settings: MachineSecuritySettings,
) {
  const { label, scope, values } = SETTINGS[field];
  return { field, label, scope, value: values[settings[field]] };
}

export interface MachineSecurityStorageCheck {
  readonly machineId: string;
  readonly generation: number;
  readonly pending: boolean;
  readonly result: MachinesStoragePreflightResult | null;
  readonly failed: boolean;
}

@Component({
  selector: 'ptah-machine-security',
  standalone: true,
  imports: [
    SurfaceCardComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahDescriptionItemComponent,
    PtahDescriptionListComponent,
    PtahStatusComponent,
    DisplayTextPipe,
    CopyCommandComponent,
    MachineStatusComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'flex min-w-0 flex-col gap-3',
    'data-testid': 'machine-security',
  },
  template: `
    <ptah-surface-card>
      <div
        card-header
        class="flex flex-wrap items-center justify-between gap-2"
      >
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="text-sm font-semibold">Security</h3>
          <span ptahBadge>{{ profileLabel() }}</span>
        </div>
        @if (security().revision !== null) {
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              ptahButton
              size="sm"
              variant="outline"
              [disabled]="busy()"
              (click)="changeProfile.emit(machineId())"
            >
              Change profile
            </button>
            <button
              type="button"
              ptahButton
              size="sm"
              variant="ghost"
              [disabled]="busy()"
              (click)="reverify.emit(machineId())"
            >
              Re-verify host key
            </button>
            <button
              type="button"
              ptahButton
              size="sm"
              [disabled]="busy()"
              (click)="fix.emit(machineId())"
            >
              Fix
            </button>
          </div>
        }
      </div>

      @if (weakerSettings(); as settings) {
        <p class="text-sm text-state-need">
          Weaker than preset · {{ settings }}
        </p>
      }
      @if (relaxedTunnelPolicy()) {
        <p class="text-sm text-state-need">
          These settings allow a connection without a verified tunnel-only key.
        </p>
      }
      <ptah-description-list ariaLabel="Security states">
        <div ptahDescriptionItem term="Host trust">
          <ptah-status [label]="trust()[0]" [status]="trust()[1]" />
          @if (security().fingerprint; as fingerprint) {
            <code class="break-all">{{ fingerprint }}</code>
          }
          @if (security().hostTrust === 'pending-first-connect') {
            <p>Ptah pins the host key on the first successful reconnect.</p>
          }
        </div>
        <div ptahDescriptionItem term="Tunnel key">
          <ptah-status [label]="tunnel()[0]" [status]="tunnel()[1]" />
          @if (security().tunnelKey === 'cleanup-pending') {
            <p>
              A tunnel-key line may still be authorized. Resolve cleanup in Fix
              before re-pairing.
            </p>
          }
        </div>
        <div ptahDescriptionItem term="Credential storage">
          <ptah-status [label]="storage()[0]" [status]="storage()[1]" />
          @if (security().credentialStorage; as state) {
            <p>{{ keyringLabels[state.keyring] }}</p>
            @if (state.protection === 'plaintext') {
              <p>
                Re-pair with an available keyring to store a fresh credential
                there.
              </p>
            }
            <button
              type="button"
              ptahButton
              size="sm"
              variant="outline"
              [disabled]="busy() || currentCheck()?.pending"
              (click)="checkKeyring.emit(machineId())"
            >
              {{
                currentCheck()?.pending
                  ? 'Checking keyring…'
                  : 'Check keyring again'
              }}
            </button>
            @if (storageMessage(); as message) {
              <p
                #storageResult
                tabindex="-1"
                data-testid="machine-storage-result"
              >
                {{ message }}
              </p>
            }
          }
        </div>
        <div ptahDescriptionItem term="Connectivity">
          <ptah-machine-status [state]="security().connectivity" />
          @if (security().connectivity === 'blocked') {
            <p>Resolve the current connection requirements in Fix.</p>
          }
        </div>
      </ptah-description-list>

      @if (settings().length) {
        <ptah-description-list ariaLabel="Saved security settings">
          @for (row of settings(); track row.field) {
            <div ptahDescriptionItem [term]="row.label">
              <div class="flex flex-wrap items-center gap-2">
                {{ row.value }} <span ptahBadge>{{ row.scope }}</span>
              </div>
            </div>
          }
        </ptah-description-list>
      }

      @if (currentPairing(); as result) {
        @if (result.status === 'rejected-grant') {
          <div role="alert" class="flex flex-col gap-1 text-sm">
            <strong>Worker grant rejected</strong>
            <p>
              Expected workspaces · {{ result.expectedWorkspaceIds.join(', ') }}
            </p>
            <p>
              Returned workspaces ·
              {{ result.grantedWorkspaceIds.join(', ') || 'None' }}
            </p>
          </div>
        }
        @if ('compensation' in result && result.compensation; as outcome) {
          <div
            class="flex flex-col gap-1 text-sm"
            data-testid="machine-pairing-compensation"
          >
            <strong>Pairing cleanup</strong>
            <p>{{ revocationLabels[outcome.remoteRevocation.status] }}</p>
            <p>{{ localCleanupLabels[outcome.localCleanup] }}</p>
            @if (revokeHelp(); as help) {
              <p>
                Issued token ID
                <code class="break-all">{{ help.tokenId }}</code>
              </p>
              <ptah-copy-command [command]="help.command" />
            } @else if (outcome.remoteRevocation.status === 'failed') {
              <p>{{ revokeFallback }}</p>
            }
          </div>
        }
      }
      <span class="sr-only" role="status" aria-live="polite">{{
        announcement()
      }}</span>
    </ptah-surface-card>

    <ptah-surface-card data-testid="machine-current-grant">
      <h3 card-header class="text-sm font-semibold">Current workspace grant</h3>
      @if (security().currentGrant; as workspaces) {
        @if (workspaces.length) {
          <ul
            class="flex flex-col gap-1 text-sm"
            aria-label="Granted workspaces"
          >
            @for (row of workspaces; track row.workspaceId) {
              <li class="break-words">
                {{ row.name | displayText }}
                <code class="break-all">{{ row.workspaceId }}</code>
              </li>
            }
          </ul>
          @if (
            security().effectiveProfile?.effective.workspaceAccess ===
            'read-only'
          ) {
            <p class="text-sm">
              The current grant still allows read/write access.
            </p>
          }
        } @else {
          <p class="text-sm">No workspaces in the current grant.</p>
        }
      } @else {
        <p class="text-sm text-base-content-muted">
          Current grant unavailable.
        </p>
      }
    </ptah-surface-card>
  `,
})
export class MachineSecurityComponent {
  public readonly security = input.required<MachineSecurityViewModel>();
  public readonly busy = input(false);
  public readonly storageCheck = input<MachineSecurityStorageCheck | null>(
    null,
  );
  public readonly pairing = input<{
    machineId: string;
    result: MachinesProfilePairResult;
  } | null>(null);
  public readonly focusIntent = input<MachineSecurityFocusIntent | null>(null);
  public readonly consumeFocus = input<
    ((intent: MachineSecurityFocusIntent) => boolean) | null
  >(null);

  public readonly fix = output<string>();
  public readonly reverify = output<string>();
  public readonly changeProfile = output<string>();
  public readonly checkKeyring = output<string>();

  protected readonly machineId = computed(
    () => this.security().machine.machineId,
  );
  protected readonly keyringLabels = KEYRING;
  protected readonly revocationLabels = REVOKE;
  protected readonly localCleanupLabels = LOCAL_CLEANUP;
  protected readonly currentPairing = computed(() => {
    const pairing = this.pairing();
    return pairing?.machineId === this.machineId() ? pairing.result : null;
  });
  protected readonly currentCheck = computed(() => {
    const check = this.storageCheck();
    return check?.machineId === this.machineId() ? check : null;
  });
  protected readonly trust = computed(() => {
    const trust = this.security().hostTrust;
    return trust === null ? UNKNOWN : TRUST[trust];
  });
  protected readonly tunnel = computed(() => {
    const tunnel = this.security().tunnelKey;
    return tunnel === null ? UNKNOWN : TUNNEL[tunnel];
  });
  protected readonly storage = computed(() => {
    const storage = this.security().credentialStorage;
    return storage === null ? UNKNOWN : STORAGE[storage.protection];
  });
  protected readonly profileLabel = computed(() => {
    const { profile, effectiveProfile } = this.security();
    if (!profile) return 'Legacy settings';
    const preset = PRESETS[profile.preset];
    return effectiveProfile?.custom ? `Custom (based on ${preset})` : preset;
  });
  protected readonly settings = computed(() => {
    const settings = this.security().effectiveProfile?.effective;
    return settings
      ? (Object.keys(SETTINGS) as MachineSecurityField[]).map((field) =>
          settingRow(field, settings),
        )
      : [];
  });
  protected readonly weakerSettings = computed(() =>
    this.security()
      .effectiveProfile?.weakerFields.map((field) => SETTINGS[field].label)
      .join(', '),
  );
  protected readonly relaxedTunnelPolicy = computed(() => {
    const { profile, effectiveProfile } = this.security();
    return (
      profile?.preset === 'strict' &&
      effectiveProfile?.effective.tunnelKey !== 'required'
    );
  });
  protected readonly storageMessage = computed(() => {
    const check = this.currentCheck();
    if (check?.failed) return 'Could not check the OS keyring. Try again.';
    if (!check?.result) return '';
    const { keyring, credentialStorage } = check.result;
    const recovery =
      credentialStorage === 'plaintext'
        ? ' Re-pair to replace the plaintext credential once a keyring is available.'
        : '';
    return KEYRING[keyring] + recovery;
  });
  protected readonly revokeFallback = REVOKE_FALLBACK_COPY;
  protected readonly revokeHelp = computed(() => {
    const result = this.currentPairing();
    const revoke =
      result &&
      'compensation' in result &&
      result.compensation?.remoteRevocation;
    if (!revoke || revoke.status !== 'failed') return null;
    try {
      return {
        tokenId: revoke.tokenId,
        command: buildRevokeCommand(revoke.tokenId),
      };
    } catch (error) {
      if (error instanceof MachineCommandValidationError) return null;
      throw error;
    }
  });

  private readonly storageResult =
    viewChild<ElementRef<HTMLElement>>('storageResult');
  private readonly latestAnnouncement = signal<{
    check: MachineSecurityStorageCheck;
    text: string;
  } | null>(null);
  protected readonly announcement = computed(() => {
    const announcement = this.latestAnnouncement();
    return announcement?.check === this.currentCheck() ? announcement.text : '';
  });

  public constructor() {
    afterRenderEffect((onCleanup) => {
      const check = this.currentCheck();
      const message = this.storageMessage();
      if (!check || !message) return;
      this.latestAnnouncement.set({ check, text: message });
      const timer = setTimeout(() => this.latestAnnouncement.set(null), 4000);
      onCleanup(() => clearTimeout(timer));
    });
    afterRenderEffect(() => {
      const intent = this.focusIntent();
      const check = this.currentCheck();
      const target = this.storageResult();
      if (
        intent?.target === 'storage-result' &&
        target &&
        check?.result &&
        intent.machineId === check.machineId &&
        intent.generation === check.generation &&
        this.consumeFocus()?.(intent)
      )
        target.nativeElement.focus();
    });
  }
}
