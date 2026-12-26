import { CONNECTION_DISPLAY_NAMES } from '@ptah-extension/shared';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  AlertTriangle,
  Copy,
  Eye,
  EyeOff,
  LucideAngularModule,
} from 'lucide-angular';
import {
  CLAUDE_CODE_NPM_INSTALL_COMMAND,
  CLAUDE_CODE_SIGN_IN_COMMAND,
  CodexSignInService,
  LoggingService,
  type ProvidersConnection,
  type ProvidersConnectionDraft,
} from '@ptah-extension/core';
import {
  getAnthropicProvider,
  isProviderSessionProviderId,
  type AuthCancelDraftVerificationParams,
  type AuthCancelDraftVerificationResult,
  type AuthVerifyDraftConnectionParams,
  type AuthVerifyDraftConnectionResult,
  type ProbeFailureReason,
} from '@ptah-extension/shared';
import { CodexSignInBlockComponent } from './codex-sign-in-block.component';
import { CodexApiKeyBlockComponent } from './codex-api-key-block.component';
import { SiblingKeyHintComponent } from '../sibling-key-hint.component';
import { GeminiApiKeyBlockComponent } from './gemini-api-key-block.component';
import { CodexAgentBehaviorComponent } from './codex-agent-behavior.component';
import { cliLoginName, type ConnectionKind } from './connection-kind';
import type { DrawerWriteOutcome } from './drawer-write';
import { KEY_UNREADABLE_TEXT } from '../provider-connection-card.state';
import { SettingsBusyDisabledDirective } from '../../feedback/busy-disabled.directive';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { commitToast } from '../../feedback/settings-commit-toast';
import {
  PtahButtonDirective,
  PtahIconButtonDirective,
  PtahFieldComponent,
  PtahInputDirective,
} from '@ptah-extension/ui';

export type VerifyDraftFn = (
  params: AuthVerifyDraftConnectionParams,
) => Promise<AuthVerifyDraftConnectionResult>;
export type CancelDraftFn = (
  params: AuthCancelDraftVerificationParams,
) => Promise<AuthCancelDraftVerificationResult>;

/** A verified replacement key. The key lives only in this event and the draft built from it. */
export interface ReplaceKeyRequest {
  readonly key: string;
  readonly probeId: string;
  readonly activeMainAgent?: boolean;
}

/** The outcome of this tab's own last write (see `runDrawerWrite`): an earlier save never shows here. */
export type CredentialsCommit = DrawerWriteOutcome;

/**
 * The drawer-started sign-in for this connection (Open login / Check again). `loading` while the host
 * RPC runs, `error` when it failed (fixed copy, never the host text), `message` once it settled.
 */
export interface CredentialsExternalAuth {
  readonly status: 'idle' | 'loading' | 'error';
  readonly message: string | null;
}

/** Stored main-agent tiers from `state.connectionSetup()`; the Replace draft keeps them unchanged. */
export interface CredentialsSetup {
  readonly baseUrl: string | null;
  readonly tiers: {
    readonly sonnet: string | null;
    readonly opus: string | null;
    readonly haiku: string | null;
  };
}

export type CredentialsExternalAction =
  'sign-in' | 'sign-in-cancel' | 'cli-check';

/** A sign-in connection that also takes a stored key (`apiKeyFallback`) stores and checks that key as an API key. */
function keyAuthMode(
  connection: ProvidersConnection,
): ProvidersConnectionDraft['authMode'] {
  if (connection.custom || connection.authMode === 'custom') return 'apiKey';
  return getAnthropicProvider(connection.id)?.apiKeyFallback
    ? 'apiKey'
    : connection.authMode;
}

/**
 * The `connectProvider` draft for a verified Replace (plan :645-652). It writes the credential only:
 * - no tier edits (`editedTiers: []`, the stored tiers go in as-is so the models check passes);
 * - a custom entry goes in as a key write, so its metadata is not rewritten (Advanced owns it);
 * - `anthropic` uses the direct secret slot without changing the main-agent route.
 */
export function replaceKeyDraft(
  connection: ProvidersConnection,
  request: ReplaceKeyRequest,
  setup: CredentialsSetup | null,
): ProvidersConnectionDraft {
  const tiers = {
    everyday: setup?.tiers.sonnet ?? '',
    complex: setup?.tiers.opus ?? '',
    fast: setup?.tiers.haiku ?? '',
  };
  return {
    providerId: connection.id,
    displayName: connection.name,
    authMode: keyAuthMode(connection),
    customName: null,
    customProtocol: null,
    credential: { kind: 'apiKey', value: request.key },
    baseUrl: null,
    verified: { probeId: request.probeId },
    tiers,
    tierSnapshot: {
      everyday: setup?.tiers.sonnet ?? null,
      complex: setup?.tiers.opus ?? null,
      fast: setup?.tiers.haiku ?? null,
    },
    editedTiers: [],
    saveTo: 'global',
    activation:
      connection.id === 'anthropic' && request.activeMainAgent
        ? 'use-main-agent'
        : 'connect-only',
  };
}

