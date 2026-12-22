import {
  Component,
  input,
  output,
  computed,
  ChangeDetectionStrategy,
} from '@angular/core';
import { LucideAngularModule, KeyRound, X } from 'lucide-angular';

import {
  connectionDisplayName,
  signsInThroughProviderCli,
} from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
let nextId = 0;

/**
 * AuthRequiredBannerComponent - inline banner shown in the chat surface when a
 * send fails because the active provider needs (re-)authentication.
 *
 * Primary case: an expired OpenAI Codex OAuth token. The chat previously failed
 * with a cryptic "not initialized" error and the only hint was buried in
 * Settings; this banner surfaces the recovery action inline.
 *
 * Presentational only — receives message/provider via inputs and emits
 * `reauth` / `dismiss`. The container (chat-view) owns the RPC + state wiring.
 *
 * When the container binds a carry-over provider (stored-provider mismatch
 * with a ready active provider), a "Continue with <provider>" button comes
 * first and emits `carryOver`. Its accessible description discloses that this
 * conversation's text is sent to that provider (TASK_2026_865 AC 8.4).
 * Without a provider the banner renders exactly as before (AC 1.2, 1.3).
 */
@Component({
  selector: 'ptah-auth-required-banner',
  imports: [LucideAngularModule, PtahButtonDirective, PtahIconButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (message()) {
      <div
        class="relative bg-base-300/30 rounded border border-warning/40"
        role="alert"
        [attr.aria-label]="
          providerMismatch() ? 'Provider mismatch' : 'Authentication required'
        "
      >
        <div class="py-1.5 px-2 flex items-center gap-1.5 text-[11px]">
          <lucide-angular
            [img]="KeyRoundIcon"
            class="w-3 h-3 text-warning flex-shrink-0"
            aria-hidden="true"
          />
          <span class="font-semibold text-base-content-muted">
            @if (providerMismatch()) {
              Provider mismatch
            } @else {
              Authentication required
              @if (connectionName(); as name) {
                for {{ name }}
              }
            }
          </span>
          <span class="flex-1"></span>
          @if (carryOverProvider(); as provider) {
            <button
              type="button"
              ptahButton
              size="xs"
              [busy]="carryOverBusy()"
              [disabled]="carryOverBusy()"
              [attr.aria-describedby]="disclosureId"
              (click)="carryOver.emit()"
            >
              @if (carryOverBusy()) {
                <!-- Own colour: the disabled button dims currentColor to 20%. -->
                <span
                  class="loading loading-spinner loading-xs text-base-content-muted"
                  aria-hidden="true"
                ></span>
              }
              @if (providerMismatch()) {
                Start a new session
              } @else {
                Continue with {{ provider }}
              }
            </button>
            <span class="sr-only" [id]="disclosureId">
              Sends this conversation's text to {{ provider }} to start a new
              chat from a summary. Tool input, tool output and attachments are
              not sent, and known secrets are redacted.
            </span>
          }
          <button
            type="button"
            ptahButton
            variant="primary"
            size="xs"
            [busy]="reauthBusy()"
            [disabled]="reauthBusy()"
            (click)="reauth.emit()"
            [attr.aria-label]="reauthLabel()"
          >
            {{ reauthLabel() }}
          </button>
          <button
            type="button"
            ptahIconButton
            size="xs"
            label="Dismiss"
            (click)="dismiss.emit()"
          >
            <lucide-angular [img]="XIcon" class="w-3 h-3" aria-hidden="true" />
          </button>
        </div>
        <p class="px-2 pb-1.5 text-[11px] text-base-content-muted leading-snug">
          {{ message() }}
        </p>
      </div>
    }
  `,
})
export class AuthRequiredBannerComponent {
  protected readonly connectionName = computed(() =>
    connectionDisplayName(this.providerId() ?? ''),
  );

  /** Recovery message to display (empty/undefined hides the banner). */
  readonly message = input<string | undefined>(undefined);
  /** Provider id, used to tailor the action label. */
  readonly providerId = input<string | null>(null);
  readonly providerMismatch = input<boolean>(false);

  /**
   * Display name of the active provider a carry-over can continue with, or
   * null for no carry-over button.
   */
  readonly carryOverProvider = input<string | null>(null);
  /** A carry-over for this banner's tab or session is starting. */
  readonly carryOverBusy = input<boolean>(false);
  /** The re-authenticate action is running (a provider session's "Check again"). */
  readonly reauthBusy = input<boolean>(false);

  /** User asked to re-authenticate. */
  readonly reauth = output<void>();
  /** User dismissed the banner. */
  readonly dismiss = output<void>();
  /** User asked to continue in a new chat on the active provider. */
  readonly carryOver = output<void>();

  /** Unique per instance: several chat views can show the banner at once. */
  protected readonly disclosureId = `auth-required-carry-over-disclosure-${nextId++}`;

  /** Provider sessions sign in through their own CLI, so their action re-reads the status. */
  protected readonly reauthLabel = computed(() => {
    if (this.providerMismatch()) return "Restore the session's provider";
    const providerId = this.providerId();
    if (providerId === 'openai-codex') return 'Re-authenticate in terminal';
    // Native API keys and Pi open Settings; they never re-read a CLI sign-in (D-12).
    return providerId && signsInThroughProviderCli(providerId)
      ? 'Check again'
      : 'Open Settings';
  });

  protected readonly KeyRoundIcon = KeyRound;
  protected readonly XIcon = X;
}
