/**
 * Chooses the browser of one call and checks the call. A caller gets the
 * sandbox browser or the real profile that the user selected for its kind of
 * session; no tool argument has an influence on that.
 */

import type {
  BrowserActionDetail,
  BrowserAuthorizeRequest,
  BrowserCaller,
  BrowserPolicyGuard,
} from '../browser-policy/browser-policy-guard';
import type { BrowserProfileSessions } from '../browser-policy/browser-profile-sessions';
import type { BrowserTool } from '../browser-policy/browser-policy.types';
import { getExecutionEndedSignal } from '../mcp-core/code-execution.engine';
import { getRequestAbortSignal } from '../mcp-core/mcp-request-context';
import type { BrowserStatusResult } from '../types';
import type {
  BrowserProfileLaunch,
  IBrowserCapabilities,
} from './browser-namespace.builder';

/** Real-profile support of a host. Absent: every caller gets the sandbox. */
export interface BrowserProfileHost {
  readonly guard: Pick<
    BrowserPolicyGuard,
    'resolveSession' | 'authorize' | 'recheck'
  >;
  readonly sessions: Pick<
    BrowserProfileSessions,
    | 'assertAvailable'
    | 'isConnected'
    | 'currentUrl'
    | 'holdPage'
    | 'blockedPageReason'
    | 'run'
    | 'close'
  >;
}

/** Optional DI token of a {@link BrowserProfileHost}. */
export const BROWSER_PROFILE_HOST_TOKEN = Symbol.for('BrowserProfileHost');

export interface BrowserCall {
  readonly tool: BrowserTool;
  /** Only for `navigate`. Every other tool is checked against the live page. */
  readonly targetUrl?: string;
  readonly detail?: BrowserActionDetail;
}

/** `profile` is set when `browser` is a real profile. */
export type BrowserAction<T> = (
  browser: IBrowserCapabilities,
  profile?: BrowserProfileLaunch,
) => Promise<T>;

/** Aborts as soon as nobody waits for the result of this call. */
function signalOfCall(): AbortSignal | undefined {
  const signals = [getRequestAbortSignal(), getExecutionEndedSignal()].filter(
    (signal) => signal !== undefined,
  );
  return signals.length > 0 ? AbortSignal.any(signals) : undefined;
}

/** Throws an error with the refusal text when the policy refuses the call. */
export class BrowserProfileGate {
  constructor(
    private readonly sandbox: IBrowserCapabilities,
    private readonly host: BrowserProfileHost | undefined,
  ) {}

  async run<T>(call: BrowserCall, action: BrowserAction<T>): Promise<T> {
    if (!this.host) return action(this.sandbox);
    const { guard, sessions } = this.host;
    const { access, binding, kind } = await guard.resolveSession();
    if (access.mode === 'sandbox') return action(this.sandbox);

    sessions.assertAvailable(access.profileId);
    const isNavigate = call.tool === 'navigate';
    const signal = signalOfCall();
    const request = (url: string | undefined): BrowserAuthorizeRequest => ({
      tool: call.tool,
      url,
      detail: call.detail,
      signal,
    });
    const url = isNavigate
      ? call.targetUrl
      : await sessions.currentUrl(access.profileId);
    const grant = await guard.authorize(request(url));
    if (!grant.allowed) {
      // The guard refuses an error page before any approval prompt. The caller
      // needs the reason for the page, not the refusal of its address.
      const reason = url?.startsWith('chrome-error:')
        ? await sessions.blockedPageReason(access.profileId)
        : undefined;
      throw new Error(reason ?? grant.message);
    }
    const granted = grant.access;
    if (granted.mode === 'sandbox') return action(this.sandbox);

    const caller: BrowserCaller = { binding, kind };
    return sessions.run(granted, caller, async (browser, profile) => {
      const refusal = guard.recheck(
        request(
          isNavigate
            ? call.targetUrl
            : await sessions.holdPage(granted.profileId),
        ),
        {
          access: granted,
          origin: grant.origin,
          approvedUrl: grant.approvedUrl,
        },
        caller,
      );
      if (refusal) throw new Error(refusal.message);
      return action(browser, profile);
    });
  }

  async status(): Promise<BrowserStatusResult> {
    if (!this.host) return this.sandbox.status();
    const { guard, sessions } = this.host;
    const { access } = await guard.resolveSession();
    if (access.mode === 'sandbox') return this.sandbox.status();

    const own = { profile: access.profileId, access: access.maxCapability };
    const connected = sessions.isConnected(access.profileId);
    if (!connected) return { connected, ...own };
    try {
      const status = await this.run({ tool: 'status' }, (browser) =>
        browser.status(),
      );
      // The sandbox answers when the profile was turned off meanwhile.
      return status.profile === own.profile ? { ...status, ...own } : status;
    } catch (error: unknown) {
      return {
        connected,
        ...own,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Not queued behind a running action: a close must also end that action. */
  async close(): Promise<void> {
    if (!this.host) return this.sandbox.close();
    const { guard, sessions } = this.host;
    const { access } = await guard.resolveSession();
    if (access.mode === 'sandbox') return this.sandbox.close();
    await guard.authorize({ tool: 'close', url: undefined });
    return sessions.close(access.profileId);
  }
}