/** Fixed copy per reason. The host's `detail` is never rendered here. */
const PROBE_FAILURE_COPY: Readonly<Record<ProbeFailureReason, string>> = {
  'credential-rejected': 'The provider rejected this key.',
  'permission-denied':
    'This account cannot use the requested service or model.',
  unreachable: 'Could not reach the provider. Check the connection and retry.',
  timeout: 'The provider did not answer in time. Retry.',
  'rate-limited': 'The provider is rate-limiting requests. Retry in a moment.',
  'quota-exhausted': 'This account has no available quota for the check.',
  'model-unavailable':
    'The model used for the check is not available on this connection.',
  cancelled: 'Check cancelled.',
  unclassified: 'The check failed. Retry.',
  'no-stored-credential': 'No key saved.',
  'stored-credential-mismatch': 'The saved key does not match this endpoint.',
};

type ProbeState = 'idle' | 'checking' | 'verified' | 'failed';
let PROBE_COUNTER = 0;

function probeResultText(result: AuthVerifyDraftConnectionResult): string {
  const latency =
    result.latencyMs !== null && result.latencyMs !== undefined
      ? ` (${result.latencyMs}ms)`
      : '';
  return result.outcome === 'verified'
    ? `Key verified${latency}. Save it to replace the saved key.`
    : `Check failed${latency}: ${PROBE_FAILURE_COPY[result.reason ?? 'unclassified'] ?? PROBE_FAILURE_COPY.unclassified} Nothing was saved.`;
}

/**
 * Drawer tab "Credentials" (design-spec §2.3, plan :645-658). What it holds depends on the connection:
 * - api-key / custom: the host's masked hint ("•••• 8f21", Batch 28d) or a fixed mask, Replace (verify, then
 *   save), Delete key;
 * - OpenAI Codex: login state and Open login;
 * - claude-cli: the sign-in (`claude`) and npm install commands with Copy, both from the core constants;
 * - local: "no key needed".
 * - gemini-api and codex-api: each native key editor owns its writes independently of generic provider setup.
 */
