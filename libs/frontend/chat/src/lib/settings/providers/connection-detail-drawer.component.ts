import { CodexSandboxSettingComponent } from '../advanced/codex-sandbox-setting.component';
import { PiSettingsComponent } from './pi-settings.component';
import { LocalProviderHealthComponent } from './local-provider-health.component';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  AuthStateService,
  VSCodeService,
  credentialLabels,
  injectWallClock,
  ProvidersSettingsStateService,
  type ProvidersConnection,
  type ProvidersConnectionDraft,
} from '@ptah-extension/core';
import {
  connectionDisplayName,
  isLocalHealthProviderId,
  isNativeApiProviderId,
  isProviderSessionProviderId,
  toCatalogueProviderId,
  type ConnectionCheckRecord,
} from '@ptah-extension/shared';
import {
  NativeDrawerComponent,
  NativeTabGroupComponent,
  ProviderMarkComponent,
  PtahButtonDirective,
} from '@ptah-extension/ui';
import type { UsedBy } from './connection-usage';
import {
  cliLoginName,
  connectionDrawerTabs,
  connectionKind,
  geminiApiCardInput,
  type ConnectionDrawerTabId,
  type ConnectionKind,
} from './connection-drawer/connection-kind';
import {
  OverviewTabComponent,
  type OverviewConnectionStatus,
} from './connection-drawer/overview-tab.component';
import {
  CredentialsTabComponent,
  replaceKeyDraft,
  type CancelDraftFn,
  type CredentialsCommit,
  type CredentialsExternalAction,
  type CredentialsExternalAuth,
  type CredentialsSetup,
  type ReplaceKeyRequest,
  type VerifyDraftFn,
} from './connection-drawer/credentials-tab.component';
import { ModelsTiersTabComponent } from './connection-drawer/models-tiers-tab.component';
import { AdvancedTabComponent } from './connection-drawer/advanced-tab.component';
import { AccountsTabComponent } from './accounts/accounts-tab.component';
// Share brand mark resolution and the initials fallback with the connection card.
import {
  connectionAvatarTone,
  connectionInitials,
  connectionMarkProviderId,
  nativeDrawerSubtitle,
  resolveGeminiApiCardState,
  resolveCodexApiCardState,
  type CodexApiCardInput,
  type NativeCardState,
  type SiblingKeyHint,
} from './provider-connection-card.state';
import { DesktopOnlyNoticeComponent } from '../shared/desktop-only-notice.component';
import { SiblingKeyHintComponent } from './sibling-key-hint.component';

const AUTH_MODE_LABELS: Readonly<Record<ConnectionKind, string>> = {
  'claude-cli': 'CLI sign-in',
  'api-key': 'API key',
  oauth: 'OAuth',
  local: 'Local server',
  custom: 'Custom endpoint',
};

/** The custom entry's wire protocol (`ProvidersCustomEntry.lane`), shown in the header subtitle. */
export type CustomProtocol = 'openai' | 'anthropic';
const PROTOCOL_LABELS: Readonly<Record<CustomProtocol, string>> = {
  openai: 'OpenAI-compatible',
  anthropic: 'Anthropic-compatible',
};

/**
 * "Edit in setup" (D14) stays on a tab only for the edits its body does not hold yet, which the setup
 * wizard still offers:
 * - Credentials: a local server's address and optional key; a custom endpoint's address is on Advanced;
 * - Models & Tiers: a custom gateway's own default models (the entry's `defaultTiers`);
 * - Advanced: a custom gateway's name and protocol.
 */
const SETUP_COPY: Readonly<
  Record<Exclude<ConnectionDrawerTabId, 'overview' | 'accounts'>, string>
> = {
  credentials: "Change this connection's endpoint address in setup.",
  models: "Change this gateway's own default models in setup.",
  advanced: "Change this gateway's name or protocol in setup.",
};

