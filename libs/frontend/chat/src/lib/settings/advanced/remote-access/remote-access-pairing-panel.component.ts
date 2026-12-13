import { Clipboard } from '@angular/cdk/clipboard';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import type { RemoteAccessStatusView } from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  PtahCountdownComponent,
  injectPtahClock,
} from '@ptah-extension/ui';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { RemoteAccessStore, type PairingCodeEndReason } from './remote-access.store';
import { formatClockTime, spellPairingCode } from './remote-access-view';

/** UI phases of U2 (design 4.2). P2 is the countdown's own urgent state; P10 closes the panel. */
export type PairingPhase =
  | 'making'
  | 'active'
  | 'hidden'
  | 'locked'
  | 'expired'
  | 'paired'
  | 'paused'
  | 'no-code'
  | 'save-failed'
  /** A code ended with `cancelled`; the next status push says why. */
  | 'settling';

type NoCodeReason =
  | 'not-exclusive'
  | 'check-unknown'
  | 'manual-unconfirmed'
  | 'store-unreadable'
  | 'generic';

type FocusKey = 'heading' | 'urlCopy' | 'newCode' | 'done' | 'resume' | 'tryAgain';

interface ActiveCode {
  readonly expiresAt: number;
  readonly kind: 'tailnet' | 'loopback';
  readonly url: string;
  readonly totalMs: number;
}

const COPIED_MS = 2_000;
const FOCUS: Readonly<Record<PairingPhase, FocusKey | null>> = {
  making: 'heading',
  active: 'urlCopy',
  hidden: 'newCode',
  locked: 'newCode',
  expired: 'newCode',
  paired: 'done',
  paused: 'resume',
  'no-code': 'tryAgain',
  'save-failed': 'newCode',
  settling: null,
};

/**
 * U2: the inline pairing code panel (design section 4, DS-10, R-P1-15, SEC-05).
 *
 * The plaintext code comes only from the `createPairingCode` reply and lives only in this
 * component's `code` signal. It is never copied, logged or stored elsewhere, has no copy
 * action and uses `user-select: none`. The panel clears it at once when a push reports the
 * end of the code (consumed, locked, replaced, cancelled, expired, disabled, restarted, an
 * automatic sign-out) and when the panel closes. A manual "Sign out all devices" keeps it.
 *
 * `mode="resume"` opens on a code that is active on the host but has no plaintext here (P1H).
 */
