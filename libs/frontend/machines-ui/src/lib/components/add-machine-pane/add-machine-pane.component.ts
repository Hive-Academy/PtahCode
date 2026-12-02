import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
  type ElementRef,
  type OnInit,
} from '@angular/core';
import {
  MACHINE_SSH_ALIAS_PATTERN,
  resolveMachineSecurityProfile,
  type MachinePairingSelection,
  type MachineSecurityProfile,
  type MachinesTunnelCleanupParams,
} from '@ptah-extension/shared';
import {
  MotionStageDirective,
  PtahButtonDirective,
  PtahFieldComponent,
  PtahInputDirective,
} from '@ptah-extension/ui';
import {
  MachinesStore,
  type MachineSecurityFlowViewModel,
  type MachineSecurityFocusIntent,
  type MachineSecurityOutcome,
  type RemoteMachine,
} from '../../services/machines-store';
import { displayText } from '../../utils/display-text';
import {
  DRAFT_CLEANUP_RETRY_COPY,
  MACHINE_REASON_COPY,
  SECURITY_REFUSAL_COPY,
} from '../../utils/machine-copy';
import { MachineSettingsEditorComponent } from '../machine-settings-editor/machine-settings-editor.component';
import { MachineHostKeyStepComponent } from './machine-host-key-step.component';
import {
  MachinePairingStepComponent,
  type MachinePairingRequest,
} from './machine-pairing-step.component';
import {
  MachineStepperComponent,
  type MachineWizardStep,
} from './machine-stepper.component';
import { MachineSummaryStepComponent } from './machine-summary-step.component';
import { MachineTunnelKeyStepComponent } from './machine-tunnel-key-step.component';
import { MachineWorkspacesStepComponent } from './machine-workspaces-step.component';

let nextPaneId = 0;

const STEPS: readonly MachineWizardStep[] = [
  'alias',
  'profile',
  'host-key',
  'tunnel-key',
  'workspaces',
  'pairing',
  'summary',
];
const TITLES: Record<MachineWizardStep, string> = {
  alias: 'Add machine',
  profile: 'Choose a security profile',
  'host-key': 'Verify host key',
  'tunnel-key': 'Set up tunnel key',
  workspaces: 'Choose workspaces',
  pairing: 'Pair the machine',
  summary: 'Pairing summary',
};
const LEGACY_PROFILE: MachineSecurityProfile = {
  preset: 'trusted-lan',
  overrides: {},
};

export interface MachinePairingOutcome {
  readonly machineId: string;
  readonly result: NonNullable<MachineSecurityFlowViewModel['pairing']>;
}

