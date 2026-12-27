import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { CdkTrapFocus } from '@angular/cdk/a11y';
import {
  resolveMachineSecurityProfile,
  type MachinesProfileRemoveResult,
  type MachinesTunnelCleanupParams,
} from '@ptah-extension/shared';
import { ArrowLeft, LucideAngularModule, MoreHorizontal } from 'lucide-angular';
import {
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahDisclosureComponent,
  PtahDisclosureLazyDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
import {
  MachinesStore,
  type MachineSecurityFlowViewModel,
  type MachineSecurityFocusIntent,
  type MachineSecurityOutcome,
  type RemoteMachine,
} from '../../services/machines-store';
import { MachineHostKeyStepComponent } from '../add-machine-pane/machine-host-key-step.component';
import { MachineTunnelKeyStepComponent } from '../add-machine-pane/machine-tunnel-key-step.component';
import {
  MachineSettingsEditorComponent,
  type MachineSettingsHostKey,
} from '../machine-settings-editor/machine-settings-editor.component';
import {
  MachineSecurityComponent,
  type MachineSecurityStorageCheck,
} from './machine-security.component';
import { CopyCommandComponent } from '../copy-command/copy-command.component';
import type { MachineBanner } from '../../utils/machine-banners';
import { DisplayTextPipe, displayText } from '../../utils/display-text';
import {
  DRAFT_CLEANUP_RETRY_COPY,
  SECURITY_REFUSAL_COPY,
} from '../../utils/machine-copy';
import { MachineApprovalsComponent } from './machine-approvals.component';
import { MachineStatusComponent } from '../machine-status/machine-status.component';
import {
  ReadinessPanelComponent,
  type ReadinessCounts,
} from '../readiness-panel/readiness-panel.component';
import {
  RemoteSessionListComponent,
  type RemoteSessionOpenRequest,
} from '../remote-session-list/remote-session-list.component';

/** A failed store action as the overview reports it. */
export interface MachinesActionError {
  readonly label: string;
  readonly text: string;
}

const LEGACY_PROFILE = { preset: 'trusted-lan', overrides: {} } as const;
const LEGACY_EFFECTIVE =
  resolveMachineSecurityProfile(LEGACY_PROFILE).effective;

export interface MachineRemovalNotice {
  readonly machineId: string;
  readonly name: string;
  readonly outcome: Extract<MachinesProfileRemoveResult, { status: 'removed' }>;
}

export function machineRemovalMessage({
  name,
  outcome,
}: MachineRemovalNotice): string {
  const credential = outcome.hadCredential
    ? 'The local credential was deleted.'
    : 'There was no local credential.';
  const revocation = outcome.revokedOnWorker
    ? 'The worker confirmed grant revocation.'
    : outcome.revokeAttempted
      ? outcome.remoteRevocation === 'failed'
        ? 'Worker grant revocation was attempted and failed.'
        : 'Worker grant revocation was attempted but could not be confirmed.'
      : 'Worker grant revocation was not attempted.';
  const cleanup =
    outcome.tunnelCleanup.status === 'pending'
      ? 'The tunnel-key line may still be authorized on the machine.'
      : outcome.tunnelCleanup.status === 'removed'
        ? 'The tunnel-key line was removed.'
        : 'No tunnel-key cleanup was needed.';
  return `${name} was removed here. ${credential} ${revocation} ${cleanup}`;
}

/**
 * The selected machine's overview in the detail pane (approved option A):
 * header with name, meta line, state badge, "Readiness check" and the
 * overflow with the destructive remove, the waiting-approval notice, the
 * state banners, the collapsible readiness tile and the sessions.
 *
 * The page owns selection and the existing pane modes. The overview mounts
 * saved-machine security flows and keeps confirmation scoped to the visible row.
 */
@Component({
  selector: 'ptah-machine-overview',
  standalone: true,
  imports: [
    CdkTrapFocus,
    PtahAlertComponent,
    MachineSecurityComponent,
    MachineHostKeyStepComponent,
    MachineTunnelKeyStepComponent,
    MachineSettingsEditorComponent,
    CopyCommandComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahDisclosureComponent,
    PtahDisclosureLazyDirective,
    PtahIconButtonDirective,
    LucideAngularModule,
    DisplayTextPipe,
    MachineApprovalsComponent,
    MachineStatusComponent,
    ReadinessPanelComponent,
    RemoteSessionListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'flex flex-col gap-4 compact:min-w-0',
    'data-testid': 'machine-detail',
  },
  template: `
    <button
      type="button"
      ptahButton
      variant="ghost"
      class="hidden self-start max-[767px]:inline-flex compact:!inline-flex"
      data-testid="machines-narrow-back"
      (click)="backToList.emit()"
    >
      <lucide-angular
        [img]="ArrowLeftIcon"
        class="h-3.5 w-3.5"
        aria-hidden="true"
      />
      All machines
    </button>

    <header class="flex flex-wrap items-start justify-between gap-3">
      <div class="mr-auto flex min-w-0 flex-col gap-1">
        <h2
          class="truncate text-lg font-semibold tracking-tight text-base-content compact:whitespace-normal compact:[overflow-wrap:anywhere]"
        >
          {{ machineName() }}
        </h2>
        <p
          class="text-xs text-base-content-muted"
          data-testid="machine-detail-meta"
        >
          via SSH alias
          <span class="font-mono">{{ machine().alias | displayText }}</span>
          @if (machine().versions?.remote; as remote) {
            · ptah {{ remote.ptahVersion | displayText: 24 }} · protocol
            {{ remote.protocol.max }}
          }
        </p>
      </div>
      <span ptahBadge size="sm" appearance="outline" class="shrink-0">
        <ptah-machine-status
          [state]="machine().state"
          [security]="security()"
        />
      </span>
      <div class="flex shrink-0 gap-2">
        <button
          type="button"
          ptahButton
          data-testid="machine-readiness"
          (click)="openReadiness.emit()"
        >
          Readiness check
        </button>
        @if (canManage()) {
          <div class="dropdown dropdown-end">
            <button
              type="button"
              #machineActions
              ptahIconButton
              variant="secondary"
              [disabled]="securityBusy()"
              label="More machine actions"
              data-testid="machine-actions"
            >
              <lucide-angular
                [img]="MoreIcon"
                class="h-4 w-4"
                aria-hidden="true"
              />
            </button>
            <ul
              class="dropdown-content menu z-10 w-52 rounded-box border border-surface-border bg-base-200 p-1 text-sm"
            >
              <li>
                <button
                  type="button"
                  class="compact:min-h-11 compact:min-w-11 text-state-err focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
                  data-testid="machine-remove"
                  [disabled]="securityBusy() || !!activeFlow()?.draft"
                  (click)="askRemove.emit()"
                >
                  Remove machine
                </button>
              </li>
            </ul>
          </div>
        }
      </div>
    </header>

    <ptah-machine-approvals
      [machineId]="machine().machineId"
      [machineName]="machineName()"
    />

    @if (confirmingRemove()) {
      <div
        cdkTrapFocus
        class="flex flex-col gap-2 rounded-box border border-state-err bg-base-200 px-4 py-3"
        role="alertdialog"
        aria-labelledby="ptah-remove-title"
        aria-describedby="ptah-remove-text"
        [attr.aria-busy]="removing() || busy()"
        data-testid="machine-remove-confirm"
        (keydown.escape)="cancelRemoval($event)"
      >
        <h3 id="ptah-remove-title" class="text-sm font-bold text-base-content">
          Remove {{ machineName() }}?
        </h3>
        <p id="ptah-remove-text" class="text-sm text-base-content">
          @if ((security()?.revision ?? null) !== null) {
            Removes the local record and any stored credential and stops the
            tunnel. Sessions on {{ machineName() }} keep running there. Standard
            removal cleans up this machine's tunnel-key line before trying to
            revoke the worker grant. An unreachable worker may retain its grant.
            The dedicated SSH account and its forwarding policy stay on the
            machine for reuse.
          } @else {
            Deletes the stored token and stops the tunnel. Sessions on
            {{ machineName() }} keep running there.
          }
        </p>
        @if (remoteRemoveBlocked()) {
          <p class="text-sm">
            Verify the host key before attempting remote removal.
          </p>
        }
        @if (removeFailure(); as failure) {
          <p role="alert" class="text-sm">{{ failure }}</p>
        }
        @if (removeCleanupCommand(); as command) {
          <ptah-copy-command [command]="command" />
        }
        @if (offerLocalRemoval()) {
          <p class="text-sm">
            Local-only removal skips remote cleanup and grant revocation. Any
            tunnel-key line or worker grant may remain active.
          </p>
        }
        <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
          <button
            #removeCancel
            type="button"
            ptahButton
            variant="ghost"
            data-testid="machine-remove-confirm-no"
            [attr.aria-disabled]="removing() || busy()"
            (click)="cancelRemoval()"
          >
            Cancel
          </button>
          <button
            type="button"
            ptahButton
            variant="danger"
            size="sm"
            data-testid="machine-remove-confirm-yes"
            [disabled]="removing() || busy() || remoteRemoveBlocked()"
            (click)="confirmRemoval('standard')"
          >
            {{ removing() ? 'Removing…' : 'Remove machine' }}
          </button>
          @if (offerLocalRemoval()) {
            <button
              type="button"
              ptahButton
              variant="danger"
              size="sm"
              data-testid="machine-remove-local"
              [disabled]="removing() || busy()"
              (click)="confirmRemoval('local-only')"
            >
              Remove here, leave the line
            </button>
          }
        </div>
      </div>
    }

    <div
      role="status"
      aria-live="polite"
      [class.sr-only]="!removalNotice()"
      data-testid="machine-removal-outcome"
      class="text-sm"
    >
      @if (removalNotice(); as notice) {
        {{ removalMessage(notice) }}
      }
    </div>

    @if (fixExitError(); as error) {
      <ptah-alert
        tone="error"
        title="Tunnel cleanup needs attention"
        [compact]="true"
        >{{ error }}</ptah-alert
      >
    }

    @if (actionError(); as failure) {
      <div
        class="flex flex-col gap-1 rounded-box border border-state-err px-4 py-3 text-sm"
        role="alert"
        data-testid="machine-action-error"
      >
        <span class="font-bold text-base-content">{{ failure.label }}</span>
        <span class="text-base-content">{{ failure.text }}</span>
      </div>
    }

    @for (banner of banners(); track banner.label) {
      <div
        class="flex flex-wrap items-start justify-between gap-3 rounded-box border px-4 py-3 text-sm"
        [class.border-state-err]="banner.tone === 'err'"
        [class.border-state-need]="banner.tone === 'need'"
        [attr.role]="banner.role"
        data-testid="machine-banner"
      >
        <span class="flex min-w-0 flex-1 flex-col gap-1">
          <span class="font-bold text-base-content">{{ banner.label }}</span>
          <span class="text-base-content">{{ banner.text }}</span>
        </span>
        @switch (canManage() ? banner.action : null) {
          @case ('repair') {
            <button
              type="button"
              ptahButton
              variant="primary"
              data-testid="machine-repair"
              [disabled]="cleanupPending() || securityBusy()"
              (click)="requestRepair()"
            >
              {{ machine().reason ? 'Re-pair' : 'Pair' }}
            </button>
          }
          @case ('retry') {
            <button
              type="button"
              ptahButton
              data-testid="machine-retry"
              [disabled]="
                securityBusy() || security()?.connectivity === 'blocked'
              "
              (click)="retry.emit()"
            >
              Retry now
            </button>
          }
        }
      </div>
    }

    @if (canManage() && security(); as row) {
      <ptah-machine-security
        [security]="row"
        [busy]="
          securityBusy() ||
          confirmingRemove() ||
          activeFlow()?.kind === 'editor' ||
          !!activeFlow()?.draft
        "
        [storageCheck]="storageCheck()"
        [pairing]="pairingOutcome()"
        [focusIntent]="store.securityFocusIntent()"
        [consumeFocus]="consumeFocus"
        (fix)="openSecurity('fix', $event)"
        (reverify)="openSecurity('fix', $event, true)"
        (changeProfile)="openSecurity('editor', $event)"
        (checkKeyring)="checkKeyring($event)"
      />

      @if (activeFlow(); as flow) {
        <section
          class="flex min-w-0 flex-col gap-3 rounded-box border border-surface-border p-4"
          aria-labelledby="machine-security-flow-heading"
        >
          <h3
            #securityHeading
            id="machine-security-flow-heading"
            tabindex="-1"
            class="text-sm font-semibold"
          >
            {{
              flow.kind === 'editor' ? 'Change profile' : 'Fix machine security'
            }}
          </h3>
          @if (flow.draftCancelFailed) {
            <ptah-alert
              tone="error"
              title="Fix needs attention"
              [compact]="true"
            >
              {{ draftCleanupRetry }}
            </ptah-alert>
            <button
              type="button"
              ptahButton
              class="self-start"
              [disabled]="securityBusy()"
              (click)="closeSecurity()"
            >
              Retry cleanup
            </button>
          } @else if (flow.kind === 'editor') {
            <ptah-machine-settings-editor
              mode="change-profile"
              [editor]="flow.editor"
              [machineSecurity]="row"
              [hostKey]="editorHostKey()"
              [busy]="flow.pending.includes('profile-apply')"
              [error]="flowError()"
              (profileChange)="store.setSecurityProfile($event)"
              (resetRequested)="store.setSecurityProfile($event.profile)"
              (expectedFingerprintChange)="store.setExpectedFingerprint($event)"
              (readHostKey)="readHostKey()"
              (checkFingerprint)="store.checkEditorFingerprint()"
              (confirmFingerprint)="store.confirmEditorFingerprint()"
              (apply)="applyProfile()"
              (cancelRequested)="closeSecurity()"
            />
          } @else {
            @if (showHostKey() && effective(); as settings) {
              <h4 class="text-sm font-semibold">Host key</h4>
              <ptah-machine-host-key-step
                [alias]="flow.alias"
                [policy]="settings.hostKey"
                [state]="flow.hostKey"
                [reading]="flow.pending.includes('host-key-observe')"
                [confirming]="flow.pending.includes('host-key-confirm')"
                [busy]="fixOperationBusy()"
                [readFailed]="hostKeyFailure() === 'read'"
                [confirmFailed]="hostKeyFailure() === 'confirm'"
                continueLabel="Continue in Fix"
                (expectedFingerprintChange)="
                  store.setExpectedFingerprint($event)
                "
                (readHostKey)="readHostKey()"
                (confirmHostKey)="confirmHostKey()"
                (continueRequested)="finishHostKey()"
              />
            }
            @if (row.hostTrust !== 'verified') {
              <p class="text-sm">
                Tunnel setup and cleanup require a verified host key.
              </p>
            } @else if (effective(); as settings) {
              @if (row.tunnelKey !== 'verified' || cleanupPending()) {
                <h4 class="text-sm font-semibold">Tunnel-only key</h4>
                <ptah-machine-tunnel-key-step
                  [state]="tunnelState()"
                  [policy]="settings.tunnelKey"
                  [savedTunnel]="ownsVerifiedTunnel() ? null : row.tunnelKey"
                  [savedCleanupOperationId]="
                    ownsVerifiedTunnel() ? null : row.cleanupOperationId
                  "
                  [requirementRelaxed]="relaxedTunnelPolicy()"
                  [operation]="tunnelOperation()"
                  [busy]="
                    busy() ||
                    applyingFix() ||
                    (flow.pending.length > 0 && !tunnelOperation())
                  "
                  [error]="tunnelFailed()"
                  [focusIntent]="store.securityFocusIntent()"
                  [consumeFocus]="consumeFocus"
                  continueLabel="Finish Fix"
                  (installRequested)="installTunnel($event)"
                  (cleanupRequested)="cleanupTunnel($event)"
                  (skipRequested)="store.skipSecurityTunnel()"
                  (continueRequested)="finishTunnel()"
                  (backRequested)="rollbackTunnel()"
                  (cancelRequested)="closeSecurity()"
                  (finishLaterRequested)="closeSecurity()"
                />
              }
            }
            @if (row.credentialStorage?.protection === 'plaintext') {
              <button
                type="button"
                ptahButton
                variant="outline"
                class="self-start"
                [disabled]="securityBusy() || cleanupPending()"
                (click)="requestRepair()"
              >
                Re-pair this machine
              </button>
            }
            @if (flowError(); as error) {
              <ptah-alert
                tone="error"
                title="Fix needs attention"
                [compact]="true"
                >{{ error }}</ptah-alert
              >
            }
            <button
              type="button"
              ptahButton
              variant="ghost"
              class="self-start"
              [disabled]="securityBusy()"
              (click)="closeSecurity()"
            >
              Close Fix
            </button>
          }
        </section>
      }
    }

    <ptah-disclosure
      class="surface-2 rounded-box p-4"
      data-testid="machine-readiness-tile"
      label="Readiness"
      [keepAlive]="false"
    >
      @if (readinessCounts(); as counts) {
        <span
          ptahDisclosureSummary
          class="text-xs font-normal"
          [class.text-base-content-muted]="counts.failed === 0"
          [class.text-state-need]="counts.failed > 0"
          data-testid="machine-readiness-result"
          >{{ counts.passed }} of {{ counts.total }} passed{{
            counts.failed > 0 ? ' · ' + counts.failed + ' failed' : ''
          }}</span
        >
      } @else {
        <span
          ptahDisclosureSummary
          class="text-xs font-normal text-base-content-muted"
          >Checks this machine before sessions run</span
        >
      }
      <ng-template ptahDisclosureLazy>
        <ptah-readiness-panel
          [machine]="machine()"
          class="mt-3"
          (counted)="onReadinessCounted($event)"
        />
      </ng-template>
    </ptah-disclosure>

    <ptah-remote-session-list
      [machine]="sessionMachine()"
      (opened)="opened.emit($event)"
    />
  `,
})
export class MachineOverviewComponent {
  public readonly machine = input.required<RemoteMachine>();
  public readonly banners = input.required<readonly MachineBanner[]>();
  public readonly busy = input(false);
  /** False on a remote browser: pairing, repair, retry and removal are host-only. */
  public readonly canManage = input(true);
  public readonly confirmingRemove = input(false);
  public readonly actionError = input<MachinesActionError | null>(null);

  public readonly openReadiness = output<void>();
  public readonly askRemove = output<void>();
  public readonly cancelRemove = output<void>();
  /** Legacy removal for a row without additive security data. */
  public readonly removeMachine = output<void>();
  /** The shell can retain this notice when the last row unmounts the detail. */
  public readonly removed = output<MachineRemovalNotice>();
  public readonly pairingOutcome = input<{
    machineId: string;
    result: NonNullable<MachineSecurityFlowViewModel['pairing']>;
  } | null>(null);
  public readonly retry = output<void>();
  public readonly repair = output<void>();
  public readonly opened = output<RemoteSessionOpenRequest>();
  public readonly backToList = output<void>();

  protected readonly ArrowLeftIcon = ArrowLeft;
  protected readonly MoreIcon = MoreHorizontal;

  /** The last check result, kept for the machine that it belongs to. */
  private readonly lastCounts = signal<{
    readonly machineId: string;
    readonly counts: ReadinessCounts;
  } | null>(null);
  protected readonly readinessCounts = computed(() => {
    const last = this.lastCounts();
    return last !== null && last.machineId === this.machine().machineId
      ? last.counts
      : null;
  });

  protected readonly store = inject(MachinesStore);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly removeCancel =
    viewChild<ElementRef<HTMLButtonElement>>('removeCancel');
  private readonly machineActions =
    viewChild<ElementRef<HTMLButtonElement>>('machineActions');
  private readonly securityHeading =
    viewChild<ElementRef<HTMLElement>>('securityHeading');
  private readonly flowOwner = signal<{
    machineId: string;
    kind: 'fix' | 'editor';
  } | null>(null);
  private returnFocus: HTMLElement | null = null;
  private readonly hostKeyRequested = signal(false);
  protected readonly hostKeyFailure = signal<'read' | 'confirm' | null>(null);
  protected readonly tunnelFailed = signal(false);
  protected readonly applyingFix = signal(false);
  protected readonly flowError = signal<string | null>(null);
  protected readonly draftCleanupRetry = DRAFT_CLEANUP_RETRY_COPY;
  private readonly fixExitFailure = signal<string | null>(null);
  protected readonly fixExitError = computed(() =>
    this.fixExitFailure() === this.machine().machineId
      ? 'Ptah could not confirm tunnel cleanup. Refresh this machine and open Fix to check for pending cleanup.'
      : null,
  );
  protected readonly removalNotice = signal<MachineRemovalNotice | null>(null);
  protected readonly removalMessage = machineRemovalMessage;
  protected readonly removing = signal(false);
  private readonly removalResult = signal<{
    machineId: string;
    outcome: MachinesProfileRemoveResult | null;
  } | null>(null);

  protected readonly machineName = computed(
    () =>
      displayText(this.machine().displayName) ||
      displayText(this.machine().alias),
  );
  private readonly selectedSecurity = computed(() => {
    const machine = this.machine();
    return machine.security
      ? this.store.machineSecurity(machine.machineId)
      : null;
  });
  protected readonly security = computed(
    () => this.selectedSecurity()?.() ?? null,
  );
  private readonly ownedFlow = computed(() => {
    const owner = this.flowOwner();
    if (!owner) return null;
    const flow = this.store.securityFlow();
    return owner.machineId === flow?.machineId && owner.kind === flow.kind
      ? flow
      : null;
  });
  protected readonly activeFlow = computed(() => {
    const flow = this.ownedFlow();
    return flow?.machineId === this.machine().machineId ? flow : null;
  });
  protected readonly effective = computed(
    () => this.security()?.effectiveProfile?.effective ?? LEGACY_EFFECTIVE,
  );
  protected readonly relaxedTunnelPolicy = computed(
    () =>
      this.security()?.profile?.preset === 'strict' &&
      this.effective()?.tunnelKey !== 'required',
  );
  protected readonly editorHostKey = computed<MachineSettingsHostKey | null>(
    () => {
      const flow = this.activeFlow();
      return flow?.kind === 'editor'
        ? {
            state: flow.hostKey,
            required: this.store.securityEditorNeedsHostKey(),
            reading: flow.pending.includes('host-key-observe'),
            canApply: this.store.canApplySecurityProfile(),
          }
        : null;
    },
  );
  protected readonly showHostKey = computed(
    () => this.hostKeyRequested() || this.security()?.hostTrust !== 'verified',
  );
  protected readonly fixOperationBusy = computed(
    () =>
      this.busy() ||
      this.applyingFix() ||
      this.activeFlow()?.pending.some(
        (op) => op !== 'host-key-observe' && op !== 'host-key-confirm',
      ) === true,
  );
  protected readonly securityBusy = computed(
    () =>
      this.busy() ||
      this.removing() ||
      this.applyingFix() ||
      !!this.activeFlow()?.pending.length,
  );
  protected readonly tunnelOperation = computed(() => {
    const pending = this.activeFlow()?.pending;
    if (pending?.includes('tunnel-install')) return 'install';
    if (pending?.includes('tunnel-cleanup')) return 'cleanup';
    return null;
  });
  protected readonly ownsVerifiedTunnel = computed(() => {
    const installed = this.activeFlow()?.tunnel.installed;
    return (
      installed?.status === 'verified' &&
      this.security()?.cleanupOperationId === installed.operationId
    );
  });
  protected readonly tunnelState = computed(() => {
    const flow = this.activeFlow();
    const state = flow?.tunnel ?? {
      installed: null,
      cleanup: null,
      skipped: false,
    };
    const id = this.security()?.cleanupOperationId;
    const tracked = id ? this.store.pendingTunnelCleanup().get(id) : null;
    return !this.ownsVerifiedTunnel() &&
      !state.cleanup &&
      tracked?.machineId === flow?.machineId &&
      tracked
      ? { ...state, cleanup: tracked.outcome }
      : state;
  });
  protected readonly cleanupPending = computed(
    () =>
      this.security()?.tunnelKey === 'cleanup-pending' ||
      this.tunnelState().cleanup?.status === 'pending',
  );
  private readonly storageFailureGeneration = signal<number | null>(null);
  protected readonly storageCheck =
    computed<MachineSecurityStorageCheck | null>(() => {
      const flow = this.activeFlow();
      if (!flow?.machineId) return null;
      return {
        machineId: flow.machineId,
        generation: flow.generation,
        pending: flow.pending.includes('storage'),
        result: flow.storage,
        failed: this.storageFailureGeneration() === flow.generation,
      };
    });
  protected readonly consumeFocus = (
    intent: MachineSecurityFocusIntent,
  ): boolean =>
    intent.machineId === this.machine().machineId &&
    this.store.consumeSecurityFocus(intent);
  protected readonly sessionMachine = computed<RemoteMachine>(() => {
    const machine = this.machine();
    return machine.state === 'connected' &&
      this.security()?.connectivity === 'blocked'
      ? { ...machine, state: 'offline' }
      : machine;
  });

  protected readonly remoteRemoveBlocked = computed(() => {
    const trust = this.security()?.hostTrust;
    return (
      (trust != null && trust !== 'verified') ||
      this.currentRemovalResult()?.outcome?.status === 'trust-required'
    );
  });
  private readonly currentRemovalResult = computed(() => {
    const result = this.removalResult();
    return this.confirmingRemove() &&
      result?.machineId === this.machine().machineId
      ? result
      : null;
  });
  protected readonly offerLocalRemoval = computed(() => {
    const status = this.currentRemovalResult()?.outcome?.status;
    return (
      this.remoteRemoveBlocked() ||
      this.cleanupPending() ||
      status === 'trust-required' ||
      status === 'cleanup-pending'
    );
  });
  protected readonly removeCleanupCommand = computed(() => {
    const outcome = this.currentRemovalResult()?.outcome;
    return this.remoteRemoveBlocked() || outcome?.status !== 'cleanup-pending'
      ? undefined
      : outcome.cleanup.terminalCommand;
  });
  protected readonly removeFailure = computed(() => {
    const result = this.currentRemovalResult();
    if (!result) return null;
    switch (result.outcome?.status) {
      case 'trust-required':
        return 'Remote removal was blocked by host trust. Verify the host key or remove the machine here.';
      case 'cleanup-pending':
        return 'Tunnel-key cleanup is pending. The machine remains in your list.';
      case 'local-delete-failed':
        return 'Could not finish removing local data. The machine remains in your list. Remote cleanup may have already run.';
      case 'stale':
        return 'The machine settings changed. Review them before retrying removal.';
      default:
        return 'Removal could not be confirmed. Refresh the machine list before retrying.';
    }
  });

  public constructor() {
    effect(() => {
      if (this.confirmingRemove()) {
        const machineId = this.machine().machineId;
        afterNextRender(
          () => {
            if (
              this.confirmingRemove() &&
              this.machine().machineId === machineId
            )
              this.removeCancel()?.nativeElement.focus();
          },
          { injector: this.injector },
        );
      } else {
        this.removalResult.set(null);
      }
    });
    effect(() => {
      const machine = this.machine();
      if (!machine.security && !this.flowOwner()) return;
      const flow = this.store.securityFlow();
      const machineId = machine.machineId;
      if (
        flow?.machineId === machineId &&
        (flow.kind === 'fix' || flow.kind === 'editor')
      ) {
        if (this.ownedFlow() === null)
          this.flowOwner.set({ machineId, kind: flow.kind });
      } else if (this.ownedFlow()) {
        untracked(() => void this.store.closeSecurityFlow());
      }
    });
    this.destroyRef.onDestroy(() => {
      if (this.ownedFlow()) void this.store.closeSecurityFlow();
    });
  }

  protected openSecurity(
    kind: 'editor' | 'fix',
    machineId: string,
    reverify = false,
    focus = true,
  ): boolean {
    if (
      machineId !== this.machine().machineId ||
      this.confirmingRemove() ||
      this.securityBusy()
    )
      return false;
    if (this.activeFlow()?.kind !== kind) {
      if (!this.store.openSecurityFlow({ kind, machineId })) return false;
      this.flowOwner.set({ kind, machineId });
      const element =
        this.securityHeading()?.nativeElement.ownerDocument.activeElement ??
        this.machineActions()?.nativeElement.ownerDocument.activeElement;
      this.returnFocus = element instanceof HTMLElement ? element : null;
      this.flowError.set(null);
      this.fixExitFailure.set(null);
      this.storageFailureGeneration.set(null);
      this.hostKeyFailure.set(null);
      this.tunnelFailed.set(false);
      this.hostKeyRequested.set(false);
    }
    if (reverify) this.hostKeyRequested.set(true);
    if (focus) this.focusSecurityHeading();
    return true;
  }

  protected async closeSecurity(restoreFocus = true): Promise<boolean> {
    const flow = this.activeFlow();
    if (!flow) return true;
    if (this.securityBusy()) return false;
    const closed = await this.store.closeSecurityFlow();
    if (
      this.destroyRef.destroyed ||
      this.machine().machineId !== flow.machineId
    )
      return false;
    if (this.activeFlow()) {
      this.showRefusal(closed);
      return false;
    }
    if (!closed.ok) this.fixExitFailure.set(flow.machineId);
    this.flowOwner.set(null);
    const target = this.returnFocus;
    this.returnFocus = null;
    if (restoreFocus && target)
      afterNextRender(
        () => {
          if (target.isConnected && this.machine().machineId === flow.machineId)
            target.focus();
        },
        { injector: this.injector },
      );
    return (
      closed.ok && closed.value.status !== 'pending' && !this.cleanupPending()
    );
  }

  private focusSecurityHeading(): void {
    const machineId = this.machine().machineId;
    afterNextRender(
      () => {
        if (this.activeFlow()?.machineId === machineId)
          this.securityHeading()?.nativeElement.focus();
      },
      { injector: this.injector },
    );
  }

  protected async checkKeyring(machineId: string): Promise<void> {
    if (machineId !== this.machine().machineId || this.confirmingRemove())
      return;
    if (
      this.activeFlow()?.kind !== 'fix' &&
      !this.openSecurity('fix', machineId, false, false)
    )
      return;
    this.storageFailureGeneration.set(null);
    this.flowError.set(null);
    const generation = this.activeFlow()?.generation;
    const result = await this.store.checkSecurityStorage();
    if (!result.ok && generation === this.activeFlow()?.generation) {
      this.showRefusal(result);
      if ('error' in result)
        this.storageFailureGeneration.set(generation ?? null);
    }
  }

  protected async readHostKey(): Promise<void> {
    this.hostKeyFailure.set(null);
    this.flowError.set(null);
    const request = this.store.observeSecurityHostKey();
    const generation = this.activeFlow()?.generation;
    const result = await request;
    if (generation !== this.activeFlow()?.generation || result.ok) return;
    if (this.showRefusal(result)) return;
    if (this.activeFlow()?.kind === 'editor')
      this.flowError.set('Could not read the host key. Try reading it again.');
    else this.hostKeyFailure.set('read');
  }

  protected async confirmHostKey(): Promise<void> {
    this.hostKeyFailure.set(null);
    this.flowError.set(null);
    const generation = this.activeFlow()?.generation;
    const result = await this.store.confirmSecurityHostKey();
    if (generation !== this.activeFlow()?.generation) return;
    if (result.ok && result.value.status === 'verified') this.finishHostKey();
    else if (!result.ok && !this.showRefusal(result) && 'error' in result)
      this.hostKeyFailure.set('confirm');
  }

  protected finishHostKey(): void {
    this.hostKeyRequested.set(false);
    this.focusSecurityHeading();
  }

  protected async applyProfile(): Promise<void> {
    const generation = this.activeFlow()?.generation;
    this.flowError.set(null);
    const result = await this.store.applySecurityProfile();
    if (generation !== this.activeFlow()?.generation) return;
    if (result.ok && result.value.status === 'applied')
      await this.closeSecurity();
    else if (!result.ok && !this.showRefusal(result))
      this.flowError.set(
        'Could not apply the security profile. The saved settings are still shown.',
      );
  }

  protected async installTunnel(
    operationId: string | undefined,
  ): Promise<void> {
    const flow = this.activeFlow();
    const profile = flow && (flow.editor.draft ?? LEGACY_PROFILE);
    if (
      !flow ||
      !profile ||
      this.securityBusy() ||
      this.security()?.hostTrust !== 'verified'
    )
      return;
    this.tunnelFailed.set(false);
    this.flowError.set(null);
    if (!flow.draft) {
      const preparation = this.store.prepareSecurityDraft(flow.alias, profile);
      const generation = this.activeFlow()?.generation;
      const prepared = await preparation;
      if (this.destroyRef.destroyed) {
        const current = this.ownedFlow();
        if (current?.generation === generation)
          await this.store.closeSecurityFlow();
        return;
      }
      if (generation !== this.activeFlow()?.generation) return;
      if (!prepared.ok) {
        if (!this.showRefusal(prepared))
          this.flowError.set(
            'Could not prepare tunnel setup. Refresh the machine before retrying.',
          );
        return;
      }
    }
    if (this.security()?.hostTrust !== 'verified') return;
    const generation = this.activeFlow()?.generation;
    const result = await this.store.installSecurityTunnel(operationId);
    if (generation === this.activeFlow()?.generation) {
      this.showRefusal(result);
      this.tunnelFailed.set('error' in result);
    }
  }

  protected async cleanupTunnel(operationId: string): Promise<void> {
    const flow = this.activeFlow();
    const row = this.security();
    if (
      !flow?.machineId ||
      !row ||
      row.hostTrust !== 'verified' ||
      this.securityBusy()
    )
      return;
    const draft = flow.draft;
    let target: MachinesTunnelCleanupParams['target'];
    if (
      draft &&
      flow.tunnel.cleanup?.status === 'pending' &&
      flow.tunnel.cleanup.operationId === operationId
    ) {
      target = { draftId: draft.draftId, revision: draft.revision };
    } else if (
      row.revision !== null &&
      row.cleanupOperationId === operationId
    ) {
      target = { machineId: flow.machineId, revision: row.revision };
    } else return;
    this.tunnelFailed.set(false);
    this.flowError.set(null);
    const result = await this.store.cleanupSecurityTunnel({
      target,
      operationId,
    });
    if (result.ok && result.value.status !== 'pending')
      await this.store.loadMachines();
    if (this.activeFlow()?.generation === flow.generation) {
      this.showRefusal(result);
      this.tunnelFailed.set('error' in result);
    }
  }

  protected async rollbackTunnel(): Promise<void> {
    const flow = this.activeFlow();
    if (!flow || this.securityBusy()) return;
    this.flowError.set(null);
    const result = await this.store.rollbackSecurityTunnel();
    if (this.activeFlow()?.generation !== flow.generation) return;
    if (result.ok && result.value.status !== 'pending')
      await this.closeSecurity();
    else {
      this.showRefusal(result);
      this.tunnelFailed.set('error' in result);
    }
  }

  protected async finishTunnel(): Promise<void> {
    const flow = this.activeFlow();
    if (
      !flow ||
      this.securityBusy() ||
      (this.cleanupPending() && !this.ownsVerifiedTunnel())
    )
      return;
    if (flow.tunnel.installed?.status !== 'verified') {
      await this.closeSecurity();
      return;
    }
    this.applyingFix.set(true);
    this.flowError.set(null);
    try {
      const result = await this.store.saveSecurityDraft();
      if (this.activeFlow()?.generation !== flow.generation) return;
      if (
        !this.showRefusal(result) &&
        (!result.ok || result.value.status !== 'saved')
      )
        this.flowError.set(
          'Ptah could not save the verified tunnel key. Retry or close Fix to roll it back.',
        );
      if (result.ok && result.value.status === 'saved') {
        this.applyingFix.set(false);
        await this.closeSecurity();
      }
    } finally {
      this.applyingFix.set(false);
    }
  }

  private showRefusal(result: MachineSecurityOutcome<unknown>): boolean {
    if (!('refused' in result)) return false;
    this.flowError.set(SECURITY_REFUSAL_COPY[result.refused]);
    return true;
  }

  protected async requestRepair(): Promise<void> {
    const id = this.machine().machineId;
    if (this.cleanupPending() || this.securityBusy()) return;
    const closed = await this.closeSecurity(false);
    if (closed && !this.destroyRef.destroyed && this.machine().machineId === id)
      this.repair.emit();
  }

  protected cancelRemoval(event?: Event): void {
    event?.stopPropagation();
    if (this.removing() || this.busy()) return;
    this.cancelRemove.emit();
    this.machineActions()?.nativeElement.focus();
  }

  protected async confirmRemoval(
    mode: 'standard' | 'local-only',
  ): Promise<void> {
    if (
      !this.confirmingRemove() ||
      this.securityBusy() ||
      (mode === 'standard'
        ? this.remoteRemoveBlocked()
        : !this.offerLocalRemoval())
    )
      return;
    const machineId = this.machine().machineId;
    const name = this.machineName();
    if (this.security()?.revision == null) {
      if (mode === 'standard') this.removeMachine.emit();
      return;
    }
    if (this.activeFlow()?.draft) return;
    this.removing.set(true);
    this.removalNotice.set(null);
    this.removalResult.set(null);
    this.removeCancel()?.nativeElement.focus();
    try {
      const result = await this.store.removeWithProfile(machineId, mode);
      if (result.ok && result.value.status === 'removed') {
        const notice = { machineId, name, outcome: result.value };
        this.removalNotice.set(notice);
        this.removed.emit(notice);
        if (
          !this.destroyRef.destroyed &&
          this.machine().machineId === machineId
        )
          this.cancelRemove.emit();
      } else if (
        !this.destroyRef.destroyed &&
        this.machine().machineId === machineId
      ) {
        this.removalResult.set({
          machineId,
          outcome: result.ok ? result.value : null,
        });
      }
    } finally {
      this.removing.set(false);
    }
  }

  protected onReadinessCounted(counts: ReadinessCounts): void {
    this.lastCounts.set({ machineId: this.machine().machineId, counts });
  }
}
