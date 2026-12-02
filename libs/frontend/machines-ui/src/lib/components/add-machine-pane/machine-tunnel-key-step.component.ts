import {
  ChangeDetectionStrategy,
  Component,
  afterRenderEffect,
  computed,
  input,
  output,
  viewChild,
  type ElementRef,
} from '@angular/core';
import type {
  MachineSecuritySettings,
  MachinesTunnelInstallResult,
} from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  PtahFormActionsComponent,
} from '@ptah-extension/ui';
import type {
  MachineSecurityFlowViewModel,
  MachineSecurityFocusIntent,
  MachineSecurityViewModel,
} from '../../services/machines-store';
import { CopyCommandComponent } from '../copy-command/copy-command.component';
import {
  MachineCheckListComponent,
  type MachineCheckRow,
} from '../readiness-panel/machine-check-list.component';

type TunnelState = MachineSecurityFlowViewModel['tunnel'];
type InstallFailure = Extract<
  MachinesTunnelInstallResult,
  { status: 'failed' }
>;
type TunnelProbe = keyof NonNullable<InstallFailure['checks']>;

const PROBES: Record<TunnelProbe, string> = {
  workerForward: 'Forward to 127.0.0.1:41873 works',
  shellDenied: 'Shell access is refused',
  commandDenied: 'Command execution is refused',
  subsystemDenied: 'Subsystem requests are refused',
  reverseForwardDenied: 'Remote forwarding is refused',
  otherDestinationDenied: 'Forwarding to other destinations is refused',
};

const FAILURE_MESSAGES: Record<InstallFailure['reason'], string> = {
  'trust-required': 'Verify the SSH host key before installing.',
  'ssh-unreachable': 'Could not reach the SSH host through the alias.',
  'unsupported-tunnel-port':
    'The dedicated tunnel account requires worker port 41873.',
  'unsupported-sshd-layout':
    'This SSH server layout does not support the dedicated tunnel account.',
  'sudo-password-required':
    'The helper requires sudo with a password on the machine.',
  'sudo-denied':
    'The SSH operator is not authorized to run the tunnel helper with sudo.',
  'verification-failed': 'The dedicated tunnel did not pass verification.',
  'cleanup-pending': 'Tunnel cleanup is pending.',
  'storage-blocked': 'Credential storage is blocked by the effective policy.',
  stale: 'The tunnel check is stale. Retry for the current draft.',
  'helper-missing': 'The packaged tunnel helper is missing on the machine.',
  'helper-untrusted': 'The packaged tunnel helper failed its trust check.',
  'helper-version-mismatch': 'The machine needs a compatible Ptah package.',
  'helper-failed':
    'The packaged tunnel helper could not complete the operation.',
  'rollback-failed': 'The tunnel installation could not be rolled back.',
  'local-key-failed': 'Ptah could not prepare the local tunnel identity.',
  'journal-failed': 'Ptah could not record the tunnel operation.',
  'cleanup-required':
    'Resolve the previous tunnel operation before installing again.',
};

