import { PiSettingsComponent } from './pi-settings.component';
import { CONNECTION_DISPLAY_NAMES } from '@ptah-extension/shared';
/**
 * ProviderSetupWizardComponent — TASK_2026_523_c3df, group D1 (the wizard).
 *
 * Five-step guided provider setup inside `NativeDrawerComponent`
 * (design-spec.md "Wizard" and "Step affordance spec"): Provider /
 * Credential / Verify / Models / Scope.
 *
 * Rules honoured here:
 * - The verification exercises the DRAFT, never the persisted route. The
 *   draft lives in memory, is masked, and nothing is written to disk before
 *   the host commits. The draft credential leaves through
 *   `commitRequested` only, as a transient value.
 * - A failed probe stays on the Verify step: the non-secret values and the
 *   in-memory draft stay intact, and no state resets.
 * - Results from superseded probes are discarded (`probeId` mismatch or a
 *   settled probe), which is why `cancelDraftVerification` exists.
 * - Probe failure copy comes from a data map keyed by `ProbeFailureReason`.
 *   No message string is parsed, and no raw error text is rendered.
 * - The picker emits `''` for "provider default"; the literal `'inherit'`
 *   never appears in this component (sentinel translated at the review
 *   binding on the Scope step).
 * - Never `[innerHTML]`; never render a raw error message or a secret.
 *
 * The wizard owns no persistence and performs no RPC call itself: the probe
 * and cancel seams arrive as required inputs (see `## Backend seam` of the
 * batch report), and the commit goes out through `commitRequested`.
 */

import { DesktopOnlyNoticeComponent } from '../shared/desktop-only-notice.component';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  computed,
  effect,
  inject,
  input,
  output,
  linkedSignal,
  signal,
  untracked,
  viewChild,
  type WritableSignal,
} from '@angular/core';
import {
  LucideAngularModule,
  Check,
  Eye,
  EyeOff,
  Server,
} from 'lucide-angular';
import {
  CliSetupService,
  ProvidersConnectionSetupService,
  VSCodeService,
  LoggingService,
  injectWallClock,
} from '@ptah-extension/core';
import type { LucideIconData } from 'lucide-angular';
import {
  MotionStageDirective,
  NativeDrawerComponent,
  NativeModalComponent,
  ProviderMarkComponent,
  ProviderModelPickerComponent,
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahFieldComponent,
  PtahIconButtonDirective,
  PtahInputDirective,
  PtahSkeletonComponent,
} from '@ptah-extension/ui';
import type {
  ProviderModelSelection,
  ProviderMarkLucideIcon,
} from '@ptah-extension/ui';
import {
  getAllAnthropicProviders,
  getAnthropicProvider,
  isBuiltInProviderId,
  isNativeApiKeySlot,
  isCliSetupProviderId,
  isLocalHealthProviderId,
  validateProviderBaseUrl,
} from '@ptah-extension/shared';
import type {
  AnthropicProvider,
  AuthCancelDraftVerificationParams,
  AuthCancelDraftVerificationResult,
  AuthVerifyDraftConnectionParams,
  AuthVerifyDraftConnectionResult,
  CliSetupProviderId,
  LocalHealthProviderId,
  ProbeFailureReason,
  ProviderModelTier,
  SettingScope,
} from '@ptah-extension/shared';
import { injectAppScopeName, saveTargetLabels } from './app-scope-label';
import {
  CliSetupGuideComponent,
  type CliSetupGuidePhase,
} from './cli-setup/cli-setup-guide.component';
import { LocalProviderHealthComponent } from './local-provider-health.component';

/** One of the five wizard steps. */
export type WizardStepId =
  'provider' | 'credential' | 'verify' | 'models' | 'scope';

/** The wizard's auth mode, as the draft-probe contract spells it. */
export type WizardAuthMode = AuthVerifyDraftConnectionParams['authMode'];

/**
 * Backend seam a later batch wires: run one draft probe
 * (`ClaudeRpcService.call('auth:verifyDraftConnection', params)`).
 */
export type DraftVerifyConnectionFn = (
  params: AuthVerifyDraftConnectionParams,
) => Promise<AuthVerifyDraftConnectionResult>;

/** Backend seam a later batch wires: abort one draft probe. */
export type DraftCancelVerificationFn = (
  params: AuthCancelDraftVerificationParams,
) => Promise<AuthCancelDraftVerificationResult>;

/** Sign-in state the host reports for OAuth / CLI modes. */
export type WizardSignInState = 'idle' | 'in-flight' | 'signed-in' | 'failed';

/** External sign-in and CLI-installation state the host mirrors in. */
export interface WizardExternalAuthState {
  readonly signInState: WizardSignInState;
  /** Human-readable account identity, when the host knows one. */
  readonly accountLabel: string | null;
  /** `null` when the host has not checked CLI installation yet. */
  readonly cliInstalled: boolean | null;
}

/** Requests for sign-in and CLI-installation work the host must perform. */
export type WizardExternalAction =
  'sign-in' | 'sign-in-cancel' | 'cli-login' | 'cli-check';

/** Host-reported commit progress on the Scope step. */
export type WizardCommitState = 'idle' | 'saving' | 'saved' | 'failed';

/** What happens to the connection after the host commits. */
export type WizardActivation = 'connect-only' | 'use-main-agent';

/** Model tier slot of the Models step. */
export type WizardTierKey = 'everyday' | 'complex' | 'fast';

/** Tier mapping carried to the host; `''` means the provider default tier. */
export interface ProviderWizardTierMappings {
  readonly everyday: string;
  readonly complex: string;
  readonly fast: string;
}

/**
 * Everything the host needs to create and connect the provider in one
 * commit. The credential is TRANSIENT: the host persists it through the
 * secret store only, and nothing was written to disk before this output.
 */
export interface ProviderWizardCommit {
  /** Registry id, or the draft custom id for a custom endpoint. */
  readonly providerId: string;
  readonly displayName: string;
  readonly authMode: WizardAuthMode;
  /** Set only for a custom endpoint draft. */
  readonly customName: string | null;
  /** Explicit wizard intent; older credential editors may omit it. */
  readonly customIntent?: 'create' | 'edit';
  /** Renderer-only identity of a new custom draft, stable across verification attempts. */
  readonly customDraftToken?: symbol;
  /** Set only for a custom endpoint draft. */
  readonly customProtocol: 'openai' | 'anthropic' | null;
  /** TRANSIENT draft credential; `null` when no new key was entered. */
  readonly credential: { kind: 'apiKey'; value: string } | null;
  /** True when the existing stored key stays in use and no key was sent. */
  readonly existingKeyReused: boolean;
  /** Base URL for local and custom modes; `null` elsewhere. */
  readonly baseUrl: string | null;
  /** Verified probe evidence, when the draft was verified. */
  readonly verified: {
    readonly probeId: string;
    readonly checkedAt: string;
    readonly latencyMs: number | null;
    readonly modelUsed: string | null;
  } | null;
  /** Tier mappings; `''` entries mean the provider default tier. */
  readonly tiers: ProviderWizardTierMappings;
  /** Stored main-agent tiers as loaded into the Models step (`null` = unset). */
  readonly tierSnapshot: {
    readonly everyday: string | null;
    readonly complex: string | null;
    readonly fast: string | null;
  };
  /** Tiers whose value differs from {@link tierSnapshot}; only these are saved. */
  readonly editedTiers: readonly WizardTierKey[];
  readonly saveTo: SettingScope;
  readonly activation: WizardActivation;
}

interface WizardStepDef {
  readonly id: WizardStepId;
  readonly label: string;
}

interface WizardTierDef {
  readonly key: WizardTierKey;
  readonly tier: ProviderModelTier;
  readonly label: string;
}

interface WizardProviderOption {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly description?: string;
  readonly connected: boolean;
  readonly signIn: boolean;
  readonly fallback: ProviderMarkLucideIcon;
}

/** Selection on the Provider step: a registry entry or the custom endpoint. */
type WizardSelection =
  | { readonly kind: 'registry'; readonly id: string }
  | { readonly kind: 'custom' };

/** Probe state machine of the Verify step. */
export type WizardProbeState =
  'idle' | 'checking' | 'verified' | 'failed' | 'cancelled';

interface ProbeCopyContext {
  readonly hostname: string;
  readonly probeLimitSeconds: number;
  readonly modelUsed: string | null;
}

const STEP_ORDER: readonly WizardStepId[] = [
  'provider',
  'credential',
  'verify',
  'models',
  'scope',
];
const AUTH_MODE_ORDER: readonly WizardAuthMode[] = [
  'apiKey',
  'oauth',
  'cli',
  'local-native',
  'local-proxy',
  'custom',
];

const STEP_DEFS = [
  { id: 'provider', label: 'Provider' },
  { id: 'credential', label: 'Credential' },
  { id: 'verify', label: 'Verify' },
  { id: 'models', label: 'Models' },
  { id: 'scope', label: 'Scope' },
] as const satisfies readonly WizardStepDef[];

const TIER_DEFS = [
  { key: 'everyday', tier: 'sonnet', label: 'Everyday · Sonnet' },
  { key: 'complex', tier: 'opus', label: 'Complex work · Opus' },
  { key: 'fast', tier: 'haiku', label: 'Fast work · Haiku' },
] as const satisfies readonly WizardTierDef[];

const TIER_KEYS: readonly WizardTierKey[] = ['everyday', 'complex', 'fast'];

/** Radio value of the custom-endpoint option on the Provider step. */
const CUSTOM_RADIO_VALUE = '__custom__';

const AUTH_MODE_LABELS: Readonly<Record<WizardAuthMode, string>> = {
  apiKey: 'API key',
  oauth: 'Provider sign-in',
  cli: 'CLI subscription login',
  'local-native': 'Local server',
  'local-proxy': 'Local server (proxied)',
  custom: 'Custom endpoint',
};

/**
 * Probe failure copy, keyed by `ProbeFailureReason`. The copy never parses a
 * message string, and the sanitized backend detail renders only inside the
 * collapsed diagnostics disclosure.
 */
const PROBE_FAILURE_COPY: Readonly<
  Record<ProbeFailureReason, (context: ProbeCopyContext) => string>
> = {
  'credential-rejected': () =>
    'The provider rejected this credential. Replace it or sign in again.',
  'permission-denied': () =>
    'This account cannot use the requested service or model.',
  unreachable: (context) =>
    `Could not reach ${context.hostname}. Check the address and that the service is running.`,
  timeout: (context) =>
    `No response within ${context.probeLimitSeconds} seconds. Check the service and retry.`,
  'rate-limited': () =>
    'The provider is rate-limiting requests. Retry in a moment.',
  'quota-exhausted': () => 'This account has no available quota for the test.',
  'model-unavailable': (context) =>
    `${context.modelUsed ?? 'The requested model'} is not available on this connection.`,
  cancelled: () => 'Connection check cancelled. Nothing was activated.',
  unclassified: () =>
    'The connection check failed. Retry or review the connection details.',
  'no-stored-credential': () => 'No key saved. Use Replace key to enter one.',
  'stored-credential-mismatch': () =>
    'The endpoint changed, so the saved key cannot be used. Use Replace key to enter one.',
};

/**
 * Longest wait for one sign-in re-check the setup guide asks for: the host's
 * Copilot connection check allows 35 s, plus the status read.
 */
const CLI_SIGN_IN_CHECK_TIMEOUT_MS = 45000;

/** One pending guide sign-in re-check, settled by the next settled host state. */
interface CliSignInCheckWaiter {
  /** The external state when the check was requested; a settled newer one answers it. */
  readonly before: WizardExternalAuthState;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (signedIn: boolean) => void;
}

/** Monotonic probe id source; generation token of the draft probe. */
let PROBE_COUNTER = 0;

/** Auth mode of a registry entry, from its own flags — no id branching. */
function deriveAuthMode(entry: AnthropicProvider): WizardAuthMode {
  if (entry.nativeAuth || entry.providerSession) return 'cli';
  if (entry.authType === 'oauth') return 'oauth';
  if (entry.isLocal)
    return entry.requiresProxy ? 'local-proxy' : 'local-native';
  return 'apiKey';
}

/** Auth-method line of a provider entry on the Provider step. */
function authSummaryFor(entry: AnthropicProvider): string {
  if (entry.id === 'ptah-pi') return 'Choose a model source';
  if (entry.nativeAuth || entry.providerSession)
    return 'CLI subscription login';
  if (entry.authType === 'oauth') return 'Sign-in with your provider account';
  if (entry.isLocal) {
    return entry.supportsOptionalApiKey
      ? 'Local server · optional API key'
      : 'Local server · no API key required';
  }
  return 'API key';
}

/** Structural mark fallback for a provider entry — flag driven, not id driven. */
function markFallbackFor(entry: AnthropicProvider): ProviderMarkLucideIcon {
  if (entry.nativeAuth || entry.providerSession) return 'Terminal';
  return entry.isLocal ? 'Server' : 'Bot';
}

/** Hostname of a base URL, or the provider name when the URL does not parse. */
function hostnameOf(baseUrl: string | null, fallback: string): string {
  if (!baseUrl) return fallback;
  try {
    const parsed = new URL(baseUrl);
    return parsed.host || fallback;
  } catch {
    return fallback;
  }
}

