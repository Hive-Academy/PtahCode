import {
  ChangeDetectionStrategy,
  Component,
  afterRenderEffect,
  computed,
  input,
  linkedSignal,
  output,
  viewChild,
  viewChildren,
  type ElementRef,
} from '@angular/core';
import { MachinePairingSelectionSchema } from '@ptah-extension/shared';
import {
  NativeTabGroupComponent,
  PtahAlertComponent,
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahFormActionsComponent,
  PtahInputDirective,
} from '@ptah-extension/ui';
import {
  PAIRING_CODE_LENGTH,
  normalizePairingCode,
} from '@ptah-extension/worker-protocol';
import type {
  MachineSecurityFlowViewModel,
  MachineSecurityFocusIntent,
  MachinesError,
} from '../../services/machines-store';
import {
  MANUAL_PAIRING_TTL_SECONDS,
  MachineCommandValidationError,
  buildPairingCommand,
  buildRevokeCommand,
} from '../../utils/machine-copy';
import { CopyCommandComponent } from '../copy-command/copy-command.component';

type PairingResult = NonNullable<MachineSecurityFlowViewModel['pairing']>;
type PairingMethod = 'code' | 'ssh';

export type MachinePairingRequest =
  | {
      readonly method: 'code';
      readonly code: string;
      readonly acknowledgePlaintext: boolean;
    }
  | { readonly method: 'ssh'; readonly acknowledgePlaintext: boolean };

const ASCII_ALPHANUMERIC = /[0-9A-Za-z]/g;
const PAIRING_TTL_MINUTES = MANUAL_PAIRING_TTL_SECONDS / 60;
const PAIRING_MESSAGES: Record<
  Exclude<PairingResult['status'], 'paired'>,
  string
> = {
  'rejected-grant':
    'The worker issued a grant that does not match this request.',
  'inventory-changed':
    'The registered workspaces changed. Go back and confirm the current selection.',
  'commit-failed': 'Ptah could not save the new pairing.',
  stale:
    'The pairing request became stale. Check the current machine and selection before retrying.',
  'exchange-unknown':
    'Ptah could not confirm the outcome of the code exchange.',
  'trust-required':
    'SSH host-key verification is required before pairing can continue.',
  'cleanup-pending':
    'Tunnel cleanup is pending. Finish cleanup before pairing.',
  'storage-blocked': 'Credential storage is blocked by the effective policy.',
  'tunnel-required': 'Verify the required tunnel key before pairing.',
  'code-rejected':
    'The code was not accepted. It may be wrong, expired or already used. If the window expired, open a new one on the machine.',
  'operator-unavailable':
    'The SSH operator identity is unavailable. Use the Manual code tab to pair.',
  'worker-unreachable':
    'SSH reached the machine, but Ptah could not reach the worker.',
  'incompatible-worker':
    'The machine needs a compatible Ptah worker before pairing.',
  'acknowledgement-required': 'Acknowledge plaintext storage before retrying.',
  busy: 'A pairing operation is already running.',
  'invalid-selection': 'Confirm a valid workspace selection before pairing.',
};
const REVOCATION_MESSAGES = {
  'not-attempted': 'Remote revoke was not attempted.',
  revoked: 'Remote revoke succeeded. The issued grant was revoked.',
  unknown: 'The remote revoke outcome could not be confirmed.',
  failed:
    'Remote revoke failed. Revoke the issued grant on the machine. Issued tokens have no expiry.',
} as const;
const LOCAL_MESSAGES = {
  'not-needed': 'Local cleanup was not needed.',
  removed: 'Local cleanup succeeded. The staged credential was removed.',
  failed: 'Local credential cleanup failed.',
} as const;

let nextId = 0;