@Component({
  selector: 'ptah-machine-tunnel-key-step',
  standalone: true,
  imports: [
    PtahAlertComponent,
    PtahButtonDirective,
    PtahFormActionsComponent,
    CopyCommandComponent,
    MachineCheckListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col gap-3' },
  template: `
    <h2 class="text-base font-semibold">Tunnel key</h2>
    <p class="text-sm text-base-content-muted">
      Ptah sets up a dedicated forwarding-only account through your SSH alias
      using sudo. Your operator account keeps its existing SSH access.
    </p>
    @if (requirementRelaxed() && !required()) {
      <ptah-alert
        tone="warning"
        title="Changed policy: tunnel key is no longer required"
        [compact]="true"
      />
    }

    <p class="text-sm">
      {{
        required()
          ? 'A verified tunnel key is required to continue.'
          : 'You can continue without installing a tunnel key.'
      }}
    </p>

    <div role="status" aria-live="polite" class="text-sm">
      @if (operation(); as running) {
        <span
          aria-hidden="true"
          class="loading loading-spinner loading-xs motion-reduce:animate-none"
        ></span>
        {{
          running === 'install'
            ? 'Installing and verifying the tunnel key…'
            : 'Retrying tunnel cleanup…'
        }}
      } @else if (verified()) {
        Tunnel key verified.
      } @else if (preserved()) {
        The existing verified tunnel key is kept.
      } @else if (skipped()) {
        Skipped — Not hardened.
      } @else if (!cleanupPending() && state().cleanup?.status === 'removed') {
        Tunnel rollback confirmed.
      }
    </div>

    <ptah-machine-check-list [rows]="rows()" testIdPrefix="tunnel" />

    @if (!operation() && error()) {
      <ptah-alert
        tone="error"
        live="assertive"
        title="Tunnel operation could not be confirmed. Try again."
        [compact]="true"
      />
    }

    @if (!operation()) {
      @if (failure(); as failed) {
        <ptah-alert
          tone="error"
          live="assertive"
          [title]="failureMessages[failed.reason]"
          [compact]="true"
        />
        @if (failed.reason === 'sudo-password-required') {
          @if (failed.terminalCommand; as command) {
            <p class="text-sm">
              Run the one-time install command on the machine as a
              sudo-authorized operator, then choose Retry install. Enter the
              sudo password in the machine's terminal.
            </p>
            <ptah-copy-command
              class="whitespace-pre-wrap"
              [command]="command"
              label="Copy one-time install command"
            />
          } @else {
            <p class="text-sm">
              Ask the machine administrator for help with the packaged
              <code>/opt/Ptah/resources/bin/ptah-tunnel-key</code> helper, then
              choose Retry install to verify. Enter the sudo password in the
              machine's terminal.
            </p>
          }
        }
      }
    }

    @if (cleanupPending()) {
      <ptah-alert
        tone="warning"
        live="polite"
        title="Tunnel cleanup pending"
        [compact]="true"
      >
        Pairing is blocked until Ptah confirms cleanup. You can retry now or
        finish later in Machines → Fix.
      </ptah-alert>
      @if (!operation() && cleanupCommand(); as command) {
        <p class="text-sm">
          Run the one-time removal command on the machine as a sudo-authorized
          operator, then choose Retry cleanup so Ptah can confirm removal.
        </p>
        <ptah-copy-command
          class="whitespace-pre-wrap"
          [command]="command"
          label="Copy one-time removal command"
        />
      }
    }

    <ptah-form-actions>
      @if (canInstall()) {
        <button
          #retryInstall
          type="button"
          ptahButton
          variant="secondary"
          [disabled]="locked()"
          (click)="requestInstall()"
        >
          {{ failure() || error() ? 'Retry install' : 'Install tunnel key' }}
        </button>
      }
      @if (cleanupPending()) {
        <button
          #retryCleanup
          type="button"
          ptahButton
          [disabled]="locked() || !cleanupId()"
          (click)="requestCleanup()"
        >
          Retry cleanup
        </button>
        <button
          type="button"
          ptahButton
          variant="secondary"
          [disabled]="locked()"
          (click)="requestFinishLater()"
        >
          Finish later in Machines
        </button>
      } @else {
        @if (!required() && !canContinue() && rollbackAllowsSkip()) {
          <button
            type="button"
            ptahButton
            variant="secondary"
            [disabled]="locked()"
            (click)="requestSkip()"
          >
            Skip tunnel key
          </button>
        }
        <button
          type="button"
          ptahButton
          [disabled]="locked() || !canContinue()"
          (click)="requestContinue()"
        >
          {{ continueLabel() }}
        </button>
      }
      <button
        type="button"
        ptahButton
        variant="ghost"
        [disabled]="locked() || cleanupPending()"
        (click)="requestBack()"
      >
        Back
      </button>
      <button
        type="button"
        ptahButton
        variant="ghost"
        [disabled]="locked()"
        (click)="requestCancel()"
      >
        Cancel
      </button>
    </ptah-form-actions>
  `,
})
export class MachineTunnelKeyStepComponent {
  public readonly state = input.required<TunnelState>();
  public readonly policy =
    input.required<MachineSecuritySettings['tunnelKey']>();
  public readonly savedTunnel =
    input<MachineSecurityViewModel['tunnelKey']>(null);
  public readonly savedCleanupOperationId = input<string | null>(null);
  public readonly requirementRelaxed = input(false);
  public readonly operation = input<'install' | 'cleanup' | null>(null);
  public readonly busy = input(false);
  public readonly error = input(false);
  public readonly continueLabel = input('Continue');
  public readonly focusIntent = input<MachineSecurityFocusIntent | null>(null);
  public readonly consumeFocus =
    input<(intent: MachineSecurityFocusIntent) => boolean>();

  public readonly installRequested = output<string | undefined>();
  public readonly cleanupRequested = output<string>();
  public readonly skipRequested = output<void>();
  public readonly continueRequested = output<void>();
  public readonly backRequested = output<void>();
  public readonly cancelRequested = output<void>();
  public readonly finishLaterRequested = output<void>();

  private readonly retryInstall =
    viewChild<ElementRef<HTMLButtonElement>>('retryInstall');
  private readonly retryCleanup =
    viewChild<ElementRef<HTMLButtonElement>>('retryCleanup');

  protected readonly failureMessages = FAILURE_MESSAGES;
  protected readonly locked = computed(
    () => this.busy() || this.operation() !== null,
  );
  protected readonly required = computed(() => this.policy() === 'required');
  protected readonly failure = computed(() => {
    const installed = this.state().installed;
    return installed?.status === 'failed' ? installed : null;
  });
  private readonly cleanup = computed(
    () => this.state().cleanup ?? this.failure()?.cleanup,
  );
  protected readonly cleanupId = computed(() => {
    const cleanup = this.cleanup();
    return cleanup?.status === 'pending'
      ? cleanup.operationId
      : this.savedCleanupOperationId();
  });
  protected readonly cleanupCommand = computed(() => {
    const cleanup = this.cleanup();
    return cleanup?.status === 'pending' ? cleanup.terminalCommand : undefined;
  });
  protected readonly cleanupPending = computed(
    () => !!this.cleanupId() || this.savedTunnel() === 'cleanup-pending',
  );
  protected readonly verified = computed(() => {
    const installed = this.state().installed;
    return (
      !this.cleanupPending() &&
      installed?.status === 'verified' &&
      Object.keys(PROBES).every(
        (probe) => installed.checks[probe as TunnelProbe] === true,
      )
    );
  });
  protected readonly preserved = computed(
    () => !this.cleanupPending() && this.savedTunnel() === 'verified',
  );
  protected readonly skipped = computed(
    () => !this.cleanupPending() && this.state().skipped && !this.required(),
  );
  private readonly manualInstallOperationId = computed(() => {
    const cleanup = this.cleanup();
    if (
      this.failure()?.reason === 'sudo-password-required' &&
      cleanup?.status === 'pending'
    ) {
      return cleanup.operationId;
    }
    return undefined;
  });
  protected readonly canInstall = computed(
    () =>
      !!this.manualInstallOperationId() ||
      (!this.cleanupPending() && !this.verified() && !this.preserved()),
  );
  protected readonly rollbackAllowsSkip = computed(() => {
    const cleanup = this.cleanup();
    return (
      !this.cleanupPending() &&
      !this.error() &&
      (!this.failure() ||
        cleanup?.status === 'removed' ||
        cleanup?.status === 'not-needed')
    );
  });
  protected readonly canContinue = computed(
    () => this.verified() || this.preserved() || this.skipped(),
  );
  protected readonly rows = computed<readonly MachineCheckRow[]>(() => {
    const checks = this.operation()
      ? undefined
      : this.state().installed?.checks;
    return (Object.keys(PROBES) as TunnelProbe[]).map((id) => ({
      id,
      label: PROBES[id],
      status:
        checks?.[id] === true
          ? 'pass'
          : checks?.[id] === false
            ? 'fail'
            : 'warn',
      detail:
        checks?.[id] === undefined
          ? 'No probe result for this installation.'
          : '',
      fix: '',
    }));
  });

  public constructor() {
    afterRenderEffect(() => {
      const intent = this.focusIntent();
      if (!intent || this.locked()) return;
      const button =
        intent.target === 'retry-install' && this.failure()
          ? this.retryInstall()
          : intent.target === 'retry-cleanup' && this.cleanupId()
            ? this.retryCleanup()
            : undefined;
      if (button && this.consumeFocus()?.(intent)) button.nativeElement.focus();
    });
  }

  protected requestInstall(): void {
    if (!this.locked() && this.canInstall()) {
      this.installRequested.emit(this.manualInstallOperationId());
    }
  }

  protected requestCleanup(): void {
    const operationId = this.cleanupId();
    if (!this.locked() && operationId) this.cleanupRequested.emit(operationId);
  }

  protected requestFinishLater(): void {
    if (!this.locked() && this.cleanupPending())
      this.finishLaterRequested.emit();
  }

  protected requestSkip(): void {
    if (
      !this.locked() &&
      !this.required() &&
      !this.canContinue() &&
      this.rollbackAllowsSkip()
    ) {
      this.skipRequested.emit();
    }
  }

  protected requestContinue(): void {
    if (!this.locked() && this.canContinue()) this.continueRequested.emit();
  }

  protected requestBack(): void {
    if (!this.locked() && !this.cleanupPending()) this.backRequested.emit();
  }

  protected requestCancel(): void {
    if (!this.locked()) this.cancelRequested.emit();
  }
}
