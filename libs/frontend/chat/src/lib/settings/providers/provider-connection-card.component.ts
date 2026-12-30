import { VSCodeService } from '@ptah-extension/core';
import { DesktopOnlyNoticeComponent } from '../shared/desktop-only-notice.component';
import { NgTemplateOutlet } from '@angular/common';
import {
  afterRenderEffect,
  ElementRef,
  signal,
  viewChild,
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  inject,
  output,
  type OutputEmitterRef,
} from '@angular/core';
import { LucideAngularModule, AlertTriangle } from 'lucide-angular';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  ProviderMarkComponent,
  SurfaceCardComponent,
} from '@ptah-extension/ui';
import {
  isProviderSessionProviderId,
  type ConnectionCheckRecord,
  type SettingScope,
} from '@ptah-extension/shared';
import {
  SettingScopeRowComponent,
  type SettingScopeDisplay,
} from './setting-scope-row.component';
import {
  applyRecordedCheck,
  authModalityBadge,
  authModalityLabel,
  connectionAvatarTone,
  connectionCardSpine,
  connectionCardTone,
  connectionInitials,
  connectionMarkProviderId,
  connectionStateCopy,
  connectionStateDot,
  connectionStateLabel,
  KEY_UNREADABLE_TEXT,
  nativeCardProvenance,
  pairedSignInMethod,
  primaryConnectionAction,
  resolveConnectionState,
  type ConnectionCardAction,
  type NativeCardState,
  type ProviderConnectionCardStatus,
  type ResolvedConnectionState,
  type SiblingKeyHint,
} from './provider-connection-card.state';
import { SiblingKeyHintComponent } from './sibling-key-hint.component';

/** Actions that only read or check; every other one ends in setup, a key or a sign-in. */
const CHECK_ACTIONS: ReadonlySet<ConnectionCardAction> = new Set([
  'retry',
  'check-again',
  'check-connection',
]);

interface InlineAction {
  readonly label: string;
  readonly testId: string;
  readonly ariaLabel: string;
  readonly emit: OutputEmitterRef<void>;
}

/** The one-line copy of a native state; empty when its status text already says everything. */
function nativeStateCopy(native: NativeCardState, provider: string): string {
  switch (native.state) {
    case 'key-inactive':
    case 'activation-failed':
    case 'home-signed-out':
    case 'home-unknown':
    case 'home-other-account':
      return native.lastCheck + '.';
    case 'activating':
    case 'api-active-unsaved':
    case 'api-active-confirmed':
    case 'host-unsupported':
    case 'disabled':
    case 'key-unreadable':
      return '';
    case 'authentication-deferred':
      return native.picker.note ? `${native.picker.note}.` : '';
    case 'not-installed':
      return native.picker.reason ? `${native.picker.reason}.` : '';
    case 'credential-rejected':
      return connectionStateCopy('unauthenticated', provider, provider);
    default:
      return native.statusStatesKeyAbsence
        ? ''
        : connectionStateCopy(native.state, provider, provider);
  }
}

/**
 * Compact connection card on `ptah-surface-card` (≤ 80 px; plan :627-636, design-spec §3.3, prototype `.conn-card`).
 *
 * - A full-surface native button opens the connection drawer. Inline controls are siblings of that
 *   button so they remain independent keyboard and pointer targets.
 * - One list row: a mark or initials for singles; name over provenance, "Used by N" and the consumer names (`usedByLabels`); then
 *   the status dot and label, at most ONE inline repair action (the state's primary,
 *   `primaryConnectionAction`) and the auth-modality badge on the right. There is no
 *   "Use for main agent" on the face (prototype, Gate V 28): the Main Agent popover changes the main agent.
 * - Every other per-state action lives in the drawer. The state table's one-line copy is the card's
 *   accessible name (with its status) and its tooltip; the drawer's Overview repeats it.
 * - A status that is not a confirmed success is never Connected; colour sits on the dot, avatar,
 *   spine and badges only, text stays `text-base-content` (D13, deviation 6).
 *
 * A native API connection binds `nativeState` (design §6): it replaces the status, tone, dot, credential, action
 * and "Used by" count that the card else derives, so the card and the drawer Overview cannot drift. A CLI card
 * with a saved sibling key adds a third line (`siblingKeyHint`, design §8).
 *
 * Every input and output of the pre-compact card is kept. `changeMainProviderRequested`,
 * `manageRequested`, `editConnectionRequested`, `installInstructionsRequested` and
 * `scopeOverrideRequested` are no longer emitted: their actions are in the drawer or on the page
 * (see `batch-24-report.md`, "old card action → new place").
 */