/** Kinds whose Credentials tab holds every credential path (no setup fallback in its footer). */
const CREDENTIALS_COMPLETE: ReadonlySet<ConnectionKind> = new Set([
  'api-key',
  'oauth',
  'claude-cli',
]);

/**
 * Per-connection detail drawer (implementation-plan.md :637-667, design-spec §2.3/§3.4). The tabs come
 * from `connectionKind`, so a tab that does not apply to this connection is not rendered. The footer
 * holds Close plus the active tab's own primary action, never a blanket Save (deviation 3).
 *
 * The parent owns visibility: the drawer is open while `connection` is set and only requests closure.
 * `NativeDrawerComponent` returns focus to the opener on close (Esc, backdrop, Close).
 */
@Component({
  selector: 'ptah-connection-detail-drawer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DesktopOnlyNoticeComponent,
    PiSettingsComponent,
    NativeDrawerComponent,
    NativeTabGroupComponent,
    OverviewTabComponent,
    CredentialsTabComponent,
    CodexSandboxSettingComponent,
    ModelsTiersTabComponent,
    AdvancedTabComponent,
    AccountsTabComponent,
    ProviderMarkComponent,
    PtahButtonDirective,
    SiblingKeyHintComponent,
    LocalProviderHealthComponent,
  ],
  template: `
    <ptah-native-drawer
      [isOpen]="connection() !== null"
      widthClass="w-full max-w-lg"
      [ariaLabel]="heading() + ' connection details'"
      (closed)="requestClose()"
    >
      <!-- One projectable node per @if: a multi-node @if cannot project into the drawer's slots (NG8011). -->
      @if (connection()) {
        <div
          drawer-header
          class="flex items-center gap-2.5"
          data-testid="connection-detail-drawer"
        >
          @if (markId(); as id) {
            <ptah-provider-mark
              data-testid="connection-drawer-mark"
              [providerId]="id"
            />
          } @else {
            <span
              [class]="avatarClass()"
              aria-hidden="true"
              data-testid="connection-drawer-avatar"
              >{{ initials() }}</span
            >
          }
          <div class="min-w-0">
            <h2
              class="text-sm font-semibold text-base-content break-words"
              data-testid="connection-drawer-title"
            >
              {{ heading() }}
            </h2>
            @if (subtitle(); as subtitle) {
              <p
                class="text-xs text-base-content-muted"
                data-testid="connection-drawer-subtitle"
              >
                {{ subtitle }}
              </p>
            }
          </div>
        </div>
      }
      @if (connection(); as current) {
        <!-- The strip wraps onto a second line in a narrow drawer instead of truncating a label (P5-D6); it
             takes 8px of the body padding on each side and the tab body resets both. -->
        @if (current.id === 'ptah-pi' && piSettingsAvailable()) {
          <ptah-pi-settings [initiallyOpen]="true" />
        } @else if (current.id === 'ptah-pi') {
          <p class="text-sm" data-testid="connection-drawer-pi-desktop-only">
            You can change the Pi settings only in the Ptah desktop app, on the
            computer that runs it.
          </p>
        } @else {
          <ptah-native-tab-group
            class="-mx-2 block [&_[role=tablist]]:flex-wrap"
            [tabs]="tabs()"
            [(activeId)]="activeTab"
            ariaLabel="Connection details sections"
            data-testid="connection-drawer-tabs"
          >
            <ng-container>
              @switch (activeTabId()) {
                @case ('accounts') {
                  <div
                    class="ptah-motion-panel px-2 pt-4"
                    animate.enter="ptah-motion-enter"
                    animate.leave="ptah-motion-leave"
                  >
                    <ptah-accounts-tab />
                  </div>
                }
                @case ('overview') {
                  <div
                    class="ptah-motion-panel px-2 pt-4"
                    animate.enter="ptah-motion-enter"
                    animate.leave="ptah-motion-leave"
                  >
                    @if (siblingKeyHint(); as hint) {
                      <ptah-sibling-key-hint
                        class="mb-[var(--ptah-gap-field)]"
                        variant="alert"
                        [providerLabel]="hint.providerLabel"
                        [targetId]="hint.targetId"
                        (openRequested)="openSiblingRequested.emit($event)"
                      />
                    }
                    @if (localHealthProviderId(); as healthId) {
                      <ptah-local-provider-health
                        class="mb-[var(--ptah-gap-field)]"
                        [providerId]="healthId"
                      />
                    }
                    <ptah-connection-overview-tab
                      [nativeState]="nativeState()"
                      [billingLine]="billingLine()"
                      [siblingLink]="siblingLink()"
                      (openSiblingRequested)="openSiblingRequested.emit($event)"
                      [status]="overviewStatus()"
                      [positiveProbeEvidence]="positiveProbeEvidence()"
                      [isActive]="isActive()"
                      [kind]="kind()"
                      [authModeLabel]="authModeRowLabel()"
                      [credentialLabel]="credentialLabel()"
                      [keyHint]="overviewKeyHint()"
                      [keyAbsent]="keyAbsent()"
                      [lastCheck]="overviewLastCheck()"
                      [loading]="loading()"
                      [checking]="checking()"
                      [saving]="saving()"
                      [usedBy]="usedBy()"
                      [usageComplete]="usageComplete()"
                      [usagePartial]="usagePartial()"
                      [usageError]="usageError()"
                      (checkConnectionRequested)="checkFromOverview()"
                      (retryUsageRequested)="retryUsageRequested.emit()"
                      (roleLinkOpened)="closed.emit()"
                    />
                  </div>
                }
                @case ('credentials') {
                  <div
                    class="ptah-motion-panel px-2 pt-4"
                    animate.enter="ptah-motion-enter"
                    animate.leave="ptah-motion-leave"
                  >
                    @if (siblingKeyHint(); as hint) {
                      <ptah-sibling-key-hint
                        class="mb-[var(--ptah-gap-field)]"
                        variant="alert"
                        [providerLabel]="hint.providerLabel"
                        [targetId]="hint.targetId"
                        (openRequested)="openSiblingRequested.emit($event)"
                      />
                    }
                    @if (canEditCredentials()) {
                      <ptah-connection-credentials-tab
                        [connection]="current"
                        [kind]="kind()"
                        [isActiveDriver]="isDriver()"
                        [keyUnreadableInSubtitle]="keyUnreadableInSubtitle()"
                        [showingSiblingHint]="siblingKeyHint() !== null"
                        (openSiblingRequested)="
                          openSiblingRequested.emit($event)
                        "
                        [saving]="saving()"
                        [setup]="credentialsSetup()"
                        [setupError]="credentialsSetupError()"
                        [commit]="credentialsCommit()"
                        [externalAuth]="externalAuth()"
                        [verifyDraftConnection]="verifyDraftConnection()"
                        [cancelDraftVerification]="cancelDraftVerification()"
                        (replaceKeyRequested)="emitReplace(current, $event)"
                        (deleteKeyRequested)="deleteKeyRequested.emit()"
                        (externalActionRequested)="
                          externalActionRequested.emit($event)
                        "
                        (keyRetryRequested)="keyRetryRequested.emit()"
                      />
                    } @else {
                      <ptah-desktop-only-notice
                        text="Sign in or change the key in the desktop app. Overview shows the current status."
                        data-testid="connection-credentials-desktop-only"
                      />
                      @if (current.id === 'openai-codex') {
                        <ptah-codex-sandbox-setting />
                      }
                    }
                    @if (setupFallback()) {
                      <p
                        class="mt-4 text-xs text-base-content-muted"
                        data-testid="connection-setup-copy"
                      >
                        {{ setupCopy() }}
                      </p>
                    }
                  </div>
                }
                @case ('models') {
                  <div
                    class="ptah-motion-panel px-2 pt-4"
                    animate.enter="ptah-motion-enter"
                    animate.leave="ptah-motion-leave"
                  >
                    <ptah-connection-models-tab [connection]="current" />
                    @if (setupFallback()) {
                      <p
                        class="mt-4 text-xs text-base-content-muted"
                        data-testid="connection-setup-copy"
                      >
                        {{ setupCopy() }}
                      </p>
                    }
                  </div>
                }
                @case ('advanced') {
                  <div
                    class="ptah-motion-panel px-2 pt-4"
                    animate.enter="ptah-motion-enter"
                    animate.leave="ptah-motion-leave"
                  >
                    <ptah-connection-advanced-tab
                      [connection]="current"
                      [isDriver]="isDriver()"
                      [verifyDraftConnection]="verifyDraftConnection()"
                      [cancelDraftVerification]="cancelDraftVerification()"
                    />
                    @if (canEditCredentials()) {
                      <p
                        class="mt-4 text-xs text-base-content-muted"
                        data-testid="connection-setup-copy"
                      >
                        {{ setupCopy() }}
                      </p>
                    } @else {
                      <ptah-desktop-only-notice
                        text="Save endpoint settings or delete this connection in the desktop app."
                        data-testid="connection-advanced-desktop-only"
                      />
                    }
                  </div>
                }
              }
            </ng-container>
          </ptah-native-tab-group>
        }
      }
      @if (connection(); as current) {
        <div
          drawer-footer
          class="flex items-center justify-between gap-2 border-t border-base-300 px-4 py-3"
        >
          <span class="text-xs text-base-content-muted">Esc to close</span>
          <div class="flex items-center gap-2">
            <button
              type="button"
              ptahButton
              variant="ghost"
              [disabled]="piEditor()?.saving()"
              (click)="requestClose()"
              data-testid="connection-drawer-close"
            >
              Close
            </button>
            @if (setupFallback()) {
              <button
                type="button"
                ptahButton
                variant="primary"
                [disabled]="loading() || !canEdit()"
                (click)="setupRequested.emit(current.id)"
                data-testid="connection-edit-in-setup"
              >
                Edit in setup
              </button>
            }
          </div>
        </div>
      }
    </ptah-native-drawer>
  `,
})
export class ConnectionDetailDrawerComponent {
  /** The connection shown; `null` closes the drawer. */
  readonly connection = input<ProvidersConnection | null>(null);
  /** A built-in local server (Unsloth Studio) shows its health on Overview. */
  protected readonly localHealthProviderId = computed(() => {
    const id = this.connection()?.id;
    return id && isLocalHealthProviderId(id) ? id : null;
  });
  readonly status = input<OverviewConnectionStatus>('not-checked');
  /** The connection's last recorded check (`route.providers[].lastCheck`), shown on Overview. */
  readonly lastCheck = input<ConnectionCheckRecord | null>(null);
  readonly positiveProbeEvidence = input<boolean | null>(null);
  readonly isActive = input(false);
  /**
   * This connection is the main agent's driver (the last loaded route's `driverProviderId`). Unlike
   * `isActive` it stays put while a save runs or the route re-reads, and it holds for a driver whose
   * key is broken (route not ready): exactly when Replace and the delete warnings matter.
   */
  readonly isDriver = input(false);
  readonly loading = input(false);
  readonly checking = input(false);
  /** A settings save is in flight (Check connection waits for it). */
  readonly saving = input(false);
  /** Setup can start (sections ready, nothing saving). */
  readonly canEdit = input(false);
  readonly usedBy = input<readonly UsedBy[]>([]);
  readonly usageComplete = input(false);
  readonly usagePartial = input(false);
  readonly usageError = input(false);
  /** Wire protocol of a custom entry; `null` for a catalog connection or while it is unknown. */
  readonly customProtocol = input<CustomProtocol | null>(null);
  /** Whether the host supports named Claude accounts. */
  readonly piSettingsAvailable = input(false);
  readonly accountsAvailable = input(false);
  /**
   * The tab the drawer opens on each time the connection changes (e.g. the main agent's "Sign in" opens
   * Accounts). `null` opens Overview; a tab this connection does not show falls back to Overview.
   */
  readonly initialTab = input<ConnectionDrawerTabId | null>(null);
  /** Credentials tab: stored endpoint and tiers, its own last write, the host's sign-in message. */
  readonly credentialsSetup = input<CredentialsSetup | null>(null);
  readonly credentialsSetupError = input(false);
  readonly credentialsCommit = input<CredentialsCommit | null>(null);
  readonly externalAuth = input<CredentialsExternalAuth>({
    status: 'idle',
    message: null,
  });
  readonly verifyDraftConnection = input.required<VerifyDraftFn>();
  readonly cancelDraftVerification = input.required<CancelDraftFn>();
  readonly closed = output<void>();
  protected readonly piEditor = viewChild(PiSettingsComponent);

