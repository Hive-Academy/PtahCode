import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  type OnInit,
} from '@angular/core';
import { ArrowLeft, LucideAngularModule } from 'lucide-angular';
import {
  ClockService,
  LAYOUT_BREAKPOINT_QUERIES,
  VSCodeService,
} from '@ptah-extension/core';
import { InboxLayoutComponent, PtahButtonDirective } from '@ptah-extension/ui';
import {
  MachinesStore,
  type MachinesOutcome,
  type RemoteMachine,
} from '../../services/machines-store';
import { displayText } from '../../utils/display-text';
import {
  machineBanners,
  type MachineBanner,
} from '../../utils/machine-banners';
import { errorSentence } from '../../utils/remote-session-copy';
import {
  AddMachinePaneComponent,
  type MachinePairingOutcome,
} from '../add-machine-pane/add-machine-pane.component';
import { CopyCommandComponent } from '../copy-command/copy-command.component';
import { MachineListComponent } from '../machine-list/machine-list.component';
import { ReadinessPanelComponent } from '../readiness-panel/readiness-panel.component';
import type { RemoteSessionOpenRequest } from '../remote-session-list/remote-session-list.component';
import { RemoteSessionViewComponent } from '../remote-session-view/remote-session-view.component';
import {
  MachineOverviewComponent,
  machineRemovalMessage,
  type MachineRemovalNotice,
  type MachinesActionError,
} from './machine-overview.component';
import { MachinesIntroComponent } from './machines-intro.component';
import { MachinesPageHeaderComponent } from './machines-page-header.component';

/** What the detail pane shows. */
export type MachinesPaneMode =
  'detail' | 'add' | 'repair' | 'readiness' | 'session';

/**
 * The Machines page (approved option A): the page header, then the shared
 * `ptah-inbox-layout` inbox — the machine list with its search on the left,
 * the selected machine's overview (or the add/pair, readiness or session
 * pane) on the right. The shell owns the pane surfaces and the below-768 px
 * single-pane switch; `detailOpen` opens the detail pane on narrow screens
 * while a machine is selected or a pane other than the plain list is open.
 *
 * Machine state is read only from {@link MachinesStore} (`machines:state`),
 * never from session state (3.4). One clock ticks per second only while the
 * selected machine is offline or reconnecting, for "Lost contact" and "Next
 * attempt"; it stops otherwise and on destroy.
 */