@Component({
  selector: 'ptah-provider-connection-card',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    DesktopOnlyNoticeComponent,
    LucideAngularModule,
    SurfaceCardComponent,
    ProviderMarkComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    SettingScopeRowComponent,
    SiblingKeyHintComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0 self-start' },
  styles: `
    ptah-surface-card {
      --ptah-card-padding-sm: var(--ptah-space-2);
    }
    .connection-face {
      display: grid;
      grid-template-columns: auto minmax(7rem, 1fr) minmax(0, auto);
      column-gap: var(--ptah-gap-inline);
      row-gap: 0;
    }
    .connection-face[data-face='sub-card'] {
      grid-template-columns: minmax(7rem, 1fr) minmax(0, auto);
    }
    .connection-provenance > span:not([data-testid='used-by-segment']),
    .connection-provenance [data-testid='card-subtitle'] {
      display: inline;
    }
    .connection-face > div:first-of-type {
      display: contents;
    }
    .connection-face [data-testid='provider-name'] {
      grid-column: -3 / -2;
      grid-row: 1;
    }
    .connection-lead {
      grid-column: 1;
      grid-row: 1 / 3;
    }
    .connection-face > .connection-cluster {
      grid-column: -2 / -1;
      grid-row: 1;
    }
    .connection-face
      > .connection-cluster
      button[data-ptah-button]:is(.btn, #ptah-button) {
      height: var(--ptah-control-h-xs);
      min-height: var(--ptah-control-h-xs);
      padding-block: 0;
    }
    .connection-blocked,
    .connection-hint {
      grid-column: -3 / -1;
    }
    .connection-provenance {
      grid-column: -3 / -1;
      grid-row: 2;
      white-space: normal;
      overflow-wrap: normal;
    }
    .connection-provenance [data-testid='card-subtitle'] {
      overflow: visible;
      white-space: normal;
      text-overflow: clip;
      -webkit-line-clamp: unset;
    }
    :host {
      container-type: inline-size;
    }
    /* Narrow card (the row-split width): status, action and badge move under the provenance line. */
    @container (max-width: 25.999rem) {
      .connection-face [data-testid='provider-name'] {
        grid-column: -3 / -1;
      }
      .connection-face > .connection-cluster {
        grid-column: -3 / -1;
        grid-row: 3;
        flex-wrap: wrap;
        justify-content: flex-start;
      }
    }
  `,
  template: `
    <ptah-surface-card
      class="block [&>div]:hover:bg-base-200/70 [&>div]:hover:border-base-content/20"
      density="compact"
      [variant]="isSubCard() ? 'inset' : 'card'"
      [border]="isSubCard() ? 'faint' : 'default'"
      [tone]="cardTone()"
      [spine]="cardSpine()"
      [attr.title]="cardTitle()"
      [attr.data-state]="nativeState()?.state ?? resolvedState()"
      data-testid="provider-connection-card"
    >
      <button
        type="button"
        [class]="
          'absolute inset-0 z-0 w-full cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-base-content ' +
          (isSubCard()
            ? 'rounded-[var(--ptah-card-radius-inset)]'
            : 'rounded-xl')
        "
        [attr.aria-label]="cardAriaLabel()"
        [attr.title]="triggerTitle()"
        (click)="detailsRequested.emit()"
        data-testid="provider-card-details-trigger"
      ></button>
      <div
        class="connection-face pointer-events-none relative z-10 min-h-[40px] items-center"
        [attr.data-face]="isSubCard() ? 'sub-card' : null"
      >
        @if (!isSubCard()) {
          @if (markId(); as id) {
            <ptah-provider-mark
              class="connection-lead"
              data-testid="card-mark"
              [providerId]="id"
            />
          } @else {
            <span
              [class]="avatarClass()"
              aria-hidden="true"
              data-testid="card-avatar"
              >{{ initials() }}</span
            >
          }
        }
        <!-- The name keeps at least 7rem (a long status once squeezed it to one letter per line);
             the status shrinks instead and wraps its own chips, so the card keeps its height. -->
        <div class="min-w-[7rem] flex-1 basis-0">
          <p
            class="break-words text-sm font-semibold leading-snug text-base-content"
            data-testid="provider-name"
          >
            {{ subCardLabel() ?? displayName() }}
          </p>
          <!-- Usage wraps into the available column width, capped at two lines.
               The full text is added to hover titles only when measurement finds overflow. -->
          <div
            class="connection-provenance min-w-0 text-xs leading-snug text-base-content-muted"
          >
            <ng-template #provenanceSubtitle>
              @if (subtitle(); as text) {
                <span
                  class="block min-w-0 truncate text-xs leading-snug text-base-content-muted"
                  [attr.title]="text"
                  data-testid="card-subtitle"
                  >{{ text }}</span
                >
              }
            </ng-template>
            @if (shownUsedByCount() !== null) {
              <span
                class="min-w-0 max-w-full line-clamp-2 break-words text-xs text-base-content-muted"
                #usage
                data-testid="used-by-segment"
              >
                @if (signInMethod(); as method) {
                  <span data-testid="card-sign-in-method">{{ method }}</span>
                  <span aria-hidden="true">&#32;&#183;&#160;</span>
                }
                <ng-container [ngTemplateOutlet]="provenanceSubtitle" />
                @if (subtitle()) {
                  <span aria-hidden="true">&#32;&#183;&#160;</span>
                }
                <span data-testid="used-by-count"
                  >Used by {{ shownUsedByCount()
                  }}{{ usagePartial() ? ' (partial)' : '' }}</span
                >
                @if (usedByLabels().length) {
                  <span
                    [attr.title]="usageOverflows() ? usedForText() : null"
                    data-testid="used-for"
                    >: {{ usedForText() }}</span
                  >
                }
              </span>
            } @else {
              <div class="block min-w-0 truncate">
                @if (signInMethod(); as method) {
                  <span data-testid="card-sign-in-method">{{ method }}</span>
                  @if (subtitle()) {
                    <span aria-hidden="true">&#32;&#183;&#160;</span>
                  }
                }
                <ng-container [ngTemplateOutlet]="provenanceSubtitle" />
              </div>
            }
          </div>
        </div>
        <div
          class="connection-cluster flex min-w-0 flex-nowrap items-center justify-end gap-ptah-inline text-xs"
        >
          @if (!isBlockedMain()) {
            <span
              class="flex min-w-0 items-center gap-ptah-inline font-medium text-base-content"
              data-testid="status-badge"
            >
              @if (showWarningIcon()) {
                <lucide-angular
                  [img]="AlertTriangleIcon"
                  class="h-3.5 w-3.5 shrink-0"
                  [class.text-warning]="!nativeState()"
                  [class.text-state-need]="!!nativeState()"
                  aria-hidden="true"
                />
              } @else {
                <span
                  [class]="'h-2 w-2 shrink-0 rounded-full ' + dotClass()"
                  aria-hidden="true"
                ></span>
              }
              @if (unreadable()) {
                <span data-testid="card-key-unreadable">{{
                  keyUnreadableText
                }}</span>
              } @else {
                <span class="truncate" data-testid="status-copy">{{
                  shownStatusText()
                }}</span>
              }
            </span>
          }
          @if (unreadable()) {
            <!-- The retry re-reads the stored key. -->
            <button
              type="button"
              ptahButton
              variant="ghost"
              [class]="inlineActionClass"
              [attr.aria-label]="
                'Retry reading the saved key for ' + displayName()
              "
              (click)="keyRetryRequested.emit()"
              data-testid="card-key-unreadable-retry"
            >
              Retry
            </button>
          } @else if (inlineAction(); as action) {
            @if (action.testId === 'btn-sign-in' && !canSignIn()) {
              <ptah-desktop-only-notice text="Sign in on the desktop app." />
            } @else {
              <button
                type="button"
                ptahButton
                variant="ghost"
                [class]="inlineActionClass"
                [attr.aria-label]="action.ariaLabel"
                (click)="action.emit.emit()"
                [attr.data-testid]="action.testId"
              >
                {{ action.label }}
              </button>
            }
          }
          @if (hasScope() && !siblingKeyHint()) {
            <ng-container [ngTemplateOutlet]="scopeRow" />
          }
          @if (connectedAccounts(); as connected) {
            <span ptahBadge data-testid="connected-accounts-badge"
              >{{ connected }} connected</span
            >
          }
          @if (!isSubCard() && modalityLabel(); as modality) {
            <span
              ptahBadge
              appearance="outline"
              class="whitespace-nowrap"
              data-testid="auth-modality"
              >{{ modality }}</span
            >
          }
        </div>
        <!-- A blocked main route, or blocked partner, has its own full-width line (design §4.2). -->
        @if (isBlockedMain()) {
          <p
            class="connection-blocked flex flex-wrap items-center gap-ptah-inline text-xs font-medium text-base-content"
            data-testid="status-badge"
          >
            <lucide-angular
              [img]="AlertTriangleIcon"
              class="h-3.5 w-3.5 shrink-0 text-state-need"
              aria-hidden="true"
            />
            @if (nativeState()) {
              <!-- The native status text already carries the "Main agent" prefix. -->
              <span data-testid="status-copy">{{ shownStatusText() }}</span>
            } @else {
              <span class="min-w-0 flex-1">
                <span data-testid="blocked-main-badge"
                  >Main agent · Needs attention</span
                >&ngsp;<span aria-hidden="true">·</span>&ngsp;
                @if (unreadable()) {
                  <span data-testid="card-key-unreadable">{{
                    keyUnreadableText
                  }}</span>
                } @else {
                  <span data-testid="status-copy">{{ shownStatusText() }}</span>
                }
              </span>
            }
          </p>
        }
        <!-- DOM order is the keyboard order: action, hint link, then the scope row (design §13). -->
        @if (siblingKeyHint(); as hint) {
          <div
            class="connection-hint mt-[var(--ptah-gap-label)] flex flex-wrap items-center gap-ptah-inline"
          >
            <ptah-sibling-key-hint
              variant="card"
              [providerLabel]="hint.providerLabel"
              [targetId]="hint.targetId"
              (openRequested)="siblingHintRequested.emit($event)"
            />
            @if (hasScope()) {
              <ng-container [ngTemplateOutlet]="scopeRow" />
            }
          </div>
        }
      </div>
    </ptah-surface-card>
    <ng-template #scopeRow>
      <ptah-setting-scope-row
        class="pointer-events-auto relative z-20"
        [scope]="scope()"
        [hasOverride]="hasOverride()"
        [supportedTargets]="supportedTargets()"
        [workspaceName]="workspaceName()"
        [workspaceCrossApp]="workspaceCrossApp()"
        [fieldName]="displayName()"
        (clearRequested)="scopeClearRequested.emit()"
        (useGlobalRequested)="scopeUseGlobalRequested.emit()"
        (copyGlobalRequested)="scopeCopyGlobalRequested.emit()"
        data-testid="card-scope-wrapper"
      />
    </ng-template>
  `,
})
export class ProviderConnectionCardComponent {
  private readonly vscode = inject(VSCodeService);
  protected readonly canSignIn = computed(() =>
    this.vscode.isAvailableRemotely(
      this.providerId() === 'openai-codex'
        ? 'auth:codexLogin'
        : 'agent:openCliSignIn',
    ),
  );
  private readonly usage = viewChild<ElementRef<HTMLElement>>('usage');
  protected readonly usageOverflows = signal(false);