@Component({
  selector: 'ptah-add-machine-pane',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    MotionStageDirective,
    PtahButtonDirective,
    PtahFieldComponent,
    PtahInputDirective,
    MachineStepperComponent,
    MachineSettingsEditorComponent,
    MachineHostKeyStepComponent,
    MachineTunnelKeyStepComponent,
    MachineWorkspacesStepComponent,
    MachinePairingStepComponent,
    MachineSummaryStepComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block',
    '(keydown.escape)': 'escape($event)',
  },
  template: `
    <div
      class="mx-auto flex w-full max-w-4xl flex-col gap-4 md:flex-row md:gap-8"
      [attr.aria-busy]="busy() ? 'true' : null"
    >
      <ptah-machine-stepper
        [currentStep]="step()"
        [completedSteps]="completed()"
        [skippedSteps]="skipped()"
        [busy]="busy() || saved() || cleanupPending()"
        [label]="repairRow() ? 'Re-pair progress' : 'Add machine progress'"
        (stepRequested)="backTo($event)"
      />
      <section
        class="flex min-w-0 flex-1 flex-col gap-4"
        [attr.aria-labelledby]="headingId"
        ptahMotionStage
        [motionIndex]="stepIndex()"
      >
        @if (repairRow(); as row) {
          <div
            class="rounded-box border border-surface-border bg-base-200 p-3 text-sm"
          >
            <p class="font-semibold">Re-pair {{ repairName() }}</p>
            <p data-testid="add-machine-reason">{{ repairReason() }}</p>
            <ptah-field
              label="SSH alias"
              appearance="stacked"
              hint="Alias locked"
            >
              <input
                ptahInput
                size="sm"
                tone="mono"
                readonly
                [value]="row.alias"
                data-testid="add-machine-alias"
              />
            </ptah-field>
          </div>
        }
        <h2
          #heading
          [id]="headingId"
          tabindex="-1"
          class="text-lg font-semibold"
        >
          {{ title() }}
        </h2>
        <p class="sr-only" aria-live="polite" aria-atomic="true">
          {{ announcement() }}
        </p>
        @if (
          flow()?.draftCancelFailed ? draftCleanupRetry : error();
          as message
        ) {
          <p
            class="rounded-box border border-state-err p-3 text-sm"
            role="alert"
            data-testid="add-machine-failure"
          >
            {{ message }}
          </p>
        }
        @if (flow()?.draftCancelFailed) {
          <button
            type="button"
            ptahButton
            class="self-start"
            [disabled]="busy()"
            (click)="retryDraftCleanup()"
          >
            Retry cleanup
          </button>
        } @else if (flow(); as current) {
          @switch (step()) {
            @case ('alias') {
              <form
                class="flex flex-col gap-3"
                novalidate
                data-testid="add-machine-form"
                (submit)="continueAlias($event)"
              >
                <ptah-field
                  label="SSH alias"
                  appearance="stacked"
                  [hint]="
                    suggestionsFailed()
                      ? 'Could not read suggestions from ~/.ssh/config. You can still type any alias.'
                      : 'Hosts from your ~/.ssh/config. You can type any alias.'
                  "
                  [error]="aliasError()"
                  [attr.data-testid]="
                    aliasError() ? 'add-machine-alias-error' : null
                  "
                >
                  <input
                    ptahInput
                    size="sm"
                    tone="mono"
                    type="text"
                    maxlength="64"
                    autocomplete="off"
                    spellcheck="false"
                    [attr.list]="aliasListId"
                    [value]="alias()"
                    [disabled]="busy()"
                    data-testid="add-machine-alias"
                    (input)="editAlias($event)"
                  />
                </ptah-field>
                <datalist [id]="aliasListId" data-testid="add-machine-aliases">
                  @for (option of aliasOptions(); track option) {
                    <option [value]="option"></option>
                  }
                </datalist>
                @if (duplicate(); as row) {
                  @if (!isConnected(row)) {
                    <p class="text-sm">
                      Continue to re-pair this machine using its existing row.
                    </p>
                  }
                }
                <div class="flex flex-wrap gap-2">
                  <button type="submit" ptahButton [disabled]="busy()">
                    Continue
                  </button>
                  <ng-container [ngTemplateOutlet]="cancelButton" />
                </div>
              </form>
            }
            @case ('profile') {
              <ptah-machine-settings-editor
                mode="add"
                [editor]="editor()"
                [busy]="busy()"
                (profileChange)="profile.set($event)"
                (resetRequested)="profile.set($event.profile)"
                (apply)="prepare($event)"
                (cancelRequested)="cancel()"
              />
              <ng-container [ngTemplateOutlet]="backButton" />
            }
            @case ('host-key') {
              @if (current.draft && settings(); as effective) {
                <ptah-machine-host-key-step
                  [alias]="current.alias"
                  [state]="current.hostKey"
                  [policy]="effective.hostKey"
                  [reading]="current.pending.includes('host-key-observe')"
                  [confirming]="current.pending.includes('host-key-confirm')"
                  [busy]="working()"
                  [readFailed]="readFailed()"
                  [confirmFailed]="confirmFailed()"
                  (expectedFingerprintChange)="editFingerprint($event)"
                  (readHostKey)="readHostKey()"
                  (confirmHostKey)="confirmHostKey()"
                  (continueRequested)="afterHostKey()"
                />
              } @else {
                <button
                  type="button"
                  ptahButton
                  [disabled]="busy()"
                  (click)="prepareRepair()"
                >
                  Retry
                </button>
              }
              <div class="flex flex-wrap gap-2">
                @if (!repairRow()) {
                  <ng-container [ngTemplateOutlet]="backButton" />
                }
                <ng-container [ngTemplateOutlet]="cancelButton" />
              </div>
            }
            @case ('tunnel-key') {
              @if (settings(); as effective) {
                <ptah-machine-tunnel-key-step
                  [state]="tunnel()"
                  [policy]="effective.tunnelKey"
                  [savedTunnel]="
                    ownsStagedTunnel()
                      ? null
                      : (rowSecurity()?.tunnelKey ?? null)
                  "
                  [savedCleanupOperationId]="
                    ownsStagedTunnel()
                      ? null
                      : (rowSecurity()?.cleanupOperationId ?? null)
                  "
                  [requirementRelaxed]="requirementRelaxed()"
                  [operation]="tunnelOperation()"
                  [busy]="working()"
                  [error]="tunnelFailed()"
                  [focusIntent]="store.securityFocusIntent()"
                  [consumeFocus]="consumeFocus"
                  (installRequested)="install($event)"
                  (cleanupRequested)="cleanup($event)"
                  (skipRequested)="skipTunnel()"
                  (continueRequested)="enterWorkspaces()"
                  (backRequested)="back()"
                  (cancelRequested)="cancel()"
                  (finishLaterRequested)="cancel()"
                />
              }
            }
            @case ('workspaces') {
              @if (settings(); as effective) {
                <ptah-machine-workspaces-step
                  [state]="current.workspaces"
                  [scope]="effective.workspaceScope"
                  [accessMode]="effective.workspaceAccess"
                  [loading]="current.pending.includes('inventory')"
                  [busy]="working()"
                  [discoveryFailed]="discoveryFailed()"
                  [inventoryChanged]="
                    current.pairing?.status === 'inventory-changed'
                  "
                  (refreshRequested)="loadInventory()"
                  (selectionChange)="selectWorkspaces($event)"
                  (continueRequested)="enterPairing()"
                />
              }
              <div class="flex flex-wrap gap-2">
                @if (!saved() && completed().length) {
                  <ng-container [ngTemplateOutlet]="backButton" />
                }
                <ng-container [ngTemplateOutlet]="cancelButton" />
              </div>
            }
            @case ('pairing') {
              <ptah-machine-pairing-step
                [selection]="current.workspaces.selection"
                [storage]="current.storage"
                [cleanupPending]="cleanupPending()"
                [result]="current.pairing"
                [error]="current.error"
                [checkingStorage]="current.pending.includes('storage')"
                [pairing]="current.pending.includes('pairing')"
                [busy]="working()"
                [generation]="current.generation"
                [focusIntent]="store.securityFocusIntent()"
                [consumeFocus]="consumeFocus"
                (enrollRequested)="enroll($event)"
                (checkStorageRequested)="checkStorage()"
                (backRequested)="back()"
                (cancelRequested)="cancel()"
              />
            }
            @case ('summary') {
              @if (current.summary; as summary) {
                <ptah-machine-summary-step
                  [summary]="summary"
                  [security]="rowSecurity()"
                  (openInMachines)="finish($event)"
                />
              }
            }
          }
        } @else if (!busy()) {
          <ng-container [ngTemplateOutlet]="cancelButton" />
        }
      </section>
    </div>
    <ng-template #cancelButton>
      <button
        type="button"
        ptahButton
        variant="ghost"
        data-testid="add-machine-cancel"
        [disabled]="busy()"
        (click)="cancel()"
      >
        Cancel
      </button>
    </ng-template>
    <ng-template #backButton>
      <button
        type="button"
        ptahButton
        variant="ghost"
        [disabled]="busy()"
        (click)="back()"
      >
        Back
      </button>
    </ng-template>
  `,
})
export class AddMachinePaneComponent implements OnInit {
  protected readonly store = inject(MachinesStore);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  public readonly machine = input<RemoteMachine | null>(null);
  public readonly paired = output<RemoteMachine>();
  public readonly cancelled = output<void>();
  public readonly cleanupRequired = output<string>();
  public readonly pairingOutcome = output<MachinePairingOutcome>();

