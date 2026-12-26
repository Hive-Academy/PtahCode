/**
 * Combines the file policy with the confirmed policy and decides single calls.
 * Every failure ends in fewer rights, never in more.
 */

import {
  TOOL_CAPABILITY,
  profilePolicyOf,
  type BrowserKindApproval,
  type BrowserMaxCapability,
  type BrowserPolicyLogger,
  type BrowserPolicySnapshot,
  type BrowserProfilePolicy,
  type BrowserRejectedEntry,
  type BrowserSessionKind,
  type BrowserTool,
} from './browser-policy.types';
import type { BrowserPolicyConfirmationStore } from './browser-policy-confirmation';
import {
  DEFAULT_BROWSER_POLICY,
  findWidenings,
  intersectPolicies,
  narrowConfirmedPolicy,
  originsForCapability,
  policyFingerprint,
  readBrowserPolicy,
} from './browser-policy-settings';
import { urlMatchesOrigins } from './origin-pattern';
import { isSignInOrAccountSecurityUrl } from './sign-in-urls';

export interface BrowserPolicyState {
  /** The settings file as parsed. Not enforced on its own. */
  readonly file: BrowserPolicySnapshot;
  /** Undefined when no trusted confirmation exists. */
  readonly confirmed: BrowserPolicySnapshot | undefined;
  /** The only policy that is enforced. */
  readonly effective: BrowserPolicySnapshot;
  /** File changes that wait for the user in the settings screen. */
  readonly pendingWidenings: readonly string[];
  readonly rejectedEntries: readonly BrowserRejectedEntry[];
  readonly confirmationError?: string;
}

export type BrowserAccess =
  | { readonly mode: 'sandbox' }
  | {
      readonly mode: 'profile';
      readonly profileId: string;
      readonly maxCapability: BrowserMaxCapability;
      readonly approval: BrowserKindApproval;
      readonly profilePolicy: BrowserProfilePolicy;
      readonly chromePath: string;
    };

export type BrowserPolicyAllowRule =
  | 'close-allowed'
  | 'read-origin-listed'
  | 'act-origin-listed'
  | 'evaluate-origin-listed';

export type BrowserPolicyDenyRule =
  | 'real-profile-disabled'
  | 'no-current-origin'
  | 'sign-in-or-account-security-url'
  | 'session-kind-max-capability'
  | 'origin-not-listed';

export type BrowserPolicyDecision =
  | { readonly allowed: true; readonly rule: BrowserPolicyAllowRule }
  | { readonly allowed: false; readonly rule: BrowserPolicyDenyRule };

export interface BrowserPolicyDecisionInput {
  readonly kind: BrowserSessionKind;
  readonly tool: BrowserTool;
  /** The target URL of `navigate`; the current page URL of every other tool. */
  readonly url: string | undefined;
  readonly state: BrowserPolicyState;
}

export interface BrowserDocumentRequest {
  readonly profileId: string;
  readonly url: string;
  /** True for a popup window. No tool drives a popup. */
  readonly popup: boolean;
  readonly state: BrowserPolicyState;
}

export interface BrowserPolicyEngineDeps {
  /**
   * Opens one consistent view of the settings file. The returned function gives
   * undefined for a key that is not set. A throw means that the file cannot be
   * read: real profiles are then disabled, and the confirmed policy is kept.
   */
  readonly openSettings: () => (key: string) => unknown;
  readonly confirmationStore: Pick<
    BrowserPolicyConfirmationStore,
    'load' | 'save'
  >;
  readonly logger?: BrowserPolicyLogger;
}

const BLANK_PAGE = 'about:blank';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function closedState(confirmationError?: string): BrowserPolicyState {
  return {
    file: DEFAULT_BROWSER_POLICY,
    confirmed: undefined,
    effective: DEFAULT_BROWSER_POLICY,
    pendingWidenings: [],
    rejectedEntries: [],
    ...(confirmationError === undefined ? {} : { confirmationError }),
  };
}

export class BrowserPolicyEngine {
  private state: BrowserPolicyState = closedState();
  private refreshing: Promise<BrowserPolicyState> | undefined;
  /** Serialises refresh and confirm, which both write the confirmed policy. */
  private queue: Promise<unknown> = Promise.resolve();
  /**
   * A narrowing that the store did not accept. It limits the stored policy
   * until a later save works, so the removed rights do not come back.
   */
  private unsavedNarrowing: BrowserPolicySnapshot | undefined;

  constructor(private readonly deps: BrowserPolicyEngineDeps) {}

  /** The result of the last refresh. Disabled before the first one. */
  current(): BrowserPolicyState {
    return this.state;
  }

  /**
   * Reads both policies again. Never rejects: an unexpected failure gives the
   * disabled policy. Concurrent calls share one run that has not started yet,
   * so the result is never older than the call.
   */
  refresh(): Promise<BrowserPolicyState> {
    this.refreshing ??= this.enqueue(() => {
      this.refreshing = undefined;
      return this.reload();
    });
    return this.refreshing;
  }