@Component({
  selector: 'ptah-connection-credentials-tab',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    SettingsBusyDisabledDirective,
    LucideAngularModule,
    NgTemplateOutlet,
    CodexSignInBlockComponent,
    CodexApiKeyBlockComponent,
    GeminiApiKeyBlockComponent,
    SiblingKeyHintComponent,
    CodexAgentBehaviorComponent,
    PtahButtonDirective,
    PtahIconButtonDirective,
    PtahFieldComponent,
    PtahInputDirective,
  ],
  template: `
    <div class="space-y-4 text-sm" data-testid="connection-credentials">
      @switch (view()) {
        @case ('codex-api') {
          <ptah-codex-api-key-block />
          <p class="text-xs text-base-content-muted">
            Agent behavior and sandbox: edited on
            {{ names['openai-codex'] }}.&ngsp;
            <button
              type="button"
              ptahButton
              variant="link"
              size="xs"
              noPadding
              (click)="openSiblingRequested.emit('openai-codex')"
              data-testid="credentials-open-subscription"
            >
              Open {{ names['openai-codex'] }}
            </button>
          </p>
        }
        @case ('gemini-api') {
          <ptah-gemini-api-key-block />
          <div
            class="flex flex-wrap items-center gap-[var(--ptah-gap-controls)]"
          >
            @if (helpUrl(); as url) {
              <a
                class="link text-xs text-info"
                [href]="url"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="credentials-get-key"
                >Get a Gemini API key</a
              >
            }
            <button
              type="button"
              ptahButton
              variant="link"
              size="xs"
              noPadding
              class="compact:!min-h-11"
              (click)="openSiblingRequested.emit('antigravity-cli')"
              aria-label="Open {{ names['antigravity-cli'] }} connection"
            >
              Open {{ names['antigravity-cli'] }}
            </button>
          </div>
        }
        @case ('provider-session') {
          <!-- A provider session signs in through its own CLI; Ptah stores no credential. -->
          <div
            class="space-y-[var(--ptah-gap-controls)] rounded border border-base-300 bg-base-200 p-[var(--ptah-space-3)]"
            data-testid="credentials-provider-session"
          >
            <p class="font-semibold text-base-content">CLI sign-in session</p>
            <p
              class="flex items-center gap-[var(--ptah-gap-inline)] text-xs text-base-content"
              data-testid="credentials-provider-session-state"
            >
              <span
                class="h-2 w-2 rounded-full"
                [class.bg-success]="connection().configured"
                [class.bg-warning]="!connection().configured"
                aria-hidden="true"
              ></span>
              {{
                connection().configured
                  ? connection().name + ' is signed in on this machine.'
                  : connection().name +
                    ' is not ready. Install it or sign in, then choose Check again.'
              }}
            </p>
            <p class="text-xs text-base-content-muted">
              Sign-in is managed by the {{ loginName() }}. It runs as a chat and
              agent runtime only.
            </p>
            @if (
              !connection().configured && connection().id === 'copilot-cli'
            ) {
              <p class="text-xs text-base-content-muted">
                Install the Copilot CLI, launch <code>copilot</code> in a
                terminal, and run <code>/login</code>.
              </p>
            }
            <button
              type="button"
              ptahButton
              [busy]="busy() || externalBusy()"
              (click)="externalActionRequested.emit('cli-check')"
              data-testid="credentials-provider-session-check"
            >
              {{ externalBusy() ? 'Checking…' : 'Check again' }}
            </button>
          </div>
          @if (connection().id === 'antigravity-cli' && !showingSiblingHint()) {
            <ptah-sibling-key-hint
              variant="pointer"
              [providerLabel]="names['gemini-api']"
              targetId="gemini-api"
              class="rounded border border-base-300 bg-base-200 p-[var(--ptah-card-padding-sm)]"
              (openRequested)="openSiblingRequested.emit('gemini-api')"
            />
          }
        }
        @case ('cli') {
          <div
            class="space-y-2 rounded border border-base-300 bg-base-200 p-3"
            data-testid="credentials-cli"
          >
            <p class="font-semibold text-base-content">CLI sign-in session</p>
            <p
              class="flex items-center gap-1.5 text-xs text-base-content"
              data-testid="credentials-cli-detected"
            >
              <span
                [class]="
                  connection().configured
                    ? 'h-2 w-2 rounded-full bg-success'
                    : 'h-2 w-2 rounded-full bg-warning'
                "
                aria-hidden="true"
              ></span>
              {{
                connection().configured
                  ? 'Claude CLI detected on this machine.'
                  : 'Claude CLI not found. Install it, then choose Check again.'
              }}
            </p>
            <p class="text-xs text-base-content-muted">
              Works with Claude Max, Pro and Team plans.
            </p>
            @for (command of commands; track command.text) {
              <div
                class="flex items-center justify-between gap-2 rounded border border-base-300 bg-base-100 px-2 py-1"
              >
                <code class="font-mono text-xs text-base-content">{{
                  command.text
                }}</code>
                <button
                  type="button"
                  ptahButton
                  variant="ghost"
                  size="xs"
                  (click)="copy(command.text)"
                  [attr.aria-label]="'Copy ' + command.label"
                  [attr.data-testid]="'credentials-copy-' + command.id"
                >
                  <lucide-angular
                    [img]="CopyIcon"
                    class="h-3 w-3"
                    aria-hidden="true"
                  />
                  Copy
                </button>
              </div>
            }
            <p class="text-xs text-base-content-muted">
              Run <code class="font-mono">{{ signInCommand }}</code> in your
              terminal and follow the browser prompts; if the CLI is missing,
              install it first.
            </p>
            <button
              type="button"
              ptahButton
              [busy]="busy() || externalBusy()"
              (click)="externalActionRequested.emit('cli-check')"
              data-testid="credentials-cli-check"
            >
              {{ externalBusy() ? 'Checking…' : 'Check again' }}
            </button>
          </div>
        }
        @case ('codex') {
          <div
            class="space-y-2 rounded border border-base-300 bg-base-200 p-3"
            data-testid="credentials-codex"
          >
            @let account = connection().codexHome?.homeAccount;
            @if (account === 'apiKey') {
              <p role="alert">
                This Codex home uses an API key. Sign in with ChatGPT to use
                your plan.
              </p>
            } @else if (account === 'signedOut') {
              <p class="font-semibold">Signed out</p>
              <p role="alert">Sign in with ChatGPT to use your plan.</p>
            } @else if (
              account === 'unknown' ||
              (!account && !connection().configured && !connection().tokenStale)
            ) {
              <p role="alert">
                Ptah could not read which account this Codex home uses. Retry
                before you sign in.
              </p>
              <button
                type="button"
                ptahButton
                (click)="keyRetryRequested.emit()"
              >
                Retry
              </button>
            } @else {
              <p
                class="flex items-center gap-1.5 font-semibold text-base-content"
              >
                <span
                  [class]="
                    connection().tokenStale
                      ? 'h-2 w-2 rounded-full bg-warning'
                      : 'h-2 w-2 rounded-full bg-success'
                  "
                  aria-hidden="true"
                ></span>
                {{
                  connection().tokenStale
                    ? 'Codex sign-in expired'
                    : 'Signed in with ChatGPT'
                }}
              </p>
              <p
                class="text-xs text-base-content-muted"
                data-testid="credentials-codex-copy"
              >
                {{
                  connection().tokenStale
                    ? 'Sign in with ChatGPT again.'
                    : 'Ptah reads the Codex CLI sign-in through the Codex App Server. Sign in with ChatGPT to switch or refresh the account.'
                }}
              </p>
            }
            <ptah-codex-sign-in-block
              #signInBlock
              layout="compact"
              connectionRole="chosen"
            />
            @if (codexRunning()) {
              <button
                type="button"
                ptahButton
                (click)="externalActionRequested.emit('sign-in-cancel')"
                data-testid="credentials-codex-cancel"
              >
                Cancel sign-in
              </button>
            } @else if (!signInBlock.selection()) {
              <button
                type="button"
                ptahButton
                [busy]="busy() || externalBusy()"
                (click)="externalActionRequested.emit('sign-in')"
                data-testid="credentials-open-login"
              >
                Sign in with ChatGPT
              </button>
            }
          </div>
          @if (!showingSiblingHint()) {
            <ptah-sibling-key-hint
              variant="pointer"
              [providerLabel]="names['codex-api']"
              targetId="codex-api"
              class="rounded border border-base-300 bg-base-200 p-[var(--ptah-card-padding-sm)]"
              (openRequested)="openSiblingRequested.emit('codex-api')"
            />
          }
          @defer (on viewport) {
            <ptah-codex-agent-behavior />
          } @placeholder {
            <div
              class="min-h-[2.75rem] border-b border-base-content/10"
              aria-busy="true"
              data-testid="codex-agent-behavior-placeholder"
            ></div>
          }
        }
        @case ('oauth') {
          <div
            class="space-y-2 rounded border border-base-300 bg-base-200 p-3"
            data-testid="credentials-oauth"
          >
            <p class="text-xs text-base-content">
              Signed in with your provider account. Sign in again to switch or
              refresh it.
            </p>
            <button
              type="button"
              ptahButton
              [busy]="busy() || externalBusy()"
              (click)="externalActionRequested.emit('sign-in')"
              data-testid="credentials-open-login"
            >
              {{ externalBusy() ? 'Waiting for sign-in…' : 'Sign in' }}
            </button>
          </div>
        }
        @case ('local') {
          <p
            class="rounded border border-base-300 bg-base-200 p-3 text-xs text-base-content"
            data-testid="credentials-local"
          >
            No key needed: this connection runs on a local server.
          </p>
          @if (connection().keyUnreadable) {
            <!-- M-6: an optional key may be stored but could not be read; never imply that no key is involved. -->
            <div
              class="flex flex-wrap items-center gap-2"
              data-testid="credentials-local-key-unreadable"
            >
              <!-- Literal arms, not a computed: the ui-class-audit proves a ternary of
                   string literals and counts any call as one dynamic use. -->
              <span
                [class]="
                  keyUnreadableInSubtitle()
                    ? 'flex items-center'
                    : 'flex min-w-0 flex-1 items-center gap-1.5 rounded border border-base-300 bg-base-200 px-3 py-1.5 text-xs text-base-content'
                "
              >
                <lucide-angular
                  [img]="AlertTriangleIcon"
                  class="h-3.5 w-3.5 shrink-0 text-warning"
                  aria-hidden="true"
                />
                @if (!keyUnreadableInSubtitle()) {
                  {{ keyUnreadableText }}
                }
              </span>
              <button
                type="button"
                ptahButton
                variant="link"
                noPadding
                size="xs"
                class="compact:!min-h-11"
                aria-label="Retry reading the saved key"
                (click)="keyRetryRequested.emit()"
                data-testid="credentials-local-key-unreadable-retry"
              >
                Retry
              </button>
            </div>
          }
        }
        @default {
          <ng-container [ngTemplateOutlet]="keyBlock" />
        }
      }

      @switch (externalAuth().status) {
        @case ('loading') {
          <p
            role="status"
            class="text-xs text-base-content-muted"
            data-testid="credentials-external-busy"
          >
            Waiting for the sign-in to finish…
          </p>
        }
        @case ('error') {
          <p
            role="alert"
            class="flex items-center gap-1.5 text-xs text-base-content"
            data-testid="credentials-external-error"
          >
            <span
              class="h-2 w-2 shrink-0 rounded-full bg-error"
              aria-hidden="true"
            ></span>
            Sign-in could not be checked. Retry.
          </p>
        }
        @default {
          @if (externalAuth().message; as message) {
            <p
              role="status"
              class="text-xs text-base-content"
              data-testid="credentials-external-message"
            >
              {{ message }}
            </p>
          }
        }
      }

      <!-- The stored-key block: the whole view of a key connection, and the optional fallback key of a
           sign-in connection that also takes one (apiKeyFallback). -->
      <ng-template #keyBlock>
        <div class="space-y-2" data-testid="credentials-key">
          <span
            class="block font-semibold text-base-content"
            id="credentials-key-label"
            >{{ keyFallback() ? 'Optional API key' : 'API key' }}</span
          >
          @if (keyFallback()) {
            <p
              class="text-xs text-base-content-muted"
              data-testid="credentials-fallback-key-copy"
            >
              Used only when the {{ connection().name }} CLI is not signed in.
            </p>
          }
          <div class="flex flex-wrap items-center gap-2">
            @if (connection().keyUnreadable) {
              <!-- M-6: the host could not read the key, so whether one is stored is unknown: never "No key saved". -->
              <span
                [class]="
                  keyUnreadableInSubtitle()
                    ? 'flex items-center'
                    : 'flex min-w-0 flex-1 items-center gap-1.5 rounded border border-base-300 bg-base-200 px-3 py-1.5 text-xs text-base-content'
                "
                aria-labelledby="credentials-key-label"
                data-testid="credentials-key-unreadable"
              >
                <lucide-angular
                  [img]="AlertTriangleIcon"
                  class="h-3.5 w-3.5 shrink-0 text-warning"
                  aria-hidden="true"
                />
                @if (!keyUnreadableInSubtitle()) {
                  {{ keyUnreadableText }}
                }
              </span>
              <button
                type="button"
                ptahButton
                variant="link"
                noPadding
                size="xs"
                class="compact:!min-h-11"
                aria-label="Retry reading the saved key"
                (click)="keyRetryRequested.emit()"
                data-testid="credentials-key-unreadable-retry"
              >
                Retry
              </button>
            } @else {
              <!-- The host's masked hint (bullets + last 4) when it sent one, else a fixed mask. Display only:
                   not selectable and never offered to a copy action. -->
              <span
                class="min-w-0 flex-1 select-none rounded border border-base-300 bg-base-200 px-3 py-1.5 font-mono text-xs text-base-content"
                aria-labelledby="credentials-key-label"
                data-testid="credentials-key-mask"
              >
                {{
                  connection().hasKey
                    ? (connection().keyHint ?? '••••••••••••••••')
                    : 'No key saved'
                }}
              </span>
            }
            @if (canReplace()) {
              <!-- An unreadable key can still be overwritten, so it reads Replace, not Add key. -->
              <button
                type="button"
                ptahButton
                [disabled]="busy() || replacing()"
                (click)="startReplace()"
                data-testid="credentials-replace"
              >
                {{
                  connection().hasKey || connection().keyUnreadable
                    ? 'Replace key'
                    : 'Add key'
                }}
              </button>
            }
            @if (connection().hasKey || connection().keyUnreadable) {
              <!-- An unreadable key can be deleted too: the delete does not need to read it. -->
              <button
                type="button"
                class="btn btn-outline btn-sm border-error text-base-content"
                [disabled]="
                  busy() ||
                  (connection().id === 'anthropic' && isActiveDriver())
                "
                (click)="confirming.set('delete')"
                data-testid="credentials-delete"
              >
                Remove key
              </button>
              @if (connection().id === 'anthropic' && isActiveDriver()) {
                <p
                  class="text-xs text-base-content-muted"
                  data-testid="credentials-delete-blocked"
                >
                  {{ names.anthropic }} is the main-agent route. Select another
                  main-agent route before you remove this key.
                </p>
              }
            }
          </div>
          @if (optionalKey()) {
            <p
              class="text-xs text-base-content-muted"
              data-testid="credentials-optional-key"
            >
              The key is optional. Without it, requests go through your
              signed-in local Ollama; with an ollama.com key, Ptah connects
              directly and can list models and prices.
            </p>
          }
          @if (helpUrl(); as url) {
            <a
              [href]="url"
              target="_blank"
              rel="noopener noreferrer"
              class="link link-hover inline-block text-xs text-base-content"
              data-testid="credentials-get-key"
              >Get a key →</a
            >
          }
        </div>

        @if (replacing()) {
          <div
            class="space-y-2 rounded border border-base-300 p-3"
            data-testid="credentials-replace-form"
          >
            <div class="relative">
              <ptah-field label="New key">
                <input
                  ptahInput
                  id="credentials-new-key"
                  [type]="keyVisible() ? 'text' : 'password'"
                  autocomplete="off"
                  spellcheck="false"
                  class="w-full pr-9 font-mono text-xs"
                  tone="mono"
                  [value]="keyDraft()"
                  (input)="onKeyInput($event)"
                  [attr.placeholder]="keyPlaceholder()"
                  data-testid="credentials-new-key"
                />
              </ptah-field>
              <span class="absolute right-1 top-1"
                ><button
                  type="button"
                  ptahIconButton
                  [label]="keyVisible() ? 'Hide API key' : 'Show API key'"
                  size="xs"
                  (click)="keyVisible.set(!keyVisible())"
                  [attr.aria-pressed]="keyVisible()"
                  data-testid="credentials-toggle-visibility"
                >
                  <lucide-angular
                    [img]="keyVisible() ? EyeOffIcon : EyeIcon"
                    class="h-3.5 w-3.5"
                    aria-hidden="true"
                  /></button
              ></span>
            </div>
            @if (connection().id === 'anthropic') {
              <p class="text-xs text-base-content-muted">
                {{
                  isActiveDriver()
                    ? "Saving updates the main agent's Claude API key and restarts running chat sessions."
                    : 'Saving updates the ' +
                      names.anthropic +
                      ' connection key. The main-agent route stays the same.'
                }}
              </p>
            }
            @if (setupMissing(); as missing) {
              <p
                class="text-xs text-base-content-muted"
                data-testid="credentials-setup-missing"
              >
                {{ missing }}
              </p>
            }
            <!-- The check's state gates Save, so it stays here; its result is also the page toast. -->
            <p
              role="status"
              class="flex items-center gap-1.5 text-xs text-base-content"
              data-testid="credentials-probe"
            >
              @if (probeState() !== 'idle') {
                <span [class]="probeDot()" aria-hidden="true"></span>
              }
              {{ probeText() }}
            </p>
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                ptahButton
                [busy]="probeState() === 'checking' || busy()"
                [disabled]="!keyDraft().trim()"
                (click)="verify()"
                data-testid="credentials-verify"
              >
                {{ probeState() === 'checking' ? 'Checking…' : 'Check key' }}
              </button>
              <button
                type="button"
                ptahButton
                variant="primary"
                [disabled]="!canSave()"
                (click)="save()"
                data-testid="credentials-save"
              >
                Save key
              </button>
              <button
                type="button"
                ptahButton
                variant="ghost"
                (click)="cancelReplace()"
                data-testid="credentials-cancel-replace"
              >
                Cancel
              </button>
            </div>
          </div>
        }

        @if (confirming() === 'delete') {
          <div
            role="group"
            aria-label="Confirm remove key"
            class="space-y-2 rounded border border-base-300 p-3"
            data-testid="credentials-delete-confirm"
          >
            <p class="text-xs text-base-content">
              Remove the saved key for {{ connection().name }} from this
              machine?
            </p>
            @if (isActiveDriver()) {
              <p
                class="flex items-center gap-1.5 text-xs text-base-content"
                data-testid="credentials-active-driver-warning"
              >
                <span
                  class="h-2 w-2 shrink-0 rounded-full bg-warning"
                  aria-hidden="true"
                ></span>
                {{ connection().name }} drives the main agent. New requests fail
                until a key is added.
              </p>
            }
            <div class="flex gap-2">
              <button
                type="button"
                class="btn btn-outline btn-sm border-error text-base-content"
                [ptahBusyDisabled]="busy()"
                (click)="confirmDelete()"
                data-testid="credentials-delete-confirm-button"
              >
                Remove key
              </button>
              <button
                type="button"
                ptahButton
                variant="ghost"
                (click)="confirming.set(null)"
              >
                Cancel
              </button>
            </div>
          </div>
        }

        <div
          class="flex items-center justify-between gap-3 rounded border border-base-300 bg-base-200 p-2.5 text-xs"
        >
          <span class="text-base-content-muted">Storage</span>
          <span class="text-base-content">Encrypted on this machine</span>
        </div>
      </ng-template>
    </div>
  `,
})
export class CredentialsTabComponent {
  protected readonly loginName = computed(() =>
    cliLoginName(this.connection()),
  );
  protected readonly names = CONNECTION_DISPLAY_NAMES;
  readonly connection = input.required<ProvidersConnection>();
  readonly kind = input.required<ConnectionKind>();
  /** This connection drives the main agent now. */
  readonly isActiveDriver = input(false);
  /** A settings save is in flight: no write or check starts under it. */
  readonly saving = input(false);
  /** Stored endpoint and tiers (`state.connectionSetup()`); a custom key can be checked only with its endpoint. */
  readonly setup = input<CredentialsSetup | null>(null);
  /** The setup read failed: a Replace draft cannot carry the stored tiers. */
  readonly setupError = input(false);
  readonly commit = input<CredentialsCommit | null>(null);
  /** The drawer-started sign-in for this connection. */
  readonly externalAuth = input<CredentialsExternalAuth>({
    status: 'idle',
    message: null,
  });
  readonly verifyDraftConnection = input.required<VerifyDraftFn>();
  readonly cancelDraftVerification = input.required<CancelDraftFn>();
  /** The drawer renders the saved-key alert in place of the migration pointer. */
  readonly showingSiblingHint = input(false);
  /** The drawer header already states the generic key read failure. */
  readonly keyUnreadableInSubtitle = input(false);
  readonly openSiblingRequested = output<
    'gemini-api' | 'antigravity-cli' | 'codex-api' | 'openai-codex'
  >();
  readonly replaceKeyRequested = output<ReplaceKeyRequest>();
  readonly deleteKeyRequested = output<void>();
  readonly externalActionRequested = output<CredentialsExternalAction>();
  /** Retry on an unreadable stored key (M-6): the page re-reads the connections. */
  readonly keyRetryRequested = output<void>();