  private readonly instanceId = nextPaneId++;
  protected readonly headingId = `ptah-machine-step-${this.instanceId}`;
  protected readonly aliasListId = `ptah-machine-aliases-${this.instanceId}`;
  protected readonly alias = signal('');
  protected readonly aliasError = signal<string | null>(null);
  protected readonly suggestionsFailed = signal(false);
  protected readonly aliasOptions = signal<readonly string[]>([]);
  protected readonly repairRow = signal<RemoteMachine | null>(null);
  protected readonly step = signal<MachineWizardStep>('alias');
  protected readonly skipped = signal<readonly MachineWizardStep[]>([]);
  protected readonly completed = signal<readonly MachineWizardStep[]>([]);
  protected readonly working = signal(false);
  protected readonly saved = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly draftCleanupRetry = DRAFT_CLEANUP_RETRY_COPY;
  protected readonly readFailed = signal(false);
  protected readonly confirmFailed = signal(false);
  protected readonly tunnelFailed = signal(false);
  protected readonly discoveryFailed = signal(false);
  protected readonly announcement = signal('');
  protected readonly profile = signal<MachineSecurityProfile | null>(null);
  private announcementTimer: ReturnType<typeof setTimeout> | undefined;
  private opened = false;

  protected readonly flow = computed(() => {
    const flow = this.store.securityFlow();
    if (flow?.kind === 'add' && !this.repairRow()) return flow;
    return flow?.kind === 'repair' &&
      flow.machineId === this.repairRow()?.machineId
      ? flow
      : null;
  });
  protected readonly rowSecurity = computed(() => {
    const id = this.flow()?.machineId;
    return id ? this.store.machineSecurity(id)() : null;
  });
  protected readonly busy = computed(
    () => this.working() || !!this.flow()?.pending.length,
  );
  protected readonly stepIndex = computed(() => STEPS.indexOf(this.step()));
  protected readonly title = computed(() => TITLES[this.step()]);
  protected readonly settings = computed(
    () => this.flow()?.editor.effective?.effective,
  );
  protected readonly repairName = computed(() => {
    const row = this.repairRow();
    return row ? displayText(row.displayName) || displayText(row.alias) : '';
  });
  protected readonly repairReason = computed(() => {
    const reason = this.repairRow()?.reason;
    return reason
      ? MACHINE_REASON_COPY[reason]
      : 'Pair this machine again using its saved alias.';
  });
  protected readonly duplicate = computed(() =>
    this.store.machines().find((row) => row.alias === this.alias()),
  );
  protected readonly editor = computed(() => {
    const draft = this.profile();
    return {
      saved: null,
      draft,
      effective: draft && resolveMachineSecurityProfile(draft),
      changed: !!draft,
      applyResult: null,
    };
  });
  protected readonly requirementRelaxed = computed(() => {
    const profile = this.flow()?.editor.draft;
    return (
      !!profile &&
      resolveMachineSecurityProfile({ preset: profile.preset, overrides: {} })
        .effective.tunnelKey === 'required' &&
      this.settings()?.tunnelKey !== 'required'
    );
  });
  protected readonly ownsStagedTunnel = computed(() => {
    const installed = this.flow()?.tunnel.installed;
    return (
      installed?.status === 'verified' &&
      this.rowSecurity()?.cleanupOperationId === installed.operationId
    );
  });
  protected readonly tunnel = computed(() => {
    const state = this.flow()?.tunnel ?? {
      installed: null,
      cleanup: null,
      skipped: false,
    };
    const id = this.rowSecurity()?.cleanupOperationId;
    const tracked = id ? this.store.pendingTunnelCleanup().get(id) : null;
    return !this.ownsStagedTunnel() &&
      !state.cleanup &&
      tracked?.machineId === this.flow()?.machineId &&
      tracked
      ? { ...state, cleanup: tracked.outcome }
      : state;
  });
  protected readonly cleanupPending = computed(
    () =>
      !!this.flow()?.draftCancelFailed ||
      this.tunnel().cleanup?.status === 'pending' ||
      (!this.ownsStagedTunnel() &&
        this.rowSecurity()?.tunnelKey === 'cleanup-pending'),
  );
  protected readonly tunnelOperation = computed(() => {
    const pending = this.flow()?.pending;
    if (pending?.includes('tunnel-install')) return 'install';
    if (pending?.includes('tunnel-cleanup')) return 'cleanup';
    return null;
  });
  protected readonly consumeFocus = (
    intent: MachineSecurityFocusIntent,
  ): boolean =>
    this.flow()?.generation === intent.generation &&
    this.store.consumeSecurityFocus(intent);

