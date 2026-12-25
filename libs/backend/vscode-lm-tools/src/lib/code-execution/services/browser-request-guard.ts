/**
 * Request and target guard of the Chrome automation session.
 *
 * Decides about a request while Chrome holds it, so a refused one never goes
 * out. Both modes: file: documents come only from the workspace, and no
 * http(s) request goes to a private host. The host of a request is judged by
 * the addresses that it resolves to. Profile mode: the host also decides about
 * each document.
 *
 * Two connections carry the guard. The tab connection covers the agent's tab,
 * its frames and its workers. Chrome does not attach a window that a page opens
 * to the session of that page, so the browser connection covers popups: each
 * new page is held before its first request. A popup stays open under the
 * guard, because sign-in flows need it, and no tool drives it.
 */

import type { BrowserProfileLaunch } from '../namespace-builders/browser-namespace.builder';
import { readContainedWorkspaceFile } from '../namespace-builders/browser-file-url';
import { resolverProcessLookup } from '../namespace-builders/host-resolver-process';
import {
  createCachedLookup,
  type HostLookup,
  urlBlockedReason,
} from '../namespace-builders/private-network';

interface InterceptionPattern {
  urlPattern: string;
  resourceType?: string;
  requestStage: string;
}
/**
 * The Fetch domain pauses the requests that it reports, of all resource types.
 * An http(s) request is decided on the addresses that its host resolves to.
 * Each redirect step pauses again.
 */
const INTERCEPTION_PATTERNS: InterceptionPattern[] = [
  { urlPattern: 'file:*', requestStage: 'Request' },
  { urlPattern: '*', requestStage: 'Request' },
];

type ContinueRequest = (
  params: { requestId: string },
  sessionId?: string,
) => Promise<void>;
type FailRequest = (
  params: { requestId: string; errorReason: string },
  sessionId?: string,
) => Promise<void>;
type FulfillRequest = (
  params: {
    requestId: string;
    responseCode: number;
    responseHeaders: Array<{ name: string; value: string }>;
    body: string;
  },
  sessionId?: string,
) => Promise<void>;

interface PausedRequest {
  requestId: string;
  frameId?: string;
  request?: { url?: string };
  resourceType?: string;
  sessionId?: string;
}

interface AttachedTarget {
  sessionId?: string;
  waitingForDebugger?: boolean;
  targetInfo?: {
    targetId?: string;
    type?: string;
    subtype?: string;
    openerId?: string;
  };
}

/** The CDP client calls the guard makes. install() checks the optional ones. */
export interface GuardedCdpClient {
  readonly Fetch?: {
    enable?(
      params: { patterns: InterceptionPattern[] },
      sessionId?: string,
    ): Promise<void>;
    requestPaused?(
      listener: (
        params: PausedRequest,
        sessionId?: string,
      ) => Promise<void> | void,
    ): void;
    fulfillRequest?: FulfillRequest;
    failRequest?: FailRequest;
    continueRequest?: ContinueRequest;
  };
  readonly Target?: {
    setAutoAttach?(
      params: {
        autoAttach: boolean;
        waitForDebuggerOnStart: boolean;
        flatten: boolean;
        filter?: Array<{ type: string }>;
      },
      sessionId?: string,
    ): Promise<void>;
    attachedToTarget?(
      listener: (
        params: AttachedTarget,
        parentSessionId?: string,
      ) => Promise<void> | void,
    ): void;
    detachFromTarget?(params: { sessionId: string }): Promise<void>;
    closeTarget?(params: { targetId: string }): Promise<void>;
  };
  readonly Runtime: {
    runIfWaitingForDebugger(
      params: Record<string, never>,
      sessionId: string,
    ): Promise<void>;
  };
  readonly Network: {
    enable(params: Record<string, never>, sessionId: string): Promise<void>;
    setBypassServiceWorker(
      params: { bypass: boolean },
      sessionId: string,
    ): Promise<void>;
  };
  readonly Page: {
    enable(params: Record<string, never>, sessionId: string): Promise<void>;
  };
}

/** Session state of the driver. Read for each decision, because it changes. */
export interface RequestGuardContext {
  /** Profile of the session, or undefined in the sandbox and after a close. */
  readonly profile: () => BrowserProfileLaunch | undefined;
  readonly workspaceRoots: () => readonly string[];
  readonly allowLocalhost: () => boolean;
}

const ORIGIN_NOT_LISTED_MESSAGE =
  'Blocked by browser policy: origin-not-listed';