  protected readonly AlertTriangleIcon = AlertTriangle;
  protected readonly keyUnreadableText = KEY_UNREADABLE_TEXT;
  protected readonly CopyIcon = Copy;
  protected readonly EyeIcon = Eye;
  protected readonly EyeOffIcon = EyeOff;
  protected readonly commands = [
    {
      id: 'login',
      label: 'sign-in command',
      text: CLAUDE_CODE_SIGN_IN_COMMAND,
    },
    {
      id: 'install',
      label: 'install command',
      text: CLAUDE_CODE_NPM_INSTALL_COMMAND,
    },
  ] as const;
  protected readonly signInCommand = CLAUDE_CODE_SIGN_IN_COMMAND;

  protected readonly confirming = signal<'delete' | null>(null);
  protected readonly replacing = signal(false);
  /** The typed key. Cleared on save, cancel, connection change and destroy; never leaves except in `replaceKeyRequested`. */
  protected readonly keyDraft = signal('');
  protected readonly keyVisible = signal(false);
  protected readonly probeState = signal<ProbeState>('idle');
  protected readonly probeResult =
    signal<AuthVerifyDraftConnectionResult | null>(null);
  private readonly feedback = inject(SettingsSaveFeedbackService);
  private readonly codexSignIn = inject(CodexSignInService);
  private readonly logger = inject(LoggingService);
  protected readonly codexRunning = computed(() => {
    const status = this.codexSignIn.state()?.status;
    return (
      status === 'starting' ||
      status === 'running' ||
      status === 'awaiting-user'
    );
  });
  /** The outcome already said, so a re-render of the same one is not announced twice. */
  private announcedCommit: CredentialsCommit | null = null;
  /** The write this tab started, so its outcome is read from `commit` (D15: never "Saved" after a failure). */
  private readonly pendingWrite = signal<'replace' | 'delete' | null>(null);
  private probeId: string | null = null;
  private readonly connectionId = computed(() => this.connection().id);