  /** A running save must finish first, so the page reads the new choice. */
  protected requestClose(): void {
    if (!this.piEditor()?.saving()) this.closed.emit();
  }

  /** A verified Replace, as the `connectProvider` draft (`replaceKeyDraft`: credential only, connect-only). */
  readonly replaceKeyRequested = output<ProvidersConnectionDraft>();
  readonly deleteKeyRequested = output<void>();
  readonly externalActionRequested = output<CredentialsExternalAction>();
  readonly checkConnectionRequested = output<void>();
  readonly retryUsageRequested = output<void>();
  /** Retry on an unreadable stored key (Credentials tab, M-6): the parent re-reads the connections. */
  readonly keyRetryRequested = output<void>();
  /** Open the setup wizard for this provider (the parent closes the drawer first). */
  readonly setupRequested = output<string>();
  /** D-14 hint of this CLI connection, the value its card binds (`siblingKeyHint()`); `null` hides the alert. */
  readonly siblingKeyHint = input<SiblingKeyHint | null>(null);
  /** Only the parent knows the home revision captured when a Codex check began. */
  readonly codexCheck = input<CodexApiCardInput['check']>();
  /** Open the named sibling connection on Credentials (the parent switches the drawer). No mutation. */
  readonly openSiblingRequested = output<string>();

