import { Clipboard } from '@angular/cdk/clipboard';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnInit,
  ViewEncapsulation,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { VSCodeService } from '@ptah-extension/core';
import type {
  RemoteAccessRecheckManualMappingResult,
  RemoteAccessStatusView,
  StartupCause,
} from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahFieldComponent,
  PtahFormSectionComponent,
  PtahInlineConfirmComponent,
  PtahInputDirective,
  PtahSettingRowComponent,
  PtahToggleDirective,
} from '@ptah-extension/ui';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { RemoteAccessPairingPanelComponent } from './remote-access-pairing-panel.component';
import { RemoteAccessStore } from './remote-access.store';
import {
  PERMISSION_DENIED_LINUX_COMMAND,
  PERMISSION_DENIED_OTHER_STEP,
  SERVE_STATUS_COMMAND,
  TAILSCALE_DOWNLOAD_URL,
  TAILSCALE_FIX_STEP,
  deriveDisplayState,
  formatClockTime,
  funnelPortOf,
  localTargetOf,
  needsDownloadLink,
  portInUse,
  presentStatus,
  serveCommandOf,
  showsDevicesRow,
  showsManualSteps,
  signOutReasonText,
  storePathOf,
  validateTailnetOrigin,
  type RemoteAccessDisplayState,
} from './remote-access-view';

type ConfirmKind = 'off' | 'sign-out' | 'replace-store' | 'change' | 'withdraw' | 'clear';
type BusyKind =
  | 'enable'
  | 'disable'
  | 'sign-out'
  | 'resume'
  | 'address'
  | 'withdraw'
  | 'clear'
  | 'recheck'
  | 'r2';

/** The removal offer of S5R (design 3.5), bound to the checked port, target and revision. */
interface RecheckOffer {
  readonly result: 'match' | 'unreadable' | 'changed';
  readonly port: number;
  readonly target: string | null;
  readonly revision: number;
  readonly inspectCommand: string;
  /** Shown only for `match`, or for `unreadable` after the user confirms the check. */
  readonly offCommand: string | null;
}

const COPIED_MS = 2_000;
/** The opener that gets focus back when a confirmation closes (design 3.7). */
const CONFIRM_OPENER: Readonly<Record<ConfirmKind, string>> = {
  off: 'switch',
  'sign-out': 'sign-out',
  'replace-store': 'replace-store',
  change: 'change-address',
  withdraw: 'withdraw',
  clear: 'clear-address',
};
const OFF_STATES: ReadonlySet<RemoteAccessDisplayState> = new Set<RemoteAccessDisplayState>([
  'L0',
  'L1',
  'S0',
  'S8-off',
  'S9A',
  'S9B',
  'S9AB',
  'S9C',
  'S11',
  'S15A',
  'S15B',
  'S15C',
  'S15S',
  'S15U',
]);

/**
 * U1: Settings > Advanced > Remote access (preview) (design-spec.md section 3, R-P1-26).
 *
 * Every host fact comes from `RemoteAccessStore.status()` (metadata only). UI-local state:
 * loading, open confirmations, busy flags, "Copied", the address field, the removal offer.
 * The switch turns on at once ("Starting"); every switch off opens the S13 confirm first, also
 * with zero devices (R-P1-02). Danger buttons use the scoped DS-9 color pair of this host.
 * The advanced settings page creates this component only in the Electron desktop window,
 * never in a remote client (R-P1-31).
 */
@Component({
  selector: 'ptah-remote-access-setting',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahCheckboxDirective,
    PtahFieldComponent,
    PtahFormSectionComponent,
    PtahInlineConfirmComponent,
    PtahInputDirective,
    PtahSettingRowComponent,
    PtahToggleDirective,
    RemoteAccessPairingPanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // DS-9 reaches the danger buttons inside `ptah-inline-confirm`; every rule is scoped by this selector.
  encapsulation: ViewEncapsulation.None,
  templateUrl: './remote-access-section.component.html',
  styleUrl: './remote-access-section.component.css',
})
export class RemoteAccessSectionComponent implements OnInit {
  protected readonly store = inject(RemoteAccessStore);
  private readonly clipboard = inject(Clipboard);
  private readonly feedback = inject(SettingsSaveFeedbackService, { optional: true });
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly switchInput = viewChild<ElementRef<HTMLInputElement>>('switchInput');