  protected readonly view = computed(() => {
    const connection = this.connection();
    if (connection.id === 'gemini-api' || connection.id === 'codex-api')
      return connection.id;
    if (connection.id === 'openai-codex') return 'codex';
    if (isProviderSessionProviderId(connection.id)) return 'provider-session';
    switch (this.kind()) {
      case 'claude-cli':
        return 'cli';
      case 'oauth':
        return 'oauth';
      case 'local':
        return 'local';
      default:
        return 'key';
    }
  });
  private readonly registryEntry = computed(
    () => getAnthropicProvider(this.connection().id) ?? null,
  );
  protected readonly helpUrl = computed(() => {
    const url = this.registryEntry()?.helpUrl ?? '';
    return /^https:\/\//.test(url) ? url : null;
  });
  protected readonly optionalKey = computed(
    () => this.registryEntry()?.supportsOptionalApiKey === true,
  );
  /** A sign-in connection whose stored key is only a fallback (`apiKeyFallback`). */
  protected readonly keyFallback = computed(
    () => this.registryEntry()?.apiKeyFallback === true,
  );
  protected readonly keyPlaceholder = computed(() => {
    const prefix = this.registryEntry()?.keyPrefix ?? '';
    return prefix ? `Starts with ${prefix}` : 'Paste the new key';
  });
  protected readonly canReplace = computed(
    () => this.kind() !== 'custom' || !!this.setup()?.baseUrl,
  );
  protected readonly busy = computed(
    () => this.saving() || this.commit()?.status === 'saving',
  );
  /** A sign-in RPC for this connection is running: its triggers wait (one login at a time). */
  protected readonly externalBusy = computed(
    () => this.externalAuth().status === 'loading',
  );
  /**
   * A Replace draft carries the stored tiers unchanged (`replaceKeyDraft`), so it waits for them. Native
   * Claude API keys write no tiers. Without the read, Save stays disabled and the reason is shown.
   */
  protected readonly setupMissing = computed(() => {
    if (this.connection().id === 'anthropic' || this.setup()) return null;
    return this.setupError()
      ? 'Could not read the saved models for this connection, so the key cannot be saved yet. Close and reopen this panel to retry.'
      : 'Loading the saved models for this connection…';
  });
  protected readonly canSave = computed(
    () =>
      this.probeState() === 'verified' &&
      !!this.keyDraft().trim() &&
      !this.busy() &&
      this.probeResult()?.probeId === this.probeId &&
      this.setupMissing() === null,
  );
  /** The check's state stays inline: a `verified` result is what enables Save. */
  protected readonly probeText = computed(() => {
    const result = this.probeResult();
    switch (this.probeState()) {
      case 'checking':
        return 'Checking the key…';
      case 'idle':
        return 'Check the key before saving it.';
      default:
        return result ? probeResultText(result) : '';
    }
  });
  protected readonly probeDot = computed(
    () =>
      `h-2 w-2 shrink-0 rounded-full ${this.probeState() === 'verified' ? 'bg-success' : this.probeState() === 'failed' ? 'bg-error' : 'bg-base-content-muted'}`,
  );