  public constructor() {
    this.destroyRef.onDestroy(() => {
      clearTimeout(this.announcementTimer);
      if (this.opened && this.flow()) void this.store.closeSecurityFlow();
    });
  }

  public ngOnInit(): void {
    const row = this.machine();
    if (row) {
      this.openRepair(row);
    } else {
      this.opened = this.store.openSecurityFlow({ kind: 'add' });
      if (this.opened) void this.loadAliases();
      else this.error.set('Wait for the current machine operation to finish.');
      this.focusHeading();
    }
  }

  private async loadAliases(): Promise<void> {
    try {
      const result = await this.store.sshAliases();
      if (this.destroyRef.destroyed) return;
      this.suggestionsFailed.set(!result.ok);
      if (result.ok)
        this.aliasOptions.set(
          [
            ...new Set(
              result.value.filter((alias) =>
                MACHINE_SSH_ALIAS_PATTERN.test(alias),
              ),
            ),
          ].slice(0, 200),
        );
    } catch {
      if (!this.destroyRef.destroyed) this.suggestionsFailed.set(true);
    }
  }

  protected isConnected(row: RemoteMachine): boolean {
    return (
      (this.store.machineSecurity(row.machineId)()?.connectivity ??
        row.state) === 'connected'
    );
  }

  protected editAlias(event: Event): void {
    this.alias.set((event.target as HTMLInputElement).value.trim());
    this.aliasError.set(null);
    this.error.set(null);
  }