  protected readonly serveStatusCommand = SERVE_STATUS_COMMAND;
  protected readonly downloadUrl = TAILSCALE_DOWNLOAD_URL;
  protected readonly fixStep = TAILSCALE_FIX_STEP;
  protected readonly linuxPermissionCommand = PERMISSION_DENIED_LINUX_COMMAND;
  protected readonly otherPermissionStep = PERMISSION_DENIED_OTHER_STEP;
  protected readonly needsDownloadLink = needsDownloadLink;
  private readonly vscode = inject(VSCodeService);
  /** Permission fix steps differ on Linux (design 3.4). Read only when that step renders. */
  protected readonly isLinux = computed(() => this.vscode.config().platform === 'linux');

  /** The cause of the last failed `enable` reply (design 7.1); cleared on the next toggle. */
  private readonly enableFailure = signal<StartupCause | null>(null);
  /** The status revision when the switch turned on; "Starting" until a newer status arrives. */
  private readonly startingAt = signal<number | null>(null);
  protected readonly confirm = signal<ConfirmKind | null>(null);
  protected readonly busy = signal<BusyKind | null>(null);
  protected readonly signOutDone = signal(false);
  private readonly dismissedNoticeAt = signal<number | null>(null);
  protected readonly panel = signal<'create' | 'resume' | null>(null);
  /** P10: Ptah canceled the code; shown after the panel closes. */
  protected readonly panelCanceled = signal(false);
  private autoResumeChecked = false;

  protected readonly editingAddress = signal(false);
  protected readonly addressValue = signal('');
  private addressEdited = false;
  /** The host trust of the last status (`origin|exclusiveConfirmed`); a change resets the draft. */
  private manualTrustKey: string | null = null;
  protected readonly addressError = signal<string | null>(null);
  protected readonly exclusiveChecked = signal(false);
  protected readonly manualError = signal<string | null>(null);

  protected readonly offer = signal<RecheckOffer | null>(null);
  /** The offer, only while it is current: S5 and no newer status (design 3.5, plan 4.9.4). */
  protected readonly shownOffer = computed(() => {
    const offer = this.offer();
    const status = this.status();
    if (offer === null || status === null) return null;
    if (this.state() !== 'S5' || this.editingAddress() || offer.revision < status.revision) {
      return null;
    }
    return offer;
  });
  protected readonly r2Checked = signal(false);
  protected readonly copiedKey = signal<string | null>(null);
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly status = this.store.status;