const CHECK_FAILED_MESSAGE =
  'Blocked by browser policy: request-check-failed (the address could not be checked)';

/**
 * Tells one navigate() call that the guard refused a document of the tab's top
 * frame. A refused document in an embedded frame does not count. The top frame
 * is known only from the answer to Page.navigate, so refusals are kept until
 * then. A reason never contains the URL.
 */
export class NavigationWatch {
  private readonly refusals = new Map<string | undefined, string>();
  private topFrame: { readonly id: string | undefined } | undefined;
  private announce: (reason: string) => void = () => undefined;
  /** Resolves with the reason. Stays pending when nothing is refused. */
  readonly whenBlocked = new Promise<string>((resolve) => {
    this.announce = resolve;
  });

  get blockedReason(): string | undefined {
    return this.topFrame && this.refusals.get(this.topFrame.id);
  }

  setTopFrame(frameId: string | undefined): void {
    this.topFrame = { id: frameId };
    this.settle();
  }

  /** Returns the reason once, then forgets it. */
  takeBlockedReason(): string | undefined {
    const reason = this.blockedReason;
    this.refusals.clear();
    return reason;
  }

  noteRefusal(frameId: string | undefined, reason: string): void {
    this.refusals.set(frameId, reason);
    this.settle();
  }

  private settle(): void {
    const reason = this.blockedReason;
    if (reason !== undefined) {
      this.announce(reason);
    }
  }
}

const AUTO_ATTACH = {
  autoAttach: true,
  waitForDebuggerOnStart: true,
  flatten: true,
};

/** Guards one browser session. A new session needs a new instance. */
export class BrowserRequestGuard {
  /** Fixed for the session: a session that closes must not turn lenient. */
  private readonly profileMode: boolean;
  private navigationWatch: NavigationWatch | undefined;
  /**
   * Addresses of recent hosts, so a page with many requests to one host needs
   * one lookup. Only addresses are kept: allowLocalhost is read per request.
   * The lookups run in a helper process, so a slow name cannot hold threads
   * of Ptah's own pool.
   */
  private readonly hostLookup: HostLookup = createCachedLookup({
    lookup: resolverProcessLookup,
  });

  constructor(
    /** Connection to the agent's tab. */
    private readonly tab: GuardedCdpClient,
    /** Connection to the browser target. Its sessions are popups only. */
    private readonly browser: GuardedCdpClient,
    private readonly context: RequestGuardContext,
  ) {
    this.profileMode = context.profile() !== undefined;
  }

  /** Must finish before the first navigation. Throws when it cannot guard. */
  async install(): Promise<void> {
    await this.installRequestInterception(this.tab);
    await this.watchTargets(this.tab);
    await this.installRequestInterception(this.browser);
    await this.watchTargets(this.browser);
  }

  /** Starts to record refusals for one navigation. Replaces the last watch. */
  watchNavigation(): NavigationWatch {
    this.navigationWatch = new NavigationWatch();
    return this.navigationWatch;
  }

  /**
   * Why the last document of the top frame was refused, also after the watched
   * navigation ended (a click, a script). Returned once.
   */
  takeBlockedReason(): string | undefined {
    return this.navigationWatch?.takeBlockedReason();
  }

  private async installRequestInterception(
    connection: GuardedCdpClient,
  ): Promise<void> {
    const fetchDomain = connection.Fetch;
    if (
      typeof fetchDomain?.enable !== 'function' ||
      typeof fetchDomain.requestPaused !== 'function' ||
      typeof fetchDomain.fulfillRequest !== 'function' ||
      typeof fetchDomain.failRequest !== 'function' ||
      typeof fetchDomain.continueRequest !== 'function'
    ) {
      throw new Error('Browser file-access guard could not be installed.');
    }
    const fulfillRequest = fetchDomain.fulfillRequest.bind(fetchDomain);
    const failRequest = fetchDomain.failRequest.bind(fetchDomain);
    const continueRequest = fetchDomain.continueRequest.bind(fetchDomain);
    // chrome-remote-interface passes the child session id of an attached
    // frame or worker as the second listener argument, not in params.
    fetchDomain.requestPaused((params, eventSessionId) => {
      const sessionId = params.sessionId ?? eventSessionId;
      const url = params.request?.url ?? '';
      if (url.toLowerCase().startsWith('file:')) {
        return this.resolvePausedFileRequest(
          { ...params, sessionId },
          fulfillRequest,
          failRequest,
        );
      }
      return this.resolvePausedNetworkRequest(
        {
          requestId: params.requestId,
          url,
          isDocument:
            params.resourceType === undefined ||
            params.resourceType === 'Document',
          frameId: params.frameId,
          sessionId,
          popup: connection === this.browser,
        },
        continueRequest,
        failRequest,
      );
    });
    if (connection === this.tab) {
      await fetchDomain.enable({ patterns: INTERCEPTION_PATTERNS });
    }
  }