  protected async continueAlias(event: Event): Promise<void> {
    event.preventDefault();
    if (this.step() !== 'alias' || this.busy() || !this.flow()) return;
    if (!MACHINE_SSH_ALIAS_PATTERN.test(this.alias())) {
      this.aliasError.set('Enter a valid SSH alias.');
      return;
    }
    const row = this.duplicate();
    if (row) {
      if (this.isConnected(row)) {
        this.error.set('This machine is already added and connected.');
        return;
      }
      if ((await this.retire())?.ok) this.openRepair(row);
      return;
    }
    this.advance('profile');
  }

  private openRepair(row: RemoteMachine): void {
    this.repairRow.set(row);
    this.completed.set([]);
    this.saved.set(false);
    this.skipped.set(['alias', 'profile']);
    this.go('host-key');
    this.opened = this.store.openSecurityFlow({
      kind: 'repair',
      machineId: row.machineId,
    });
    if (this.opened) void this.prepareRepair();
    else
      this.error.set(
        'Could not open re-pairing. Refresh the machine list and try again.',
      );
  }

  protected prepareRepair(): Promise<void> {
    const row = this.repairRow();
    return row
      ? this.prepare(
          this.rowSecurity()?.profile ??
            row.security?.profile ??
            LEGACY_PROFILE,
        )
      : Promise.resolve();
  }