  protected readonly state = computed<RemoteAccessDisplayState>(() => {
    const status = this.status();
    if (status === null) return this.store.load() === 'error' ? 'L1' : 'L0';
    const startingAt = this.startingAt();
    if (startingAt !== null && status.revision === startingAt) return 'S1';
    return deriveDisplayState(status, this.enableFailure());
  });
  protected readonly presentation = computed(() => presentStatus(this.state(), this.status()));
  protected readonly switchOn = computed(
    () => this.confirm() === 'off' || !OFF_STATES.has(this.state()),
  );
  protected readonly switchDisabled = computed(() => {
    const state = this.state();
    const busy = this.busy();
    return (
      state === 'L0' ||
      state === 'L1' ||
      state === 'S1' ||
      state === 'S15C' ||
      busy === 'enable' ||
      busy === 'disable'
    );
  });
  protected readonly switchDescribedBy = computed(() =>
    this.confirm() === 'off'
      ? 'remote-access-status remote-access-off-confirm'
      : 'remote-access-status',
  );
  /** Stays during S13, so an open U2 panel keeps its code until the user confirms (R-P1-02). */
  protected readonly showDevices = computed(
    () => this.switchOn() && showsDevicesRow(this.state()),
  );
  protected readonly showManualSteps = computed(
    () => showsManualSteps(this.state()) || (this.state() === 'S5' && this.editingAddress()),
  );
  /** S4M shows only step 3 (address and confirmation). */
  protected readonly onlyAddressStep = computed(
    () => this.state() === 'S4M' || (this.state() === 'S5' && this.editingAddress()),
  );
  protected readonly manualPending = computed(() => this.showManualSteps());
  protected readonly tailnetUrl = computed(() => {
    const state = this.state();
    if (state === 'S10C' || state === 'S8' || state === 'S8-off') return null;
    return this.status()?.urls.tailnet ?? null;
  });
  protected readonly loopbackUrl = computed(() =>
    this.switchOn() ? (this.status()?.urls.loopback ?? null) : null,
  );
  protected readonly countsText = computed(() => {
    const counts = this.status()?.counts;
    return counts
      ? `${counts.pairedDevices} paired, ${counts.connectedSockets} connected now.`
      : '';
  });
  protected readonly pauseText = computed(() => {
    const pause = this.status()?.pause;
    if (!pause) return null;
    return `Pairing is paused until ${formatClockTime(pause.resumesAt)}.`;
  });
  protected readonly tailnetPort = computed(() => this.status()?.ports.tailnet ?? 0);
  protected readonly localPort = computed(() => this.status()?.ports.local ?? 0);
  protected readonly localTarget = computed(() => {
    const status = this.status();
    return status ? localTargetOf(status) : '';
  });
  protected readonly serveCommand = computed(() => {
    const status = this.status();
    return status ? serveCommandOf(status) : '';
  });
  protected readonly portInUse = computed(() => {
    const status = this.status();
    return status ? portInUse(status, this.enableFailure()) : 0;
  });
  protected readonly funnelPort = computed(() => {
    const status = this.status();
    return status ? funnelPortOf(status, this.enableFailure()) : null;
  });
  protected readonly storePath = computed(() => {
    const status = this.status();
    return status ? storePathOf(status, this.enableFailure()) : null;
  });
  protected readonly bothSavesFailed = computed(() => {
    const error = this.status()?.storeError;
    return error?.kind === 'signout-and-settings-not-saved' ? error : null;
  });
  protected readonly tailscaleState = computed(() => this.status()?.tailscale.state ?? 'unknown');
  protected readonly isPermissionDenied = computed(() => this.tailscaleState() === 'permission-denied');
  protected readonly signedOutNotice = computed(() => {
    const status = this.status();
    const notice = status?.notice;
    if (!status || !notice || notice.at === this.dismissedNoticeAt()) return null;
    return signOutReasonText(notice.reason, status);
  });
  protected readonly removal = computed(() => this.status()?.removal ?? null);
  protected readonly discoveredPort = computed(
    () => this.status()?.manual.discovered?.port ?? this.tailnetPort(),
  );
  protected readonly confirmedOrigin = computed(() => this.status()?.manual.origin ?? null);

  protected readonly addressCheck = computed(() => validateTailnetOrigin(this.addressValue()));
  protected readonly canonicalOrigin = computed(() => {
    const check = this.addressCheck();
    return check.ok ? check.origin : null;
  });
  protected readonly exclusiveText = computed(() => {
    const check = this.addressCheck();
    if (!check.ok) return 'Port <port> on <name> serves only Ptah. I will not serve other content there while devices are paired.';
    return `Port ${check.port} on ${check.host} serves only Ptah. I will not serve other content there while devices are paired.`;
  });
  protected readonly canConfirmAddress = computed(
    () => this.addressCheck().ok && this.exclusiveChecked() && this.busy() === null,
  );

  constructor() {
    // The native checkbox keeps a user click; put it back to the host-derived value.
    effect(() => {
      const on = this.switchOn();
      const element = this.switchInput()?.nativeElement;
      if (element) element.checked = on;
    });

    effect(() => {
      const status = this.status();
      if (status === null) return;
      untracked(() => this.onStatus(status));
    });

    inject(DestroyRef).onDestroy(() => {
      if (this.copiedTimer !== null) clearTimeout(this.copiedTimer);
    });
  }