  /** Continues or fails a paused non-file request before it goes out. */
  private async resolvePausedNetworkRequest(
    paused: {
      requestId: string;
      url: string;
      isDocument: boolean;
      frameId?: string;
      sessionId?: string;
      popup: boolean;
    },
    continueRequest: ContinueRequest,
    failRequest: FailRequest,
  ): Promise<void> {
    const { requestId, sessionId } = paused;
    const target: [] | [string] = sessionId === undefined ? [] : [sessionId];
    let refusal: string | undefined;
    try {
      refusal = await this.networkRequestRefusal(paused);
    } catch {
      refusal = CHECK_FAILED_MESSAGE; // fail closed below
    }
    if (refusal === undefined) {
      try {
        await continueRequest({ requestId }, ...target);
        return;
      } catch {
        // degradation-audit: optional-capability - Chrome cancelled the
        // request, or it stays paused. Not a policy refusal, so no navigation
        // reason is recorded; the request is failed below.
      }
    } else if (paused.isDocument && !paused.popup && sessionId === undefined) {
      // Before the request fails, so that navigate() already has the reason
      // when Chrome answers it.
      this.navigationWatch?.noteRefusal(paused.frameId, refusal);
    }
    try {
      await failRequest(
        { requestId, errorReason: 'BlockedByClient' },
        ...target,
      );
    } catch {
      // degradation-audit: optional-capability - the request stays paused, so
      // Chrome does not send it.
    }
  }

  /**
   * Why the request must not go out, or undefined when it may.
   * Both modes: no http(s) request to a private host. Profile mode: the host
   * also decides about each document. An embedded frame is a document and gets
   * the same check, because a screenshot shows its content.
   */
  private async networkRequestRefusal(paused: {
    url: string;
    isDocument: boolean;
    popup: boolean;
  }): Promise<string | undefined> {
    const { url, isDocument, popup } = paused;
    const parsed = new URL(url);
    if (parsed.protocol === 'file:') {
      return CHECK_FAILED_MESSAGE; // file: URLs go to the workspace check only
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const hostReason = await urlBlockedReason(
        parsed,
        this.context.allowLocalhost(),
        this.hostLookup,
      );
      if (hostReason !== undefined) {
        return hostReason;
      }
    }
    if (!this.profileMode || !isDocument) {
      return undefined;
    }
    // Read again: the policy can be newer now, and a closed session blocks.
    const decision = await this.context.profile()?.allowDocumentRequest(url, {
      popup,
    });
    return decision === true ? undefined : ORIGIN_NOT_LISTED_MESSAGE;
  }

  /** Guards every target that Chrome attaches on the connection. */
  private async watchTargets(connection: GuardedCdpClient): Promise<void> {
    const targets = connection.Target;
    if (
      typeof targets?.setAutoAttach !== 'function' ||
      typeof targets.attachedToTarget !== 'function' ||
      typeof targets.closeTarget !== 'function' ||
      typeof targets.detachFromTarget !== 'function'
    ) {
      throw new Error('Browser file-access guard could not be installed.');
    }
    targets.attachedToTarget((params, parentSessionId) => {
      // The browser reports every page. Chrome names the opener of a popup,
      // also with noopener. A page without one is the agent's tab, a restored
      // tab or a tab that the user opened, and stays outside the guard. The
      // tab connection guards a prerendered page. A shared worker belongs to
      // no single page: the browser connection guards each one in the
      // sandbox, where every page is the agent's. Profile mode does not
      // attach them, because the user's own tabs stay outside the guard.
      const isForeignPage =
        connection === this.browser &&
        parentSessionId === undefined &&
        params.targetInfo?.type !== 'shared_worker' &&
        (!params.targetInfo?.openerId ||
          params.targetInfo.subtype === 'prerender');
      return isForeignPage
        ? this.releaseTarget(connection, params)
        : this.guardTarget(connection, params);
    });
    await targets.setAutoAttach(
      connection === this.browser
        ? {
            ...AUTO_ATTACH,
            filter: this.profileMode
              ? [{ type: 'page' }]
              : [{ type: 'page' }, { type: 'shared_worker' }],
          }
        : AUTO_ATTACH,
    );
  }