  protected async prepare(profile: MachineSecurityProfile): Promise<void> {
    const flow = this.flow();
    if (!flow || this.busy() || this.saved()) return;
    const alias = flow.aliasLocked ? flow.alias : this.alias();
    this.error.set(null);
    this.working.set(true);
    const request = this.store.prepareSecurityDraft(alias, profile);
    const generation = this.flow()?.generation;
    const result = await request;
    this.working.set(false);
    if (this.closeAfterDestroy(generation) || !this.flow()) return;
    if (!result.ok || this.flow()?.draft !== result.value) {
      if (this.cleanupPending()) this.go('tunnel-key');
      this.showRefusal(
        result,
        'Could not prepare the machine settings. Try again.',
      );
      return;
    }
    if (this.repairRow() && this.rowSecurity()?.hostTrust === 'verified') {
      this.skipped.update((steps) => [...steps, 'host-key']);
      this.afterHostKey();
    } else {
      if (!this.repairRow()) this.advance('host-key');
      void this.readHostKey();
    }
  }

  protected editFingerprint(value: string): void {
    this.readFailed.set(false);
    this.confirmFailed.set(false);
    this.store.setExpectedFingerprint(value);
  }

  protected async readHostKey(): Promise<void> {
    this.error.set(null);
    this.readFailed.set(false);
    this.confirmFailed.set(false);
    const request = this.store.observeSecurityHostKey();
    const generation = this.flow()?.generation;
    const result = await request;
    if (generation === this.flow()?.generation && !this.destroyRef.destroyed) {
      this.showRefusal(result);
      this.readFailed.set('error' in result);
    }
  }

  protected async confirmHostKey(): Promise<void> {
    this.error.set(null);
    this.confirmFailed.set(false);
    const generation = this.flow()?.generation;
    const result = await this.store.confirmSecurityHostKey();
    if (generation === this.flow()?.generation && !this.destroyRef.destroyed) {
      this.showRefusal(result);
      this.confirmFailed.set('error' in result);
    }
  }

  protected afterHostKey(): void {
    if (this.busy() || !this.flow()?.draft) return;
    const savedTunnel = this.rowSecurity()?.tunnelKey;
    if (
      this.repairRow() &&
      !this.cleanupPending() &&
      (savedTunnel === 'verified' ||
        (this.settings()?.tunnelKey !== 'required' &&
          this.store.skipSecurityTunnel()))
    ) {
      this.skipped.update((steps) =>
        steps.includes('tunnel-key') ? steps : [...steps, 'tunnel-key'],
      );
      this.enterWorkspaces();
    } else {
      this.advance('tunnel-key');
    }
  }

  protected async install(operationId?: string): Promise<void> {
    this.error.set(null);
    const generation = this.flow()?.generation;
    this.tunnelFailed.set(false);
    const result = await this.store.installSecurityTunnel(operationId);
    if (generation === this.flow()?.generation && !this.destroyRef.destroyed) {
      this.showRefusal(result);
      this.tunnelFailed.set('error' in result);
    }
  }

  protected async cleanup(operationId: string): Promise<void> {
    const flow = this.flow();
    if (!flow || this.busy()) return;
    const row = this.rowSecurity();
    let target: MachinesTunnelCleanupParams['target'];
    if (
      flow.draft &&
      flow.tunnel.cleanup?.status === 'pending' &&
      flow.tunnel.cleanup.operationId === operationId
    ) {
      const { draftId, revision } = flow.draft;
      target = { draftId, revision };
    } else if (
      flow.machineId &&
      row?.revision != null &&
      row.cleanupOperationId === operationId
    ) {
      target = { machineId: flow.machineId, revision: row.revision };
    } else return;

    this.error.set(null);
    this.tunnelFailed.set(false);
    this.working.set(true);
    const result = await this.store.cleanupSecurityTunnel({
      target,
      operationId,
    });
    if (result.ok && result.value.status !== 'pending')
      await this.store.loadMachines();
    this.working.set(false);
    if (
      flow.generation !== this.flow()?.generation ||
      this.destroyRef.destroyed
    )
      return;
    this.showRefusal(result);
    this.tunnelFailed.set('error' in result);
    if (
      result.ok &&
      result.value.status !== 'pending' &&
      'machineId' in target
    ) {
      // Saved-row cleanup updates the machine revision outside the draft.
      const refreshed = this.store
        .machines()
        .find((machine) => machine.machineId === target.machineId);
      if (refreshed && (await this.retire())?.ok) this.openRepair(refreshed);
    }
  }

