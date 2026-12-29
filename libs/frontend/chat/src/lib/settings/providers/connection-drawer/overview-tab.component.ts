import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import {
  AlertTriangle,
  CheckCircle,
  LucideAngularModule,
} from 'lucide-angular';
import { AppStateManager, injectWallClock } from '@ptah-extension/core';
import type {
  ConnectionCheckFailureReason,
  ConnectionCheckRecord,
} from '@ptah-extension/shared';
import type {
  NativeCardState,
  ProviderConnectionCardStatus,
} from '../provider-connection-card.state';
import { nativeOverviewCredential } from '../provider-connection-card.state';
import type { UsedBy } from '../connection-usage';
import type { ConnectionKind } from './connection-kind';
import { PtahBadgeDirective, PtahButtonDirective } from '@ptah-extension/ui';

type StatusTone = 'success' | 'warning' | 'error' | 'neutral';

/**
 * The card's status plus `check-failed`: the route read behind "Check connection" failed. The card
 * shows that as "Check unavailable"; the drawer, where the user just asked for a check, says it failed.
 */
export type OverviewConnectionStatus =
  ProviderConnectionCardStatus | 'check-failed';

export interface OverviewStatus {
  readonly label: string;
  readonly tone: StatusTone;
}

/**
 * The connection's status line. Same rules as the card's state table
 * (`provider-connection-card.component.ts` `resolvedState`): never "Connected" without positive probe
 * evidence; `unknown` → Not checked, `skipped` → Check unavailable. "verified" is added only when the
 * route's probe positively confirmed this connection. The latency of an explicit check is added by
 * `overviewCheckedStatus`, from the recorded check, never from this route verdict.
 */
export function overviewStatus(
  status: OverviewConnectionStatus,
  positiveProbeEvidence: boolean | null,
  isActive: boolean,
  kind: ConnectionKind,
): OverviewStatus {
  const confirmed = positiveProbeEvidence !== false;
  switch (status) {
    case 'active':
      return confirmed
        ? { label: 'Active for main agent', tone: 'success' }
        : { label: 'Not checked', tone: 'neutral' };
    case 'connected':
      if (!confirmed) return { label: 'Not checked', tone: 'neutral' };
      if (isActive) return { label: 'Active for main agent', tone: 'success' };
      return {
        label:
          positiveProbeEvidence === true ? 'Connected & verified' : 'Connected',
        tone: 'success',
      };
    case 'reachable':
      return positiveProbeEvidence === true
        ? { label: 'Connected', tone: 'success' }
        : { label: 'Not checked', tone: 'neutral' };
    case 'authentication-deferred':
      return { label: 'Sign-in checked on open', tone: 'neutral' };
    case 'needs-key':
      return { label: 'Needs key', tone: 'warning' };
    case 'unreachable':
      return { label: 'Unreachable', tone: 'warning' };
    case 'unauthenticated':
      return {
        label:
          kind === 'api-key' || kind === 'custom'
            ? 'Credential rejected'
            : 'Sign-in required',
        tone: 'error',
      };
    case 'not-installed':
      return { label: 'Not installed', tone: 'neutral' };
    case 'missing':
    case 'not-configured':
      return { label: 'Not configured', tone: 'neutral' };
    case 'checking':
      return { label: 'Checking…', tone: 'neutral' };
    // Fixed copy only: the host's error text never reaches the view (plan §5).
    case 'check-failed':
      return { label: 'Check failed', tone: 'error' };
    case 'skipped':
    case 'check-unavailable':
      return { label: 'Check unavailable', tone: 'neutral' };
    default:
      return { label: 'Not checked', tone: 'neutral' };
  }
}

/**
 * Route statuses a recorded verified check may confirm: a success line, or one that only says the route
 * has no verdict. A warning or error the current route reports is never overridden by an earlier check.
 */
const CHECK_CONFIRMABLE: ReadonlySet<OverviewConnectionStatus> = new Set([
  'active',
  'connected',
  'reachable',
  'not-checked',
  'unknown',
  'skipped',
  'check-unavailable',
]);

/** Fixed copy per recorded failure reason (`ConnectionCheckRecord.reason`). No host text is ever shown. */
const CHECK_FAILURE_COPY: Readonly<
  Record<ConnectionCheckFailureReason, string>