@Component({
  selector: 'ptah-machine-pairing-step',
  standalone: true,
  imports: [
    NativeTabGroupComponent,
    PtahAlertComponent,
    PtahButtonDirective,
    PtahCheckboxDirective,
    PtahFormActionsComponent,
    PtahInputDirective,
    CopyCommandComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col gap-3' },
  template: `
    <h2 class="text-base font-semibold">Pair and connect</h2>
    <section
      aria-label="Requested workspace grant"
      class="rounded-md border border-base-300 p-3 text-sm"
    >
      <h3 class="font-medium">Requested workspace grant</h3>
      @if (validatedSelection(); as grant) {
        <p>
          {{
            grant.mode === 'all'
              ? 'All workspaces at selection time'
              : 'Selected workspaces'
          }}
        </p>
        <ul class="list-inside list-disc break-words font-mono">
          @for (id of grant.workspaceIds; track id) {
            <li>{{ id }}</li>
          }
        </ul>
      } @else {
        <p>Confirm the workspace selection before pairing.</p>
      }
    </section>

    <div
      #storageResult
      tabindex="-1"
      aria-label="Credential storage"
      role="group"
    >
      @if (checkingStorage()) {
        <p role="status" class="text-sm">Checking credential storage…</p>
      } @else if (storage(); as preflight) {
        @switch (preflight.decision) {
          @case ('allowed') {
            <ptah-alert
              tone="info"
              live="polite"
              title="Credential storage preflight passed"
              [compact]="true"
            />
          }
          @case ('blocked') {
            <ptah-alert
              tone="error"
              live="assertive"
              title="Protected credential storage is required"
              [compact]="true"
            >
              The OS keyring is unavailable or provides only a basic-text
              backend. Enable a protected keyring and check again.
            </ptah-alert>
          }
          @case ('acknowledgement-required') {
            <ptah-alert
              tone="warning"
              live="polite"
              title="Credential will be stored in plaintext"
              [compact]="true"
            >
              A protected OS keyring is unavailable. Anyone who can read the
              local credential file can use this token.
              <label class="mt-2 flex items-start gap-2">
                <input
                  type="checkbox"
                  ptahCheckbox
                  [checked]="acknowledged()"
                  [disabled]="locked()"
                  (change)="changeAcknowledgement($event)"
                />
                I accept storing this credential in plaintext.
              </label>
            </ptah-alert>
          }
        }
      } @else {
        <p class="text-sm">Check credential storage before pairing.</p>
      }
      @if (
        !checkingStorage() &&
        storage()?.decision !== 'allowed' &&
        result()?.status !== 'paired'
      ) {
        <button
          type="button"
          ptahButton
          variant="ghost"
          [disabled]="locked()"
          (click)="requestStorageCheck()"
        >
          {{ storage() ? 'Check keyring again' : 'Check credential storage' }}
        </button>
      }
    </div>

    @if (cleanupPending() && result()?.status !== 'cleanup-pending') {
      <ptah-alert
        tone="warning"
        live="polite"
        title="Tunnel cleanup is pending"
        [compact]="true"
      >
        Finish cleanup in Machines → Fix before pairing.
      </ptah-alert>
    }

    <ptah-native-tab-group
      [tabs]="tabs()"
      [activeId]="method()"
      (tabSelected)="selectMethod($event)"
      [busy]="locked()"
      ariaLabel="Pairing method"
    >
      @if (activeMethod() === 'code') {
        <form class="flex flex-col gap-3 pt-3" (submit)="onSubmit($event)">
          <p class="text-sm">
            Run this command on the machine. The code expires after
            {{ ttlMinutes }} minutes.
          </p>
          @if (pairingCommand(); as command) {
            <ptah-copy-command
              [command]="command"
              label="Copy pairing command"
            />
          }
          <div class="flex flex-col gap-1">
            <span class="text-xs" [id]="codeId + '-label'"
              >Enter the {{ codeLength }}-character code</span
            >
            <div
              class="flex flex-wrap gap-1.5"
              role="group"
              [attr.aria-labelledby]="codeId + '-label'"
              [attr.aria-describedby]="codeError() ? codeId + '-error' : null"
            >
              @for (cell of cells(); track $index; let i = $index) {
                <input
                  #codeCell
                  ptahInput
                  size="sm"
                  tone="mono"
                  class="h-9 w-8 px-0 text-center uppercase"
                  [invalid]="codeInvalid()"
                  [class.border-state-err]="codeInvalid()"
                  type="text"
                  inputmode="text"
                  autocapitalize="characters"
                  autocomplete="off"
                  spellcheck="false"
                  maxlength="1"
                  [value]="cell"
                  [disabled]="locked()"
                  [attr.aria-label]="'Character ' + (i + 1)"
                  [attr.aria-invalid]="codeInvalid() ? 'true' : null"
                  (focus)="onCellFocus($event)"
                  (input)="onCellInput(i, $event)"
                  (keydown)="onCellKeydown(i, $event)"
                  (paste)="onCellPaste(i, $event)"
                />
              }
            </div>
            @if (codeError(); as message) {
              <span
                class="text-xs text-state-err"
                role="alert"
                [id]="codeId + '-error'"
                >{{ message }}</span
              >
            }
          </div>
          <div>
            <button type="submit" ptahButton [disabled]="!canSubmit()">
              Pair and connect
            </button>
          </div>
        </form>
      } @else {
        <div class="flex flex-col items-start gap-3 pt-3">
          <p class="text-sm">
            Ptah uses your SSH alias and operator identity to open the pairing
            window and read the code on the machine.
          </p>
          <button
            type="button"
            ptahButton
            [disabled]="!canSubmit()"
            (click)="requestPair('ssh')"
          >
            Pair automatically via SSH
          </button>
        </div>
      }
    </ptah-native-tab-group>

    @if (!operatorAvailable() && result()?.status !== 'operator-unavailable') {
      <p role="status" class="text-sm">
        The SSH operator identity is unavailable. Pair using a manual code.
      </p>
    }

    <div role="status" aria-live="polite" class="text-sm">
      @if (pairing()) {
        <span
          aria-hidden="true"
          class="loading loading-spinner loading-xs motion-reduce:animate-none"
        ></span>
        Pairing with the worker and checking the requested grant…
      } @else if (result()?.status === 'paired') {
        Pairing saved.
      }
    </div>

    @if (!pairing()) {
      @if (resultMessage(); as message) {
        <ptah-alert
          tone="error"
          live="assertive"
          [title]="message"
          [compact]="true"
        />
      }
      @if (rejectedGrant(); as rejected) {
        <dl class="space-y-1 text-sm">
          <dt class="font-medium">Rejection reason</dt>
          <dd>
            {{
              rejected.reason === 'worker-mismatch'
                ? 'Worker identity changed.'
                : 'Workspace scope differs.'
            }}
          </dd>
          <dt class="font-medium">Requested workspace IDs</dt>
          <dd class="break-words font-mono">
            {{ rejected.expectedWorkspaceIds.join(', ') }}
          </dd>
          <dt class="font-medium">Issued workspace IDs</dt>
          <dd class="break-words font-mono">
            {{ rejected.grantedWorkspaceIds.join(', ') || 'None' }}
          </dd>
        </dl>
      }
      @if (compensation(); as outcome) {
        <div
          class="space-y-2 text-sm"
          role="status"
          aria-label="Pairing cleanup"
        >
          <p>{{ revocationMessages[outcome.remoteRevocation.status] }}</p>
          <p>{{ localMessages[outcome.localCleanup] }}</p>
          @if (revokeInstructions(); as revoke) {
            <p>
              Issued token ID <code>{{ revoke.tokenId }}</code>
            </p>
            <ptah-copy-command
              [command]="revoke.command"
              label="Copy revoke command"
            />
          } @else if (outcome.remoteRevocation.status === 'failed') {
            <p>
              Ptah could not validate the issued token ID. Check the grants on
              the machine.
            </p>
          }
        </div>
      }
    }

    <ptah-form-actions>
      <button
        type="button"
        ptahButton
        variant="ghost"
        [disabled]="locked()"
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
export class MachinePairingStepComponent {
  public readonly selection =
    input.required<MachineSecurityFlowViewModel['workspaces']['selection']>();
  public readonly storage =
    input.required<MachineSecurityFlowViewModel['storage']>();
  public readonly result = input<MachineSecurityFlowViewModel['pairing']>(null);
  public readonly cleanupPending = input.required<boolean>();
  public readonly operatorAvailable = input(true);
  public readonly checkingStorage = input(false);
  public readonly pairing = input(false);
  public readonly busy = input(false);
  public readonly error = input<MachinesError | null>(null);
  /** Pass the flow generation so code and acknowledgement do not cross flows. */
  public readonly generation = input<number>();
  public readonly focusIntent = input<MachineSecurityFocusIntent | null>(null);
  public readonly consumeFocus =
    input<(intent: MachineSecurityFocusIntent) => boolean>();

  public readonly enrollRequested = output<MachinePairingRequest>();
  public readonly checkStorageRequested = output<void>();
  public readonly backRequested = output<void>();
  public readonly cancelRequested = output<void>();

  protected readonly codeLength = PAIRING_CODE_LENGTH;
  protected readonly ttlMinutes = PAIRING_TTL_MINUTES;
  protected readonly codeId = `ptah-pairing-code-${nextId++}`;
  protected readonly revocationMessages = REVOCATION_MESSAGES;
  protected readonly localMessages = LOCAL_MESSAGES;
  private readonly codeCells =
    viewChildren<ElementRef<HTMLInputElement>>('codeCell');
  private readonly storageResult =
    viewChild.required<ElementRef<HTMLElement>>('storageResult');
  private lastFocusedCodeRejection: PairingResult | null = null;

  protected readonly method = linkedSignal(() =>
    this.operatorAvailable() ? 'ssh' : 'code',
  );
  protected readonly activeMethod = computed(() =>
    this.operatorAvailable() ? this.method() : 'code',
  );
  protected readonly tabs = computed(() => [
    { id: 'ssh', label: 'Via SSH', disabled: !this.operatorAvailable() },
    { id: 'code', label: 'Manual code' },
  ]);
  protected readonly cells = linkedSignal({
    source: this.generation,
    computation: (): readonly string[] =>
      Array.from({ length: PAIRING_CODE_LENGTH }, () => ''),
  });
  protected readonly codeError = linkedSignal({
    source: this.generation,
    computation: (): string | null => null,
  });
  private readonly manualSubmission = linkedSignal({
    source: this.generation,
    computation: (): { priorResult: PairingResult | null } | null => null,
  });
  private readonly manualCodeRejection = computed(() => {
    const submission = this.manualSubmission();
    const result = this.result();
    // The store retains its previous result while a new request is pending.
    return submission &&
      result?.status === 'code-rejected' &&
      result !== submission.priorResult
      ? result
      : null;
  });
  protected readonly codeInvalid = linkedSignal({
    source: () => ({
      generation: this.generation(),
      rejection: this.manualCodeRejection(),
    }),
    computation: ({ rejection }) => rejection !== null,
  });
  protected readonly acknowledged = linkedSignal({
    source: () =>
      [this.storage(), this.generation(), this.checkingStorage()] as const,
    computation: () => false,
  });
  protected readonly locked = computed(
    () => this.busy() || this.checkingStorage() || this.pairing(),
  );
  protected readonly validatedSelection = computed(() => {
    const selection = MachinePairingSelectionSchema.safeParse(this.selection());
    return selection.success ? selection.data : null;
  });
  protected readonly pairingCommand = computed(() => {
    const selection = this.validatedSelection();
    if (!selection) return null;
    try {
      return buildPairingCommand(selection.workspaceIds);
    } catch (error) {
      if (error instanceof MachineCommandValidationError) return null;
      throw error;
    }
  });
  protected readonly canSubmit = computed(() => {
    const decision = this.storage()?.decision;
    return (
      !this.locked() &&
      !this.cleanupPending() &&
      this.result()?.status !== 'paired' &&
      this.result()?.status !== 'cleanup-pending' &&
      !!this.pairingCommand() &&
      (this.activeMethod() === 'code' ||
        this.result()?.status !== 'operator-unavailable') &&
      (decision === 'allowed' ||
        (decision === 'acknowledgement-required' && this.acknowledged()))
    );
  });
  protected readonly resultMessage = computed(() => {
    const result = this.result();
    if (result)
      return result.status === 'paired'
        ? null
        : PAIRING_MESSAGES[result.status];
    const error = this.error();
    if (!error) return null;
    return error.code === 'MACHINE_UNREACHABLE'
      ? 'Could not reach the SSH host through the alias.'
      : 'Ptah could not complete the request. Check the machine and try again.';
  });
  protected readonly rejectedGrant = computed(() => {
    const result = this.result();
    return result?.status === 'rejected-grant' ? result : null;
  });
  protected readonly compensation = computed(() => {
    const result = this.result();
    return result && 'compensation' in result ? result.compensation : null;
  });
  protected readonly revokeInstructions = computed(() => {
    const revocation = this.compensation()?.remoteRevocation;
    if (revocation?.status !== 'failed') return null;
    try {
      return {
        tokenId: revocation.tokenId,
        command: buildRevokeCommand(revocation.tokenId),
      };
    } catch (error) {
      if (error instanceof MachineCommandValidationError) return null;
      throw error;
    }
  });

  public constructor() {
    afterRenderEffect(() => {
      const intent = this.focusIntent();
      if (
        intent?.target === 'storage-result' &&
        !this.locked() &&
        this.storage() &&
        this.consumeFocus()?.(intent)
      ) {
        this.storageResult().nativeElement.focus();
      }
    });
    afterRenderEffect(() => {
      const rejection = this.manualCodeRejection();
      if (
        !rejection ||
        rejection === this.lastFocusedCodeRejection ||
        this.locked() ||
        !this.codeInvalid()
      ) {
        return;
      }
      const firstCell = this.codeCells()[0]?.nativeElement;
      if (firstCell) {
        this.lastFocusedCodeRejection = rejection;
        firstCell.focus();
      }
    });
  }

  protected selectMethod(id: string): void {
    if (this.locked()) return;
    if (id === 'code' || (id === 'ssh' && this.operatorAvailable()))
      this.method.set(id);
  }

  protected changeAcknowledgement(event: Event): void {
    if (
      !this.locked() &&
      this.storage()?.decision === 'acknowledgement-required'
    ) {
      this.acknowledged.set((event.target as HTMLInputElement).checked);
    }
  }

  protected requestPair(method: PairingMethod): void {
    if (!this.canSubmit() || this.activeMethod() !== method) return;
    const acknowledgePlaintext =
      this.storage()?.decision === 'acknowledgement-required' &&
      this.acknowledged();
    if (method === 'ssh') {
      this.manualSubmission.set(null);
      this.enrollRequested.emit({ method, acknowledgePlaintext });
      return;
    }
    const code = normalizePairingCode(this.cells().join(''));
    if (code === null || code.length !== PAIRING_CODE_LENGTH) {
      this.codeError.set(
        `Enter all ${PAIRING_CODE_LENGTH} characters of the code shown on the machine.`,
      );
      this.codeInvalid.set(true);
      this.focusCell(this.firstEmptyCell());
      return;
    }
    this.manualSubmission.set({ priorResult: this.result() });
    this.codeError.set(null);
    this.codeInvalid.set(false);
    const empty = this.cells().map(() => '');
    this.cells.set(empty);
    this.syncCellValues(empty);
    this.enrollRequested.emit({ method, code, acknowledgePlaintext });
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    this.requestPair('code');
  }

  protected requestStorageCheck(): void {
    if (!this.locked() && this.result()?.status !== 'paired')
      this.checkStorageRequested.emit();
  }

  protected requestBack(): void {
    if (!this.locked()) this.backRequested.emit();
  }

  protected requestCancel(): void {
    if (!this.locked()) this.cancelRequested.emit();
  }

  /** Select the character so typing over a filled cell replaces it. */
  protected onCellFocus(event: FocusEvent): void {
    (event.target as HTMLInputElement).select();
  }

  protected onCellInput(index: number, event: Event): void {
    const target = event.target as HTMLInputElement;
    const chars = codeChars(target.value);
    if (chars.length > 1) {
      // Autofill or an IME can put several characters in one cell.
      this.fillFrom(index, chars);
      return;
    }
    const char = chars[0] ?? '';
    target.value = char;
    this.setCell(index, char);
    if (char !== '') this.focusCell(index + 1);
  }

  protected onCellKeydown(index: number, event: KeyboardEvent): void {
    switch (event.key) {
      case 'Backspace':
        if (this.cells()[index] === '' && index > 0) {
          event.preventDefault();
          this.setCell(index - 1, '');
          this.focusCell(index - 1);
        }
        return;
      case 'ArrowLeft':
        event.preventDefault();
        this.focusCell(index - 1);
        return;
      case 'ArrowRight':
        event.preventDefault();
        this.focusCell(index + 1);
        return;
      default:
        return;
    }
  }

  protected onCellPaste(index: number, event: ClipboardEvent): void {
    const text = event.clipboardData?.getData('text') ?? '';
    event.preventDefault();
    const chars = codeChars(text);
    if (chars.length === 0) return;
    // A whole code (with or without its hyphen) fills every cell.
    this.fillFrom(chars.length >= PAIRING_CODE_LENGTH ? 0 : index, chars);
  }

  private fillFrom(start: number, chars: readonly string[]): void {
    const next = [...this.cells()];
    let index = start;
    for (const char of chars) {
      if (index >= PAIRING_CODE_LENGTH) break;
      next[index++] = char;
    }
    this.cells.set(next);
    this.codeInvalid.set(false);
    this.syncCellValues(next);
    this.focusCell(Math.min(index, PAIRING_CODE_LENGTH - 1));
  }

  private setCell(index: number, char: string): void {
    const next = [...this.cells()];
    next[index] = char;
    this.cells.set(next);
    this.codeInvalid.set(false);
  }

  /** `[value]` does not rewrite a cell whose model did not change; do it here. */
  private syncCellValues(values: readonly string[]): void {
    this.codeCells().forEach((cell, i) => {
      cell.nativeElement.value = values[i] ?? '';
    });
  }

  private firstEmptyCell(): number {
    const index = this.cells().findIndex((cell) => cell === '');
    return index === -1 ? 0 : index;
  }

  private focusCell(index: number): void {
    if (index < 0 || index >= PAIRING_CODE_LENGTH) return;
    this.codeCells()[index]?.nativeElement.focus();
  }
}

/** Upper-cased ASCII letters and digits; hyphens, spaces and the rest drop. */
function codeChars(text: string): string[] {
  return (text.slice(0, 64).match(ASCII_ALPHANUMERIC) ?? []).map((c) =>
    c.toUpperCase(),
  );
}