  protected skipTunnel(): void {
    if (this.store.skipSecurityTunnel()) this.enterWorkspaces();
  }

  protected enterWorkspaces(): void {
    if (this.busy() || this.cleanupPending()) return;
    this.advance('workspaces');
    void this.loadInventory();
  }

  protected async loadInventory(): Promise<void> {
    this.error.set(null);
    this.discoveryFailed.set(false);
    const generation = this.flow()?.generation;
    const result = await this.store.loadSecurityInventory();
    if (generation === this.flow()?.generation && !this.destroyRef.destroyed) {
      this.showRefusal(result);
      this.discoveryFailed.set('error' in result);
    }
  }

  protected selectWorkspaces(selection: MachinePairingSelection | null): void {
    this.store.setSecurityWorkspaceSelection(selection);
  }

  protected async enterPairing(): Promise<void> {
    const flow = this.flow();
    if (!flow?.workspaces.selection || this.busy() || this.cleanupPending())
      return;
    this.error.set(null);
    if (!this.saved()) {
      this.working.set(true);
      const result = await this.store.saveSecurityDraft();
      this.working.set(false);
      if (
        this.closeAfterDestroy(flow.generation) ||
        this.flow()?.generation !== flow.generation
      )
        return;
      if (!result.ok || result.value.status !== 'saved') {
        this.showRefusal(
          result,
          'Could not save this machine. Resolve pending cleanup or retry the save.',
        );
        return;
      }
      this.saved.set(true);
    }
    if (this.cleanupPending()) {
      this.go('tunnel-key');
      return;
    }
    this.advance('pairing');
    void this.checkStorage();
  }

  protected async checkStorage(): Promise<void> {
    this.error.set(null);
    const generation = this.flow()?.generation;
    const result = await this.store.checkSecurityStorage();
    if (generation === this.flow()?.generation && !this.destroyRef.destroyed)
      this.showRefusal(result);
  }

  protected async enroll(request: MachinePairingRequest): Promise<void> {
    const flow = this.flow();
    if (
      !flow?.machineId ||
      !this.saved() ||
      this.busy() ||
      this.cleanupPending()
    )
      return;
    this.error.set(null);
    const result = await this.store.enroll(
      request.method,
      request.method === 'code' ? request.code : undefined,
      request.acknowledgePlaintext,
    );
    if (
      this.closeAfterDestroy(flow.generation) ||
      this.flow()?.generation !== flow.generation
    )
      return;
    this.showRefusal(result);
    if (!result.ok) return;
    if ('compensation' in result.value && result.value.compensation) {
      this.pairingOutcome.emit({
        machineId: flow.machineId,
        result: result.value,
      });
    }
    if (
      result.value.status === 'paired' &&
      this.flow()?.summary?.machineId === flow.machineId
    ) {
      this.advance('summary');
    } else if (
      result.value.status === 'inventory-changed' &&
      !result.value.compensation
    ) {
      this.go('workspaces');
      this.announce(
        'The workspace inventory changed. Refresh and confirm the selection again.',
      );
    }
  }

  protected back(): void {
    const earlier = STEPS.slice(0, STEPS.indexOf(this.step()));
    const target = earlier
      .reverse()
      .find((step) => !this.skipped().includes(step));
    if (target) void this.backTo(target);
  }