> = {
  'credential-rejected': 'The provider rejected the saved key.',
  'permission-denied':
    'This account cannot use the requested service or model.',
  unreachable: 'Could not reach the provider.',
  timeout: 'The provider did not answer in time.',
  'rate-limited': 'The provider is rate-limiting requests.',
  'quota-exhausted': 'This account has no available quota for the check.',
  'model-unavailable':
    'The model used for the check is not available on this connection.',
  cancelled: 'The check was cancelled.',
  unclassified: 'The check failed.',
  'no-stored-credential': 'No key saved.',
  'stored-credential-mismatch': 'The saved key does not match this endpoint.',
  'authentication-deferred': 'The CLI checks sign-in when a session opens.',
  'signed-out': 'Not signed in. Sign in again from the Credentials tab.',
  'not-installed': 'The CLI was not found on this machine.',
  'method-unsupported': 'agy did not offer API-key sign-in.',
};

/** The record is shown only while the line it describes is not a live state or a route warning. */
export function overviewCheckApplies(
  status: OverviewConnectionStatus,
  check: ConnectionCheckRecord | null,
): boolean {
  if (!check) return false;
  return check.status === 'verified'
    ? CHECK_CONFIRMABLE.has(status)
    : status !== 'checking' && status !== 'check-failed';
}

/** Whether the effective generic status or its check detail already names the missing key. */
export function overviewStatusStatesKeyAbsence(
  status: OverviewConnectionStatus,
  check: ConnectionCheckRecord | null,
): boolean {
  if (!check || !overviewCheckApplies(status, check))
    return status === 'needs-key';
  return check.status !== 'verified' && check.reason === 'no-stored-credential';
}

/**
 * The status line with the last recorded check (`route.providers[].lastCheck`) applied, when
 * `overviewCheckApplies`. A failed record reads "Check failed" (D15: never verified after a failure). A
 * verified one reads "Connected & verified" (or keeps "Active for main agent") with its latency, as in the
 * prototype ("Connected & verified (92ms)"). No latency is shown when none was timed: never "0ms".
 */
export function overviewCheckedStatus(
  base: OverviewStatus,
  status: OverviewConnectionStatus,
  check: ConnectionCheckRecord | null,
): OverviewStatus {
  if (!check || !overviewCheckApplies(status, check)) return base;
  if (check.reason === 'authentication-deferred')
    return { label: 'Sign-in checked on open', tone: 'neutral' };
  if (check.status !== 'verified')
    return { label: 'Check failed', tone: 'error' };
  const label =
    status === 'active' || base.label === 'Active for main agent'
      ? 'Active for main agent'
      : 'Connected & verified';
  const latency = check.latencyMs;
  return {
    label:
      typeof latency === 'number' && Number.isFinite(latency) && latency >= 1
        ? `${label} (${Math.round(latency)}ms)`
        : label,
    tone: 'success',
  };
}

/** The check's age for the line under the status; null for an unreadable time. */
export function checkedAgo(checkedAt: string, now: number): string | null {
  const at = Date.parse(checkedAt);
  if (Number.isNaN(at)) return null;
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return 'Checked just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `Checked ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24
    ? `Checked ${hours} h ago`
    : `Checked on ${new Date(at).toLocaleDateString()}`;
}

const DOT: Readonly<Record<StatusTone, string>> = {
  success: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-error',
  neutral: 'bg-base-content-muted',
};

const KIND_DETAIL: Readonly<Record<UsedBy['kind'], string>> = {
  'main-agent': 'New main-agent requests',
  'background-role': 'Background role',
  'ptah-cli': 'Runs with this connection',
  'system-cli': 'Uses this sign-in',
};

/** Right-hand badge of an own-provider row (for example, "Active (Enhancement)"). */
export function usedByBadge(entry: UsedBy): string {
  switch (entry.kind) {
    case 'main-agent':
      return 'Active (Main agent)';
    case 'ptah-cli':
      return 'Active (Ptah CLI)';
    default:
      return `Active (${entry.label.replace(/ lane$/, '')})`;
  }
}

/**
 * Drawer tab "Overview & Used By" (design-spec §2.3, prototype drawer Tab 1): status with Check
 * connection, authentication details, and where this connection is used. Status colour is carried by
 * the dot and badge surfaces only; the text stays `text-base-content` (deviation 6). A native API connection
 * binds `nativeState` (design §6), the object its card binds: status, credential and last check come from it,
 * never from the generic rules or the stored key's hint row.
 */