@Component({
  selector: 'ptah-provider-setup-wizard',
  standalone: true,
  imports: [
    DesktopOnlyNoticeComponent,
    PiSettingsComponent,
    LucideAngularModule,
    NativeDrawerComponent,
    MotionStageDirective,
    ProviderMarkComponent,
    ProviderModelPickerComponent,
    NativeModalComponent,
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahIconButtonDirective,
    PtahSkeletonComponent,
    PtahFieldComponent,
    PtahInputDirective,
    CliSetupGuideComponent,
    LocalProviderHealthComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      .wizard-end-aligned {
        margin-inline-start: auto;
      }

      .wizard-provider-notice {
        padding: var(--ptah-gap-controls);
      }

      @media (max-width: 639.98px) {
        .wizard-provider-with-notice {
          flex-wrap: wrap;
          row-gap: 0;
        }

        .wizard-provider-notice {
          flex-basis: 100%;
          padding-block-start: 0;
        }
      }
    `,
  ],
  template: `
    <ptah-native-drawer
      [isOpen]="open()"
      widthClass="w-full max-w-2xl"
      ariaLabel="Connect provider"
      (closed)="requestWizardClose()"
    >
      <div drawer-header class="flex items-start gap-3">
        @if (hasSelection()) {
          <ptah-provider-mark
            [providerId]="markProviderId()"
            [fallback]="markFallback()"
          />
        }
        <div class="min-w-0">
          <h2
            id="wizard-title"
            class="text-lg font-semibold text-base-content"
            data-testid="wizard-title"
          >
            {{ wizardTitle() }}
          </h2>
          <p
            class="text-xs text-base-content-muted"
            data-testid="wizard-subtitle"
          >
            {{ wizardSubtitle() }}
          </p>
        </div>
      </div>

      <div
        class="border-b border-base-300 bg-base-100 px-[var(--ptah-space-3)] py-[var(--ptah-space-2)]"
        data-testid="wizard-progress"
      >
        <div
          class="flex flex-wrap items-center gap-x-[var(--ptah-space-3)] gap-y-[var(--ptah-space-1)]"
        >
          <h3
            #stepHeading
            tabindex="-1"
            class="text-sm font-semibold text-base-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
            data-testid="wizard-step-heading"
          >
            {{ currentLabel() }}
          </h3>
          <span class="text-xs text-base-content-muted">
            Step {{ stepIndex() + 1 }} of {{ STEP_DEFS.length }}
          </span>
          <details
            class="wizard-end-aligned text-xs"
            data-testid="wizard-steps"
          >
            <summary
              class="min-h-9 cursor-pointer text-base-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
            >
              All steps
            </summary>
            <ol class="mt-1 space-y-1">
              @for (step of STEP_DEFS; track step.id) {
                <li
                  [attr.aria-current]="isCurrentStep(step.id) ? 'step' : null"
                >
                  @if (isCompletedStep(step.id)) {
                    <button
                      type="button"
                      class="min-h-9 text-xs text-base-content hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
                      [disabled]="probeChecking() || piSaving()"
                      (click)="goToStep(step.id)"
                      data-testid="wizard-step-link"
                    >
                      {{ step.label }}<span class="sr-only"> · Complete</span>
                    </button>
                  } @else if (isCurrentStep(step.id)) {
                    <span class="text-xs font-semibold text-base-content">{{
                      step.label
                    }}</span>
                  } @else {
                    <span class="text-xs text-base-content-muted">{{
                      step.label
                    }}</span>
                  }
                </li>
              }
            </ol>
          </details>
        </div>
      </div>

      <ptah-native-modal
        [isOpen]="closeReview()"
        size="sm"
        ariaLabelledby="wizard-discard-heading"
        (closed)="onKeepEditing()"
        data-testid="wizard-discard-review"
      >
        <h3
          modal-header
          id="wizard-discard-heading"
          class="text-[length:var(--ptah-text-section-title-size)] leading-[var(--ptah-text-section-title-leading)] font-[number:var(--ptah-text-section-title-weight)] text-base-content"
          data-testid="wizard-discard-heading"
        >
          Discard this setup?
        </h3>
        <p
          class="mt-[var(--ptah-gap-heading)] text-sm text-base-content-muted"
          data-testid="wizard-discard-copy"
        >
          Your credential, verification, and model choices are not saved.
          Nothing was written to disk.
        </p>
        <div
          modal-footer
          class="mt-[var(--ptah-gap-group)] flex flex-wrap justify-end gap-[var(--ptah-space-2)]"
        >
          <button
            type="button"
            ptahButton
            variant="ghost"
            (click)="onKeepEditing()"
            data-testid="wizard-discard-keep"
          >
            Keep editing
          </button>
          <button
            type="button"
            ptahButton
            variant="danger"
            (click)="onDiscard()"
            data-testid="wizard-discard-confirm"
          >
            Discard
          </button>
        </div>
      </ptah-native-modal>

      <div class="space-y-4" data-testid="wizard-body" #wizardHost>
        @if (externalMessage()) {
          <p
            class="mt-[var(--ptah-gap-controls)] text-sm text-base-content"
            role="status"
            data-testid="wizard-external-message"
          >
            {{ externalMessage() }}
          </p>
        }
        <div ptahMotionStage [motionIndex]="stepIndex()">
          @if (editingPi()) {
            <ptah-pi-settings
              [initiallyOpen]="true"
              (modelSaved)="piModelSaved.emit()"
            />
          } @else {
            @switch (step()) {
              @case ('provider') {
                <div
                  class="ptah-motion-panel"
                  animate.enter="ptah-motion-enter"
                  animate.leave="ptah-motion-leave"
                  data-testid="wizard-step-provider"
                >
                  <div class="mt-3 flex flex-col gap-1">
                    <span id="wizard-search-label" class="sr-only"
                      >Search providers</span
                    >
                    <ptah-field label="Search providers" size="sm">
                      <input
                        #providerSearch
                        ptahInput
                        size="sm"
                        type="text"
                        class="w-full text-base-content"
                        aria-labelledby="wizard-search-label"
                        [value]="search()"
                        (input)="onSearchInput($event)"
                        data-testid="wizard-provider-search"
                      />
                    </ptah-field>
                  </div>
                  @if (
                    connectionsStatus() !== 'loading' &&
                    !providerOptions().length
                  ) {
                    <div class="mt-2">
                      <p
                        class="text-xs text-base-content-muted"
                        data-testid="wizard-provider-no-match"
                      >
                        No providers match “{{ search() }}”.
                      </p>
                      <button
                        type="button"
                        ptahButton
                        variant="ghost"
                        (click)="onClearSearch()"
                        data-testid="wizard-clear-search"
                      >
                        Clear search
                      </button>
                    </div>
                  }
                  @if (connectionsStatus() === 'error') {
                    <ptah-alert
                      tone="warning"
                      [compact]="true"
                      live="polite"
                      class="mt-[var(--ptah-gap-heading)]"
                      data-testid="wizard-connections-error"
                    >
                      <p>
                        Connected providers could not be refreshed. The list may
                        be out of date.
                      </p>
                      <button
                        alertAction
                        type="button"
                        ptahButton
                        variant="ghost"
                        (click)="onRetryConnections($event)"
                      >
                        Retry
                      </button>
                    </ptah-alert>
                  }
                  <p role="status" class="sr-only">
                    {{
                      connectionsStatus() === 'loading'
                        ? 'Checking connected providers…'
                        : ''
                    }}
                  </p>
                  <fieldset
                    class="mt-3 space-y-2"
                    data-testid="wizard-provider-options"
                  >
                    <legend class="text-sm font-semibold text-base-content">
                      Choose a provider
                    </legend>
                    @if (connectionsStatus() === 'loading') {
                      <div
                        class="space-y-[var(--ptah-gap-controls)]"
                        aria-hidden="true"
                        data-testid="wizard-provider-loading"
                      >
                        @for (row of [1, 2, 3, 4]; track row) {
                          <div
                            class="flex items-start rounded-md border border-base-300 p-[var(--ptah-gap-controls)]"
                          >
                            <ptah-skeleton
                              class="flex-1"
                              [lines]="2"
                              size="sm"
                            />
                          </div>
                        }
                      </div>
                    } @else {
                      @for (option of providerOptions(); track option.id) {
                        <div
                          class="flex items-start gap-[var(--ptah-gap-controls)] rounded-md border border-base-300 bg-base-100"
                          [class.wizard-provider-with-notice]="
                            option.signIn &&
                            !option.connected &&
                            !canSignIn(option.id)
                          "
                          data-testid="wizard-provider-option"
                          [attr.data-provider]="option.id"
                        >
                          <label
                            class="flex min-w-0 flex-1 items-start gap-[var(--ptah-gap-controls)] p-[var(--ptah-gap-controls)]"
                          >
                            <input
                              type="radio"
                              class="radio radio-sm mt-0.5"
                              name="wizard-provider"
                              [value]="option.id"
                              [checked]="selectionId() === option.id"
                              (change)="onSelectProvider($event, option.id)"
                              data-testid="wizard-provider-radio"
                            />
                            <ptah-provider-mark
                              [providerId]="option.id"
                              [fallback]="option.fallback"
                            />
                            <span class="min-w-0">
                              <span
                                class="flex flex-wrap items-center gap-[var(--ptah-gap-controls)] text-sm text-base-content"
                              >
                                <span class="break-all">{{ option.name }}</span>
                                @if (option.connected) {
                                  <span
                                    ptahBadge
                                    tone="ok"
                                    size="xs"
                                    data-testid="wizard-provider-connected"
                                  >
                                    <lucide-angular
                                      [img]="CheckIcon"
                                      class="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    Connected
                                  </span>
                                }
                              </span>
                              <span
                                class="block text-xs text-base-content-muted"
                                >{{ option.summary }}</span
                              >
                              @if (option.description) {
                                <span
                                  class="block break-words text-xs text-base-content-muted"
                                  >{{ option.description }}</span
                                >
                              }
                              @if (providersWithDefaults().has(option.id)) {
                                <span
                                  class="block text-xs text-base-content-muted"
                                  >Default models available</span
                                >
                              }
                            </span>
                          </label>
                          @if (option.signIn && !option.connected) {
                            @if (!canSignIn(option.id)) {
                              <ptah-desktop-only-notice
                                class="wizard-provider-notice"
                                text="Sign in on the desktop app."
                              />
                            } @else {
                              <button
                                type="button"
                                ptahButton
                                variant="ghost"
                                size="xs"
                                class="m-[var(--ptah-gap-controls)] shrink-0"
                                [attr.aria-label]="'Sign in to ' + option.name"
                                [disabled]="saving()"
                                (click)="requestWizardClose(option.id)"
                                data-testid="wizard-provider-sign-in"
                              >
                                Sign in
                              </button>
                            }
                          }
                        </div>
                      }
                    }
                    <label
                      class="flex items-start gap-2 rounded-md border border-base-300 bg-base-100 p-2"
                      data-testid="wizard-provider-custom-option"
                    >
                      <input
                        type="radio"
                        class="radio radio-sm mt-0.5"
                        name="wizard-provider"
                        [value]="CUSTOM_RADIO_VALUE"
                        aria-labelledby="wizard-custom-provider-name"
                        aria-describedby="wizard-custom-provider-description"
                        [checked]="isCustomSelected()"
                        (change)="onSelectCustom($event)"
                        data-testid="wizard-provider-custom-radio"
                      />
                      <lucide-angular
                        [img]="ServerIcon"
                        class="h-6 w-6 text-base-content"
                        aria-hidden="true"
                      />
                      <span class="min-w-0">
                        <span
                          id="wizard-custom-provider-name"
                          class="block text-sm text-base-content"
                          >Custom endpoint</span
                        >
                        <span
                          id="wizard-custom-provider-description"
                          class="block text-xs text-base-content-muted"
                        >
                          OpenAI- or Anthropic-compatible self-hosted endpoint
                        </span>
                      </span>
                    </label>
                  </fieldset>

                  @if (isCustomSelected()) {
                    <div
                      class="mt-3 space-y-3 rounded-md border border-base-300 bg-base-100 p-3"
                      data-testid="wizard-custom-fields"
                    >
                      <div class="flex flex-col gap-1">
                        <ptah-field label="Name for this connection">
                          <input
                            ptahInput
                            type="text"
                            class="w-full text-base-content"
                            [value]="customName()"
                            (input)="onCustomNameInput($event)"
                            [attr.aria-invalid]="
                              customNameError() ? true : null
                            "
                            [attr.aria-describedby]="
                              customNameError()
                                ? 'wizard-custom-name-error'
                                : null
                            "
                            data-testid="wizard-custom-name"
                          />
                        </ptah-field>
                      </div>
                      @if (customNameError(); as nameError) {
                        <p
                          id="wizard-custom-name-error"
                          class="text-xs text-base-content"
                          data-testid="wizard-custom-name-error"
                        >
                          {{ nameError }}
                        </p>
                      }
                      <fieldset class="space-y-2">
                        <legend
                          class="text-xs font-medium text-base-content-muted"
                        >
                          Compatibility protocol
                        </legend>
                        <label class="flex items-start gap-2">
                          <input
                            type="radio"
                            class="radio radio-sm mt-0.5"
                            name="wizard-protocol"
                            [checked]="customProtocol() === 'openai'"
                            (change)="onProtocolSelect('openai')"
                            data-testid="wizard-protocol-openai"
                          />
                          <span class="min-w-0">
                            <span class="block text-sm text-base-content"
                              >OpenAI-compatible</span
                            >
                            <span class="block text-xs text-base-content-muted"
                              >Uses OpenAI-style endpoints and model IDs.</span
                            >
                          </span>
                        </label>
                        <label
                          class="flex items-start gap-2 rounded-md bg-base-100 p-2"
                        >
                          <input
                            type="radio"
                            class="radio radio-sm mt-0.5"
                            name="wizard-protocol"
                            [checked]="customProtocol() === 'anthropic'"
                            (change)="onProtocolSelect('anthropic')"
                            data-testid="wizard-protocol-anthropic"
                          />
                          <span class="min-w-0">
                            <span class="block text-sm text-base-content"
                              >Anthropic-compatible</span
                            >
                            <span class="block text-xs text-base-content-muted"
                              >Speaks the Anthropic Messages API.</span
                            >
                          </span>
                        </label>
                      </fieldset>
                      @if (customProtocolError(); as protocolError) {
                        <p
                          class="text-xs text-base-content"
                          data-testid="wizard-custom-protocol-error"
                        >
                          {{ protocolError }}
                        </p>
                      }
                    </div>
                  }

                  @if (providerChangeReview()) {
                    <div
                      class="mt-3 rounded-md border border-base-300 bg-base-100 p-3"
                      data-testid="wizard-provider-change-review"
                    >
                      <p
                        #providerChangeHeading
                        tabindex="-1"
                        class="text-sm font-semibold text-base-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
                        data-testid="wizard-provider-change-copy"
                      >
                        Changing the provider discards the credential,
                        verification, and model choices for {{ displayName() }}.
                      </p>
                      <div class="mt-2 flex gap-2">
                        <button
                          type="button"
                          ptahButton
                          (click)="confirmProviderChange()"
                          data-testid="wizard-provider-change-discard"
                        >
                          Discard and change
                        </button>
                        <button
                          type="button"
                          ptahButton
                          variant="ghost"
                          (click)="cancelProviderChange()"
                          data-testid="wizard-provider-change-keep"
                        >
                          Keep editing
                        </button>
                      </div>
                    </div>
                  }
                </div>
              }
              @case ('credential') {
                <div
                  class="ptah-motion-panel"
                  animate.enter="ptah-motion-enter"
                  animate.leave="ptah-motion-leave"
                  data-testid="wizard-step-credential"
                >
                  <div ptahMotionStage [motionIndex]="authModeIndex()">
                    @switch (authMode()) {
                      @case ('apiKey') {
                        <div
                          class="ptah-motion-panel"
                          [animate.enter]="credentialModeEnterClass()"
                          animate.leave="ptah-motion-leave"
                        >
                          @if (localHealthProviderId(); as healthId) {
                            <ptah-local-provider-health
                              class="mb-[var(--ptah-space-3)]"
                              [providerId]="healthId"
                              [wizard]="true"
                              [keyField]="
                                !existingCredentialPresent() || replacingKey()
                              "
                            />
                          }
                          <p class="text-xs">
                            A saved key is verified on this machine without
                            re-entering it. Nothing is saved until you confirm.
                          </p>
                          @if (existingCredentialPresent() && !replacingKey()) {
                            <p
                              class="mt-3 text-sm text-base-content"
                              data-testid="wizard-key-stored"
                            >
                              Key saved
                            </p>
                            <button
                              type="button"
                              ptahButton
                              class="mt-2"
                              (click)="verifyStoredKey()"
                              data-testid="wizard-verify-stored-key"
                            >
                              Verify saved key
                            </button>
                            <button
                              type="button"
                              ptahButton
                              class="mt-2"
                              (click)="onReplaceKey()"
                              data-testid="wizard-replace-key"
                            >
                              Replace key
                            </button>
                            <p class="mt-1 text-xs text-base-content-muted">
                              The saved key stays in use until you replace it.
                            </p>
                          } @else {
                            <div class="mt-3 flex flex-col gap-1">
                              <span id="wizard-api-key-label" class="sr-only"
                                >API key</span
                              >
                              <ptah-field label="API key">
                                <input
                                  ptahInput
                                  [type]="showApiKey() ? 'text' : 'password'"
                                  class="w-full text-base-content"
                                  autocomplete="off"
                                  spellcheck="false"
                                  aria-labelledby="wizard-api-key-label"
                                  [value]="apiKeyDraft()"
                                  (input)="onApiKeyInput($event)"
                                  data-testid="wizard-api-key"
                                />
                                <button
                                  ptahFieldTrailing
                                  type="button"
                                  ptahIconButton
                                  size="xs"
                                  label="Show API key"
                                  [selected]="showApiKey()"
                                  (click)="toggleKeyVisibility()"
                                  data-testid="wizard-key-visibility"
                                >
                                  <lucide-angular
                                    [img]="showApiKey() ? EyeOffIcon : EyeIcon"
                                    aria-hidden="true"
                                  />
                                </button>
                              </ptah-field>
                            </div>
                            @if (apiKeyError(); as keyError) {
                              <p
                                class="text-xs text-base-content"
                                aria-describedby="wizard-api-key-label"
                                data-testid="wizard-credential-error"
                              >
                                {{ keyError }}
                              </p>
                            }
                            @if (keyPrefixHint(); as prefixHint) {
                              <p
                                class="text-xs text-base-content-muted"
                                data-testid="wizard-key-prefix-hint"
                              >
                                {{ prefixHint }}
                              </p>
                            }
                          }
                          @if (keyFallbackAvailable() && useKeyInstead()) {
                            <p class="mt-3 text-xs text-base-content-muted">
                              The key is used only when the
                              {{ displayName() }} CLI is not signed in.
                            </p>
                            <button
                              type="button"
                              ptahButton
                              variant="link"
                              noPadding
                              class="mt-1 compact:!min-h-11"
                              (click)="setUseKeyInstead(false)"
                              #signInModeToggle
                              data-testid="wizard-use-sign-in"
                            >
                              Sign in with {{ displayName() }} CLI instead
                            </button>
                          }
                        </div>
                      }
                      @case ('oauth') {
                        <div
                          class="ptah-motion-panel"
                          [animate.enter]="credentialModeEnterClass()"
                          animate.leave="ptah-motion-leave"
                        >
                          @if (signInState() === 'signed-in') {
                            <p
                              class="mt-3 text-sm text-base-content"
                              data-testid="wizard-sign-in-ok"
                            >
                              {{
                                accountLabel()
                                  ? 'Signed in as ' + accountLabel()
                                  : 'Signed in'
                              }}
                            </p>
                          } @else if (
                            signInState() === 'in-flight' && !cliCheckPending()
                          ) {
                            <p
                              class="mt-3 text-sm text-base-content"
                              role="status"
                              data-testid="wizard-sign-in-waiting"
                            >
                              Waiting for sign-in…
                            </p>
                            <button
                              type="button"
                              ptahButton
                              variant="ghost"
                              class="mt-2"
                              (click)="emitExternalAction('sign-in-cancel')"
                              data-testid="wizard-sign-in-cancel"
                            >
                              Cancel sign-in
                            </button>
                          } @else if (!canSignIn(selectionId())) {
                            <ptah-desktop-only-notice
                              text="Sign in on the desktop app."
                            />
                          } @else {
                            <button
                              type="button"
                              ptahButton
                              class="mt-3"
                              (click)="emitExternalAction('sign-in')"
                              data-testid="wizard-sign-in"
                            >
                              Sign in with {{ displayName() }}
                            </button>
                            @if (signInState() === 'failed') {
                              <p
                                class="mt-2 text-xs text-base-content"
                                role="alert"
                                data-testid="wizard-sign-in-failed"
                              >
                                Sign-in was not completed. Try again.
                              </p>
                            }
                            @if (cliGuide(); as guide) {
                              <ptah-cli-setup-guide
                                class="mt-[var(--ptah-gap-controls)] block"
                                [providerId]="guide.providerId"
                                [phase]="guide.phase"
                                [signInCheck]="cliSignInCheck"
                                (recheck)="emitExternalAction('cli-check')"
                              />
                            }
                            @if (keyFallbackAvailable()) {
                              <button
                                type="button"
                                ptahButton
                                variant="link"
                                noPadding
                                class="mt-2 block compact:!min-h-11"
                                (click)="setUseKeyInstead(true)"
                                #apiKeyModeToggle
                                data-testid="wizard-use-api-key"
                              >
                                Use an API key instead
                              </button>
                            }
                          }
                        </div>
                      }
                      @case ('cli') {
                        <div
                          class="ptah-motion-panel mt-3"
                          [animate.enter]="credentialModeEnterClass()"
                          animate.leave="ptah-motion-leave"
                        >
                          @if (cliGuide(); as guide) {
                            @if (guide.phase === 'missing') {
                              <p
                                class="text-sm text-base-content"
                                role="alert"
                                data-testid="wizard-cli-not-installed"
                              >
                                The command-line client for
                                {{ displayName() }} was not found. Install it
                                below, then check again.
                              </p>
                            } @else {
                              <p
                                class="text-sm text-base-content"
                                data-testid="wizard-cli-signed-out"
                              >
                                Sign in to {{ displayName() }} through its
                                command-line client, then verify this
                                connection.
                              </p>
                            }
                            <ptah-cli-setup-guide
                              class="mt-[var(--ptah-gap-controls)] block"
                              [providerId]="guide.providerId"
                              [phase]="guide.phase"
                              [signInCheck]="cliSignInCheck"
                              (recheck)="emitExternalAction('cli-check')"
                            />
                            @if (
                              guide.phase === 'signed-out' &&
                              !selectedEntry()?.providerSession &&
                              !cliSetupAvailable()
                            ) {
                              <button
                                type="button"
                                ptahButton
                                class="mt-[var(--ptah-gap-controls)]"
                                (click)="emitExternalAction('cli-login')"
                                data-testid="wizard-cli-login"
                              >
                                Open login
                              </button>
                            }
                            <button
                              type="button"
                              ptahButton
                              variant="ghost"
                              class="mt-[var(--ptah-gap-controls)]"
                              [busy]="signInState() === 'in-flight'"
                              (click)="emitExternalAction('cli-check')"
                              data-testid="wizard-cli-check"
                            >
                              Check again
                            </button>
                          } @else if (
                            selectedEntry()?.providerSession &&
                            signInState() !== 'signed-in'
                          ) {
                            <p
                              class="text-sm text-base-content"
                              data-testid="wizard-cli-signed-out"
                            >
                              Install the {{ displayName() }} CLI or sign in
                              through it.
                            </p>
                            <button
                              type="button"
                              ptahButton
                              class="mt-2"
                              [busy]="signInState() === 'in-flight'"
                              (click)="emitExternalAction('cli-check')"
                              data-testid="wizard-cli-check"
                            >
                              Check again
                            </button>
                          } @else if (cliInstalled() === false) {
                            <p
                              class="text-sm text-base-content"
                              role="alert"
                              data-testid="wizard-cli-not-installed"
                            >
                              The command-line client for
                              {{ displayName() }} was not found. Install it,
                              then check again.
                            </p>
                            <button
                              type="button"
                              ptahButton
                              class="mt-2"
                              (click)="emitExternalAction('cli-check')"
                              data-testid="wizard-cli-check"
                            >
                              Check again
                            </button>
                          } @else if (signInState() === 'signed-in') {
                            <p
                              class="text-sm text-base-content"
                              data-testid="wizard-cli-signed-in"
                            >
                              Signed in
                            </p>
                          } @else if (!canSignIn(selectionId())) {
                            <ptah-desktop-only-notice
                              text="Sign in on the desktop app."
                            />
                          } @else {
                            <p
                              class="text-sm text-base-content"
                              data-testid="wizard-cli-signed-out"
                            >
                              Sign in to {{ displayName() }}, then verify this
                              connection.
                            </p>
                            <button
                              type="button"
                              ptahButton
                              class="mt-2"
                              (click)="emitExternalAction('cli-login')"
                              data-testid="wizard-cli-login"
                            >
                              Open login
                            </button>
                          }
                        </div>
                      }
                      @case ('local-native') {
                        <div
                          class="ptah-motion-panel"
                          [animate.enter]="credentialModeEnterClass()"
                          animate.leave="ptah-motion-leave"
                        >
                          <div class="mt-3 flex flex-col gap-1">
                            <span id="wizard-base-url-label" class="sr-only"
                              >Server URL</span
                            >
                            <ptah-field label="Server URL">
                              <input
                                ptahInput
                                type="text"
                                class="w-full text-base-content"
                                aria-labelledby="wizard-base-url-label"
                                [value]="baseUrlDraft()"
                                (input)="onBaseUrlInput($event)"
                                [attr.aria-invalid]="
                                  baseUrlError() ? true : null
                                "
                                data-testid="wizard-base-url"
                              />
                            </ptah-field>
                          </div>
                          @if (baseUrlError(); as urlError) {
                            <p
                              class="text-xs text-base-content"
                              data-testid="wizard-url-error"
                            >
                              {{ urlError }}
                            </p>
                          }
                          <p
                            class="mt-1 text-xs text-base-content-muted"
                            data-testid="wizard-data-destination"
                          >
                            Credentials and prompts are sent to
                            {{ destinationHostname() }}.
                          </p>
                          @if (supportsOptionalKey()) {
                            <div class="mt-3 flex flex-col gap-1">
                              <span
                                id="wizard-optional-key-label"
                                class="sr-only"
                                >API key (optional)</span
                              >
                              <ptah-field label="API key (optional)">
                                <input
                                  ptahInput
                                  [type]="showApiKey() ? 'text' : 'password'"
                                  class="w-full text-base-content"
                                  autocomplete="off"
                                  spellcheck="false"
                                  aria-labelledby="wizard-optional-key-label"
                                  [value]="apiKeyDraft()"
                                  (input)="onApiKeyInput($event)"
                                  data-testid="wizard-optional-key"
                                />
                                <button
                                  ptahFieldTrailing
                                  type="button"
                                  ptahIconButton
                                  size="xs"
                                  label="Show API key"
                                  [selected]="showApiKey()"
                                  (click)="toggleKeyVisibility()"
                                  data-testid="wizard-optional-key-visibility"
                                >
                                  <lucide-angular
                                    [img]="showApiKey() ? EyeOffIcon : EyeIcon"
                                    aria-hidden="true"
                                  />
                                </button>
                              </ptah-field>
                            </div>
                            @if (usesStoredKey()) {
                              <p
                                class="text-xs text-base-content-muted"
                                data-testid="wizard-local-stored-key"
                              >
                                Key saved. Leave the key empty to verify the
                                saved key.
                              </p>
                            }
                          }
                        </div>
                      }
                      @case ('local-proxy') {
                        <div
                          class="ptah-motion-panel"
                          [animate.enter]="credentialModeEnterClass()"
                          animate.leave="ptah-motion-leave"
                        >
                          <div class="mt-3 flex flex-col gap-1">
                            <span id="wizard-base-url-label" class="sr-only"
                              >Server URL</span
                            >
                            <ptah-field label="Server URL">
                              <input
                                ptahInput
                                type="text"
                                class="w-full text-base-content"
                                aria-labelledby="wizard-base-url-label"
                                [value]="baseUrlDraft()"
                                (input)="onBaseUrlInput($event)"
                                [attr.aria-invalid]="
                                  baseUrlError() ? true : null
                                "
                                data-testid="wizard-base-url"
                              />
                            </ptah-field>
                          </div>
                          @if (baseUrlError(); as urlError) {
                            <p
                              class="text-xs text-base-content"
                              data-testid="wizard-url-error"
                            >
                              {{ urlError }}
                            </p>
                          }
                          <p
                            class="mt-1 text-xs text-base-content-muted"
                            data-testid="wizard-data-destination"
                          >
                            Credentials and prompts are sent to
                            {{ destinationHostname() }}.
                          </p>
                          @if (supportsOptionalKey()) {
                            <div class="mt-3 flex flex-col gap-1">
                              <span
                                id="wizard-optional-key-label"
                                class="sr-only"
                                >API key (optional)</span
                              >
                              <ptah-field label="API key (optional)">
                                <input
                                  ptahInput
                                  [type]="showApiKey() ? 'text' : 'password'"
                                  class="w-full text-base-content"
                                  autocomplete="off"
                                  spellcheck="false"
                                  aria-labelledby="wizard-optional-key-label"
                                  [value]="apiKeyDraft()"
                                  (input)="onApiKeyInput($event)"
                                  data-testid="wizard-optional-key"
                                />
                                <button
                                  ptahFieldTrailing
                                  type="button"
                                  ptahIconButton
                                  size="xs"
                                  label="Show API key"
                                  [selected]="showApiKey()"
                                  (click)="toggleKeyVisibility()"
                                  data-testid="wizard-optional-key-visibility"
                                >
                                  <lucide-angular
                                    [img]="showApiKey() ? EyeOffIcon : EyeIcon"
                                    aria-hidden="true"
                                  />
                                </button>
                              </ptah-field>
                            </div>
                            @if (usesStoredKey()) {
                              <p
                                class="text-xs text-base-content-muted"
                                data-testid="wizard-local-stored-key"
                              >
                                Key saved. Leave the key empty to verify the
                                saved key.
                              </p>
                            }
                          }
                        </div>
                      }
                      @case ('custom') {
                        <div
                          class="ptah-motion-panel"
                          [animate.enter]="credentialModeEnterClass()"
                          animate.leave="ptah-motion-leave"
                        >
                          <div class="mt-3 flex flex-col gap-1">
                            <span id="wizard-base-url-label" class="sr-only"
                              >Server URL</span
                            >
                            <ptah-field label="Server URL">
                              <input
                                ptahInput
                                type="text"
                                class="w-full text-base-content"
                                aria-labelledby="wizard-base-url-label"
                                [value]="baseUrlDraft()"
                                (input)="onBaseUrlInput($event)"
                                [attr.aria-invalid]="
                                  baseUrlError() ? true : null
                                "
                                data-testid="wizard-base-url"
                              />
                            </ptah-field>
                          </div>
                          @if (baseUrlError(); as urlError) {
                            <p
                              class="text-xs text-base-content"
                              data-testid="wizard-url-error"
                            >
                              {{ urlError }}
                            </p>
                          }
                          <p
                            class="mt-1 text-xs text-base-content-muted"
                            data-testid="wizard-data-destination"
                          >
                            Credentials and prompts are sent to
                            {{ destinationHostname() }}.
                          </p>
                          <div class="mt-3 flex flex-col gap-1">
                            <span id="wizard-api-key-label" class="sr-only"
                              >API key</span
                            >
                            <ptah-field label="API key">
                              <input
                                ptahInput
                                [type]="showApiKey() ? 'text' : 'password'"
                                class="w-full text-base-content"
                                autocomplete="off"
                                spellcheck="false"
                                aria-labelledby="wizard-api-key-label"
                                [value]="apiKeyDraft()"
                                (input)="onApiKeyInput($event)"
                                data-testid="wizard-api-key"
                              />
                              <button
                                ptahFieldTrailing
                                type="button"
                                ptahIconButton
                                size="xs"
                                label="Show API key"
                                [selected]="showApiKey()"
                                (click)="toggleKeyVisibility()"
                                data-testid="wizard-key-visibility"
                              >
                                <lucide-angular
                                  [img]="showApiKey() ? EyeOffIcon : EyeIcon"
                                  aria-hidden="true"
                                />
                              </button>
                            </ptah-field>
                          </div>
                          @if (usesStoredKey()) {
                            <p
                              class="text-xs text-base-content-muted"
                              data-testid="wizard-custom-stored-key"
                            >
                              Key saved. Leave the key empty to verify the saved
                              key.
                            </p>
                          }
                          <p
                            class="text-xs text-base-content-muted"
                            data-testid="wizard-custom-protocol-note"
                          >
                            Compatibility:
                            {{
                              customProtocol() === 'anthropic'
                                ? 'Anthropic-compatible'
                                : 'OpenAI-compatible'
                            }}
                          </p>
                        </div>
                      }
                    }
                  </div>
                  @if (credentialReady()) {
                    <p
                      class="mt-3 text-xs font-medium text-base-content"
                      data-testid="wizard-credential-ready"
                    >
                      Ready to verify
                    </p>
                  }
                </div>
              }
              @case ('verify') {
                <div
                  class="ptah-motion-panel"
                  animate.enter="ptah-motion-enter"
                  animate.leave="ptah-motion-leave"
                  data-testid="wizard-step-verify"
                >
                  <p
                    class="mt-3 text-xs text-base-content-muted"
                    data-testid="wizard-verify-route"
                  >
                    Testing {{ displayName() }} · {{ authModeLabel()
                    }}{{ verifyDestinationSuffix() }}
                  </p>
                  <p
                    class="mt-1 text-xs text-base-content-muted"
                    data-testid="wizard-verify-usage"
                  >
                    @if (selectedEntry()?.providerSession) {
                      This checks the CLI installation and sign-in status.
                    } @else {
                      The verification runs one small test request on this
                      connection. It may count against provider usage.
                    }
                  </p>
                  @if (probeChecking()) {
                    <div
                      class="mt-3 flex items-center gap-2"
                      role="status"
                      data-testid="wizard-verify-checking"
                    >
                      <span
                        class="loading loading-spinner inline-block h-3 w-3 text-base-content"
                        aria-hidden="true"
                        data-testid="wizard-verify-pulse"
                      ></span>
                      <span class="text-sm text-base-content"
                        >Checking {{ displayName() }}…</span
                      >
                    </div>
                    <p
                      class="mt-1 text-xs text-base-content-muted"
                      data-testid="wizard-verify-elapsed"
                    >
                      {{
                        elapsedSeconds() === null
                          ? '—'
                          : elapsedSeconds() + ' s elapsed'
                      }}
                    </p>
                    <button
                      type="button"
                      ptahButton
                      variant="ghost"
                      class="mt-2"
                      (click)="onCancelProbe()"
                      data-testid="wizard-verify-cancel"
                    >
                      Cancel check
                    </button>
                  } @else if (probeState() === 'verified') {
                    <div
                      class="mt-3 flex items-center gap-2"
                      role="status"
                      data-testid="wizard-verify-success"
                    >
                      <lucide-angular
                        [img]="CheckIcon"
                        class="h-4 w-4 text-base-content"
                        aria-hidden="true"
                      />
                      <span class="text-sm font-semibold text-base-content">
                        {{
                          authenticationCheckedOnOpen()
                            ? 'The CLI checks sign-in when a session opens.'
                            : 'Connection verified.'
                        }}
                      </span>
                    </div>
                    <p
                      class="mt-1 text-xs text-base-content-muted"
                      data-testid="wizard-verify-meta"
                    >
                      @if (authenticationCheckedOnOpen()) {
                        {{ probeDetail() }}
                      } @else {
                        Checked {{ checkedAtLabel() }}
                      }
                      @if (latencyLabel(); as latency) {
                        · {{ latency }}
                      }
                    </p>
                  } @else {
                    @if (probeState() === 'failed') {
                      <div
                        class="mt-3 space-y-2 rounded-md border border-base-300 bg-base-100 p-3"
                        role="alert"
                        data-testid="wizard-verify-failure"
                      >
                        <h4
                          #failureHeading
                          tabindex="-1"
                          class="text-sm font-semibold text-base-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
                          data-testid="wizard-failure-heading"
                        >
                          Connection could not be verified
                        </h4>
                        <p
                          class="text-sm text-base-content"
                          data-testid="wizard-failure-copy"
                        >
                          {{ failureCopy() }}
                        </p>
                        @if (probeDetail(); as detail) {
                          <details data-testid="wizard-verify-diagnostics">
                            <summary
                              class="min-h-9 cursor-pointer text-xs text-base-content-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
                            >
                              Diagnostic details
                            </summary>
                            <p
                              class="break-all text-xs text-base-content-muted"
                            >
                              {{ detail }}
                            </p>
                          </details>
                        }
                        <div class="flex flex-wrap gap-2">
                          <button
                            type="button"
                            ptahButton
                            (click)="startProbe()"
                            data-testid="wizard-verify-retry"
                          >
                            Retry
                          </button>
                          <button
                            type="button"
                            ptahButton
                            variant="ghost"
                            (click)="goToStep('credential')"
                            data-testid="wizard-edit-credential"
                          >
                            Edit credential
                          </button>
                        </div>
                      </div>
                    }
                    @if (probeState() === 'cancelled') {
                      <p
                        class="mt-3 text-sm text-base-content"
                        role="status"
                        data-testid="wizard-verify-cancelled"
                      >
                        Connection check cancelled. Nothing was activated.
                      </p>
                    }
                    <button
                      type="button"
                      ptahButton
                      variant="primary"
                      class="mt-3"
                      [disabled]="!credentialReady()"
                      (click)="startProbe()"
                      data-testid="wizard-verify-start"
                    >
                      Verify connection
                    </button>
                  }
                </div>
              }
              @case ('models') {
                <div
                  class="ptah-motion-panel"
                  animate.enter="ptah-motion-enter"
                  animate.leave="ptah-motion-leave"
                  data-testid="wizard-step-models"
                >
                  @if (!tiersApply()) {
                    <p
                      class="mt-3 text-xs text-base-content-muted"
                      data-testid="wizard-models-native"
                    >
                      @if (selectedEntry()?.providerSession) {
                        {{ selectedEntry()?.name }} uses the model selected in
                        the CLI. Ptah cannot map model tiers for this connection
                        yet.
                      } @else {
                        Claude chooses its own default models for this
                        connection. No model mapping is needed.
                      }
                    </p>
                  } @else {
                    <p
                      class="mt-3 text-xs text-base-content-muted"
                      data-testid="wizard-models-copy"
                    >
                      Choose the model the main agent uses on this connection
                      for each kind of work, or use the provider's defaults.
                      Saved choices apply when you use this provider for the
                      main agent.
                    </p>
                    <div class="mt-3 space-y-4">
                      @for (tier of TIER_DEFS; track tier.key) {
                        <div
                          class="space-y-1"
                          [attr.data-testid]="'wizard-tier-' + tier.key"
                        >
                          <ptah-provider-model-picker
                            [label]="tier.label"
                            [fixedProvider]="verifyProviderId()"
                            [model]="tierModel(tier.key)"
                            [defaultTier]="tier.tier"
                            (selectionChange)="onTierChange(tier.key, $event)"
                          />
                          <p
                            class="text-xs text-base-content-muted"
                            data-testid="wizard-tier-source"
                          >
                            {{ tierSource(tier.key) }}
                          </p>
                        </div>
                      }
                    </div>
                    @if (defaultsResolvable()) {
                      <button
                        type="button"
                        ptahButton
                        class="mt-3"
                        (click)="useProviderDefaults()"
                        data-testid="wizard-use-defaults"
                      >
                        Use provider defaults
                      </button>
                    }
                  }
                </div>
              }
              @case ('scope') {
                <div
                  class="ptah-motion-panel"
                  animate.enter="ptah-motion-enter"
                  animate.leave="ptah-motion-leave"
                  data-testid="wizard-step-scope"
                >
                  <dl class="mt-3 space-y-2" data-testid="wizard-review">
                    <div class="flex gap-2">
                      <dt class="w-40 shrink-0 text-xs text-base-content-muted">
                        Provider
                      </dt>
                      <dd
                        class="text-sm text-base-content"
                        data-testid="wizard-review-provider"
                      >
                        {{ displayName() }}
                      </dd>
                    </div>
                    <div class="flex gap-2">
                      <dt class="w-40 shrink-0 text-xs text-base-content-muted">
                        Authentication
                      </dt>
                      <dd
                        class="text-sm text-base-content"
                        data-testid="wizard-review-auth"
                      >
                        {{ authModeLabel() }}
                      </dd>
                    </div>
                    <div class="flex gap-2">
                      <dt class="w-40 shrink-0 text-xs text-base-content-muted">
                        Credential
                      </dt>
                      <dd
                        class="text-sm text-base-content"
                        data-testid="wizard-review-credential"
                      >
                        {{ credentialReviewLabel() }}
                      </dd>
                    </div>
                    <div class="flex gap-2">
                      <dt class="w-40 shrink-0 text-xs text-base-content-muted">
                        Connection check
                      </dt>
                      <dd
                        class="text-sm text-base-content"
                        data-testid="wizard-review-probe"
                      >
                        {{ probeReviewLabel() }}
                      </dd>
                    </div>
                    @if (tiersApply()) {
                      @for (tier of TIER_DEFS; track tier.key) {
                        <div class="flex gap-2">
                          <dt
                            class="w-40 shrink-0 text-xs text-base-content-muted"
                          >
                            {{ tier.label }}
                          </dt>
                          <dd
                            class="text-sm text-base-content"
                            data-testid="wizard-review-tier"
                          >
                            {{ tierReview(tier.key) }}
                          </dd>
                        </div>
                      }
                    }
                  </dl>

                  <fieldset
                    class="mt-4 space-y-2"
                    data-testid="wizard-activation"
                  >
                    <legend class="text-sm font-semibold text-base-content">
                      After connecting
                    </legend>
                    <label
                      class="flex items-start gap-2 rounded-md bg-base-100 p-2"
                    >
                      <input
                        type="radio"
                        class="radio radio-sm mt-0.5"
                        name="wizard-activation"
                        [checked]="activation() === 'connect-only'"
                        (change)="onActivationChange('connect-only')"
                        data-testid="wizard-activation-connect-only"
                      />
                      <span class="min-w-0">
                        <span class="block text-sm text-base-content"
                          >Connect only</span
                        >
                        <span class="block text-xs text-base-content-muted"
                          >The connection is available, but the main agent keeps
                          its current provider.</span
                        >
                        @if (
                          verifyProviderId() === 'anthropic' &&
                          !mainRouteExists()
                        ) {
                          <span class="block text-xs text-base-content-muted"
                            >The main agent remains unconfigured until you
                            choose a provider.</span
                          >
                        }
                      </span>
                    </label>
                    <label
                      class="flex items-start gap-2 rounded-md bg-base-100 p-2"
                    >
                      <input
                        type="radio"
                        class="radio radio-sm mt-0.5"
                        name="wizard-activation"
                        [checked]="activation() === 'use-main-agent'"
                        (change)="onActivationChange('use-main-agent')"
                        data-testid="wizard-activation-use-main-agent"
                      />
                      <span class="min-w-0">
                        <span class="block text-sm text-base-content"
                          >Use for main agent</span
                        >
                        <span class="block text-xs text-base-content-muted"
                          >New main-agent requests use this connection.
                          Background assignments follow the main agent.</span
                        >
                      </span>
                    </label>
                  </fieldset>
                  @if (
                    activation() === 'use-main-agent' &&
                    affectedConsumers().length > 0
                  ) {
                    <p
                      class="mt-1 text-xs text-base-content-muted"
                      data-testid="wizard-affected-consumers"
                    >
                      Background assignments that follow the main agent:
                      {{ affectedConsumers().join(', ') }}.
                    </p>
                  }

                  <fieldset class="mt-4 space-y-2" data-testid="wizard-save-to">
                    <legend class="text-sm font-semibold text-base-content">
                      Save to
                    </legend>
                    @for (target of saveTargetOptions(); track target.scope) {
                      <label
                        class="flex items-start gap-2 rounded-md bg-base-100 p-2"
                      >
                        <input
                          type="radio"
                          class="radio radio-sm mt-0.5"
                          name="wizard-save-to"
                          [checked]="saveTo() === target.scope"
                          [disabled]="target.disabled"
                          (change)="onSaveToChange(target.scope)"
                          data-testid="wizard-save-to-option"
                        />
                        <span class="min-w-0">
                          <span class="block text-sm text-base-content">{{
                            target.label
                          }}</span>
                          @if (target.reason; as reason) {
                            <span
                              class="block text-xs text-base-content-muted"
                              >{{ reason }}</span
                            >
                          }
                        </span>
                      </label>
                    }
                  </fieldset>

                  @if (commitState() === 'saved') {
                    <p
                      class="mt-4 text-sm font-semibold text-base-content"
                      role="status"
                      data-testid="wizard-saved"
                    >
                      {{ savedCopy() }}
                    </p>
                  }
                  @if (selectionId() === 'anthropic') {
                    <p>
                      {{ names.anthropic }} can be saved as a connection. Using
                      it for the main agent switches main-agent requests to API
                      billing.
                    </p>
                  }
                  @if (contextChanged()) {
                    <p role="alert">
                      The workspace changed. Review the destination before
                      saving.
                    </p>
                    <button
                      type="button"
                      ptahButton
                      size="md"
                      (click)="reviewContextRequested.emit()"
                    >
                      Review current workspace
                    </button>
                  }
                  @if (commitDetail()) {
                    <p role="status" class="break-words">
                      {{ commitDetail() }}
                    </p>
                  }
                  @if (commitState() === 'failed') {
                    <p
                      class="mt-4 text-sm text-base-content"
                      role="alert"
                      data-testid="wizard-save-failed"
                    >
                      Could not save this connection. Review the error and
                      retry. Your setup is still here.
                    </p>
                  }
                </div>
              }
            }
          }
        </div>
      </div>

      <div
        drawer-footer
        class="flex flex-wrap items-center justify-between gap-2 border-t border-base-300 bg-base-100 px-4 py-3"
      >
        @if (editingPi()) {
          <button
            type="button"
            ptahButton
            [disabled]="piEditor()?.saving()"
            (click)="requestWizardClose()"
          >
            Close
          </button>
        } @else if (commitState() === 'saved' && step() === 'scope') {
          <button
            type="button"
            ptahButton
            variant="primary"
            class="wizard-end-aligned"
            (click)="onDone()"
            data-testid="wizard-done"
          >
            Done
          </button>
        } @else {
          <div class="flex items-center gap-2">
            <button
              type="button"
              ptahButton
              [disabled]="stepIndex() === 0 || probeChecking() || commitBusy()"
              (click)="goBack()"
              data-testid="wizard-back"
            >
              Back
            </button>
            <button
              type="button"
              ptahButton
              variant="ghost"
              [disabled]="commitBusy()"
              #cancelButton
              (click)="requestWizardClose()"
              data-testid="wizard-cancel"
            >
              Cancel
            </button>
          </div>
          @if (step() === 'scope') {
            <button
              type="button"
              ptahButton
              variant="primary"
              [disabled]="commitBusy() || !modelsValid() || contextChanged()"
              (click)="onCommit()"
              data-testid="wizard-commit"
            >
              {{
                commitState() === 'saving'
                  ? 'Saving connection…'
                  : commitButtonLabel()
              }}
            </button>
          } @else {
            <button
              type="button"
              ptahButton
              variant="primary"
              [disabled]="!canContinue()"
              (click)="goForward()"
              data-testid="wizard-continue"
            >
              Continue
            </button>
          }
        }
      </div>
    </ptah-native-drawer>
  `,
})
export class ProviderSetupWizardComponent implements OnDestroy {
  protected readonly names = CONNECTION_DISPLAY_NAMES;
  protected readonly CheckIcon: LucideIconData = Check;
  protected readonly EyeIcon: LucideIconData = Eye;
  protected readonly EyeOffIcon: LucideIconData = EyeOff;
  protected readonly ServerIcon: LucideIconData = Server;
  protected readonly STEP_DEFS = STEP_DEFS;
  protected readonly TIER_DEFS = TIER_DEFS;
  protected readonly CUSTOM_RADIO_VALUE = CUSTOM_RADIO_VALUE;

  // ------------------------------------------------------------------ seams

  /**
   * Draft-verification seam a later batch wires. The wizard calls it with
   * the draft params only; it never reads a persisted provider route.
   */
  readonly verifyDraftConnection = input.required<DraftVerifyConnectionFn>();

  /** Draft-verification cancel seam; required by the probe contract. */
  readonly cancelDraftVerification =
    input.required<DraftCancelVerificationFn>();

  // -------------------------------------------------------------- host state

  /** Parent-owned drawer visibility; false resets the whole draft. */
  readonly open = input.required<boolean>();

  /** Preselects this registry provider on open; the wizard still displays the Provider step. */
  readonly piSettingsAvailable = input(false);
  protected readonly editingPi = computed(
    () =>
      this.piSettingsAvailable() &&
      this.selectionId() === 'ptah-pi' &&
      this.step() !== 'provider',
  );
  readonly deepLinkProviderId = input<string>('');
  /** Provider-session connections this host reports; any other provider-session entry is not offered. */
  readonly offeredProviderSessionIds = input<readonly string[]>([]);

  /** True when a working credential is already stored for this provider. */
  readonly existingCredentialPresent = input<boolean>(false);

  /** External sign-in / CLI-installation state mirrored in by the host. */
  readonly externalAuth = input<WizardExternalAuthState>({
    signInState: 'idle',
    accountLabel: null,
    cliInstalled: null,
  });

  /** True when the host can resolve the provider's default tier models. */
  readonly defaultsResolvable = input<boolean>(true);

  /** True when a main-agent route already exists. */
  readonly mainRouteExists = input<boolean>(false);

  /** Write targets the backend supports for this connection. */
  readonly supportedSaveTargets = input<readonly SettingScope[]>([
    'global',
    'app',
  ]);

  /** Consumers that follow the main-agent route, for the Scope review. */
  readonly affectedConsumers = input<readonly string[]>([]);

  /** Workspace label for the Save-to option. */
  readonly workspaceName = input<string | null>(null);

  /** Probe timeout, forwarded to the seam and used in timeout copy. */
  readonly probeTimeoutMs = input<number>(30000);

  /** Host-reported commit progress; `saved` requires the host read-back. */
  readonly commitState = input<WizardCommitState>('idle');

  // ---------------------------------------------------------------- outputs

  /** Parent closes the drawer (and thereby the wizard). */
  readonly closed = output<void>();
  readonly piModelSaved = output<void>();
  protected readonly piEditor = viewChild(PiSettingsComponent);

  /** The draft is complete and verified; the host persists and connects. */
  readonly commitRequested = output<ProviderWizardCommit>();

  /** Sign-in and CLI work the host must perform. */
  readonly externalActionRequested = output<{
    providerId: string;
    action: WizardExternalAction;
    silent?: true;
  }>();
  readonly signInShortcut = output<string>();
  readonly retryConnectionsRequested = output<void>();
  readonly connectedProviderIds = input<ReadonlySet<string>>(new Set<string>());
  readonly reservedCustomIds = input<ReadonlySet<string>>(new Set<string>());
  readonly providersWithDefaults = input<ReadonlySet<string>>(
    new Set<string>(),
  );
  readonly connectionsStatus = input<'loading' | 'ready' | 'error'>('ready');
  readonly saving = input(false);
  readonly providerChanged = output<string>();
  readonly reviewContextRequested = output<void>();
  readonly contextChanged = input(false);
  readonly commitDetail = input('');
  readonly externalMessage = input<string | null>(null);
  readonly initialSetup = input<{
    providerId: string;
    baseUrl: string | null;
    tiers: { sonnet: string | null; opus: string | null; haiku: string | null };
    customName?: string;
    customProtocol?: 'openai' | 'anthropic';
  } | null>(null);

  // ------------------------------------------------------------ draft state

  private readonly _step = signal<WizardStepId>('provider');
  private readonly _credentialModeSwitch = signal(false);
  private readonly _selection = signal<WizardSelection | null>(null);
  private readonly _search = signal('');
  private readonly _customName = signal('');
  private readonly _customId = signal('');
  private readonly setup = inject(ProvidersConnectionSetupService);
  private readonly customDraftToken = signal(Symbol());
  private readonly _customProtocol = signal<'openai' | 'anthropic' | null>(
    null,
  );
  /** In-memory credential draft; rendered only through a password input. */
  private readonly _apiKeyDraft = signal('');
  private readonly _showApiKey = signal(false);
  private readonly _replacingKey = signal(false);
  /** The user chose the stored-key path of an `apiKeyFallback` sign-in provider. */
  private readonly _useKeyInstead = signal(false);
  private readonly _baseUrlDraft = signal('');
  private readonly _baseUrlTouched = signal(false);
  /**
   * The SAVED endpoint from `initialSetup` (host: saved override, else default). A stored key is
   * bound to it. `null` until the setup read arrives: the registry default alone cannot prove the
   * draft URL equals a saved override, so no stored-key probe is offered before then.
   */
  private readonly _loadedBaseUrl = signal<string | null>(null);
  private readonly _probeState = signal<WizardProbeState>('idle');
  private readonly probedProviderId = signal<string | null>(null);
  private readonly _probeResult =
    signal<AuthVerifyDraftConnectionResult | null>(null);
  private readonly _probeId = signal<string | null>(null);
  private readonly _probeStartedAt = signal<number | null>(null);
  private readonly _tiers: Record<WizardTierKey, WritableSignal<string>> = {
    everyday: signal(''),
    complex: signal(''),
    fast: signal(''),
  };
  private readonly _saveTo = signal<SettingScope>('app');
  private readonly _activation = signal<WizardActivation>('connect-only');
  private readonly _providerChangeReview = signal(false);
  private readonly _pendingSelection = signal<WizardSelection | null>(null);
  private readonly _closeReview = signal(false);
  private pendingSignInProvider: string | null = null;
  private readonly _scopeTouched = signal(false);

  private readonly logger = inject(LoggingService);
  private readonly vscode = inject(VSCodeService);
  protected canSignIn(providerId: string): boolean {
    return this.vscode.isAvailableRemotely(
      providerId === 'openai-codex' ? 'auth:codexLogin' : 'agent:openCliSignIn',
    );
  }
  private readonly hostElement =
    viewChild.required<ElementRef<HTMLElement>>('wizardHost');

  /** Non-signal: any settled probe (result applied or cancelled) discards late arrivals. */
  private probeSettled = true;

  protected readonly stepHeading =
    viewChild<ElementRef<HTMLElement>>('stepHeading');
  private readonly failureHeading =
    viewChild<ElementRef<HTMLElement>>('failureHeading');
  private readonly providerSearch =
    viewChild<ElementRef<HTMLInputElement>>('providerSearch');
  private readonly cancelButton =
    viewChild<ElementRef<HTMLButtonElement>>('cancelButton');
  private readonly providerChangeHeading = viewChild<ElementRef<HTMLElement>>(
    'providerChangeHeading',
  );
  private readonly apiKeyModeToggle =
    viewChild<ElementRef<HTMLButtonElement>>('apiKeyModeToggle');
  private readonly signInModeToggle =
    viewChild<ElementRef<HTMLButtonElement>>('signInModeToggle');

  protected readonly step = this._step.asReadonly();
  protected readonly search = this._search.asReadonly();
  protected readonly customName = this._customName.asReadonly();
  protected readonly customProtocol = this._customProtocol.asReadonly();
  protected readonly apiKeyDraft = this._apiKeyDraft.asReadonly();
  protected readonly showApiKey = this._showApiKey.asReadonly();
  protected readonly replacingKey = this._replacingKey.asReadonly();
  protected readonly baseUrlDraft = this._baseUrlDraft.asReadonly();
  protected readonly probeState = computed<WizardProbeState>(() => {
    const state = this._probeState();
    return state === 'verified' &&
      this.probedProviderId() !== this.verifyProviderId()
      ? 'idle'
      : state;
  });
  protected readonly providerChangeReview =
    this._providerChangeReview.asReadonly();
  protected readonly closeReview = this._closeReview.asReadonly();

  protected readonly stepIndex = computed<number>(() =>
    STEP_ORDER.indexOf(this._step()),
  );
  protected readonly credentialModeSwitch =
    this._credentialModeSwitch.asReadonly();
  protected readonly credentialModeEnterClass = computed(() =>
    this._credentialModeSwitch() ? 'ptah-motion-enter' : '',
  );

  protected readonly currentLabel = computed<string>(
    () => STEP_DEFS[this.stepIndex()]?.label ?? 'Provider',
  );

  protected readonly isCurrentStep = (id: WizardStepId): boolean =>
    this._step() === id;

  protected readonly isCompletedStep = (id: WizardStepId): boolean =>
    STEP_ORDER.indexOf(id) < this.stepIndex() && this.canVisitStep(id);

  protected readonly hasSelection = computed<boolean>(
    () => this._selection() !== null,
  );

  protected readonly selectionId = computed<string>(() => {
    const selection = this._selection();
    return selection?.kind === 'registry' ? selection.id : '';
  });

  protected readonly isCustomSelected = computed<boolean>(
    () => this._selection()?.kind === 'custom',
  );

  protected readonly selectedEntry = computed<AnthropicProvider | null>(() => {
    const selection = this._selection();
    if (selection?.kind !== 'registry') return null;
    return getAnthropicProvider(selection.id) ?? null;
  });

  /** A built-in local server (Unsloth Studio) gets setup steps and a health check. */
  protected readonly localHealthProviderId =
    computed<LocalHealthProviderId | null>(() => {
      const id = this.selectedEntry()?.id;
      return id && isLocalHealthProviderId(id) ? id : null;
    });

  protected readonly authMode = computed<WizardAuthMode>(() => {
    const selection = this._selection();
    if (selection?.kind === 'custom') return 'custom';
    const entry = this.selectedEntry();
    if (entry && this.keyFallbackAvailable() && this._useKeyInstead())
      return 'apiKey';
    return entry ? deriveAuthMode(entry) : 'apiKey';
  });
  protected readonly authModeIndex = computed<number>(() =>
    AUTH_MODE_ORDER.indexOf(this.authMode()),
  );

  /** Hide the old mode's controls before its class-based leave overlaps the new mode. */
  private markLeavingCredentialModePanel(): void {
    const panel = this.hostElement().nativeElement.querySelector<HTMLElement>(
      '[data-testid="wizard-step-credential"]:not([inert]) .ptah-motion-stage > .ptah-motion-panel:not([inert])',
    );
    panel?.setAttribute('inert', '');
    panel?.setAttribute('aria-hidden', 'true');
  }

  /** A sign-in provider that also takes a stored key (`apiKeyFallback`): the Credential step offers both. */
  protected readonly keyFallbackAvailable = computed<boolean>(
    () => this.selectedEntry()?.apiKeyFallback === true,
  );
  protected readonly useKeyInstead = this._useKeyInstead.asReadonly();

  protected readonly authModeLabel = computed<string>(
    () => AUTH_MODE_LABELS[this.authMode()],
  );

  protected readonly displayName = computed<string>(() => {
    const selection = this._selection();
    if (selection?.kind === 'custom') {
      return this._customName().trim() || 'Custom endpoint';
    }
    return this.selectionId() === 'anthropic'
      ? CONNECTION_DISPLAY_NAMES.anthropic
      : (this.selectedEntry()?.name ?? 'Connect provider');
  });

  protected readonly wizardTitle = computed<string>(() => 'Connect provider');

  protected readonly wizardSubtitle = computed<string>(() => {
    const selection = this._selection();
    if (!selection) return 'Connect a model provider to this app.';
    return this.displayName();
  });

  protected readonly markProviderId = computed<string>(() =>
    this.selectionId(),
  );

  protected readonly markFallback = computed<ProviderMarkLucideIcon>(() => {
    const entry = this.selectedEntry();
    if (entry) return markFallbackFor(entry);
    if (this._selection()?.kind === 'custom') return 'Server';
    return 'Bot';
  });

  protected readonly providerOptions = computed<
    readonly WizardProviderOption[]
  >(() => {
    const query = this._search().trim().toLowerCase();
    const connectedIds = this.connectedProviderIds();
    const offered = this.offeredProviderSessionIds();
    const options: WizardProviderOption[] = getAllAnthropicProviders()
      .filter((entry) => !entry.providerSession || offered.includes(entry.id))
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        summary: authSummaryFor(entry),
        description: entry.description,
        connected: connectedIds.has(entry.id),
        signIn:
          !entry.providerSession &&
          (!!entry.nativeAuth || entry.authType === 'oauth'),
        fallback: markFallbackFor(entry),
      }));
    options.unshift({
      id: 'anthropic',
      name: CONNECTION_DISPLAY_NAMES.anthropic,
      summary: 'Connect an API key; optionally use it for the main agent',
      connected: connectedIds.has('anthropic'),
      signIn: false,
      fallback: 'Bot',
    });
    return options
      .filter(
        (option) =>
          option.name.toLowerCase().includes(query) ||
          option.id.toLowerCase().includes(query),
      )
      .sort((left, right) => Number(left.connected) - Number(right.connected));
  });

  protected readonly customNameError = computed<string | null>(() => {
    if (!this.isCustomSelected()) return null;
    return this._customName().trim().length === 0
      ? 'Enter a name for the connection.'
      : null;
  });

  protected readonly customProtocolError = computed<string | null>(() => {
    if (!this.isCustomSelected()) return null;
    return this._customProtocol() === null
      ? 'Choose a compatibility protocol.'
      : null;
  });

  protected readonly selectionValid = computed<boolean>(() => {
    const selection = this._selection();
    if (!selection) return false;
    if (selection.kind === 'registry') return selection.id.length > 0;
    return (
      this.customNameError() === null && this.customProtocolError() === null
    );
  });

  protected readonly apiKeyError = computed<string | null>(() =>
    this._apiKeyDraft().trim().length === 0
      ? 'Enter an API key to continue.'
      : null,
  );

  protected readonly keyPrefixHint = computed<string | null>(() => {
    const entry = this.selectedEntry();
    const prefix = entry?.keyPrefix ?? '';
    if (prefix.length === 0) return null;
    if (this._apiKeyDraft().trim().length === 0) return null;
    return this._apiKeyDraft().trim().startsWith(prefix)
      ? null
      : `This provider's keys usually start with ${prefix}.`;
  });

  protected readonly baseUrlError = computed<string | null>(() => {
    const mode = this.authMode();
    if (mode !== 'local-native' && mode !== 'local-proxy' && mode !== 'custom')
      return null;
    return validateProviderBaseUrl(this._baseUrlDraft()).ok
      ? null
      : 'Enter an http:// or https:// URL.';
  });

  protected readonly supportsOptionalKey = computed<boolean>(
    () => this.selectedEntry()?.supportsOptionalApiKey === true,
  );

  protected readonly signInState = computed<WizardSignInState>(
    () => this.externalAuth().signInState,
  );

  protected readonly accountLabel = computed<string | null>(
    () => this.externalAuth().accountLabel,
  );

  protected readonly cliInstalled = computed<boolean | null>(
    () => this.externalAuth().cliInstalled,
  );

  /** Install and sign-in terminals run only where the host offers them (Electron). */
  private readonly cliSetup = inject(CliSetupService);
  protected readonly cliSetupAvailable = computed(
    () => this.cliSetup.available,
  );

  /** The setup-guide catalog id of the selected provider; null when the catalog has none. */
  private readonly cliGuideProviderId = computed<CliSetupProviderId | null>(
    () => {
      const id = this.selectionId();
      return isCliSetupProviderId(id) ? id : null;
    },
  );

  /**
   * Guide phase on the Credential step: `missing` when the host reports no CLI, otherwise
   * `signed-out` until sign-in is confirmed. A check in flight keeps the last phase, so the
   * guide (and any sign-in watch it runs) stays mounted while the host re-reads the status.
   * Codex signs in in-app (`oauth`); its guide only offers the terminal as the second path.
   */
  private readonly cliGuidePhase = linkedSignal<
    {
      id: CliSetupProviderId | null;
      mode: WizardAuthMode;
      auth: WizardExternalAuthState;
    },
    CliSetupGuidePhase | null
  >({
    source: () => ({
      id: this.cliGuideProviderId(),
      mode: this.authMode(),
      auth: this.externalAuth(),
    }),
    computation: ({ id, mode, auth }, previous) => {
      if (!id || auth.signInState === 'signed-in') return null;
      if (
        auth.signInState === 'in-flight' &&
        previous?.source.id === id &&
        previous.value
      )
        return previous.value;
      if (mode === 'oauth') return 'signed-out';
      if (mode !== 'cli') return null;
      return auth.cliInstalled === false ? 'missing' : 'signed-out';
    },
  });

  protected readonly cliGuide = computed<{
    providerId: CliSetupProviderId;
    phase: CliSetupGuidePhase;
  } | null>(() => {
    const providerId = this.cliGuideProviderId();
    const phase = this.cliGuidePhase();
    return providerId && phase ? { providerId, phase } : null;
  });

  private readonly _cliCheckWaiters = new Set<CliSignInCheckWaiter>();
  /** A guide sign-in re-check is waiting for the host's answer. */
  protected readonly cliCheckPending = signal(false);

  /**
   * The guide's sign-in re-check: runs the step's own "Check again" through the host
   * (`cli-check`) and resolves true once the host reports the provider signed in. Resolves
   * false on any other settled answer, on timeout, or when the wizard is destroyed.
   */
  protected readonly cliSignInCheck = (): Promise<boolean> => {
    const before = this.externalAuth();
    const result = new Promise<boolean>((resolve) => {
      const waiter: CliSignInCheckWaiter = {
        before,
        resolve,
        timer: setTimeout(
          () => this.settleCliCheck(waiter, false),
          CLI_SIGN_IN_CHECK_TIMEOUT_MS,
        ),
      };
      this._cliCheckWaiters.add(waiter);
    });
    this.cliCheckPending.set(true);
    this.emitExternalAction('cli-check', true);
    return result;
  };

  /**
   * Manage / Edit with a stored key and nothing typed: the probe asks the host
   * to use the stored key (`credential: { kind: 'stored' }`), so no re-entry.
   */
  protected readonly usesStoredKey = computed<boolean>(() => {
    const mode = this.authMode();
    const local = mode === 'local-native' || mode === 'local-proxy';
    if (
      !(
        mode === 'apiKey' ||
        mode === 'custom' ||
        (local && this.supportsOptionalKey())
      ) ||
      !this.existingCredentialPresent() ||
      this._replacingKey() ||
      this._apiKeyDraft().trim().length > 0
    ) {
      return false;
    }
    // The host binds a stored key to its SAVED endpoint (DraftVerificationService
    // bindStoredDraft); an edited URL is a new destination and needs a typed key.
    if (mode === 'apiKey') return true;
    const saved = this._loadedBaseUrl();
    return saved !== null && this._baseUrlDraft().trim() === saved.trim();
  });

  /** Native Anthropic auth (Claude API, Claude CLI) keeps the SDK's default models: no tiers. */
  protected readonly tiersApply = computed<boolean>(
    () => this.selectionId() !== 'anthropic' && this.authMode() !== 'cli',
  );

  /** Stored main-agent tiers as loaded from `initialSetup`; compare-and-set baseline. */
  private readonly _tierSnapshot = signal<Record<WizardTierKey, string | null>>(
    {
      everyday: null,
      complex: null,
      fast: null,
    },
  );

  /** Per-tier dirty state: a tier is edited when it differs from the loaded snapshot. */
  protected readonly editedTiers = computed<readonly WizardTierKey[]>(() => {
    if (!this.tiersApply()) return [];
    const snapshot = this._tierSnapshot();
    return TIER_KEYS.filter(
      (key) => this._tiers[key]() !== (snapshot[key] ?? ''),
    );
  });

  protected readonly credentialReady = computed<boolean>(() => {
    if (!this.selectionValid()) return false;
    switch (this.authMode()) {
      case 'apiKey':
        return this._apiKeyDraft().trim().length > 0 || this.usesStoredKey();
      case 'oauth':
        return this.signInState() === 'signed-in';
      case 'cli':
        return this.selectedEntry()?.providerSession
          ? this.signInState() === 'signed-in'
          : this.cliInstalled() === true;
      case 'local-native':
      case 'local-proxy':
        return this.baseUrlError() === null;
      case 'custom':
        return (
          this.baseUrlError() === null &&
          (this._apiKeyDraft().trim().length > 0 || this.usesStoredKey())
        );
    }
  });

  protected readonly probeChecking = computed<boolean>(
    () => this._probeState() === 'checking',
  );
  private readonly now = injectWallClock('second', () => this.probeChecking());
  protected readonly elapsedSeconds = computed<number | null>(() => {
    const startedAt = this._probeStartedAt();
    return startedAt === null
      ? null
      : Math.max(0, Math.floor((this.now() - startedAt) / 1000));
  });

  protected readonly authenticationCheckedOnOpen = computed(
    () => this._probeResult()?.authenticationCheckedOnOpen === true,
  );
  protected readonly probeDetail = computed<string | null>(
    () => this._probeResult()?.detail ?? null,
  );

  protected readonly destinationHostname = computed<string>(() => {
    const entry = this.selectedEntry();
    const fallback = this.isCustomSelected()
      ? this.displayName()
      : (entry?.name ?? 'the provider');
    return hostnameOf(this._baseUrlDraft(), fallback);
  });

  protected readonly verifyDestinationSuffix = computed<string>(() => {
    const mode = this.authMode();
    if (mode !== 'local-native' && mode !== 'local-proxy' && mode !== 'custom')
      return '';
    return ` at ${this.destinationHostname()}`;
  });

  protected readonly checkedAtLabel = computed<string>(() => {
    const checkedAt = this._probeResult()?.checkedAt ?? '';
    if (checkedAt.length === 0) return '';
    try {
      return new Date(checkedAt).toLocaleTimeString();
    } catch {
      return checkedAt;
    }
  });

  protected readonly latencyLabel = computed<string | null>(() => {
    const latencyMs = this._probeResult()?.latencyMs ?? null;
    return latencyMs === null ? null : `${latencyMs} ms`;
  });

  protected readonly failureCopy = computed<string>(() => {
    const result = this._probeResult();
    const reason: ProbeFailureReason = result?.reason ?? 'unclassified';
    const mode = this.authMode();
    const needsBaseUrl =
      mode === 'local-native' || mode === 'local-proxy' || mode === 'custom';
    const entry = this.selectedEntry();
    const hostname = needsBaseUrl
      ? hostnameOf(this._baseUrlDraft(), entry?.name ?? 'the service')
      : (entry?.name ?? 'the provider');
    const copy = PROBE_FAILURE_COPY[reason];
    return copy({
      hostname,
      probeLimitSeconds: Math.round(this.probeTimeoutMs() / 1000),
      modelUsed: result?.modelUsed ?? null,
    });
  });

  protected readonly modelsValid = computed<boolean>(() => {
    if (!this.tiersApply() || this.defaultsResolvable()) return true;
    return TIER_KEYS.every((key) => this._tiers[key]().length > 0);
  });

  /** The App target is the running host's own layer ("VS Code" or "Desktop app"). */
  private readonly saveTargetLabels = saveTargetLabels(injectAppScopeName());

  protected readonly saveTargetOptions = computed<
    readonly {
      scope: SettingScope;
      label: string;
      disabled: boolean;
      reason: string | null;
    }[]
  >(() => {
    const targets = this.supportedSaveTargets();
    const scopes: readonly SettingScope[] = ['global', 'app', 'workspace'];
    return scopes.map((scope) => {
      const supported = targets.includes(scope);
      return {
        scope,
        label: this.saveTargetLabels[scope],
        disabled: !supported,
        reason:
          scope === 'workspace' && !supported
            ? 'Open a workspace to save an override.'
            : null,
      };
    });
  });

  protected readonly activation = this._activation.asReadonly();
  protected readonly saveTo = this._saveTo.asReadonly();

  protected readonly commitButtonLabel = computed<string>(() =>
    this._activation() === 'use-main-agent'
      ? 'Connect and use for main agent'
      : 'Connect provider',
  );

  protected readonly savedCopy = computed<string>(() =>
    this._activation() === 'use-main-agent'
      ? `${this.displayName()} is now used for new main-agent requests.`
      : this.editedTiers().length > 0
        ? `${this.displayName()} connected. Model choices saved — they apply when you use this provider for the main agent.`
        : `${this.displayName()} connected.`,
  );

  private readonly _committedKey = signal(false);
  protected readonly credentialReviewLabel = computed<string>(() => {
    if (this.commitState() === 'saved' && this._committedKey())
      return 'Key saved';
    switch (this.authMode()) {
      case 'apiKey':
        if (this._apiKeyDraft().trim().length > 0)
          return 'Key entered for this setup';
        return this.usesStoredKey()
          ? 'Saved key (unchanged)'
          : 'No key entered';
      case 'oauth':
      case 'cli':
        return this.signInState() === 'signed-in'
          ? this.accountLabel()
            ? `Signed in as ${this.accountLabel()}`
            : 'Signed in'
          : 'Not signed in';
      case 'local-native':
      case 'local-proxy':
        return this._apiKeyDraft().trim().length > 0
          ? 'Key entered (optional)'
          : this.usesStoredKey()
            ? 'Saved key (unchanged)'
            : 'No API key required';
      case 'custom':
        return this._apiKeyDraft().trim().length > 0
          ? 'Key entered'
          : this.usesStoredKey()
            ? 'Saved key (unchanged)'
            : 'No key entered';
    }
  });

  protected readonly probeReviewLabel = computed<string>(() => {
    if (this.authenticationCheckedOnOpen())
      return 'Sign-in checked when a session opens';
    switch (this.probeState()) {
      case 'verified':
        return `Verified · checked ${this.checkedAtLabel()}`;
      case 'failed':
        return 'Could not be verified';
      case 'cancelled':
        return 'Check cancelled';
      case 'checking':
        return 'Checking…';
      case 'idle':
        return 'Not checked';
    }
  });

  protected readonly tierReview = (key: WizardTierKey): string =>
    this._tiers[key]() === '' ? 'Provider default' : this._tiers[key]();

  protected readonly tierSource = (key: WizardTierKey): string =>
    this._tiers[key]() === ''
      ? `Provider default · ${TIER_DEFS.find((tier) => tier.key === key)?.tier ?? ''} tier`
      : `Set in this wizard · ${this._tiers[key]()}`;

  protected readonly tierModel = (key: WizardTierKey): string =>
    this._tiers[key]();

  protected readonly hasUserDraft = computed<boolean>(() => {
    return (
      this._selection() !== null ||
      this._apiKeyDraft().length > 0 ||
      this._baseUrlTouched() ||
      this._customName().length > 0 ||
      this._probeState() !== 'idle' ||
      TIER_KEYS.some((key) => this._tiers[key]().length > 0)
    );
  });

  private readonly hasLaterDrafts = computed<boolean>(() => {
    return (
      this._apiKeyDraft().length > 0 ||
      this._baseUrlTouched() ||
      this._probeState() !== 'idle' ||
      TIER_KEYS.some((key) => this._tiers[key]().length > 0)
    );
  });

  protected readonly canContinue = computed<boolean>(() => {
    if (this.probeChecking()) return false;
    const next = STEP_ORDER[this.stepIndex() + 1];
    return next !== undefined && this.canVisitStep(next);
  });

  protected readonly commitBusy = computed<boolean>(
    () => this.commitState() === 'saving',
  );

  /** Leaving the Pi editor during a save would lose the result of the save. */
  protected readonly piSaving = computed<boolean>(
    () => this.piEditor()?.saving() ?? false,
  );

  constructor() {
    // A settled external state newer than a waiter's request answers that waiter.
    effect(() => {
      const auth = this.externalAuth();
      if (auth.signInState === 'in-flight') return;
      untracked(() => {
        for (const waiter of [...this._cliCheckWaiters]) {
          if (waiter.before !== auth)
            this.settleCliCheck(waiter, auth.signInState === 'signed-in');
        }
      });
    });
    let appliedSetup: unknown = null;
    effect(() => {
      const setup = this.initialSetup();
      if (
        !setup ||
        setup === appliedSetup ||
        setup.providerId !== this.selectionId()
      )
        return;
      appliedSetup = setup;
      if (setup.customName && setup.customProtocol) {
        this._selection.set({ kind: 'custom' });
        this._customId.set(setup.providerId);
        this._customName.set(setup.customName);
        this._customProtocol.set(setup.customProtocol);
      }
      this._loadedBaseUrl.set(
        setup.baseUrl ?? this.selectedEntry()?.baseUrl ?? '',
      );
      if (!this._baseUrlTouched())
        this._baseUrlDraft.set(this._loadedBaseUrl() ?? '');
      this._tierSnapshot.set({
        everyday: setup.tiers.sonnet,
        complex: setup.tiers.opus,
        fast: setup.tiers.haiku,
      });
      this._tiers.everyday.set(setup.tiers.sonnet ?? '');
      this._tiers.complex.set(setup.tiers.opus ?? '');
      this._tiers.fast.set(setup.tiers.haiku ?? '');
    });
    // Reset on close; deep-link preselect on open, without displaying the step.
    effect(() => {
      const open = this.open();
      if (!open) {
        this.resetDraft();
        return;
      }
      const deepLink = this.deepLinkProviderId();
      if (
        deepLink === 'ptah-pi' &&
        (!this.piSettingsAvailable() ||
          !this.offeredProviderSessionIds().includes(deepLink))
      )
        return;
      if (deepLink && !this._selection()) {
        const entry = getAnthropicProvider(deepLink);
        if (entry || deepLink === 'anthropic') {
          this.applySelection({ kind: 'registry', id: deepLink });
        }
      }
    });

    // A reservation refresh can change the ID while the user is already past Verify.
    effect(() => {
      const step = this._step();
      if (
        (step === 'models' || step === 'scope') &&
        !this.commitBusy() &&
        this.commitState() !== 'saved' &&
        this._probeState() === 'verified' &&
        this.probeState() === 'idle'
      ) {
        this.goToStep('verify');
      }
    });

    // Clear the in-memory secret once the host confirmed the commit.
    effect(() => {
      if (this.commitState() === 'saved') {
        if (this._apiKeyDraft().trim() || this.usesStoredKey())
          this._committedKey.set(true);
        this._apiKeyDraft.set('');
        this._showApiKey.set(false);
        this._replacingKey.set(false);
      }
    });

    // Announce a failure exactly once and move focus to its heading. The
    // heading renders in the same cycle as the state change, so the focus
    // waits for the microtask after the render.
    effect(() => {
      const state = this._probeState();
      if (state !== 'failed') return;
      queueMicrotask(() => {
        const heading = this.failureHeading();
        if (!heading) return;
        heading.nativeElement.focus();
      });
    });

    // Focus management on step navigation and credential/provider changes.
    effect(() => {
      if (!this.open()) return;
      void this._step();
      void this.authMode();
      void this._credentialModeSwitch();
      void this._providerChangeReview();
      queueMicrotask(() => {
        const target = this._providerChangeReview()
          ? this.providerChangeHeading()?.nativeElement
          : this._step() === 'credential' && this._credentialModeSwitch()
            ? ((this.authMode() === 'apiKey'
                ? this.signInModeToggle()?.nativeElement
                : this.apiKeyModeToggle()?.nativeElement) ??
              this.stepHeading()?.nativeElement)
            : this.stepHeading()?.nativeElement;
        if (target && document.activeElement !== target) target.focus();
      });
    });
  }

  ngOnDestroy(): void {
    this.invalidateVerification();
    for (const waiter of [...this._cliCheckWaiters])
      this.settleCliCheck(waiter, false);
  }

  private settleCliCheck(
    waiter: CliSignInCheckWaiter,
    signedIn: boolean,
  ): void {
    if (!this._cliCheckWaiters.delete(waiter)) return;
    clearTimeout(waiter.timer);
    this.cliCheckPending.set(this._cliCheckWaiters.size > 0);
    waiter.resolve(signedIn);
  }

  // ------------------------------------------------------------ step machine

  protected readonly canVisitStep = (target: WizardStepId): boolean => {
    const index = STEP_ORDER.indexOf(target);
    if (index < 0) return false;
    if (index === 0) return true;
    if (!this.selectionValid()) return false;
    if (index >= 2 && !this.credentialReady()) return false;
    if (index >= 3 && this.probeState() !== 'verified') return false;
    if (index >= 4 && !this.modelsValid()) return false;
    return true;
  };

  protected goToStep(target: WizardStepId): void {
    if (this.probeChecking() || this.commitBusy() || this.piSaving()) return;
    if (!this.canVisitStep(target)) return;
    if (target === 'scope') this.applyScopeDefaults();
    if (target !== this._step()) {
      if (this._step() === 'credential') {
        // Angular owns the class-based step leave, including zero-duration exits.
        // Hide its controls before the old and new switch cases overlap.
        const panel =
          this.hostElement().nativeElement.querySelector<HTMLElement>(
            '[data-testid="wizard-step-credential"]:not([inert])',
          );
        panel?.setAttribute('inert', '');
        panel?.setAttribute('aria-hidden', 'true');
      }
      this._credentialModeSwitch.set(false);
    }
    this._step.set(target);
  }

  protected goForward(): void {
    const next = STEP_ORDER[this.stepIndex() + 1];
    if (next !== undefined) this.goToStep(next);
  }

  protected goBack(): void {
    const previous = STEP_ORDER[this.stepIndex() - 1];
    if (previous !== undefined) this.goToStep(previous);
  }

  // ----------------------------------------------------------- provider step

  protected onSearchInput(event: Event): void {
    const search = this.providerSearch()?.nativeElement;
    const focusedProvider =
      search?.ownerDocument.activeElement?.closest<HTMLElement>(
        '[data-provider]',
      )?.dataset['provider'];
    this._search.set((event.target as HTMLInputElement).value);
    if (
      focusedProvider &&
      !this.providerOptions().some((option) => option.id === focusedProvider)
    ) {
      search?.focus();
    }
  }

  protected onClearSearch(): void {
    this._search.set('');
    this.providerSearch()?.nativeElement.focus();
  }

  protected onRetryConnections(event: MouseEvent): void {
    const search = this.providerSearch()?.nativeElement;
    if (search && event.currentTarget === search.ownerDocument.activeElement) {
      search.focus();
    }
    this.retryConnectionsRequested.emit();
  }

  protected onSelectProvider(event: Event, id: string): void {
    if (this.probeChecking()) return;
    const radio = event.target as HTMLInputElement;
    if (this.selectionId() === id) {
      radio.checked = true;
      return;
    }
    if (this.hasLaterDrafts()) {
      this._pendingSelection.set({ kind: 'registry', id });
      this._providerChangeReview.set(true);
      radio.checked = false;
      return;
    }
    this.applySelection({ kind: 'registry', id });
  }

  protected onSelectCustom(event: Event): void {
    if (this.probeChecking()) return;
    const radio = event.target as HTMLInputElement;
    if (this.isCustomSelected()) {
      radio.checked = true;
      return;
    }
    if (this.hasLaterDrafts()) {
      this._pendingSelection.set({ kind: 'custom' });
      this._providerChangeReview.set(true);
      radio.checked = false;
      return;
    }
    this.applySelection({ kind: 'custom' });
  }

  protected onCustomNameInput(event: Event): void {
    this._customName.set((event.target as HTMLInputElement).value);
  }

  protected onProtocolSelect(protocol: 'openai' | 'anthropic'): void {
    this._customProtocol.set(protocol);
  }

  protected confirmProviderChange(): void {
    const pending = this._pendingSelection();
    this._providerChangeReview.set(false);
    this._pendingSelection.set(null);
    if (pending) this.applySelection(pending);
  }

  protected cancelProviderChange(): void {
    this._providerChangeReview.set(false);
    this._pendingSelection.set(null);
    // Restore the selected radio: the browser set the clicked one, and the
    // unchanged [checked] binding values do not re-apply on their own.
    const radios =
      this.hostElement().nativeElement.querySelectorAll<HTMLInputElement>(
        'input[type="radio"][name="wizard-provider"]',
      );
    for (const radio of radios) {
      radio.checked = radio.value === this.selectionId();
    }
  }

  private applySelection(selection: WizardSelection): void {
    this._selection.set(selection);
    this.providerChanged.emit(
      selection.kind === 'registry' ? selection.id : '',
    );
    this._customName.set('');
    this._customId.set('');
    this.customDraftToken.set(Symbol());
    this._customProtocol.set(null);
    this._apiKeyDraft.set('');
    this._showApiKey.set(false);
    this._replacingKey.set(false);
    this._useKeyInstead.set(false);
    this._baseUrlTouched.set(false);
    this._baseUrlDraft.set(this.selectedEntry()?.baseUrl ?? '');
    this._loadedBaseUrl.set(null);
    this._probeState.set('idle');
    this._probeResult.set(null);
    this._probeId.set(null);
    this.probeSettled = true;
    this._probeStartedAt.set(null);
    for (const key of TIER_KEYS) this._tiers[key].set('');
    this._tierSnapshot.set({ everyday: null, complex: null, fast: null });
    this._saveTo.set('app');
    this._activation.set('connect-only');
    this._scopeTouched.set(false);
  }

  // ---------------------------------------------------------- credential step

  protected onApiKeyInput(event: Event): void {
    this._apiKeyDraft.set((event.target as HTMLInputElement).value);
    this.invalidateVerification();
  }

  protected toggleKeyVisibility(): void {
    this._showApiKey.update((visible) => !visible);
  }

  protected onReplaceKey(): void {
    this._replacingKey.set(true);
    this.invalidateVerification();
  }

  protected onBaseUrlInput(event: Event): void {
    this._baseUrlDraft.set((event.target as HTMLInputElement).value);
    this._baseUrlTouched.set(true);
    this.invalidateVerification();
  }

  /**
   * Switches an `apiKeyFallback` provider between its sign-in and its stored-key path. Each path checks
   * its own credential, so a check of the other one no longer counts; a typed key is dropped.
   */
  protected setUseKeyInstead(useKey: boolean): void {
    if (!this.keyFallbackAvailable() || this._useKeyInstead() === useKey)
      return;
    if (this._step() === 'credential') {
      this.markLeavingCredentialModePanel();
      this._credentialModeSwitch.set(true);
    }
    this._useKeyInstead.set(useKey);
    this._apiKeyDraft.set('');
    this._showApiKey.set(false);
    this._replacingKey.set(false);
    this.invalidateVerification();
  }

  protected emitExternalAction(
    action: WizardExternalAction,
    silent = false,
  ): void {
    this.externalActionRequested.emit({
      providerId: this.verifyProviderId(),
      action,
      ...(silent ? { silent: true as const } : {}),
    });
  }

  /** Key, method, or URL change invalidates prior verification and probes. */
  private invalidateVerification(): void {
    const wasChecking = this.probeChecking();
    const probeId = this._probeId();
    this._probeState.set('idle');
    this._probeResult.set(null);
    this._probeId.set(null);
    this.probeSettled = true;
    this._probeStartedAt.set(null);
    if (wasChecking && probeId) {
      // degradation-audit: reported - logged at debug here; the invalidated probe is already settled
      // locally, so a late cancel failure cannot restore it.
      void this.cancelDraftVerification()({ probeId }).catch((error: unknown) =>
        this.logger.debug('ProviderSetupWizard', 'Draft probe cancel failed', {
          errorName: error instanceof Error ? error.name : typeof error,
        }),
      );
    }
  }

  // --------------------------------------------------------------- verify step

  protected startProbe(): void {
    if (this.probeChecking() || !this.credentialReady()) return;
    const probeId = `draft-probe-${(PROBE_COUNTER += 1)}`;
    this._probeId.set(probeId);
    this._probeState.set('checking');
    this._probeResult.set(null);
    this.probeSettled = false;
    this._probeStartedAt.set(Date.now());

    const params = this.buildProbeParams(probeId);
    this.probedProviderId.set(params.providerId);
    void this.verifyDraftConnection()(params)
      .then((result) => {
        if (this.probeSettled || result.probeId !== this._probeId()) return;
        this._probeStartedAt.set(null);
        this._probeResult.set(result);
        this.probeSettled = true;
        this._probeState.set(
          result.outcome === 'verified'
            ? 'verified'
            : result.outcome === 'cancelled'
              ? 'cancelled'
              : 'failed',
        );
      })
      .catch(() => {
        if (this.probeSettled || this._probeId() !== probeId) return;
        this._probeStartedAt.set(null);
        this.probeSettled = true;
        this._probeResult.set({
          probeId,
          outcome: 'failed',
          reason: 'unclassified',
          detail: null,
          latencyMs: null,
          modelUsed: null,
          checkedAt: new Date().toISOString(),
        });
        this._probeState.set('failed');
      });
  }

  /** Manage / Edit: verify the key the host already stores, without re-entry. */
  protected verifyStoredKey(): void {
    if (!this.usesStoredKey() || this.probeChecking()) return;
    this.goToStep('verify');
    if (this._step() === 'verify') this.startProbe();
  }

  protected onCancelProbe(): void {
    const probeId = this._probeId();
    if (!probeId || !this.probeChecking()) return;
    void this.cancelDraftVerification()({ probeId })
      .then((result) => {
        if (
          result.cancelled &&
          this._probeState() === 'checking' &&
          this._probeId() === probeId
        ) {
          this._probeStartedAt.set(null);
          this.probeSettled = true;
          this._probeResult.set(null);
          this._probeState.set('cancelled');
        }
      })
      .catch(() => {
        if (this._probeState() === 'checking' && this._probeId() === probeId) {
          this._probeStartedAt.set(null);
          this.probeSettled = true;
          this._probeResult.set({
            probeId,
            outcome: 'failed',
            reason: 'unclassified',
            detail: null,
            latencyMs: null,
            modelUsed: null,
            checkedAt: new Date().toISOString(),
          });
          this._probeState.set('failed');
        }
      });
  }

  private buildProbeParams(probeId: string): AuthVerifyDraftConnectionParams {
    const mode = this.authMode();
    const params: AuthVerifyDraftConnectionParams = {
      probeId,
      providerId: this.verifyProviderId(),
      authMode: mode,
    };
    const key = this._apiKeyDraft().trim();
    if (
      key.length > 0 &&
      (mode === 'apiKey' || mode === 'custom' || this.supportsOptionalKey())
    ) {
      params.credential = { kind: 'apiKey', value: key };
    } else if (this.usesStoredKey()) {
      // The host reads the stored key itself; no secret crosses the boundary.
      params.credential = { kind: 'stored' };
    }
    if (
      mode === 'local-native' ||
      mode === 'local-proxy' ||
      mode === 'custom'
    ) {
      params.baseUrl = this._baseUrlDraft().trim();
    }
    params.timeoutMs = this.probeTimeoutMs();
    return params;
  }

  protected verifyProviderId(): string {
    const selection = this._selection();
    if (selection?.kind === 'custom') {
      const createdId = this.setup.createdCustomId(this.customDraftToken());
      if (createdId) return createdId;
      const generated =
        this._customId() ||
        this._customName()
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '');
      if (this._customId()) return generated;
      const taken = (id: string) =>
        isBuiltInProviderId(id) ||
        isNativeApiKeySlot(id) ||
        this.reservedCustomIds().has(id) ||
        this.connectedProviderIds().has(id);
      if (!taken(generated)) return generated;
      let suffix = 2;
      while (taken(`${generated}-${suffix}`)) suffix++;
      return `${generated}-${suffix}`;
    }
    return this.selectionId();
  }

  // -------------------------------------------------------------- models step

  protected onTierChange(
    key: WizardTierKey,
    selection: ProviderModelSelection,
  ): void {
    this._tiers[key].set(selection.model);
  }

  protected useProviderDefaults(): void {
    for (const key of TIER_KEYS) this._tiers[key].set('');
  }

  // --------------------------------------------------------------- scope step

  protected onActivationChange(activation: WizardActivation): void {
    this._activation.set(activation);
    this._scopeTouched.set(true);
  }

  protected onSaveToChange(scope: SettingScope): void {
    const target = this.saveTargetOptions().find(
      (option) => option.scope === scope,
    );
    if (!target || target.disabled) return;
    this._saveTo.set(scope);
    this._scopeTouched.set(true);
  }

  private applyScopeDefaults(): void {
    if (this._scopeTouched()) return;
    const targets = this.supportedSaveTargets();
    const defaultTarget = targets.includes('app')
      ? 'app'
      : (targets[0] ?? 'app');
    this._saveTo.set(defaultTarget);
    this._activation.set(
      this.verifyProviderId() === 'anthropic' || this.mainRouteExists()
        ? 'connect-only'
        : 'use-main-agent',
    );
  }

  protected onCommit(): void {
    if (this.commitBusy() || !this.modelsValid() || this.contextChanged())
      return;
    this.commitRequested.emit(this.buildCommit());
  }

  protected onDone(): void {
    this.closed.emit();
  }

  private buildCommit(): ProviderWizardCommit {
    const selection = this._selection();
    const mode = this.authMode();
    const key = this._apiKeyDraft().trim();
    const isCustom = selection?.kind === 'custom';
    const needsBaseUrl =
      mode === 'local-native' || mode === 'local-proxy' || mode === 'custom';
    const result = this._probeResult();
    return {
      providerId: this.verifyProviderId(),
      displayName: this.displayName(),
      authMode: mode,
      customName: isCustom ? this._customName().trim() : null,
      ...(isCustom
        ? {
            customDraftToken: this.customDraftToken(),
            customIntent: this._customId()
              ? ('edit' as const)
              : ('create' as const),
          }
        : {}),
      customProtocol: isCustom ? this._customProtocol() : null,
      credential: key.length > 0 ? { kind: 'apiKey', value: key } : null,
      existingKeyReused: this.usesStoredKey(),
      baseUrl:
        needsBaseUrl &&
        (this._baseUrlTouched() || this._loadedBaseUrl() === null)
          ? this._baseUrlDraft().trim()
          : null,
      verified:
        result !== null && this.probeState() === 'verified'
          ? {
              probeId: result.probeId,
              checkedAt: result.checkedAt,
              latencyMs: result.latencyMs,
              modelUsed: result.modelUsed,
            }
          : null,
      tiers: this.tiersApply()
        ? {
            everyday: this._tiers.everyday(),
            complex: this._tiers.complex(),
            fast: this._tiers.fast(),
          }
        : { everyday: '', complex: '', fast: '' },
      tierSnapshot: { ...this._tierSnapshot() },
      editedTiers: this.editedTiers(),
      saveTo: this._saveTo(),
      activation: this._activation(),
    };
  }

  // ------------------------------------------------------- drawer and discard

  /** Drawer close, backdrop, Escape, and the Cancel button all land here. */
  protected requestWizardClose(signInProvider: string | null = null): void {
    if (this.commitBusy() || this.piSaving()) return;
    if (this.editingPi()) {
      this.closed.emit();
      return;
    }
    if (this.probeChecking()) {
      // A close during the check cancels the probe first; the user stays on
      // Verify and can close again once the check is no longer in flight.
      this.onCancelProbe();
      return;
    }
    if (
      this.hasUserDraft() ||
      (signInProvider !== null && this._search().length > 0)
    ) {
      const cancel = this.cancelButton()?.nativeElement;
      const panel = cancel?.closest('[role="dialog"]');
      if (cancel && !panel?.contains(cancel.ownerDocument.activeElement))
        cancel.focus();
      this.pendingSignInProvider = signInProvider;
      this._closeReview.set(true);
      return;
    }
    this.finishWizardClose(signInProvider);
  }

  protected onKeepEditing(): void {
    this.pendingSignInProvider = null;
    this._closeReview.set(false);
  }

  protected onDiscard(): void {
    const signInProvider = this.pendingSignInProvider;
    this.onKeepEditing();
    this._apiKeyDraft.set('');
    this._showApiKey.set(false);
    this._replacingKey.set(false);
    this.finishWizardClose(signInProvider);
  }

  private finishWizardClose(signInProvider: string | null): void {
    if (signInProvider !== null) this.signInShortcut.emit(signInProvider);
    else this.closed.emit();
  }

  // ------------------------------------------------------------------ helpers

  private resetDraft(): void {
    this._committedKey.set(false);
    this._probeStartedAt.set(null);
    this._credentialModeSwitch.set(false);
    this._step.set('provider');
    this._selection.set(null);
    this._search.set('');
    this._customName.set('');
    this._customId.set('');
    this.customDraftToken.set(Symbol());
    this._customProtocol.set(null);
    this._apiKeyDraft.set('');
    this._showApiKey.set(false);
    this._replacingKey.set(false);
    this._useKeyInstead.set(false);
    this._baseUrlDraft.set('');
    this._baseUrlTouched.set(false);
    this._loadedBaseUrl.set(null);
    this._probeState.set('idle');
    this._probeResult.set(null);
    this._probeId.set(null);
    this.probeSettled = true;
    for (const key of TIER_KEYS) this._tiers[key].set('');
    this._tierSnapshot.set({ everyday: null, complex: null, fast: null });
    this._saveTo.set('app');
    this._activation.set('connect-only');
    this._scopeTouched.set(false);
    this._providerChangeReview.set(false);
    this._pendingSelection.set(null);
    this.onKeepEditing();
  }
}