  constructor() {
    // Another connection: nothing typed or confirmed for the previous one survives.
    // Keyed on the id: a refreshed connection object (same id) keeps the form.
    effect(() => {
      this.connectionId();
      untracked(() => this.resetReplace());
      untracked(() => {
        this.confirming.set(null);
        this.pendingWrite.set(null);
      });
    });
    // A saved Replace closes the form and drops the key.
    effect(() => {
      if (
        this.commit()?.status === 'saved' &&
        this.pendingWrite() === 'replace'
      )
        untracked(() => this.resetReplace());
    });
    // This tab's own write ends: its outcome is the page toast (D15: never "Saved" after a failure).
    effect(() => {
      const commit = this.commit(),
        write = this.pendingWrite();
      if (!write || !commit || commit === this.announcedCommit) return;
      if (commit.status === 'idle' || commit.status === 'saving') return;
      this.announcedCommit = commit;
      untracked(() => {
        const said = commitToast(commit, this.savedText());
        if (said) this.feedback.announce(said.message, said.tone);
      });
    });
    inject(DestroyRef).onDestroy(() => this.resetReplace());
  }

  protected startReplace(): void {
    this.confirming.set(null);
    this.replacing.set(true);
  }

  protected cancelReplace(): void {
    this.resetReplace();
  }