@Component({
  selector: 'ptah-connection-overview-tab',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideAngularModule, PtahBadgeDirective, PtahButtonDirective],
  template: `
    <div class="space-y-4 text-sm" data-testid="connection-overview">
      <div
        class="rounded border border-base-300 bg-base-200 p-3"
        [attr.aria-busy]="loading()"
      >
        <div class="flex items-center justify-between gap-3">
          <!-- Polite live region: a finished check (its result and latency) is announced. -->
          <div class="min-w-0" aria-live="polite">
            <span class="block text-xs font-medium text-base-content-muted"
              >Connection status</span
            >
            @if (loading()) {
              <span
                class="skeleton mt-1 block h-4 w-40"
                data-testid="connection-status-skeleton"
              ></span>
            } @else {
              <span
                class="mt-0.5 flex items-center gap-1.5 font-medium text-base-content"
                data-testid="connection-status"
              >
                @if (showWarningIcon()) {
                  <lucide-angular
                    [img]="WarningIcon"
                    class="h-3.5 w-3.5 shrink-0 text-state-need"
                    aria-hidden="true"
                  />
                } @else {
                  <span [class]="dotClass()" aria-hidden="true"></span>
                }
                {{ statusLabel() }}
              </span>
              @if (checkDetail(); as detail) {
                <span
                  class="mt-0.5 block text-xs text-base-content-muted"
                  [attr.title]="checkedAtTitle()"
                  data-testid="connection-last-checked"
                  >{{ detail }}</span
                >
              }
            }
          </div>
          <button
            type="button"
            ptahButton
            class="shrink-0"
            (click)="checkConnectionRequested.emit()"
            [busy]="loading() || checking() || saving()"
            [disabled]="nativeState()?.state === 'disabled'"
            data-testid="connection-check"
          >
            <lucide-angular
              [img]="CheckIcon"
              class="h-3.5 w-3.5"
              aria-hidden="true"
            />
            {{ checkLabel() }}
          </button>
        </div>
      </div>

      <dl
        class="space-y-1.5 rounded border border-base-300 bg-base-200/50 p-3 text-xs"
      >
        <div class="flex items-center justify-between gap-3">
          <dt class="shrink-0 text-base-content-muted">Authentication mode</dt>
          <dd
            class="text-right font-medium text-base-content"
            data-testid="connection-auth-mode"
          >
            {{ authModeLabel() }}
          </dd>
        </div>
        @if (nativeState(); as native) {
          @if (nativeCredentialLabel(); as credential) {
            <div class="flex items-center justify-between gap-3">
              <dt class="shrink-0 text-base-content-muted">Credential</dt>
              <dd
                class="select-none text-right text-base-content"
                data-testid="connection-credential"
              >
                {{ credential }}
              </dd>
            </div>
          }
          <div
            class="flex items-center justify-between gap-[var(--ptah-gap-heading)]"
          >
            <dt class="shrink-0 text-base-content-muted">Last check</dt>
            <dd
              class="text-right text-base-content"
              data-testid="connection-native-last-check"
            >
              {{ native.lastCheck }}
            </dd>
          </div>
        } @else if (keyHint() || credentialStorageLabel()) {
          <div
            class="flex items-center justify-between gap-[var(--ptah-gap-heading)]"
          >
            <dt class="shrink-0 text-base-content-muted">Credential storage</dt>
            <dd
              class="text-right text-base-content"
              data-testid="connection-credential-storage"
            >
              <!-- The masked hint is display only: not selectable, never offered to a copy action. -->
              @if (keyHint(); as hint) {
                <span
                  class="select-none font-mono"
                  data-testid="connection-key-hint"
                  >{{ hint }}</span
                >
              } @else {
                {{ credentialStorageLabel() }}
              }
            </dd>
          </div>
        }
      </dl>

      @if (billingLine() || siblingLink()) {
        <div class="space-y-[var(--ptah-gap-label)] text-xs">
          @if (billingLine(); as billing) {
            <p class="text-base-content" data-testid="connection-billing">
              {{ billing }}
            </p>
          }
          @if (siblingLink(); as sibling) {
            <button
              type="button"
              ptahButton
              variant="link"
              size="xs"
              noPadding
              class="compact:!min-h-11"
              [attr.aria-label]="'Open ' + sibling.label + ' connection'"
              (click)="openSiblingRequested.emit(sibling.id)"
              data-testid="connection-open-sibling"
            >
              Open {{ sibling.label }}
            </button>
          }
        </div>
      }

      <section class="space-y-2" aria-labelledby="connection-used-by-heading">
        <div class="flex items-center justify-between gap-3">
          <h3
            id="connection-used-by-heading"
            class="text-sm font-semibold text-base-content"
          >
            Used by
          </h3>
          @if (usageComplete() && !usageError()) {
            <span
              class="text-xs text-base-content-muted"
              data-testid="connection-used-by-count"
              >{{ countLabel() }}</span
            >
          }
        </div>
        @if (usageError()) {
          <div
            role="alert"
            class="space-y-2 rounded border border-base-300 p-3 text-xs"
            data-testid="connection-used-by-error"
          >
            <p class="text-base-content">
              Could not load where this connection is used.
            </p>
            <button
              type="button"
              ptahButton
              size="xs"
              (click)="retryUsageRequested.emit()"
            >
              Retry
            </button>
          </div>
        } @else if (!usageComplete()) {
          <p
            class="rounded border border-base-300 p-3 text-xs text-base-content-muted"
            aria-busy="true"
            role="status"
            data-testid="connection-used-by-loading"
          >
            Loading…
          </p>
        } @else if (usedBy().length === 0) {
          <div
            class="rounded border border-dashed border-base-300 bg-base-200/50 p-4 text-center"
            data-testid="connection-used-by-empty"
          >
            <p class="text-xs font-semibold text-base-content">
              {{ usagePartial() ? 'No known active routes' : 'Not used yet' }}
            </p>
            <p class="mt-0.5 text-xs text-base-content-muted">
              {{
                usagePartial()
                  ? 'No shown agents or lanes are routed through this provider. Enhancement is not shown on a remote client.'
                  : 'No active agents or lanes are currently routed through this provider.'
              }}
            </p>
          </div>
        } @else {
          <ul class="space-y-1.5" data-testid="connection-used-by">
            @for (entry of usedBy(); track entry.id) {
              <li
                class="flex items-center justify-between gap-3 rounded border border-base-300 bg-base-200 px-3 py-2.5"
                [attr.data-used-by]="entry.id"
              >
                <div class="min-w-0">
                  <p class="text-xs font-semibold text-base-content">
                    {{ entry.label }}
                  </p>
                  <p class="text-xs text-base-content-muted">
                    {{ detail(entry) }}
                  </p>
                </div>
                @if (entry.followsMain) {
                  <button
                    type="button"
                    class="link link-hover inline-flex shrink-0 items-center gap-1 text-xs text-base-content compact:min-h-11 compact:min-w-11"
                    [attr.aria-label]="
                      entry.label +
                      ' follows the main agent. Open it in Background Model Roles'
                    "
                    (click)="openRole(entry)"
                    data-testid="connection-follows-main"
                  >
                    Follows main agent
                    <span class="text-base-content-muted" aria-hidden="true"
                      >→</span
                    >
                  </button>
                } @else {
                  <span
                    ptahBadge
                    tone="ok"
                    class="shrink-0 font-medium text-base-content"
                    data-testid="connection-used-by-badge"
                    >{{ badge(entry) }}</span
                  >
                }
              </li>
            }
          </ul>
          @if (usagePartial()) {
            <p
              class="text-xs text-base-content-muted"
              data-testid="connection-used-by-partial"
            >
              Partial usage: Enhancement is not shown on a remote client.
            </p>
          }
        }
      </section>
    </div>
  `,
})
export class OverviewTabComponent {
  private readonly appState = inject(AppStateManager);
  protected readonly CheckIcon = CheckCircle;
  protected readonly WarningIcon = AlertTriangle;
  /** The resolved view of a native API connection; `null` for every other connection. */
  readonly nativeState = input<NativeCardState | null>(null);
  /** Who bills a native API connection (design §7); fixed copy. */
  readonly billingLine = input<string | null>(null);
  /** The CLI connection of the same pair. */
  readonly siblingLink = input<{
    readonly id: string;
    readonly label: string;
  } | null>(null);
  /** Open the sibling connection. No assignment or account change. */
  readonly openSiblingRequested = output<string>();
  readonly status = input<OverviewConnectionStatus>('not-checked');
  readonly positiveProbeEvidence = input<boolean | null>(null);
  readonly isActive = input(false);
  readonly kind = input.required<ConnectionKind>();
  readonly authModeLabel = input.required<string>();
  readonly credentialLabel = input.required<string | null>();
  /** A generic key read succeeded and found no saved key. */
  readonly keyAbsent = input(false);
  /** The stored key's masked hint; when set, the Credential storage row shows it instead of `credentialLabel`. */
  readonly keyHint = input<string | null>(null);
  /** This connection's last recorded check (`route.providers[].lastCheck`); null when none ran this session. */
  readonly lastCheck = input<ConnectionCheckRecord | null>(null);
  /** No route has been read yet: the status block shows a skeleton. A re-check is `checking`, not this. */
  readonly loading = input(false);
  /** A connection check is running; the status line reads "Checking…". */
  readonly checking = input(false);
  /** A settings save is in flight: no check starts under it. */
  readonly saving = input(false);
  readonly usedBy = input<readonly UsedBy[]>([]);
  /** `connectionUsage().complete`: only then may an empty list read "Not used yet". */
  readonly usageComplete = input(false);
  /** True when an unavailable remote source (Enhancement) is not shown. */
  readonly usagePartial = input(false);
  /** A usage source failed to load. */
  readonly usageError = input(false);
  readonly checkConnectionRequested = output<void>();
  readonly retryUsageRequested = output<void>();
  /** A "Follows main agent →" link raised its deep link; the drawer closes. */
  readonly roleLinkOpened = output<void>();

