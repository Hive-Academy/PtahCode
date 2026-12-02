import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  MachinesHostKeyConfirmParamsSchema,
  type MachineSecuritySettings,
  type MachinesHostKeyObserveResult,
} from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  PtahFieldComponent,
  PtahFormActionsComponent,
  PtahInputDirective,
} from '@ptah-extension/ui';
import type { MachineSecurityFlowViewModel } from '../../services/machines-store';
import { CopyCommandComponent } from '../copy-command/copy-command.component';

type HostKeyState = MachineSecurityFlowViewModel['hostKey'];
type HostKeyFailure = Extract<
  MachinesHostKeyObserveResult,
  { status: 'failed' }
>['reason'];

const FAILURE_MESSAGES: Record<HostKeyFailure, string> = {
  stale: 'The host-key check is stale. Read the key again.',
  'fingerprint-mismatch':
    'Fingerprint does not match. The host key remains untrusted.',
  'host-key-changed':
    'The host key changed. Verify the new fingerprint with a trusted source before continuing.',
  'ssh-unreachable':
    'SSH host unreachable. Check that the alias resolves and the host is available, then retry.',
  'unsupported-probe':
    'Ptah could not read the host key through this SSH route.',
  'confirmation-required': 'Confirm the current fingerprint before continuing.',
  'verification-failed':
    'SSH host-key verification failed. Read the key again.',
  'invalid-route':
    'Ptah could not resolve the final SSH endpoint. Check the alias in your SSH config.',
  'openssh-too-old':
    'This OpenSSH version cannot verify the host key through this route. Update OpenSSH, then retry.',
  'storage-failed':
    'Ptah could not save the host-key pin. Read the key and try again.',
};

const CONFIRM_LABELS: Record<MachineSecuritySettings['hostKey'], string> = {
  'auto-pin': 'Pin on first connection',
  confirm: 'The fingerprint matches — pin it',
  paste: 'Check fingerprint',
};