  protected onKeyInput(event: Event): void {
    this.keyDraft.set((event.target as HTMLInputElement).value);
    // A check belongs to the key it ran on: an edit needs a new check before Save.
    if (this.probeState() !== 'idle') this.abandonProbe();
  }

  protected verify(): void {
    const key = this.keyDraft().trim();
    if (!key || this.probeState() === 'checking') return;
    const connection = this.connection();
    const probeId = `drawer-probe-${(PROBE_COUNTER += 1)}`;
    this.probeId = probeId;
    this.probeState.set('checking');
    this.probeResult.set(null);
    const custom = this.kind() === 'custom';
    const params: AuthVerifyDraftConnectionParams = {
      probeId,
      providerId: connection.id,
      authMode: custom ? 'custom' : keyAuthMode(connection),
      credential: { kind: 'apiKey', value: key },
      ...(custom && this.setup()?.baseUrl
        ? { baseUrl: this.setup()?.baseUrl ?? '' }
        : {}),
    };
    void this.verifyDraftConnection()(params)
      .then((result) => {
        if (this.probeId !== probeId || result.probeId !== probeId) return;
        this.settleProbe(result);
      })
      .catch(() => {
        if (this.probeId !== probeId) return;
        this.settleProbe({
          probeId,
          outcome: 'failed',
          reason: 'unclassified',
          detail: null,
          latencyMs: null,
          modelUsed: null,
          checkedAt: new Date().toISOString(),
        });
      });
  }