  /** Lets a page go that the guard does not cover. It must never stay held. */
  private async releaseTarget(
    connection: GuardedCdpClient,
    { sessionId, waitingForDebugger }: AttachedTarget,
  ): Promise<void> {
    if (typeof sessionId !== 'string') {
      return;
    }
    try {
      if (waitingForDebugger) {
        await connection.Runtime.runIfWaitingForDebugger({}, sessionId);
      }
    } catch {
      // degradation-audit: optional-capability - the detach below also ends
      // the hold.
    }
    try {
      await connection.Target?.detachFromTarget?.({ sessionId });
    } catch {
      // degradation-audit: optional-capability - the page is already gone.
    }
  }

  /**
   * Installs the guard on an attached popup, frame or worker before it
   * resumes. A target that cannot be guarded is closed.
   */
  private async guardTarget(
    connection: GuardedCdpClient,
    params: AttachedTarget,
  ): Promise<void> {
    const { sessionId, targetInfo: info } = params;
    try {
      if (typeof sessionId !== 'string') {
        throw new Error('The attached target has no session.');
      }
      if (info?.type === 'worker') {
        // A dedicated worker session has no Fetch domain: its requests pause
        // on the session of the page or frame that owns it. Auto-attach on
        // this session holds nested workers in the same way.
        await connection.Target?.setAutoAttach?.(AUTO_ATTACH, sessionId);
      } else {
        await connection.Fetch?.enable?.(
          { patterns: INTERCEPTION_PATTERNS },
          sessionId,
        );
      }
      if (info?.type === 'page' || info?.type === 'iframe') {
        await this.prepareDocumentTarget(connection, sessionId);
      }
      if (params.waitingForDebugger) {
        await connection.Runtime.runIfWaitingForDebugger({}, sessionId);
      }
    } catch {
      if (typeof info?.targetId === 'string') {
        try {
          await connection.Target?.closeTarget?.({ targetId: info.targetId });
        } catch {
          // degradation-audit: optional-capability - the target is gone, or it
          // stays held and loads nothing.
        }
      }
    }
  }

  private async prepareDocumentTarget(
    connection: GuardedCdpClient,
    sessionId: string,
  ): Promise<void> {
    // Auto-attach is not recursive: without this, a frame in this target would
    // have no guard.
    await connection.Target?.setAutoAttach?.(AUTO_ATTACH, sessionId);
    if (!this.profileMode) {
      return;
    }
    const { Network, Page } = connection;
    // The page side of a held target may answer only after it resumes, so
    // these are sent before the resume but not awaited.
    for (const command of [
      Network.enable({}, sessionId),
      Network.setBypassServiceWorker({ bypass: true }, sessionId),
      Page.enable({}, sessionId),
    ]) {
      // degradation-audit: optional-capability - these only add reports and
      // service worker coverage; the document guard is already active.
      command.catch((_commandError: unknown) => undefined);
    }
  }

  private async resolvePausedFileRequest(
    params: {
      requestId: string;
      request?: { url?: string };
      sessionId?: string;
    },
    fulfillRequest: FulfillRequest,
    failRequest: FailRequest,
  ): Promise<void> {
    const sessionId =
      typeof params.sessionId === 'string' ? params.sessionId : undefined;
    const fail = async (): Promise<void> => {
      const blocked = {
        requestId: params.requestId,
        errorReason: 'BlockedByClient',
      };
      if (sessionId === undefined) {
        await failRequest(blocked);
        return;
      }
      await failRequest(blocked, sessionId);
    };
    try {
      const payload = await readContainedWorkspaceFile(
        params.request?.url ?? '',
        this.context.workspaceRoots(),
      );
      if (payload === undefined) {
        await fail();
        return;
      }
      const fulfilled = {
        requestId: params.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: payload.contentType }],
        body: payload.bodyBase64,
      };
      if (sessionId === undefined) {
        await fulfillRequest(fulfilled);
        return;
      }
      await fulfillRequest(fulfilled, sessionId);
    } catch {
      // degradation-audit: optional-capability - a failed block leaves the
      // file request paused, so Chrome does not deliver the body.
      try {
        await fail();
      } catch {
        // degradation-audit: optional-capability - the request stays paused.
      }
    }
  }
}