  ngOnInit(): void {
    void this.store.refresh();
  }

  protected retryLoad(): void {
    void this.store.refresh();
  }

  // ── Switch (S13) ──────────────────────────────────────────────────────────

  protected onSwitchChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.checked) {
      void this.enable();
      return;
    }
    // Every switch off confirms first (S13). The switch keeps its value while the confirm is open.
    input.checked = true;
    this.openConfirm('off');
  }

  private async enable(): Promise<void> {
    if (this.busy() !== null) return;
    this.clearTransientNotices();
    this.enableFailure.set(null);
    this.startingAt.set(this.status()?.revision ?? -1);
    this.busy.set('enable');
    const result = await this.store.enable();
    this.busy.set(null);
    this.startingAt.set(null);
    if (result !== null && !result.ok) this.enableFailure.set(result.cause);
    // A fast reply can leave `switchOn` unchanged, so the effect does not undo the click.
    this.syncSwitchLater();
    if (result === null) void this.store.refresh();
  }

  protected async confirmOff(): Promise<void> {
    if (this.busy() !== null) return;
    this.busy.set('disable');
    this.panel.set(null);
    await this.store.disable();
    this.busy.set(null);
    this.confirm.set(null);
    this.enableFailure.set(null);
    this.syncSwitchLater();
  }

  // ── Confirmations ─────────────────────────────────────────────────────────

  protected openConfirm(kind: ConfirmKind): void {
    this.clearTransientNotices();
    this.confirm.set(kind);
  }

  protected cancelConfirm(): void {
    if (this.busy() !== null) return;
    const kind = this.confirm();
    this.confirm.set(null);
    this.syncSwitchLater();
    // The opener was replaced while the confirm showed: focus its new instance (design 3.7).
    if (kind !== null) this.focusIfLost([CONFIRM_OPENER[kind]]);
  }

  protected async confirmSignOut(resetUnreadableStore: boolean): Promise<void> {
    if (this.busy() !== null) return;
    this.busy.set('sign-out');
    const result = await this.store.signOutAllDevices(resetUnreadableStore);
    this.busy.set(null);
    this.confirm.set(null);
    // Success shows only after the host reports the save (R-P1-19).
    this.signOutDone.set(result?.ok === true && !resetUnreadableStore);
    this.focusIfLost([resetUnreadableStore ? 'replace-store' : 'sign-out', 'switch']);
  }

  protected confirmChange(): void {
    this.confirm.set(null);
    this.editingAddress.set(true);
    this.setAddress(this.confirmedOrigin() ?? '');
    this.addressEdited = true;
    this.focusLater('address-input');
  }

  protected cancelEditAddress(): void {
    this.editingAddress.set(false);
    this.addressError.set(null);
    this.manualError.set(null);
  }

  protected async confirmWithdraw(clear: boolean): Promise<void> {
    if (this.busy() !== null) return;
    this.busy.set(clear ? 'clear' : 'withdraw');
    // Never reuse an earlier exclusive-use assertion after this (R-P1-29).
    this.exclusiveChecked.set(false);
    await this.store.setManualOrigin(clear ? null : this.confirmedOrigin(), false);
    this.busy.set(null);
    this.confirm.set(null);
    this.focusIfLost(['address-input', clear ? 'clear-address' : 'withdraw', 'switch']);
  }

  // ── Devices and pairing (U2) ──────────────────────────────────────────────

  protected openPanel(): void {
    this.clearTransientNotices();
    this.panel.set('create');
  }

  protected async resumePairing(): Promise<void> {
    if (this.busy() !== null) return;
    this.busy.set('resume');
    await this.store.resumePairing();
    this.busy.set(null);
  }

  protected onPanelClosed(): void {
    this.panel.set(null);
    this.focusLater('pair-device');
  }

  protected onPanelCanceled(): void {
    this.panel.set(null);
    this.panelCanceled.set(true);
    this.focusLater('pair-device');
  }

  protected focusManualSteps(): void {
    this.focusLater('manual-steps');
  }

  protected dismissSignedOutNotice(): void {
    this.dismissedNoticeAt.set(this.status()?.notice?.at ?? null);
  }

  // ── Manual address (3.4) ──────────────────────────────────────────────────

  protected onAddressInput(event: Event): void {
    this.addressEdited = true;
    this.setAddress((event.target as HTMLInputElement).value);
  }

  protected onAddressBlur(): void {
    const check = this.addressCheck();
    this.addressError.set(check.ok || this.addressValue() === '' ? null : check.error);
  }

  protected onExclusiveChange(event: Event): void {
    this.exclusiveChecked.set((event.target as HTMLInputElement).checked);
  }

  protected async confirmAddress(): Promise<void> {
    const check = this.addressCheck();
    if (!check.ok) {
      this.addressError.set(check.error);
      return;
    }
    if (!this.exclusiveChecked() || this.busy() !== null) return;
    this.manualError.set(null);
    this.busy.set('address');
    const result = await this.store.setManualOrigin(check.origin, true);
    this.busy.set(null);
    if (result === null) {
      this.manualError.set('Ptah could not save the address. Try again.');
      return;
    }
    if (!result.ok) {
      if (result.reason === 'invalid-origin') {
        this.addressError.set('Ptah could not use this address. Check it and try again.');
      } else {
        this.manualError.set(
          `Ptah could not confirm that port ${check.port} serves only Ptah. Check it with ${SERVE_STATUS_COMMAND}, then try again.`,
        );
      }
      this.exclusiveChecked.set(false);
      return;
    }
    // The assertion was used once; a later confirmation needs a fresh check (R-P1-29).
    this.exclusiveChecked.set(false);
    this.addressEdited = false;
    this.editingAddress.set(false);
  }

  // ── Removal recheck (3.5) ─────────────────────────────────────────────────

  protected async recheck(): Promise<void> {
    if (this.busy() !== null) return;
    this.offer.set(null);
    this.r2Checked.set(false);
    this.busy.set('recheck');
    const revisionAtStart = this.status()?.revision ?? null;
    const result = await this.store.recheckManualMapping();
    this.busy.set(null);
    // A newer status during the check makes the reply out of date (design 3.5).
    if ((this.status()?.revision ?? null) !== revisionAtStart || this.state() !== 'S5') return;
    this.offer.set(this.toOffer(result));
  }

  protected async onR2Change(event: Event): Promise<void> {
    const offer = this.shownOffer();
    if (!offer || offer.result !== 'unreadable' || offer.target === null) return;
    const checked = (event.target as HTMLInputElement).checked;
    this.r2Checked.set(checked);
    if (!checked) {
      this.offer.set({ ...offer, offCommand: null });
      return;
    }
    this.busy.set('r2');
    const reply = await this.store.confirmManualMappingTarget(
      offer.port,
      offer.target,
      offer.revision,
    );
    this.busy.set(null);
    if (this.offer() !== offer) return;
    if (reply?.ok) {
      this.offer.set({ ...offer, offCommand: reply.offCommand });
      return;
    }
    this.r2Checked.set(false);
    if (reply?.reason === 'stale') {
      // The mapping changed since the check: show R3, never a removal command.
      this.offer.set({
        result: 'changed',
        port: offer.port,
        target: null,
        revision: offer.revision,
        inspectCommand: offer.inspectCommand,
        offCommand: null,
      });
      return;
    }
    this.offer.set(null);
  }

  // ── Copy ──────────────────────────────────────────────────────────────────

  protected copy(key: string, text: string): void {
    if (!text || !this.clipboard.copy(text)) return;
    this.copiedKey.set(key);
    this.feedback?.announce('Copied', 'status');
    if (this.copiedTimer !== null) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => {
      this.copiedTimer = null;
      this.copiedKey.set(null);
    }, COPIED_MS);
  }

  protected copyLabel(key: string): string {
    return this.copiedKey() === key ? 'Copied' : 'Copy';
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private onStatus(status: RemoteAccessStatusView): void {
    // A newer status ends the UI-local "Starting".
    const startingAt = this.startingAt();
    if (startingAt !== null && status.revision !== startingAt) this.startingAt.set(null);

    // Any later status clears the removal offer (design 3.5).
    const offer = this.offer();
    if (offer !== null && status.revision > offer.revision) {
      this.offer.set(null);
      this.r2Checked.set(false);
    }

    // A change of host trust (save, withdrawal, clear, trust loss) drops the draft and the
    // exclusive-use check; only the current host value comes back (R-P1-29, revision 4).
    const trustKey = `${status.manual.origin ?? ''}|${status.manual.exclusiveConfirmed}`;
    if (this.manualTrustKey !== null && trustKey !== this.manualTrustKey) {
      this.resetAddressDraft(status.manual.origin);
    }
    this.manualTrustKey = trustKey;

    // Prefill the address once from the confirmed origin, never over the user's edit.
    if (!this.addressEdited && status.manual.origin !== null && this.addressValue() === '') {
      this.addressValue.set(status.manual.origin);
    }

    // After a reload, an active code has no plaintext here: open the panel on P1H (design 4.1).
    if (!this.autoResumeChecked) {
      this.autoResumeChecked = true;
      const state = deriveDisplayState(status, null);
      if (status.pairing.state === 'active' && showsDevicesRow(state) && this.panel() === null) {
        this.panel.set('resume');
      }
    }

    // The panel closes when the Devices row goes away (switch off, blocked, store errors).
    if (this.panel() !== null && !this.showDevices()) this.panel.set(null);
  }

  private toOffer(result: RemoteAccessRecheckManualMappingResult | null): RecheckOffer | null {
    // Without recheck data, no removal command shows (design-spec-review round 3).
    if (result === null) return null;
    const revision = this.status()?.revision ?? 0;
    switch (result.result) {
      case 'match':
        if (result.revision < revision) return null;
        return {
          result: 'match',
          port: result.port,
          target: result.target,
          revision: result.revision,
          inspectCommand: SERVE_STATUS_COMMAND,
          offCommand: result.offCommand,
        };
      case 'unreadable':
        if (result.revision < revision) return null;
        return {
          result: 'unreadable',
          port: result.port,
          target: result.target,
          revision: result.revision,
          inspectCommand: result.inspectCommand,
          offCommand: null,
        };
      case 'changed':
        return {
          result: 'changed',
          port: result.port,
          target: null,
          revision,
          inspectCommand: result.inspectCommand,
          offCommand: null,
        };
      case 'not-applicable':
        return null;
    }
  }

  private setAddress(value: string): void {
    this.addressValue.set(value);
    // Any edit unchecks the exclusive-use box (design 3.4).
    this.exclusiveChecked.set(false);
    this.addressError.set(null);
    this.manualError.set(null);
  }

  private resetAddressDraft(origin: string | null): void {
    this.addressEdited = false;
    this.editingAddress.set(false);
    this.setAddress(origin ?? '');
  }

  private clearTransientNotices(): void {
    this.signOutDone.set(false);
    this.panelCanceled.set(false);
  }

  /** Puts the native switch back to the host-derived value after the next render. */
  private syncSwitchLater(): void {
    afterNextRender(
      () => {
        const element = this.switchInput()?.nativeElement;
        if (element) element.checked = this.switchOn();
      },
      { injector: this.injector },
    );
  }

  /** After the next render, focuses the first present key, only if focus fell to the body. */
  private focusIfLost(keys: readonly string[]): void {
    afterNextRender(
      () => {
        const doc = this.host.nativeElement.ownerDocument;
        const active = doc.activeElement;
        if (active !== null && active !== doc.body) return;
        for (const key of keys) {
          const target = this.host.nativeElement.querySelector<HTMLElement>(
            `[data-focus-key="${key}"]`,
          );
          if (target) {
            target.focus();
            return;
          }
        }
      },
      { injector: this.injector },
    );
  }

  private focusLater(key: string): void {
    afterNextRender(
      () => {
        this.host.nativeElement.querySelector<HTMLElement>(`[data-focus-key="${key}"]`)?.focus();
      },
      { injector: this.injector },
    );
  }
}