  constructor() {
    afterRenderEffect((cleanup) => {
      this.shownUsedByCount();
      this.usedByLabels();
      const element = this.usage()?.nativeElement;
      const measure = () =>
        this.usageOverflows.set(
          !!element &&
            [element, element.parentElement].some(
              (node) =>
                node &&
                (node.scrollHeight > node.clientHeight ||
                  node.scrollWidth > node.clientWidth),
            ),
        );
      measure();
      if (!element || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      if (element.parentElement) observer.observe(element.parentElement);
      cleanup(() => observer.disconnect());
    });
  }

  protected readonly AlertTriangleIcon = AlertTriangle;
  protected readonly keyUnreadableText = KEY_UNREADABLE_TEXT;
  protected readonly inlineActionClass =
    'pointer-events-auto relative z-20 shrink-0 underline underline-offset-2';

  /** Provider registry or connection identifier (e.g. 'anthropic', 'z-ai', 'claude-cli'). */
  readonly providerId = input<string>('');
  /** Human-readable provider name. Defaults to providerId if empty. */
  readonly providerName = input<string>('');
  /** A label inside a vendor group. Null selects the full single-card form. */
  readonly subCardLabel = input<string | null>(null);
  readonly isCustom = input(false);
  /** Auth modality identifier (e.g. 'api-key', 'cli', 'oauth', 'local-native'). */
  readonly authModality = input<string | null>(null);
  /** Preformatted auth modality label; overrides the derived label when set. */
  readonly authModalityText = input<string | null>(null);
  /** Reported or candidate status of this connection. */
  readonly status = input<ProviderConnectionCardStatus>('not-configured');
  /** Explicit probe evidence: required for Connected / Active; `false` downgrades to Not checked. */
  readonly positiveProbeEvidence = input<boolean | null>(null);
  /** This provider route is selected for the main agent. */
  readonly isActive = input<boolean>(false);
  /** The active route is blocked and needs the user. */
  readonly isBlocked = input<boolean>(false);
  /** This connection's last recorded check (`route.providers[].lastCheck`); a newer failed one wins (Batch 53.1). */
  readonly lastCheck = input<ConnectionCheckRecord | null>(null);
  /** When the route's own statuses were probed (`route.probedAt`): a failed check older than that does not win. */
  readonly routeProbedAt = input<string | null>(null);
  /** Kept for API stability: the card always opens the drawer; the drawer gates its own edits. */
  readonly canManage = input<boolean>(true);
  /** CLI name used in the not-installed copy (e.g. 'Claude CLI'). */
  readonly cliName = input<string | null>(null);
  /** "Sign-in required" vs "Credential rejected"; derived from `authModality` when null. */
  readonly unauthenticatedVariant = input<
    'sign-in' | 'credential-rejected' | null
  >(null);
  /** Timestamp of the last successful probe (ISO 8601 or formatted string). */
  readonly lastConnectedAt = input<string | null>(null);
  /** Display string for the last connected time (e.g. "2 hours ago"). */
  readonly lastConnectedText = input<string | null>(null);
  /** Display string for the last failed check (e.g. "10 minutes ago"). */
  readonly lastFailedText = input<string | null>(null);
  /** Kept for API stability. The card resolves its own mark or initials. */
  readonly fallbackMark = input<'Bot' | 'Server' | 'Terminal' | null>(null);
  /** Provenance line under the name (e.g. "Key stored on this machine"). */
  readonly sourceLabel = input<string | null>(null);
  /** Scope of this connection's configuration: a D16 badge when overridden. */
  readonly scope = input<SettingScopeDisplay | null>(null);
  readonly hasOverride = input<boolean>(false);
  readonly supportedTargets = input<readonly SettingScope[]>([]);
  readonly workspaceName = input<string | null>(null);
  readonly workspaceCrossApp = input<boolean>(false);
  /** Consumers using this connection ("Used by N"); null while unknown (hidden, never a guessed 0). */
  readonly usedByCount = input<number | null>(null);
  /**
   * Consumer names to append to "Used by N" when the count is known.
   */
  readonly usedByLabels = input<readonly string[]>([]);
  /** True when an unavailable remote source (Enhancement) is omitted from the count. */
  readonly usagePartial = input<boolean>(false);
  /**
   * Claude CLI only (D41): signed-in named accounts + the existing login when connected. Display only;
   * hidden for `null` (loading, failed or not applicable) and `0`. Never carries a name or other detail.
   */
  readonly connectedAccounts = input<number | null>(null);
  /**
   * The host could not read this connection's saved key (M-6): the card shows "Could not read the saved key."
   * with Retry (`keyRetryRequested`) instead of its state label and action, so it never asks to add a key.
   */
  readonly keyUnreadable = input<boolean>(false);
  /** Resolved view of a native API connection; `null` for every other connection. */
  readonly nativeState = input<NativeCardState | null>(null);
  /** D-14 hint of a CLI connection (`siblingKeyHint()`); `null` hides it. */
  readonly siblingKeyHint = input<SiblingKeyHint | null>(null);
  /** False on a paired phone: setup, key and sign-in actions are left out, and the page says why. */
  readonly canSetUp = input(true);

  // --- Actions ---
  /** The card itself was activated: open this connection's details (the drawer). */
  readonly detailsRequested = output<void>();
  readonly changeMainProviderRequested = output<void>();
  readonly manageRequested = output<void>();
  readonly addKeyRequested = output<void>();
  readonly signInRequested = output<void>();
  readonly activateKeyRequested = output<void>();
  readonly saveKeyRequested = output<void>();
  readonly replaceKeyRequested = output<void>();
  readonly retryRequested = output<void>();
  readonly editConnectionRequested = output<void>();
  readonly installInstructionsRequested = output<void>();
  readonly checkAgainRequested = output<void>();
  readonly setupRequested = output<void>();
  readonly checkConnectionRequested = output<void>();
  /** Retry on an unreadable stored key: the parent re-reads the connections. */
  readonly keyRetryRequested = output<void>();
  /** The hint link: open the named API connection on Credentials. No mutation. */
  readonly siblingHintRequested = output<string>();

  // --- Scope badge intent forwarding ---
  readonly scopeOverrideRequested = output<void>();
  readonly scopeClearRequested = output<void>();
  readonly scopeUseGlobalRequested = output<void>();
  readonly scopeCopyGlobalRequested = output<void>();

  protected readonly displayName = computed(
    () => this.providerName() || this.providerId() || 'Provider',
  );
  protected readonly isSubCard = computed(() => this.subCardLabel() !== null);
  protected readonly signInMethod = computed(() =>
    this.isSubCard() ? pairedSignInMethod(this.providerId()) : null,
  );
  protected readonly markId = computed(() =>
    connectionMarkProviderId(this.providerId(), this.isCustom()),
  );
  protected readonly hasScope = computed(() => this.scope() !== null);
  protected readonly modalityLabel = computed(
    () => this.authModalityText() || authModalityBadge(this.authModality()),
  );
  protected readonly usedForText = computed(() =>
    this.usedByLabels().join(', '),
  );
  protected readonly initials = computed(() =>
    connectionInitials(this.displayName()),
  );
  protected readonly avatarClass = computed(
    () =>
      `connection-lead flex h-8 w-8 shrink-0 items-center justify-center rounded border text-xs font-bold text-base-content ${connectionAvatarTone(this.providerId() || this.displayName())}`,
  );

  readonly resolvedState = computed<ResolvedConnectionState>(() =>
    applyRecordedCheck(
      resolveConnectionState(
        this.status(),
        this.positiveProbeEvidence(),
        this.isActive(),
        this.isBlocked(),
      ),
      this.lastCheck(),
      this.routeProbedAt(),
    ),
  );

  protected readonly unreadable = computed(() => {
    const native = this.nativeState();
    return native ? native.state === 'key-unreadable' : this.keyUnreadable();
  });
  protected readonly showWarningIcon = computed(
    () => this.nativeState()?.warningIcon ?? this.keyUnreadable(),
  );
  protected readonly shownStatusText = computed(
    () => this.nativeState()?.statusText ?? this.statusLabel(),
  );
  protected readonly shownUsedByCount = computed(() => {
    const native = this.nativeState();
    if (!native) return this.usedByCount();
    return native.usedBy.kind === 'count' ? native.usedBy.count : null;
  });
  protected readonly cardTitle = computed(() => {
    const native = this.nativeState();
    if (native) {
      const name = this.displayName();
      if (native.statusStatesKeyAbsence)
        return connectionStateCopy('needs-key', name, name);
      return nativeStateCopy(native, name) || native.statusText;
    }
    return this.keyUnreadable() ? this.keyUnreadableText : this.statusCopy();
  });

  /** The host cannot check this connection (`unknown`/`skipped`): not checkable is not failed. */
  private readonly uncheckable = computed(
    () => this.status() === 'unknown' || this.status() === 'skipped',
  );

  /** The selected main route, currently blocked or failing. */
  protected readonly isBlockedMain = computed(
    () =>
      this.nativeState()?.blockedMain ??
      ((this.isActive() || this.isBlocked()) &&
        this.resolvedState() !== 'active'),
  );

  private readonly credentialRejected = computed(() => {
    const variant = this.unauthenticatedVariant();
    if (variant) return variant === 'credential-rejected';
    const modality = this.authModality();
    return modality === 'api-key' || modality === 'apiKey';
  });

  protected readonly cardTone = computed(
    () =>
      this.nativeState()?.tone ??
      connectionCardTone(this.resolvedState(), this.isBlockedMain()),
  );
  protected readonly cardSpine = computed(
    () =>
      this.nativeState()?.spine ??
      connectionCardSpine(this.resolvedState(), this.isBlockedMain()),
  );
  protected readonly dotClass = computed(
    () => this.nativeState()?.dot ?? connectionStateDot(this.resolvedState()),
  );
  protected readonly statusLabel = computed(() =>
    connectionStateLabel(this.resolvedState(), this.credentialRejected()),
  );
  protected readonly statusCopy = computed(() =>
    connectionStateCopy(
      this.resolvedState(),
      this.displayName(),
      this.cliName() || `${this.displayName()} CLI`,
    ),
  );
  protected readonly cardAriaLabel = computed(() => {
    const native = this.nativeState();
    if (native) {
      const status = native.statusText.replace(/\.$/, '');
      const copy = nativeStateCopy(native, this.displayName());
      return `${this.displayName()}: ${status}. ${copy ? `${copy} ` : ''}Open connection details.`;
    }
    return this.keyUnreadable()
      ? `${this.displayName()}: ${this.isBlockedMain() ? 'main agent needs attention, ' : ''}${KEY_UNREADABLE_TEXT} Open connection details.`
      : `${this.displayName()}: ${this.isBlockedMain() ? 'main agent needs attention, ' : ''}${this.statusLabel()}. ${this.statusCopy()} Open connection details.`;
  });

  /** Native state owns its provenance slot, including an intentional omission. */
  protected readonly subtitle = computed(() => {
    const native = this.nativeState();
    if (native) return nativeCardProvenance(native);

    const connected = this.lastConnectedText() || this.lastConnectedAt();
    const failed = this.lastFailedText();
    const source = this.sourceLabel();
    const fallback = this.isSubCard()
      ? null
      : authModalityLabel(this.authModality());
    return (
      (source === this.signInMethod() ? null : source) ||
      (connected
        ? `Last connected ${connected}`
        : failed
          ? `Last check failed ${failed}`
          : null) ||
      (fallback === this.modalityLabel() ? null : fallback)
    );
  });

  protected readonly provenanceTitle = computed(
    () =>
      [this.signInMethod(), this.subtitle()].filter(Boolean).join(' · ') ||
      null,
  );

  protected readonly triggerTitle = computed(() => {
    const count = this.shownUsedByCount();
    return [
      this.cardTitle(),
      this.provenanceTitle(),
      this.usageOverflows() && count !== null && this.usedByLabels().length
        ? `Used by ${count}${this.usagePartial() ? ' (partial)' : ''}: ${this.usedForText()}`
        : null,
    ]
      .filter((part): part is string => part !== null)
      .join('\n');
  });

  protected readonly inlineAction = computed<InlineAction | null>(() => {
    const native = this.nativeState();
    if (native) return native.action ? this.describe(native.action.id) : null;
    const state = this.resolvedState();
    if (
      state === 'unauthenticated' &&
      isProviderSessionProviderId(this.providerId())
    )
      return this.describe('check-again');
    const action = primaryConnectionAction(state, {
      uncheckable: this.uncheckable(),
      credentialRejected: this.credentialRejected(),
    });
    return action ? this.describe(action) : null;
  });

  private describe(action: ConnectionCardAction): InlineAction | null {
    if (!this.canSetUp() && !CHECK_ACTIONS.has(action)) return null;
    const name = this.displayName();
    switch (action) {
      case 'activate-key':
        return {
          label: 'Activate key',
          testId: 'btn-activate-key',
          ariaLabel: `Activate key for ${name}`,
          emit: this.activateKeyRequested,
        };
      case 'save-key':
        return {
          label: 'Save key',
          testId: 'btn-save-key',
          ariaLabel: `Save key for ${name}`,
          emit: this.saveKeyRequested,
        };
      case 'add-key':
        return {
          label: 'Add key',
          testId: 'btn-add-key',
          ariaLabel: `Add key for ${name}`,
          emit: this.addKeyRequested,
        };
      case 'replace-key':
        return {
          label: 'Replace key',
          testId: 'btn-replace-key',
          ariaLabel: `Replace key for ${name}`,
          emit: this.replaceKeyRequested,
        };
      case 'sign-in':
        return {
          label: 'Sign in',
          testId: 'btn-sign-in',
          ariaLabel: `Sign in to ${name}`,
          emit: this.signInRequested,
        };
      case 'retry':
        return {
          label: 'Retry',
          testId: 'btn-retry',
          ariaLabel: `Retry connection to ${name}`,
          emit: this.retryRequested,
        };
      case 'check-again':
        return {
          label: 'Check again',
          testId: 'btn-check-again',
          ariaLabel: `Check again for ${this.cliName() || (this.nativeState() ? name : `${name} CLI`)}`,
          emit: this.checkAgainRequested,
        };
      case 'set-up':
        return {
          label: 'Set up',
          testId: 'btn-setup',
          ariaLabel: `Set up ${name}`,
          emit: this.setupRequested,
        };
      case 'check-connection':
        return {
          label: 'Check connection',
          testId: 'btn-check-connection',
          ariaLabel: `Check connection for ${name}`,
          emit: this.checkConnectionRequested,
        };
    }
  }
}