@Component({
  selector: 'ptah-machines-view',
  standalone: true,
  imports: [
    PtahButtonDirective,
    LucideAngularModule,
    InboxLayoutComponent,
    MachinesPageHeaderComponent,
    MachineListComponent,
    MachineOverviewComponent,
    AddMachinePaneComponent,
    CopyCommandComponent,
    ReadinessPanelComponent,
    RemoteSessionViewComponent,
    MachinesIntroComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex h-full min-h-0 min-w-0 flex-1 bg-base-100' },
  template: `
    <div
      class="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col gap-4 p-4 md:p-6 compact:!p-3 compact:gap-2 compact:[overflow-wrap:anywhere] compact:[&_[data-testid=approval-block]_dl]:grid-cols-1 compact:[&_[data-testid=approval-args]]:whitespace-pre-wrap compact:[&_ptah-copy-command]:min-w-0"
      data-testid="machines-view"
    >
      <ptah-machines-page-header
        class="compact:[&_button]:min-h-11 compact:[&_button]:min-w-11"
        [attr.inert]="wizardOpen() ? '' : null"
        [pendingApprovals]="store.pendingApprovalCount()"
        [canAdd]="canManage()"
        (add)="openAdd()"
      />

      <div
        role="status"
        aria-live="polite"
        [class.sr-only]="!removalNotice()"
        data-testid="machines-removal-notice"
        class="text-sm"
      >
        @if (removalNotice(); as notice) {
          {{ removalMessage(notice) }}
        }
      </div>
      @if (!wizardOpen() && removalNotice(); as notice) {
        @if (orphanCleanup(); as cleanup) {
          <div class="flex flex-col items-start gap-2">
            @if (cleanup.outcome.terminalCommand; as command) {
              <ptah-copy-command [command]="command" />
            }
            <button
              type="button"
              ptahButton
              variant="secondary"
              size="sm"
              [disabled]="retryingOrphan()"
              (click)="retryOrphan(notice)"
            >
              Retry tunnel cleanup
            </button>
            @if (orphanRetryFailed()) {
              <p role="alert" class="text-sm">
                Could not confirm tunnel cleanup. Try again.
              </p>
            }
          </div>
        }
      }

      @if (wizardOpen()) {
        <div class="min-h-0 flex-1 overflow-auto" data-testid="machines-pane">
          <ptah-add-machine-pane
            [machine]="paneMode() === 'repair' ? selected() : null"
            (paired)="onPaired($event)"
            (cancelled)="cancelWizard()"
            (cleanupRequired)="showFix($event)"
            (pairingOutcome)="rememberPairing($event)"
          />
        </div>
      }
      <div
        class="min-h-0 flex-1"
        [class.flex]="!wizardOpen()"
        [class.hidden]="wizardOpen()"
        [attr.inert]="wizardOpen() ? '' : null"
        data-testid="machines-inbox"
      >
        <ptah-inbox-layout
          class="min-h-0 flex-1"
          listLabel="Machines"
          detailLabel="Machine details"
          [listWidth]="280"
          [detailOpen]="detailOpen()"
        >
          <ptah-machine-list
            inboxList
            [machines]="store.machines()"
            [selectedId]="selected()?.machineId ?? null"
            [loading]="store.loading()"
            [error]="store.error()"
            [now]="now()"
            (selected)="select($event)"
            (retryLoad)="reload()"
          />

          <div
            class="flex min-h-0 flex-col gap-3 compact:min-w-0"
            [class.h-full]="paneMode() === 'session'"
            data-testid="machines-pane"
          >
            @if (!wizardOpen()) {
              @switch (paneMode()) {
                @case ('readiness') {
                  @if (selected(); as machine) {
                    <button
                      type="button"
                      ptahButton
                      variant="ghost"
                      size="xs"
                      class="self-start compact:max-w-full compact:whitespace-normal compact:text-left"
                      data-testid="machines-back"
                      (click)="closePane()"
                    >
                      <lucide-angular
                        [img]="ArrowLeftIcon"
                        class="h-3.5 w-3.5"
                        aria-hidden="true"
                      />
                      Back to {{ machineName(machine) }}
                    </button>
                    <ptah-readiness-panel [machine]="machine" />
                  }
                }
                @case ('session') {
                  @if (selected(); as machine) {
                    @if (openSession(); as session) {
                      <button
                        type="button"
                        ptahButton
                        variant="ghost"
                        size="xs"
                        class="self-start compact:max-w-full compact:whitespace-normal compact:text-left"
                        data-testid="machines-session-back"
                        (click)="closeSession()"
                      >
                        <lucide-angular
                          [img]="ArrowLeftIcon"
                          class="h-3.5 w-3.5"
                          aria-hidden="true"
                        />
                        Back to {{ machineName(machine) }}
                      </button>
                      <ptah-remote-session-view
                        [machineId]="machine.machineId"
                        [sessionId]="session.sessionId"
                        [title]="session.title"
                        [workspacePath]="session.workspacePath"
                      />
                    }
                  }
                }
                @default {
                  @if (selected(); as machine) {
                    @for (row of [machine]; track row.machineId) {
                      <ptah-machine-overview
                        [machine]="row"
                        [pairingOutcome]="pairingForSelection()"
                        [banners]="banners()"
                        [busy]="busy()"
                        [canManage]="canManage()"
                        [confirmingRemove]="confirmingRemove()"
                        [actionError]="actionError()"
                        (openReadiness)="showReadiness()"
                        (askRemove)="askRemove()"
                        (cancelRemove)="cancelRemove()"
                        (removeMachine)="remove(row)"
                        (removed)="onRemoved($event)"
                        (retry)="retry(row)"
                        (repair)="openRepair()"
                        (opened)="showSession($event)"
                        (backToList)="backToList()"
                      />
                    }
                  } @else if (
                    !store.loading() &&
                    store.machines().length === 0 &&
                    !store.error()
                  ) {
                    <ptah-machines-intro
                      [canAdd]="canManage()"
                      (add)="openAdd()"
                    />
                  } @else if (store.loading()) {
                    <div
                      class="flex flex-col gap-[var(--ptah-gap-heading)] p-[var(--ptah-surface-pad)]"
                      role="status"
                      aria-busy="true"
                      data-testid="machines-detail-loading"
                    >
                      <span class="sr-only">Loading machines…</span>
                      <span
                        class="skeleton h-10 rounded-xl"
                        aria-hidden="true"
                      ></span>
                      <span
                        class="skeleton h-10 rounded-xl"
                        aria-hidden="true"
                      ></span>
                      <span
                        class="skeleton h-10 rounded-xl"
                        aria-hidden="true"
                      ></span>
                    </div>
                  }
                }
              }
            }
          </div>
        </ptah-inbox-layout>
      </div>
    </div>
  `,
})
export class MachinesViewComponent implements OnInit {
  protected readonly store = inject(MachinesStore);
  private readonly vscode = inject(VSCodeService);

  /**
   * Adding, pairing, repairing, removing and retrying a machine are host-only.
   * A remote browser keeps the list, sessions and approvals, so it hides these.
   */
  protected readonly canManage = computed(() =>
    this.vscode.isAvailableRemotely('machines:add'),
  );

  protected readonly paneMode = signal<MachinesPaneMode>('detail');
  protected readonly wizardOpen = computed(
    () => this.paneMode() === 'add' || this.paneMode() === 'repair',
  );
  private returnMode: MachinesPaneMode = 'detail';
  private repairFocus = '[data-testid="machine-repair"]';
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly leavingDetail = signal(false);
  protected readonly removalNotice = signal<MachineRemovalNotice | null>(null);
  protected readonly removalMessage = machineRemovalMessage;
  protected readonly retryingOrphan = signal(false);
  protected readonly orphanRetryFailed = signal(false);
  protected readonly orphanCleanup = computed(() => {
    const notice = this.removalNotice();
    const cleanup = notice?.outcome.tunnelCleanup;
    const tracked =
      cleanup?.status === 'pending'
        ? this.store.pendingTunnelCleanup().get(cleanup.operationId)
        : null;
    return tracked && tracked.machineId === notice?.machineId ? tracked : null;
  });
  private readonly pairingOutcomes = signal<
    ReadonlyMap<string, MachinePairingOutcome>
  >(new Map());
  protected readonly pairingForSelection = computed(
    () => this.pairingOutcomes().get(this.selected()?.machineId ?? '') ?? null,
  );
  private readonly selectedId = signal<string | null>(null);
  /** Narrow (< 768 px) only: the user opened the detail pane. */
  protected readonly narrowDetailOpen = signal(false);
  /** The machine whose removal waits for confirmation. */
  private readonly removeTarget = signal<RemoteMachine | null>(null);
  /** True only while the confirmed machine is still the selected machine. */
  protected readonly confirmingRemove = computed(() => {
    const target = this.removeTarget()?.machineId;
    return target !== undefined && target === this.selected()?.machineId;
  });
  protected readonly busy = signal(false);
  protected readonly actionError = signal<MachinesActionError | null>(null);
  private readonly clockService = inject(ClockService);
  protected readonly now = this.clockService.now;
  protected readonly openSession = signal<RemoteSessionOpenRequest | null>(
    null,
  );

  protected readonly ArrowLeftIcon = ArrowLeft;
  /** Releases the shared clock; `null` while no clock is held. */
  private releaseClock: (() => void) | null = null;

  /** The selected machine; the first one when none (or a removed one) is selected. */
  protected readonly selected = computed<RemoteMachine | null>(() => {
    const machines = this.store.machines();
    const id = this.selectedId();
    const target = this.removeTarget();
    // Keep the confirming overview mounted until it emits the typed result.
    return target
      ? (machines.find((m) => m.machineId === target.machineId) ?? target)
      : (machines.find((m) => m.machineId === id) ?? machines[0] ?? null);
  });

  protected readonly banners = computed<readonly MachineBanner[]>(() => {
    const machine = this.selected();
    if (machine === null) return [];
    return machineBanners(machine, this.now());
  });

  /** Below 768 px the shell shows one pane: the detail while this is true. */
  protected readonly detailOpen = computed(
    () => this.paneMode() !== 'detail' || this.narrowDetailOpen(),
  );

  public constructor() {
    effect(() => {
      // A new list or selection refreshes "last seen"; the clock runs only
      // while the selected machine is not connected.
      this.store.machines();
      const state = this.selected()?.state;
      untracked(() => {
        this.setClock(state === 'offline' || state === 'reconnecting');
      });
    });
    this.destroyRef.onDestroy(() => this.setClock(false));
  }

  public ngOnInit(): void {
    void this.store.loadMachines();
  }

  protected machineName(machine: RemoteMachine): string {
    return displayText(machine.displayName) || displayText(machine.alias);
  }

  protected select(machineId: string): void {
    if (this.wizardOpen()) return;
    if (this.confirmingRemove()) return;
    this.leaveDetail(() => {
      this.selectRow(machineId);
      if (
        this.host.nativeElement.ownerDocument.defaultView?.matchMedia?.(
          `(max-width: 767px), ${LAYOUT_BREAKPOINT_QUERIES.compact}`,
        ).matches
      )
        this.focusAfterRender('[data-testid="machine-detail"] h2');
    });
  }

  private selectRow(machineId: string): void {
    if (machineId !== this.selected()?.machineId) {
      this.removeTarget.set(null);
      this.actionError.set(null);
    }
    this.selectedId.set(machineId);
    this.openSession.set(null);
    this.paneMode.set('detail');
    this.narrowDetailOpen.set(true);
  }

  protected backToList(): void {
    this.leaveDetail(() => {
      this.narrowDetailOpen.set(false);
      this.focusAfterRender('[data-testid="machine-list-search"]', true);
    });
  }

  protected showReadiness(): void {
    this.paneMode.set('readiness');
    this.focusAfterRender('[data-testid="machines-back"]');
  }

  protected showSession(session: RemoteSessionOpenRequest): void {
    this.openSession.set(session);
    this.paneMode.set('session');
    this.focusAfterRender('[data-testid="machines-session-back"]');
  }

  protected closeSession(): void {
    this.openSession.set(null);
    this.paneMode.set('detail');
    this.focusAfterRender('[data-testid="machine-detail"] h2');
  }

  protected openAdd(): void {
    if (!this.canManage() || this.wizardOpen() || this.confirmingRemove())
      return;
    this.leaveDetail(() => {
      this.returnMode = this.paneMode();
      this.removeTarget.set(null);
      this.paneMode.set('add');
    });
  }

  protected openRepair(): void {
    if (
      !this.canManage() ||
      this.wizardOpen() ||
      this.confirmingRemove() ||
      !this.selected()
    )
      return;
    this.leaveDetail(() => {
      const trigger = this.host.nativeElement.ownerDocument.activeElement;
      this.repairFocus =
        trigger?.getAttribute('data-testid') === 'machine-repair'
          ? '[data-testid="machine-repair"]'
          : '[data-testid="machine-actions"]';
      this.returnMode = 'detail';
      this.paneMode.set('repair');
    });
  }

  protected cancelWizard(): void {
    const repair = this.paneMode() === 'repair';
    this.paneMode.set(this.returnMode);
    this.focusAfterRender(
      repair ? this.repairFocus : '[data-testid="machines-add"]',
    );
  }

  protected showFix(machineId: string): void {
    this.selectRow(machineId);
    this.store.openSecurityFlow({ kind: 'fix', machineId });
    this.focusAfterRender('#machine-security-flow-heading');
  }

  protected rememberPairing(outcome: MachinePairingOutcome): void {
    this.pairingOutcomes.update((current) =>
      new Map(current).set(outcome.machineId, outcome),
    );
  }

  private leaveDetail(next: () => void): void {
    if (this.leavingDetail() || this.busy()) return;
    const flow = this.store.securityFlow();
    if (!flow) {
      next();
      return;
    }
    if (flow.pending.length) return;
    void this.closeDetailFlow(next, flow.machineId);
  }

  private async closeDetailFlow(
    next: () => void,
    machineId: string | null,
  ): Promise<void> {
    this.leavingDetail.set(true);
    const result = await this.store.closeSecurityFlow();
    this.leavingDetail.set(false);
    if (this.destroyRef.destroyed) return;
    if (!result.ok) {
      this.actionError.set({
        label: 'Could not close machine security',
        text: 'Check the machine for pending cleanup and retry.',
      });
      return;
    }
    if (machineId && result.value.status === 'pending') this.showFix(machineId);
    else next();
  }

  private focusAfterRender(selector: string, preferRow = false): void {
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const target =
          (preferRow
            ? host.querySelector<HTMLElement>(
                '[data-testid="machine-row"][tabindex="0"]',
              )
            : null) ??
          host.querySelector<HTMLElement>(selector) ??
          host.querySelector<HTMLElement>('[data-testid="machine-detail"] h2');
        if (!target) return;
        if (target.matches('h2')) target.tabIndex = -1;
        target.focus();
      },
      { injector: this.injector },
    );
  }

  protected closePane(): void {
    this.paneMode.set('detail');
    this.focusAfterRender('[data-testid="machine-readiness"]');
  }

  protected reload(): void {
    void this.store.loadMachines();
  }

  protected onPaired(machine: RemoteMachine): void {
    this.selectRow(machine.machineId);
    this.actionError.set(null);
    this.focusAfterRender('[data-testid="machine-detail"] h2');
  }

  protected onRemoved(notice: MachineRemovalNotice): void {
    if (this.removeTarget()?.machineId !== notice.machineId) return;
    this.orphanRetryFailed.set(false);
    this.removalNotice.set(notice);
    this.rememberRemovedMachine(notice.machineId);
  }

  protected async retryOrphan(notice: MachineRemovalNotice): Promise<void> {
    const tracked = this.orphanCleanup();
    if (!this.canManage() || !tracked || this.retryingOrphan()) return;
    this.orphanRetryFailed.set(false);
    this.retryingOrphan.set(true);
    const result = await this.store.cleanupSecurityTunnel({
      target: { machineId: notice.machineId, orphaned: true },
      operationId: tracked.outcome.operationId,
    });
    this.retryingOrphan.set(false);
    if (this.destroyRef.destroyed || this.removalNotice() !== notice) return;
    if (!result.ok) {
      this.orphanRetryFailed.set(true);
      return;
    }
    this.removalNotice.set({
      ...notice,
      outcome: { ...notice.outcome, tunnelCleanup: result.value },
    });
    if (result.value.status !== 'pending')
      this.focusAfterRender('[data-testid="machines-add"]');
  }

  private rememberRemovedMachine(machineId: string): void {
    this.removeTarget.set(null);
    this.selectedId.set(null);
    this.narrowDetailOpen.set(false);
    this.pairingOutcomes.update((current) => {
      const updated = new Map(current);
      updated.delete(machineId);
      return updated;
    });
    this.focusAfterRender('[data-testid="machines-add"]');
  }

  protected askRemove(): void {
    if (!this.canManage()) return;
    this.removeTarget.set(this.selected());
  }

  protected cancelRemove(): void {
    this.removeTarget.set(null);
  }

  protected async remove(machine: RemoteMachine): Promise<void> {
    if (!this.canManage()) return;
    // The confirmation belongs to one machine. Reject a removal of another one.
    if (this.removeTarget()?.machineId !== machine.machineId) {
      this.removeTarget.set(null);
      return;
    }
    await this.act('Remove failed', () => this.store.remove(machine.machineId));
    if (this.actionError() === null) {
      this.rememberRemovedMachine(machine.machineId);
    }
  }

  protected async retry(machine: RemoteMachine): Promise<void> {
    if (!this.canManage()) return;
    await this.act('Retry failed', () => this.store.retry(machine.machineId));
  }

  private async act(
    label: string,
    call: () => Promise<MachinesOutcome<unknown>>,
  ): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.actionError.set(null);
    try {
      const outcome = await call();
      if (!outcome.ok) {
        this.actionError.set({
          label,
          text:
            'error' in outcome
              ? errorSentence(outcome.error)
              : 'The request was refused.',
        });
      }
    } finally {
      this.busy.set(false);
    }
  }

  private setClock(running: boolean): void {
    if (!running) {
      this.releaseClock?.();
      this.releaseClock = null;
      return;
    }
    // The banner text counts seconds, so hold the one-second clock.
    this.releaseClock ??= this.clockService.acquire();
  }
}
