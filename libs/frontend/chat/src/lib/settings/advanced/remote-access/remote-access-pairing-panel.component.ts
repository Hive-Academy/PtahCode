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
  | 'already-paired'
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
    /* The whole row, so a broad selection takes neither the code nor its spoken name. */
    .ra-code-row {
      user-select: none;
      -webkit-user-select: none;
    }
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
          <p role="status" class="flex items-center gap-[var(--ptah-gap-controls)] text-base-content-muted" data-testid="remote-access-pair-making">
            <span class="loading loading-spinner loading-xs motion-reduce:hidden" aria-hidden="true"></span>
            Making a code...
          </p>
        }
        @case ('active') {
          @if (active(); as code) {
            @if (bothScopesAvailable()) {
              <div class="flex gap-[var(--ptah-gap-controls)]" role="group" aria-label="Pairing address">
                <button
                  type="button"
                  ptahButton
                  [variant]="code.kind === 'loopback' ? 'primary' : 'secondary'"
                  [attr.aria-pressed]="code.kind === 'loopback'"
                  [busy]="busy()"
                  (click)="switchScope('loopback')"
                  data-testid="remote-access-pair-scope-loopback"
                >
                  This computer
                </button>
                <button
                  type="button"
                  ptahButton
                  [variant]="code.kind === 'tailnet' ? 'primary' : 'secondary'"
                  [attr.aria-pressed]="code.kind === 'tailnet'"
                  [busy]="busy()"
                  (click)="switchScope('tailnet')"
                  data-testid="remote-access-pair-scope-tailnet"
                >
                  Other devices on your tailnet
                </button>
              </div>
            }
            @if (code.kind === 'loopback') {
              <p class="font-medium">This computer only</p>
            } @else {
              <p>On the other device, open this address and enter the code.</p>
            }
            <div class="flex min-w-0 items-center gap-[var(--ptah-gap-controls)]">
              <code class="ra-scroll min-w-0 flex-1 rounded-[var(--ptah-radius-control)] bg-base-100 px-[var(--ptah-space-2)] py-[var(--ptah-space-1)]" data-testid="remote-access-pair-url">{{ code.url }}</code>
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
              <!-- The spoken name is an attribute, not text: nothing selectable spells the code (design 4.1). -->
              <div class="ra-code-row" role="img" [attr.aria-label]="spelled()" data-testid="remote-access-pairing-code-row">
                <span class="ra-code text-base-content" aria-hidden="true" data-testid="remote-access-pairing-code">{{ value }}</span>
              </div>
            }
            <div class="flex flex-col gap-[var(--ptah-gap-label)]">
              <div class="flex items-center gap-[var(--ptah-gap-controls)]">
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
            <div class="flex items-center gap-[var(--ptah-gap-controls)]">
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
  /** The scope the next `createPairingCode` call asks for (TASK_2026_2466_f5f4). */
  protected readonly scope = signal<'loopback' | 'tailnet'>(
    this.store.status()?.urls.tailnet ? 'tailnet' : 'loopback',
  );
  /** Only then is there another address to switch to. */
  protected readonly bothScopesAvailable = computed(() => {
    const urls = this.store.status()?.urls;
    return !!urls?.tailnet && !!urls?.loopback;
  });
  protected readonly busy = signal(false);
  protected readonly copied = signal(false);
  private readonly noCodeReason = signal<NoCodeReason>('generic');

  private seenRevision: number | null;
  private seenEndSeq: number;
  /** End reasons pushed while a create request was in flight (P0). */
  private endedWhileMaking: PairingCodeEndReason[] = [];
  /** The `cancelled` push of the replaced code may still arrive after the create reply. */
  private pendingReplacedEnd = false;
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
      case 'already-paired':
        return 'One device is already paired. Sign out all devices first to pair a new one.';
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

  /** The address switch: makes a new code for the other scope. */
  protected switchScope(target: 'loopback' | 'tailnet'): void {
    if (this.busy() || this.scope() === target) return;
    this.scope.set(target);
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
    const replacing =
      this.phase() === 'active' ||
      this.phase() === 'hidden' ||
      this.store.status()?.pairing.state === 'active';
    this.endedWhileMaking = [];
    this.pendingReplacedEnd = false;
    this.code.set(null);
    this.active.set(null);
    this.busy.set(true);
    this.setPhase('making');
    const reply = await this.store.createPairingCode(this.scope());
    if (seq !== this.requestSeq) return;
    if (this.destroyed) {
      this.busy.set(false);
      // The panel closed while the code was made: nobody can see it, so cancel it.
      if (reply?.ok) void this.store.cancelPairingCode();
      return;
    }
    // Pushes up to the reply describe the old code; only later pushes classify this one.
    this.seenRevision = this.store.status()?.revision ?? null;
    this.seenEndSeq = this.store.pairingEnded()?.seq ?? 0;
    const endedWhileMaking = this.endedWhileMaking;
    this.endedWhileMaking = [];
    if (reply === null || !reply.ok) {
      if (reply !== null && reply.reason === 'paused') {
        this.busy.set(false);
        this.setPhase('paused');
        return;
      }
      const reason: NoCodeReason =
        reply === null ||
        reply.reason === 'paused' ||
        reply.reason === 'not-running' ||
        reply.reason === 'revocation-pending'
          ? 'generic'
          : reply.reason;
      // A failed or unknown reply can leave the previous code active on the host: read the
      // host state, and offer "Cancel code" (P1H) while a code remains (design 4.1, 4.2).
      if (reply === null) await this.store.refresh();
      if (seq !== this.requestSeq || this.destroyed) return;
      this.busy.set(false);
      const current = this.store.status();
      this.seenRevision = current?.revision ?? this.seenRevision;
      if (current?.pairing.state === 'active' && !isStopped(current)) {
        this.setPhase('hidden');
        return;
      }
      this.noCodeReason.set(reason);
      this.setPhase('no-code');
      return;
    }
    this.busy.set(false);
    const shown: ActiveCode = {
      expiresAt: reply.expiresAt,
      kind: reply.kind,
      url: reply.url,
      totalMs: Math.max(0, reply.expiresAt - Date.now()),
    };
    // A host-wide end during the request also ended this code.
    if (endedWhileMaking.includes('disabled') || endedWhileMaking.includes('trust-lost')) {
      return this.endByPtah();
    }
    // A push during the request already ended this issuance (the same `expiresAt`):
    // classify it without ever showing the plaintext.
    const status = this.store.status();
    if (
      status !== null &&
      (isStopped(status) ||
        (status.pairing.expiresAt === reply.expiresAt && status.pairing.state !== 'active'))
    ) {
      this.active.set(shown);
      this.phase.set('active');
      this.onStatus(status);
      return;
    }
    this.pendingReplacedEnd = replacing && !endedWhileMaking.includes('cancelled');
    this.code.set(reply.code);
    this.active.set(shown);
    this.setPhase('active');
  }

  /** A `remoteAccess:pairingCodeEnded` push: the code is cleared at once (design 4.1). */
  private onCodeEnded(reason: PairingCodeEndReason): void {
    const phase = this.phase();
    if (phase === 'making') {
      // The reply decides: an end now may belong to the replaced code (design 4.1).
      this.endedWhileMaking.push(reason);
      return;
    }
    if (phase !== 'active' && phase !== 'hidden' && phase !== 'settling') return;
    if (reason === 'cancelled' && phase === 'active' && this.pendingReplacedEnd) {
      // The late `cancelled` push of the code that "New code" replaced.
      this.pendingReplacedEnd = false;
      return;
    }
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
    if (phase === 'paused') {
      // Resumed elsewhere (the Devices row) or the pause expired: P6 ends (design 4.2).
      if (status.pause === null) this.closed.emit();
      return;
    }
    const watching = phase === 'active' || phase === 'hidden' || phase === 'settling';
    if (!watching && phase !== 'locked') return;
    if (isStopped(status)) return this.endByPtah();
    if (status.pause !== null) return this.end('paused');
    if (!watching) return;
    const pairing = status.pairing;
    const shown = this.active();
    if (
      phase === 'active' &&
      shown !== null &&
      pairing.state !== 'active' &&
      pairing.expiresAt !== null &&
      pairing.expiresAt !== shown.expiresAt
    ) {
      // A late push about the code that "New code" replaced, not about the shown one.
      return;
    }
    switch (pairing.state) {
      case 'active': {
        if (phase === 'hidden') return;
        if (
          phase === 'active' &&
          shown !== null &&
          (pairing.expiresAt === null || pairing.expiresAt === shown.expiresAt)
        ) {
          // The host reports the shown code: any replacement push came before this one.
          this.pendingReplacedEnd = false;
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
    this.pendingReplacedEnd = false;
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

/** Remote access or its tailnet path stopped: no code can stay usable (design 4.2, P10). */
function isStopped(status: RemoteAccessStatusView): boolean {
  return (
    !status.enabled ||
    status.state === 'stopped' ||
    status.state === 'blocked' ||
    status.state === 'checking' ||
    status.conflict !== null
  );
}