  /**
   * Makes the file policy the confirmed one. ONLY the settings screen may call
   * this. `seenFingerprint` is `policyFingerprint(state.file)` of the policy
   * that the user looked at; a file that changed since then is refused.
   */
  confirmCurrent(seenFingerprint: string): Promise<BrowserPolicyState> {
    return this.enqueue(async () => {
      const { policy } = readBrowserPolicy(this.deps.openSettings());
      if (policyFingerprint(policy) !== seenFingerprint) {
        throw new Error(
          'The browser settings changed after they were shown. Review them again before you confirm.',
        );
      }
      await this.deps.confirmationStore.save(policy);
      this.unsavedNarrowing = undefined;
      return this.reload();
    });
  }

  /** What a session kind gets: the sandbox, or one real profile. */
  accessFor(
    kind: BrowserSessionKind,
    state: BrowserPolicyState,
  ): BrowserAccess {
    const { effective } = state;
    const { profile: profileId, maxCapability } = effective.access[kind];
    if (
      !effective.enabled ||
      profileId === '' ||
      !effective.profiles.includes(profileId)
    ) {
      return { mode: 'sandbox' };
    }
    return {
      mode: 'profile',
      profileId,
      maxCapability,
      approval: effective.approval[kind],
      profilePolicy: profilePolicyOf(effective, profileId),
      chromePath: effective.chromePath,
    };
  }

  /** Decides one call on a real profile. Approval is an extra gate after this. */
  decide(input: BrowserPolicyDecisionInput): BrowserPolicyDecision {
    const { kind, tool, url, state } = input;
    const capability = TOOL_CAPABILITY[tool];
    if (capability === 'none') return { allowed: true, rule: 'close-allowed' };

    const access = this.accessFor(kind, state);
    if (access.mode !== 'profile') {
      return { allowed: false, rule: 'real-profile-disabled' };
    }
    if (url === undefined || url === '' || url === BLANK_PAGE) {
      return { allowed: false, rule: 'no-current-origin' };
    }
    if (isSignInOrAccountSecurityUrl(url)) {
      return { allowed: false, rule: 'sign-in-or-account-security-url' };
    }
    const withinKind =
      capability === 'read' ||
      access.maxCapability === 'act-evaluate' ||
      (capability === 'act' && access.maxCapability === 'act');
    if (!withinKind) {
      return { allowed: false, rule: 'session-kind-max-capability' };
    }
    const origins = originsForCapability(access.profilePolicy, capability);
    return urlMatchesOrigins(url, origins)
      ? { allowed: true, rule: `${capability}-origin-listed` }
      : { allowed: false, rule: 'origin-not-listed' };
  }

  /**
   * Network guard for top-level documents of a real profile, for redirects and
   * page-started navigations too. A popup may load a sign-in page, because the
   * user signs in there.
   */
  allowDocumentRequest(request: BrowserDocumentRequest): boolean {
    const { profileId, url, popup, state } = request;
    if (url === BLANK_PAGE) return true;
    const { effective } = state;
    if (!effective.enabled || !effective.profiles.includes(profileId)) {
      return false;
    }
    if (isSignInOrAccountSecurityUrl(url)) return popup;
    return urlMatchesOrigins(
      url,
      originsForCapability(profilePolicyOf(effective, profileId), 'read'),
    );
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(run);
    // The caller gets the rejection from `result`; the queue only needs order.
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async reload(): Promise<BrowserPolicyState> {
    try {
      this.state = await this.compute();
    } catch (error: unknown) {
      const reason = `Browser policy refresh failed: ${messageOf(error)}`;
      this.deps.logger?.warn(reason);
      this.state = closedState(reason);
    }
    return this.state;
  }

  private async compute(): Promise<BrowserPolicyState> {
    const stored = await this.deps.confirmationStore.load();
    const base = stored ?? DEFAULT_BROWSER_POLICY;
    const confirmed = this.unsavedNarrowing
      ? narrowConfirmedPolicy(this.unsavedNarrowing, base)
      : base;
    const { policy: file, rejectedEntries } = readBrowserPolicy(
      this.deps.openSettings(),
    );
    const pendingWidenings = findWidenings(file, confirmed);
    const narrowed = narrowConfirmedPolicy(file, confirmed);
    const state: BrowserPolicyState = {
      file,
      confirmed: stored === undefined ? undefined : narrowed,
      effective: intersectPolicies(file, confirmed),
      pendingWidenings,
      rejectedEntries,
    };
    if (policyFingerprint(narrowed) === policyFingerprint(base)) return state;

    // `current()` must show the removed rights before the slow write ends.
    this.state = state;
    try {
      await this.deps.confirmationStore.save(narrowed);
      this.unsavedNarrowing = undefined;
      return { ...state, confirmed: narrowed };
    } catch (error: unknown) {
      this.unsavedNarrowing = narrowed;
      const confirmationError = messageOf(error);
      this.deps.logger?.warn(
        `Browser policy narrowing was not stored: ${confirmationError}`,
      );
      return { ...state, confirmationError };
    }
  }
}