  /** A failed check request or route read ("check-failed") outranks the resolved native state. */
  private readonly nativeLine = computed(() =>
    this.status() === 'check-failed' ? null : this.nativeState(),
  );
  protected readonly nativeCredentialLabel = computed(() => {
    const native = this.nativeState();
    const nativeLineShown = this.nativeLine() !== null;
    return native ? nativeOverviewCredential(native, nativeLineShown) : null;
  });
  protected readonly credentialStorageLabel = computed(() => {
    if (!this.keyAbsent()) return this.credentialLabel();
    return overviewStatusStatesKeyAbsence(this.status(), this.lastCheck())
      ? null
      : 'No key saved';
  });
  /** The record, when it describes the status line shown (`overviewCheckApplies`). */
  private readonly shownCheck = computed(() => {
    const check = this.lastCheck();
    return check && overviewCheckApplies(this.status(), check) ? check : null;
  });
  /** The check's age advances while its record is visible. */
  private readonly now = injectWallClock(
    'coarse',
    () => this.shownCheck() !== null,
  );
  protected readonly statusView = computed(() =>
    overviewCheckedStatus(
      overviewStatus(
        this.status(),
        this.positiveProbeEvidence(),
        this.isActive(),
        this.kind(),
      ),
      this.status(),
      this.shownCheck(),
    ),
  );
  protected readonly statusLabel = computed(
    () => this.nativeLine()?.statusText ?? this.statusView().label,
  );
  protected readonly showWarningIcon = computed(
    () => this.nativeLine()?.warningIcon ?? false,
  );
  protected readonly checkLabel = computed(() => {
    if (this.checking()) return 'Checking…';
    const action = this.nativeState()?.action?.id;
    if (action === 'check-again') return 'Check again';
    return action === 'retry' || this.status() === 'check-failed'
      ? 'Retry'
      : 'Check connection';
  });
  /** Under the status: a failed check's fixed reason, then when the check ran. A native state has its own row. */
  protected readonly checkDetail = computed(() => {
    if (this.nativeState()) return null;
    const check = this.shownCheck();
    if (!check) return null;
    const reason =
      check.status === 'verified'
        ? null
        : CHECK_FAILURE_COPY[
            check.reason && Object.hasOwn(CHECK_FAILURE_COPY, check.reason)
              ? check.reason
              : 'unclassified'
          ];
    return (
      [reason, checkedAgo(check.checkedAt, this.now())]
        .filter(Boolean)
        .join(' ') || null
    );
  });
  protected readonly checkedAtTitle = computed(() => {
    const at = Date.parse(this.shownCheck()?.checkedAt ?? '');
    return Number.isNaN(at)
      ? null
      : `Last checked ${new Date(at).toLocaleString()}`;
  });
  protected readonly dotClass = computed(
    () =>
      `h-2 w-2 shrink-0 rounded-full ${this.nativeLine()?.dot ?? DOT[this.statusView().tone]}`,
  );
  protected readonly countLabel = computed(() => {
    const count = this.usedBy().length;
    return `${count} ${this.usagePartial() ? 'known' : 'active'} ${count === 1 ? 'route' : 'routes'}`;
  });

  protected detail(entry: UsedBy): string {
    return entry.followsMain
      ? "Uses the main agent's provider"
      : KIND_DETAIL[entry.kind];
  }

  protected badge(entry: UsedBy): string {
    return usedByBadge(entry);
  }

  /**
   * "Follows main agent →" opens that role in the Background Model Roles below the page (same Providers tab; plan
   * Component 10 routing), then asks the drawer to close so the role it focuses is not behind the modal.
   */
  protected openRole(entry: UsedBy): void {
    if (
      entry.kind !== 'background-role' ||
      entry.id === 'main-agent' ||
      entry.id.startsWith('ptah-cli:')
    )
      return;
    this.appState.requestSettingsTab({
      tab: 'providers',
      section: entry.id as Exclude<
        UsedBy['id'],
        'main-agent' | 'codex-cli' | `ptah-cli:${string}`
      >,
    });
    this.roleLinkOpened.emit();
  }
}