@Component({
  selector: 'ptah-machine-host-key-step',
  standalone: true,
  imports: [
    CopyCommandComponent,
    PtahAlertComponent,
    PtahButtonDirective,
    PtahFieldComponent,
    PtahFormActionsComponent,
    PtahInputDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-w-0 flex-col gap-3' },
  template: `
    <p class="text-sm text-base-content-muted">
      Ptah checks the SSH host key for
      <code class="break-all">{{ alias() }}</code>
      before running setup or sending a credential.
    </p>

    @if (observation(); as key) {
      <p class="text-sm">
        Final SSH endpoint
        <code class="break-all">{{ endpoint() }}</code>
      </p>
      <p class="text-xs text-base-content-muted">
        If this alias uses ProxyJump, bastion trust comes from your SSH config.
      </p>
      <div class="flex min-w-0 flex-col gap-1">
        <p class="text-sm font-medium">Observed fingerprint (SHA-256)</p>
        <ptah-copy-command
          [command]="key.fingerprint"
          label="Copy observed fingerprint"
        />
      </div>
    }

    @switch (policy()) {
      @case ('auto-pin') {
        <p class="text-sm">
          Ptah pins the displayed key on the first successful connection. A
          changed key blocks future connections.
        </p>
      }
      @case ('confirm') {
        <p class="text-sm">
          Compare the observed fingerprint with a trusted source, such as your
          machine's console or provider dashboard, before confirming.
        </p>
      }
      @case ('paste') {
        <ptah-field
          label="Expected fingerprint (from a trusted source)"
          [error]="fingerprintError()"
        >
          <input
            #fingerprint
            ptahInput
            type="text"
            class="font-mono"
            autocomplete="off"
            spellcheck="false"
            [value]="state().expectedFingerprint"
            [disabled]="busy()"
            (input)="expectedFingerprintChange.emit(fingerprint.value)"
          />
        </ptah-field>
      }
    }

    @if (reading()) {
      <p class="text-sm" role="status">Reading host key…</p>
    } @else if (confirming()) {
      <p class="text-sm" role="status">Verifying host key…</p>
    } @else if (stale()) {
      <ptah-alert
        tone="warning"
        live="polite"
        title="Host-key check is stale"
        [compact]="true"
      >
        Read the key again to check the current values.
      </ptah-alert>
    } @else if (failure(); as reason) {
      <ptah-alert
        tone="error"
        live="assertive"
        [title]="failureMessages[reason]"
        [compact]="true"
      />
    } @else if (readFailed() || confirmFailed()) {
      <ptah-alert
        tone="error"
        live="assertive"
        title="Could not verify the SSH host key"
        [compact]="true"
      >
        Read the key and try again.
      </ptah-alert>
    } @else if (accepted()) {
      <p class="text-sm" role="status">
        {{
          state().confirmation?.status === 'verified'
            ? 'Host key verified.'
            : 'Host key accepted for the first connection.'
        }}
      </p>
    }

    <ptah-form-actions>
      @if (observation() && !accepted()) {
        <button
          type="button"
          ptahButton
          variant="secondary"
          [disabled]="!canConfirm()"
          (click)="requestConfirmation()"
        >
          {{ confirmLabels[policy()] }}
        </button>
      }
      <button
        type="button"
        ptahButton
        variant="ghost"
        [disabled]="busy()"
        (click)="requestRead()"
      >
        {{
          observation() || reading() || failure() || readFailed() || stale()
            ? 'Read the key again'
            : 'Read host key'
        }}
      </button>
      <button
        type="button"
        ptahButton
        [disabled]="!canContinue()"
        (click)="requestContinue()"
      >
        {{ continueLabel() }}
      </button>
    </ptah-form-actions>
  `,
})
export class MachineHostKeyStepComponent {
  public readonly alias = input.required<string>();
  public readonly state = input.required<HostKeyState>();
  public readonly policy = input.required<MachineSecuritySettings['hostKey']>();
  public readonly reading = input(false);
  public readonly confirming = input(false);
  /** Operations other than host-key read and confirmation can lock the step. */
  public readonly busy = input(false);
  /** Transport failures scoped by the mount to the corresponding action. */
  public readonly readFailed = input(false);
  public readonly confirmFailed = input(false);
  public readonly continueLabel = input('Continue');

  public readonly expectedFingerprintChange = output<string>();
  public readonly readHostKey = output<void>();
  public readonly confirmHostKey = output<void>();
  public readonly continueRequested = output<void>();

  protected readonly failureMessages = FAILURE_MESSAGES;
  protected readonly confirmLabels = CONFIRM_LABELS;
  protected readonly observation = computed(() => {
    const value = this.state().observation;
    return value?.status === 'observed' ? value : null;
  });
  protected readonly endpoint = computed(() => {
    const key = this.observation();
    if (!key) return '';
    const host =
      key.host.includes(':') && !key.host.startsWith('[')
        ? '[' + key.host + ']'
        : key.host;
    return host + ':' + key.port;
  });
  protected readonly failure = computed(() => {
    const { observation, confirmation } = this.state();
    if (confirmation?.status === 'failed') return confirmation.reason;
    return observation?.status === 'failed' ? observation.reason : null;
  });
  protected readonly stale = computed(
    () => this.state().stale || this.failure() === 'stale',
  );
  private readonly expected = computed(() =>
    this.state().expectedFingerprint.trim(),
  );
  private readonly expectedValid = computed(
    () =>
      MachinesHostKeyConfirmParamsSchema.shape.expectedFingerprint
        .unwrap()
        .safeParse(this.expected()).success,
  );
  protected readonly fingerprintError = computed(() => {
    if (!this.stale() && this.failure() === 'fingerprint-mismatch') {
      return 'Check the value against your trusted source.';
    }
    return this.expected() && !this.expectedValid()
      ? 'Enter a SHA-256 fingerprint.'
      : null;
  });
  protected readonly accepted = computed(() => {
    const { confirmation } = this.state();
    const observed = this.observation();
    return (
      !!observed &&
      !!confirmation &&
      confirmation.status !== 'failed' &&
      confirmation.fingerprint === observed.fingerprint &&
      (this.policy() !== 'paste' || this.expected() === observed.fingerprint) &&
      !this.stale() &&
      !this.readFailed() &&
      !this.confirmFailed()
    );
  });
  private readonly idle = computed(
    () => !this.busy() && !this.reading() && !this.confirming(),
  );
  protected readonly canContinue = computed(
    () => this.idle() && this.accepted(),
  );
  protected readonly canConfirm = computed(
    () =>
      this.idle() &&
      !!this.observation() &&
      !this.stale() &&
      !this.accepted() &&
      !this.failure() &&
      !this.readFailed() &&
      !this.confirmFailed() &&
      (this.policy() !== 'paste' || this.expectedValid()),
  );

  protected requestRead(): void {
    if (!this.busy()) this.readHostKey.emit();
  }

  protected requestConfirmation(): void {
    if (this.canConfirm()) this.confirmHostKey.emit();
  }

  protected requestContinue(): void {
    if (this.canContinue()) this.continueRequested.emit();
  }
}