  protected save(): void {
    const probeId = this.probeId;
    if (!this.canSave() || !probeId) return;
    this.pendingWrite.set('replace');
    this.replaceKeyRequested.emit({
      key: this.keyDraft().trim(),
      probeId,
      activeMainAgent:
        this.connection().id === 'anthropic' && this.isActiveDriver(),
    });
  }

  protected confirmDelete(): void {
    if (this.connection().id === 'anthropic' && this.isActiveDriver()) return;
    this.confirming.set(null);
    this.pendingWrite.set('delete');
    this.deleteKeyRequested.emit();
  }

  protected async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.feedback.announce(`Copied "${text}".`, 'status');
    } catch {
      this.feedback.announce(
        'Copy is not available here. Select the command and copy it.',
        'alert',
      );
    }
  }

  /** Records a check's result (it gates Save, so it stays inline) and also says it in the page toast. */
  private settleProbe(result: AuthVerifyDraftConnectionResult): void {
    this.probeResult.set(result);
    const verified = result.outcome === 'verified';
    this.probeState.set(verified ? 'verified' : 'failed');
    this.feedback.announce(
      probeResultText(result),
      verified ? 'status' : 'alert',
    );
  }

  private savedText(): string {
    switch (this.pendingWrite()) {
      case 'replace':
        return 'Key replaced.';
      case 'delete':
        return 'Key removed.';
      default:
        return 'Signed out.';
    }
  }

  /** Drops the typed key and any check of it, cancelling a check still running on the host. */
  private resetReplace(): void {
    this.abandonProbe();
    this.keyDraft.set('');
    this.keyVisible.set(false);
    this.replacing.set(false);
  }

  private abandonProbe(): void {
    const probeId = this.probeId;
    if (probeId && this.probeState() === 'checking') {
      // degradation-audit: reported - logged at debug here; the probe is already
      // settled locally and its late result is discarded by probeId.
      void this.cancelDraftVerification()({ probeId }).catch((error: unknown) =>
        this.logger.debug('CredentialsTab', 'Draft probe cancel failed', {
          errorName: error instanceof Error ? error.name : typeof error,
        }),
      );
    }
    this.probeId = null;
    this.probeState.set('idle');
    this.probeResult.set(null);
  }
}