  protected async backTo(target: MachineWizardStep): Promise<void> {
    if (
      this.busy() ||
      this.cleanupPending() ||
      this.step() === 'summary' ||
      !this.completed().includes(target) ||
      this.skipped().includes(target) ||
      STEPS.indexOf(target) >= STEPS.indexOf(this.step()) ||
      (this.saved() && target !== 'workspaces')
    )
      return;
    const flow = this.flow();
    this.error.set(null);
    if (
      flow?.draft &&
      !this.saved() &&
      STEPS.indexOf(target) <= STEPS.indexOf('tunnel-key')
    ) {
      this.working.set(true);
      const result = await this.store.rollbackSecurityTunnel();
      this.working.set(false);
      if (
        this.destroyRef.destroyed ||
        this.flow()?.generation !== flow.generation
      )
        return;
      if (!result.ok || result.value.status === 'pending') {
        this.go('tunnel-key');
        this.showRefusal(result);
        this.tunnelFailed.set('error' in result);
        return;
      }
    }
    this.completed.update((steps) =>
      steps.filter((step) => STEPS.indexOf(step) < STEPS.indexOf(target)),
    );
    this.go(target);
    if (target === 'host-key') void this.readHostKey();
  }

  protected escape(event: Event): void {
    event.stopPropagation();
    void this.cancel();
  }

  protected async cancel(): Promise<void> {
    if (this.busy() || this.step() === 'summary') return;
    const flow = this.flow();
    const savedCleanupId = this.rowSecurity()?.cleanupOperationId;
    const outcome = await this.retire();
    if (!outcome?.ok) return;

    const id =
      outcome.value.status === 'pending'
        ? outcome.value.operationId
        : savedCleanupId;
    const row = this.store
      .machines()
      .find(
        (machine) =>
          machine.security?.tunnel === 'cleanup-pending' &&
          (id
            ? machine.security.cleanupOperationId === id
            : machine.machineId === flow?.machineId),
      );
    if (row) this.cleanupRequired.emit(row.machineId);
    else this.cancelled.emit();
  }

  protected async finish(machineId: string): Promise<void> {
    const summary = this.flow()?.summary;
    if (this.busy() || summary?.machineId !== machineId) return;
    const result = await this.retire();
    if (result?.ok && !this.flow()) this.paired.emit(summary);
  }

  protected retryDraftCleanup(): void {
    const summary = this.flow()?.summary;
    if (this.step() === 'summary' && summary)
      void this.finish(summary.machineId);
    else void this.cancel();
  }

  private async retire() {
    this.working.set(true);
    const result = this.flow()
      ? await this.store.closeSecurityFlow()
      : ({ ok: true, value: { status: 'not-needed' } } as const);
    this.working.set(false);
    if (this.destroyRef.destroyed) return null;
    this.opened = !!this.flow();
    if (!result.ok) this.showRefusal(result, this.draftCleanupRetry);
    return result;
  }

  private showRefusal(
    result: MachineSecurityOutcome<unknown>,
    fallback?: string,
  ): void {
    if ('refused' in result)
      this.error.set(SECURITY_REFUSAL_COPY[result.refused]);
    else if (fallback) this.error.set(fallback);
  }

  private closeAfterDestroy(generation: number | undefined): boolean {
    if (!this.destroyRef.destroyed) return false;
    if (generation !== undefined && this.flow()?.generation === generation)
      void this.store.closeSecurityFlow();
    return true;
  }

  private advance(target: MachineWizardStep): void {
    const current = this.step();
    if (
      !this.skipped().includes(current) &&
      !this.completed().includes(current)
    )
      this.completed.update((steps) => [...steps, current]);
    this.go(target);
  }

  private go(target: MachineWizardStep): void {
    this.error.set(null);
    this.step.set(target);
    this.focusHeading();
  }

  private focusHeading(): void {
    afterNextRender(() => this.heading()?.nativeElement.focus(), {
      injector: this.injector,
    });
  }

  private announce(message: string): void {
    clearTimeout(this.announcementTimer);
    this.announcement.set(message);
    this.announcementTimer = setTimeout(() => this.announcement.set(''), 4000);
  }
}