  private readonly state = inject(ProvidersSettingsStateService);
  private readonly auth = inject(AuthStateService);
  private readonly vscode = inject(VSCodeService);
  /** Keys, sign-in, endpoints and setup are changed in the desktop app only. */
  protected readonly canEditCredentials = computed(() =>
    this.vscode.isAvailableRemotely('auth:setApiKey'),
  );

  protected readonly activeTab = signal<string | null>('overview');
  protected readonly kind = computed<ConnectionKind>(() => {
    const current = this.connection();
    return current ? connectionKind(current) : 'api-key';
  });
  /** Provider sessions share CLI auth with Claude but have their own credentials. */
  protected readonly tabs = computed(() => {
    const tabs = connectionDrawerTabs(this.kind());
    const connection = this.connection();
    return this.accountsAvailable() &&
      connection &&
      !isProviderSessionProviderId(connection.id)
      ? tabs
      : tabs.filter((tab) => tab.id !== 'accounts');
  });
  /** The bound id when it is one of this connection's tabs, otherwise Overview. */
  protected readonly activeTabId = computed<ConnectionDrawerTabId>(
    () =>
      this.tabs().find((tab) => tab.id === this.activeTab())?.id ?? 'overview',
  );
  protected readonly heading = computed(() => {
    const current = this.connection();
    return current
      ? (connectionDisplayName(current.id) ?? current.name)
      : 'Connection';
  });
  private readonly labels = computed(() => {
    const current = this.connection();
    if (!current) return null;
    return credentialLabels(current.id, {
      account:
        current.id === 'openai-codex'
          ? (current.accountLabel ?? undefined)
          : undefined,
      keyState: isNativeApiProviderId(current.id)
        ? current.keyUnreadable
          ? 'unreadable'
          : current.hasKey
            ? 'stored'
            : 'none'
        : undefined,
    });
  });
  protected readonly authModeLabel = computed(
    () => this.labels()?.authMode ?? AUTH_MODE_LABELS[this.kind()],
  );
  protected readonly billingLine = computed(
    () => this.labels()?.billing ?? null,
  );
  /** The CLI connection whose model catalogue this API connection shares. */
  protected readonly siblingLink = computed(() => {
    const id = this.connection()?.id;
    if (!isNativeApiProviderId(id)) return null;
    const siblingId = toCatalogueProviderId(id);
    const label =
      siblingId === id ? undefined : credentialLabels(siblingId)?.name;
    return label ? { id: siblingId, label } : null;
  });
  /** Ages the last-check text of a native state while the drawer shows one. */
  private readonly now = injectWallClock('coarse', () =>
    isNativeApiProviderId(this.connection()?.id),
  );
  protected readonly nativeState = computed<NativeCardState | null>(() => {
    const current = this.connection();
    if (!current || !isNativeApiProviderId(current.id)) return null;
    const input = geminiApiCardInput(current, {
      statusReadFailed: this.state.connections().status === 'error',
      lastCheck: this.lastCheck(),
      checking: this.checking(),
      isDriver: this.isDriver(),
      usedByCount:
        this.usageComplete() && !this.usageError()
          ? this.usedBy().length
          : null,
      now: this.now(),
    });
    if (current.id === 'gemini-api') return resolveGeminiApiCardState(input);
    // Keep the home and slot from the same settings read as the card.
    return resolveCodexApiCardState({
      ...input,
      codexHome: current.codexHome,
      check: this.codexCheck(),
      command: this.auth.codexCommandOutcome()?.result,
    });
  });
  /** Overview "Authentication mode" value: a custom endpoint names its key when it stores one. */
  protected readonly authModeRowLabel = computed(() =>
    this.kind() === 'custom' && this.connection()?.hasKey
      ? 'API key (custom endpoint)'
      : this.authModeLabel(),
  );
  protected readonly markId = computed(() =>
    connectionMarkProviderId(
      this.connection()?.id ?? '',
      this.connection()?.custom === true,
    ),
  );
  protected readonly initials = computed(() =>
    connectionInitials(this.heading()),
  );
  protected readonly avatarClass = computed(
    () =>
      `flex h-8 w-8 shrink-0 items-center justify-center rounded border text-xs font-bold text-base-content ${connectionAvatarTone(this.connection()?.id ?? '')}`,
  );
  private readonly genericKeyUnreadable = computed(() => {
    const current = this.connection();
    return !!current?.keyUnreadable && !isNativeApiProviderId(current.id);
  });
  protected readonly keyUnreadableInSubtitle = computed(() => {
    const kind = this.kind();
    return (
      this.genericKeyUnreadable() &&
      (kind === 'api-key' || kind === 'custom' || kind === 'local')
    );
  });
  // The route or a previous probe may report an absent key while the credential read failed.
  protected readonly overviewStatus = computed(() =>
    this.genericKeyUnreadable() && this.status() === 'needs-key'
      ? 'not-checked'
      : this.status(),
  );
  protected readonly overviewLastCheck = computed(() => {
    const check = this.lastCheck();
    return this.genericKeyUnreadable() &&
      check?.reason === 'no-stored-credential'
      ? null
      : check;
  });
  protected readonly subtitle = computed<string | null>(() => {
    const native = this.nativeState();
    if (native) return nativeDrawerSubtitle(native, this.activeTabId());
    const labels = this.labels();
    if (labels) return labels.drawerSubtitle;
    const current = this.connection();
    const unreadable = this.keyUnreadableInSubtitle()
      ? 'Saved key unreadable'
      : null;
    switch (this.kind()) {
      case 'custom': {
        const protocol = this.customProtocol();
        // Host data is not trusted to stay inside the type: an unknown protocol is left out.
        const label =
          protocol && Object.hasOwn(PROTOCOL_LABELS, protocol)
            ? PROTOCOL_LABELS[protocol]
            : null;
        return ['Custom gateway', label, unreadable]
          .filter(Boolean)
          .join(' · ');
      }
      case 'api-key':
        return (
          unreadable ?? (current?.hasKey ? 'Key saved on this machine' : null)
        );
      case 'oauth':
        return current?.accountLabel
          ? `OAuth · ${current.accountLabel}`
          : 'OAuth';
      case 'local':
        return unreadable
          ? `Local server · ${unreadable}`
          : current?.hasKey
            ? 'Local server · Optional key saved on this machine'
            : 'Local server';
      default:
        return current ? cliLoginName(current) : 'Claude CLI';
    }
  });
  protected readonly keyAbsent = computed(() => {
    const current = this.connection();
    const kind = this.kind();
    return (
      !!current &&
      !isNativeApiProviderId(current.id) &&
      (kind === 'api-key' || kind === 'custom') &&
      !current.hasKey &&
      !current.keyUnreadable
    );
  });
  protected readonly credentialLabel = computed<string | null>(() => {
    const current = this.connection();
    const labels = this.labels();
    if (labels) return labels.overviewCredential;
    switch (this.kind()) {
      case 'claude-cli':
        return `Managed by the ${current ? cliLoginName(current) : 'Claude CLI'}`;
      case 'oauth':
        return current?.accountLabel
          ? `Signed in as ${current.accountLabel}`
          : 'OAuth session';
      case 'local':
        return current?.keyUnreadable ? null : 'No key needed';
      // A custom connection states a saved key here. Unlike `api-key`, its subtitle
      // carries the gateway and the protocol, never the key, so without this row a
      // short key (no masked hint, `maskKeyHint`) would go unstated. The hint still
      // wins when the host reports one, and D1 states an unreadable key.
      case 'custom':
        return current?.hasKey && !current.keyUnreadable
          ? 'Key saved on this machine'
          : null;
      case 'api-key':
        return null;
    }
  });
  /** Overview "Credential storage" shows only the masked hint when one is available. */
  protected readonly overviewKeyHint = computed(() => {
    const current = this.connection();
    return current?.hasKey &&
      (this.kind() === 'api-key' || this.kind() === 'custom')
      ? (current.keyHint ?? null)
      : null;
  });
  /** "Edit in setup" (D14) stays on a tab whose body does not yet hold every edit it replaces. */
  protected readonly setupFallback = computed(() => {
    if (!this.canEditCredentials()) return false;
    switch (this.activeTabId()) {
      case 'credentials':
        return !CREDENTIALS_COMPLETE.has(this.kind());
      case 'models':
        return this.kind() === 'custom';
      case 'advanced':
        return true;
      default:
        return false;
    }
  });
  protected readonly setupCopy = computed(() => {
    const tab = this.activeTabId();
    return tab === 'overview' || tab === 'accounts' ? '' : SETUP_COPY[tab];
  });

  private readonly connectionId = computed(() => this.connection()?.id ?? null);

  /** An unreadable or failed key status is repaired by a re-read, not by a provider check. */
  protected checkFromOverview(): void {
    const native = this.nativeState()?.state;
    if (native === 'key-unreadable' || native === 'check-unavailable')
      this.keyRetryRequested.emit();
    else this.checkConnectionRequested.emit();
  }

  protected emitReplace(
    connection: ProvidersConnection,
    request: ReplaceKeyRequest,
  ): void {
    this.replaceKeyRequested.emit(
      replaceKeyDraft(connection, request, this.credentialsSetup()),
    );
  }

  constructor() {
    // Every connection opens on the requested tab, or Overview; `activeTabId` falls back to Overview when
    // the requested tab is not one of this connection's tabs. Changing only `initialTab` does not move it.
    effect(() => {
      this.connectionId();
      untracked(() => this.activeTab.set(this.initialTab() ?? 'overview'));
    });
  }
}