@Component({
  selector: 'ptah-remote-access-pairing-panel',
  standalone: true,
  imports: [PtahAlertComponent, PtahButtonDirective, PtahCountdownComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host { display: block; }
    .ra-code {
      font-family: var(--ptah-font-mono);
      font-size: 1.75rem;
      line-height: 2.25rem;
      letter-spacing: 0.12em;
      user-select: none;
      -webkit-user-select: none;
    }
    .ra-scroll { overflow-x: auto; white-space: nowrap; }
    .ra-meter { height: 4px; border-radius: 2px; background: var(--surface-border); overflow: hidden; }
    .ra-meter > span {
      display: block; height: 100%; width: 100%;
      background: var(--ptah-state-info); transform-origin: left center;
      transition: transform 1s linear;
    }
    .ra-meter[data-urgent] > span { background: var(--ptah-state-warn); }
    @media (prefers-reduced-motion: reduce) { .ra-meter > span { transition: none; } }
  `,
  template: `
    <section
      class="flex flex-col gap-[var(--ptah-gap-field)] rounded-[var(--ptah-radius-surface)] border border-[var(--surface-border)] bg-[var(--surface-2)] p-[var(--ptah-surface-pad)] text-sm"
      aria-labelledby="remote-access-pair-heading"
      data-testid="remote-access-pairing-panel"
      [attr.data-phase]="phase()"
    >
      <h4
        id="remote-access-pair-heading"
        tabindex="-1"
        class="font-semibold text-base-content"
        data-focus-key="heading"
      >
        Pair a device
      </h4>

      @switch (phase()) {
        @case ('making') {
          <p role="status" class="flex items-center gap-2 text-base-content-muted" data-testid="remote-access-pair-making">
            <span class="loading loading-spinner loading-xs motion-reduce:hidden" aria-hidden="true"></span>
            Making a code...
          </p>
        }
        @case ('active') {
          @if (active(); as code) {
            @if (code.kind === 'loopback') {
              <p class="font-medium">This computer only</p>
            } @else {
              <p>On the other device, open this address and enter the code.</p>
            }
            <div class="flex min-w-0 items-center gap-[var(--ptah-gap-controls)]">
              <code class="ra-scroll min-w-0 flex-1 rounded-[var(--ptah-radius-control)] bg-base-100 px-2 py-1" data-testid="remote-access-pair-url">{{ code.url }}</code>
              <button
                type="button"
                ptahButton
                variant="secondary"
                data-focus-key="urlCopy"
                data-testid="remote-access-pair-url-copy"
                (click)="copyUrl(code.url)"
              >
                {{ copied() ? 'Copied' : 'Copy' }}
              </button>
            </div>
            @if (code.kind === 'loopback') {
              <p class="text-base-content-muted" data-testid="remote-access-pair-loopback-note">
                This code works only in a browser on this computer. To pair another device, set up the tailnet address first.
              </p>
              <p class="text-base-content-muted">
                A browser paired here must pair again after Ptah quits or remote access stops.
                <button type="button" ptahButton variant="link" (click)="showSetupSteps.emit()" data-testid="remote-access-pair-show-steps">Show the setup steps</button>
              </p>
            }
            @if (shownCode(); as value) {
              <p data-testid="remote-access-pairing-code-row">
                <span class="sr-only">{{ spelled() }}</span>
                <span class="ra-code text-base-content" aria-hidden="true" data-testid="remote-access-pairing-code">{{ value }}</span>
              </p>
            }
            <div class="flex flex-col gap-1">
              <div class="flex items-center gap-2">
                <span class="text-base-content-muted">Time left</span>
                <ptah-countdown [deadline]="code.expiresAt" label="Time left" (expired)="onExpired()" />
              </div>
              <div class="ra-meter" aria-hidden="true" [attr.data-urgent]="urgent() ? '' : null">
                <span [style.transform]="'scaleX(' + remainingFraction() + ')'"></span>
              </div>
            </div>
            <p class="sr-only" role="status">{{ readyText() }}</p>
            <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
              <button type="button" ptahButton variant="secondary" [busy]="busy()" (click)="newCode()" data-focus-key="newCode" data-testid="remote-access-pair-new-code">New code</button>
              <button type="button" ptahButton variant="ghost" (click)="cancel()" data-testid="remote-access-pair-cancel">Cancel</button>
            </div>
          }
        }
        @case ('hidden') {
          <ptah-alert tone="info" live="polite" title="A code is active, but Ptah shows each code only once">
            <p>Make a new code, or cancel this one.</p>
          </ptah-alert>
          @if (hostExpiresAt(); as deadline) {
            <div class="flex items-center gap-2">
              <span class="text-base-content-muted">Time left</span>
              <ptah-countdown [deadline]="deadline" label="Time left" (expired)="onExpired()" />
            </div>
          }
          <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
            <button type="button" ptahButton variant="primary" [busy]="busy()" (click)="newCode()" data-focus-key="newCode" data-testid="remote-access-pair-new-code">New code</button>
            <button type="button" ptahButton variant="ghost" (click)="cancel()" data-testid="remote-access-pair-cancel-code">Cancel code</button>
          </div>
        }
        @case ('locked') {
          <ptah-alert tone="warning" live="polite" title="This code is locked">
            <p>Someone entered a wrong code 5 times. Make a new code.</p>
          </ptah-alert>
          <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
            <button type="button" ptahButton variant="primary" [busy]="busy()" (click)="newCode()" data-focus-key="newCode" data-testid="remote-access-pair-new-code">New code</button>
            <button type="button" ptahButton variant="ghost" (click)="close()" data-testid="remote-access-pair-close">Close</button>
          </div>
        }
        @case ('expired') {
          <ptah-alert tone="info" live="polite" title="The code expired">
            <p>Codes last 5 minutes. Make a new one when the other device is ready.</p>
          </ptah-alert>
          <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
            <button type="button" ptahButton variant="primary" [busy]="busy()" (click)="newCode()" data-focus-key="newCode" data-testid="remote-access-pair-new-code">New code</button>
            <button type="button" ptahButton variant="ghost" (click)="close()" data-testid="remote-access-pair-close">Close</button>
          </div>
        }
        @case ('paired') {
          <ptah-alert tone="success" live="polite" [title]="pairedTitle()">
            <p>{{ countsText() }}</p>
          </ptah-alert>
          <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
            <button type="button" ptahButton variant="secondary" [busy]="busy()" (click)="newCode()" data-testid="remote-access-pair-another">Pair another device</button>
            <button type="button" ptahButton variant="primary" (click)="close()" data-focus-key="done" data-testid="remote-access-pair-done">Done</button>
          </div>
        }
        @case ('paused') {
          <ptah-alert tone="warning" live="assertive" title="Pairing is paused">
            <p>{{ pausedText() }}</p>
          </ptah-alert>
          <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
            <button type="button" ptahButton variant="primary" [busy]="busy()" (click)="resume()" data-focus-key="resume" data-testid="remote-access-pair-resume">Resume pairing</button>
            <button type="button" ptahButton variant="ghost" (click)="close()" data-testid="remote-access-pair-close">Close</button>
          </div>
        }
        @case ('no-code') {
          <ptah-alert tone="error" live="assertive" title="No code was made">
            <p data-testid="remote-access-pair-no-code-body">{{ noCodeText() }}</p>
          </ptah-alert>
          <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
            <button type="button" ptahButton variant="primary" [busy]="busy()" (click)="newCode()" data-focus-key="tryAgain" data-testid="remote-access-pair-try-again">Try again</button>
            <button type="button" ptahButton variant="ghost" (click)="close()" data-testid="remote-access-pair-close">Close</button>
          </div>
        }
        @case ('save-failed') {
          <ptah-alert tone="error" live="assertive" title="Pairing failed: the device store cannot be written">
            @if (saveFailedPath(); as path) {
              <p class="ra-scroll font-mono text-xs" data-testid="remote-access-pair-store-path">{{ path }}</p>
            }
            <p>The other device got no sign-in. Fix the file or its permissions, then make a new code.</p>
          </ptah-alert>
          <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
            <button type="button" ptahButton variant="primary" [busy]="busy()" (click)="newCode()" data-focus-key="newCode" data-testid="remote-access-pair-new-code">New code</button>
            <button type="button" ptahButton variant="ghost" (click)="close()" data-testid="remote-access-pair-close">Close</button>
          </div>
        }
        @case ('settling') {
          <p class="sr-only" role="status"></p>
        }
      }
    </section>
  `,
})
export class RemoteAccessPairingPanelComponent implements OnInit {
  private readonly store = inject(RemoteAccessStore);
  private readonly clipboard = inject(Clipboard);
  private readonly feedback = inject(SettingsSaveFeedbackService, { optional: true });
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** `create` makes a code at once (P0). `resume` shows the active code without plaintext (P1H). */
  readonly mode = input<'create' | 'resume'>('create');
  /** The user closed the panel. The parent moves focus to "Pair a device". */
  readonly closed = output<void>();
  /** Ptah canceled the code (P10). The parent closes the panel and shows the P10 notice. */
  readonly canceledByPtah = output<void>();
  /** P1L "Show the setup steps". */
  readonly showSetupSteps = output<void>();

  protected readonly phase = signal<PairingPhase>('making');
  /** The plaintext code. Only this signal holds it (DS-10). */
  private readonly code = signal<string | null>(null);
  protected readonly active = signal<ActiveCode | null>(null);
  protected readonly busy = signal(false);
  protected readonly copied = signal(false);
  private readonly noCodeReason = signal<NoCodeReason>('generic');

  private seenRevision: number | null;
  private seenEndSeq: number;
  private destroyed = false;
  private requestSeq = 0;
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly now = injectPtahClock(() => this.phase() === 'active');

  protected readonly shownCode = computed(() => this.code());
  protected readonly spelled = computed(() => {
    const value = this.code();
    return value === null ? '' : spellPairingCode(value);
  });
  protected readonly remainingFraction = computed(() => {
    const code = this.active();
    if (!code || code.totalMs <= 0) return 0;
    return Math.min(1, Math.max(0, (code.expiresAt - this.now()) / code.totalMs));
  });
  protected readonly urgent = computed(() => {
    const code = this.active();
    return code !== null && code.expiresAt - this.now() < 60_000;
  });
  protected readonly readyText = computed(() => {
    const code = this.active();
    if (!code) return '';
    const minutes = Math.max(1, Math.round(code.totalMs / 60_000));
    return `Pairing code ready. It expires in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
  });
  protected readonly hostExpiresAt = computed(() => this.store.status()?.pairing.expiresAt ?? null);
  protected readonly pairedTitle = computed(() => {
    const label = this.store.status()?.lastPaired?.label ?? this.store.lastPairedLabel();
    return label ? `New device paired: ${label}` : 'New device paired';
  });
  protected readonly countsText = computed(() => {
    const counts = this.store.status()?.counts;
    return counts
      ? `${counts.pairedDevices} paired, ${counts.connectedSockets} connected now.`
      : '';
  });
  protected readonly pausedText = computed(() => {
    const resumesAt = this.store.status()?.pause?.resumesAt ?? null;
    const when = resumesAt === null ? '' : ` Pairing resumes at ${formatClockTime(resumesAt)}.`;
    return `Too many wrong codes were entered.${when} If the wrong codes were yours, you can resume it now.`;
  });
  protected readonly saveFailedPath = computed(() => this.store.status()?.pairing.storePath ?? null);
  protected readonly noCodeText = computed(() => {
    const port = this.store.status()?.ports.tailnet;
    switch (this.noCodeReason()) {
      case 'not-exclusive':
        return `Ptah could not confirm that port ${port ?? ''} serves only Ptah. Check it with tailscale serve status, then try again.`;
      case 'check-unknown':
        return "Ptah could not read Tailscale's status, so it made no code for the tailnet address. Try again in a minute.";
      case 'manual-unconfirmed':
        return 'Confirm the tailnet address and that it serves only Ptah, then try again.';
      case 'store-unreadable':
        return 'Paired device data cannot be read. See the notice above.';
      case 'generic':
        return 'Ptah could not make a code. Try again.';
    }
  });

  constructor() {
    this.seenRevision = this.store.status()?.revision ?? null;
    this.seenEndSeq = this.store.pairingEnded()?.seq ?? 0;

    effect(() => {
      const ended = this.store.pairingEnded();
      if (ended === null || ended.seq <= this.seenEndSeq) return;
      this.seenEndSeq = ended.seq;
      untracked(() => this.onCodeEnded(ended.reason));
    });
    effect(() => {
      const status = this.store.status();
      if (status === null || status.revision === this.seenRevision) return;
      this.seenRevision = status.revision;
      untracked(() => this.onStatus(status));
    });

    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      if (this.copiedTimer !== null) clearTimeout(this.copiedTimer);
      // Leaving the panel with a shown code cancels it: its plaintext is gone with this component.
      if (this.phase() === 'active') void this.store.cancelPairingCode();
      this.code.set(null);
    });
  }

  ngOnInit(): void {
    if (this.mode() === 'resume') {
      this.setPhase('hidden');
      return;
    }
    void this.make();
  }

  protected newCode(): void {
    if (this.busy()) return;
    void this.make();
  }

  /** "Cancel" / "Cancel code": cancel the code on the host, then close. */
  protected async cancel(): Promise<void> {
    this.code.set(null);
    this.active.set(null);
    this.phase.set('settling');
    await this.store.cancelPairingCode();
    if (!this.destroyed) this.closed.emit();
  }

  /** "Close" / "Done" in a state with no active code. */
  protected close(): void {
    this.code.set(null);
    this.closed.emit();
  }

  protected async resume(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    const ok = await this.store.resumePairing();
    this.busy.set(false);
    if (ok && !this.destroyed) this.closed.emit();
  }

  protected onExpired(): void {
    if (this.phase() !== 'active' && this.phase() !== 'hidden') return;
    this.end('expired');
  }

  protected copyUrl(url: string): void {
    if (!this.clipboard.copy(url)) return;
    this.copied.set(true);
    this.feedback?.announce('Copied', 'status');
    if (this.copiedTimer !== null) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => {
      this.copiedTimer = null;
      this.copied.set(false);
    }, COPIED_MS);
  }

  /** P0: one create request. "New code" replaces the old code on the host. */
  private async make(): Promise<void> {
    const seq = ++this.requestSeq;
    this.code.set(null);
    this.active.set(null);
    this.busy.set(true);
    this.setPhase('making');
    const reply = await this.store.createPairingCode();
    if (seq !== this.requestSeq) return;
    this.busy.set(false);
    if (this.destroyed) {
      // The panel closed while the code was made: nobody can see it, so cancel it.
      if (reply?.ok) void this.store.cancelPairingCode();
      return;
    }
    // Pushes up to the reply describe the old code; only later pushes classify this one.
    this.seenRevision = this.store.status()?.revision ?? null;
    this.seenEndSeq = this.store.pairingEnded()?.seq ?? 0;
    if (reply === null) {
      this.noCodeReason.set('generic');
      this.setPhase('no-code');
      return;
    }
    if (!reply.ok) {
      if (reply.reason === 'paused') {
        this.setPhase('paused');
        return;
      }
      this.noCodeReason.set(
        reply.reason === 'not-running' || reply.reason === 'revocation-pending'
          ? 'generic'
          : reply.reason,
      );
      this.setPhase('no-code');
      return;
    }
    this.code.set(reply.code);
    this.active.set({
      expiresAt: reply.expiresAt,
      kind: reply.kind,
      url: reply.url,
      totalMs: Math.max(0, reply.expiresAt - Date.now()),
    });
    this.setPhase('active');
  }

  /** A `remoteAccess:pairingCodeEnded` push: the code is cleared at once (design 4.1). */
  private onCodeEnded(reason: PairingCodeEndReason): void {
    const phase = this.phase();
    if (phase !== 'active' && phase !== 'hidden' && phase !== 'settling') return;
    switch (reason) {
      case 'expired':
        return this.end('expired');
      case 'consumed':
        return this.end('paired');
      case 'save-failed':
        return this.end('save-failed');
      case 'disabled':
      case 'trust-lost':
        return this.endByPtah();
      case 'cancelled':
        // Replaced or canceled elsewhere: the status push tells which.
        this.code.set(null);
        this.active.set(null);
        this.phase.set('settling');
        return;
    }
  }

  /** A status push while a code is active, hidden or settling (design 4.1, 4.2). */
  private onStatus(status: RemoteAccessStatusView): void {
    const phase = this.phase();
    const watching = phase === 'active' || phase === 'hidden' || phase === 'settling';
    if (!watching && phase !== 'locked') return;
    const stopped =
      !status.enabled ||
      status.state === 'stopped' ||
      status.state === 'blocked' ||
      status.state === 'checking' ||
      status.conflict !== null;
    if (stopped) return this.endByPtah();
    if (status.pause !== null) return this.end('paused');
    if (!watching) return;
    const pairing = status.pairing;
    switch (pairing.state) {
      case 'active': {
        const shown = this.active();
        if (phase === 'hidden') return;
        if (
          phase === 'active' &&
          shown !== null &&
          (pairing.expiresAt === null || pairing.expiresAt === shown.expiresAt)
        ) {
          return;
        }
        // Another code replaced the shown one: its plaintext is not here.
        return this.end('hidden');
      }
      case 'locked':
        return this.end('locked');
      case 'expired':
        return this.end('expired');
      case 'consumed':
        return this.end('paired');
      case 'save-failed':
        return this.end('save-failed');
      case 'canceled':
        if (pairing.canceledBy === 'user') {
          this.code.set(null);
          this.closed.emit();
          return;
        }
        if (pairing.canceledBy === 'replaced') return this.end('hidden');
        return this.endByPtah();
      case 'none':
        // A push this panel cannot classify clears the code (design 7, `pairing`).
        return this.endByPtah();
    }
  }

  private end(phase: PairingPhase): void {
    this.code.set(null);
    this.active.set(null);
    this.setPhase(phase);
  }

  /** P10: Ptah canceled the code. The parent closes the panel and shows the notice. */
  private endByPtah(): void {
    this.code.set(null);
    this.active.set(null);
    this.phase.set('settling');
    this.canceledByPtah.emit();
  }

  private setPhase(phase: PairingPhase): void {
    this.phase.set(phase);
    const key = FOCUS[phase];
    if (key === null) return;
    afterNextRender(
      () => {
        this.host.nativeElement
          .querySelector<HTMLElement>(`[data-focus-key="${key}"]`)
          ?.focus();
      },
      { injector: this.injector },
    );
  }
}
