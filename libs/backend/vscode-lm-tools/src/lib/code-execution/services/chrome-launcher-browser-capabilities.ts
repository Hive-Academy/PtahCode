/**
 * Chrome Launcher Browser Capabilities
 *
 * CDP browser integration using chrome-launcher + chrome-remote-interface.
 * Launches a Chrome instance with --remote-debugging-port and connects via CDP.
 * Used in VS Code (or any non-Electron platform) where Electron BrowserWindow is unavailable.
 *
 * Session lifecycle: 5-min inactivity timeout (headless) / 15-min (visible),
 * 30-min max lifetime, auto-cleanup.
 *
 * Two modes. The sandbox is a throwaway browser and the default. Profile mode
 * (BrowserSessionOptions.profile, set by the host) runs a persistent profile:
 * its own tab, a document-request guard, denied downloads, no typing into
 * credential fields, a graceful close, and longer limits (30 min / 8 h).
 */

import type {
  BrowserProfileLaunch,
  IBrowserCapabilities,
  BrowserSessionOptions,
} from '../namespace-builders/browser-namespace.builder';
import {
  ESCAPED_PAGE_MESSAGE,
  evaluateFileUrl,
  FILE_URL_BLOCKED_MESSAGE,
  sameWorkspaceRoots,
  toolMayReadPage,
} from '../namespace-builders/browser-file-url';
import {
  blockProfileDebugPort,
  createCachedLookup,
} from '../namespace-builders/private-network';
import {
  BrowserRequestGuard,
  type NavigationWatch,
} from './browser-request-guard';
import {
  BrowserProfileInUseError,
  buildProfileChromeFlags,
  closeProfileChrome,
  launchProfileChrome,
  sameProfileLaunch,
} from './chrome-profile-launch';
import { NO_PRELOAD_PREFERENCES } from './chrome-preferences';
import {
  connectionProxyFlags,
  holdDevToolsPort,
  ptahPorts,
  startBrowserConnectionProxy,
  systemProxyInUse,
  type BrowserConnectionProxy,
  type SystemProxyResolver,
} from './browser-connection-proxy';
import { resolverProcessLookup } from '../namespace-builders/host-resolver-process';
import {
  FOCUSED_FIELD_PROBE_EXPRESSION,
  isCredentialField,
} from './credential-field-guard';
import { ScreenRecorderService } from './screen-recorder.service';
let launchChrome: ((...args: any[]) => Promise<any>) | undefined;
let CDPClient:
  | (((...args: any[]) => Promise<any>) & {
      New(options: { port: number; url: string }): Promise<{ id: string }>;
      Version(options: {
        port: number;
      }): Promise<{ webSocketDebuggerUrl?: string }>;
    })
  | undefined;

async function loadDependencies(): Promise<void> {
  if (!launchChrome) {
    const chromeLauncher = await import('chrome-launcher');
    launchChrome = chromeLauncher.launch;
  }
  if (!CDPClient) {
    CDPClient = (await import('chrome-remote-interface')).default;
  }
}

/** Network request entry stored in ring buffer */
interface NetworkEntry {
  url: string;
  method: string;
  status: number;
  type: string;
  size?: number;
}

const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes (headless)
const VISIBLE_INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes (visible)
const MAX_LIFETIME_MS = 30 * 60 * 1000; // 30 minutes
/** A profile session loses no state when it closes, but keeps its tab longer. */
const PROFILE_INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const PROFILE_MAX_LIFETIME_MS = 8 * 60 * 60 * 1000; // 8 hours
const MAX_NETWORK_ENTRIES = 500;

const PAGE_CHANGED_MESSAGE =
  'The page changed before the action could run. Read the page again.';
const CREDENTIAL_FIELD_MESSAGE =
  'Blocked by browser policy: credential-field (Ptah never types passwords, one-time codes or recovery codes)';

/** Default viewport dimensions (desktop) */
const DEFAULT_VIEWPORT = { width: 1920, height: 1080 };

export class ChromeLauncherBrowserCapabilities implements IBrowserCapabilities {
  private chrome: any = null; // chrome-launcher instance
  private client: any = null; // chrome-remote-interface client of the agent's tab
  /** CDP client of the browser target. Popups are guarded through it. */
  private browserClient: any = null;
  /** Request guard of both clients. */
  private guard: BrowserRequestGuard | null = null;
  private _connected = false;
  /** Default script context of each frame in the agent's tab, by frame id. */
  private readonly frameContexts = new Map<string, string>();
  /** Set by holdPage(): the only script context that an action may use. */
  private heldContext: string | undefined;
  private releaseDebugPort: (() => void) | undefined;
  private startedAt: number | null = null;
  private inactivityTimer: ReturnType<typeof setTimeout> | null = null;
  private lifetimeTimer: ReturnType<typeof setTimeout> | null = null;
  private networkEntries: NetworkEntry[] = [];
  private pendingResponses = new Map<
    string,
    { method: string; url: string; type: string }
  >();
  /** Concurrency guard — prevents duplicate session creation from parallel calls */
  private sessionPromise: Promise<void> | null = null;

  /** Recording service */
  private recorder: ScreenRecorderService | null = null;
  /** Whether the screencast frame listener has been registered on the current CDP client */
  private screencastListenerRegistered = false;
  /** Whether current session is headless — agent-controlled, default false (visible) */
  private _headless = false;
  /** Current viewport dimensions — agent-controlled, default 1920x1080 (desktop) */
  private _viewport = { ...DEFAULT_VIEWPORT };
  /** Pending session options set by configureSession(), consumed by createSession() */
  private _pendingOptions: BrowserSessionOptions = {};
  /** Roots snapshotted when the current Chrome process was created. */
  private sessionRoots: readonly string[] = Object.freeze([]);
  /** Host roots changed; the next ensureSession() starts a new browser. */
  private rootsDirty = false;
  /** Bumps when requested roots differ from the live snapshot. */
  private rootsGeneration = 0;
  /** Generation whose roots were published on the live session. */
  private appliedRootsGeneration = 0;
  /** Follow-on http(s) localhost rule. Default matches validateBrowserUrl. */
  private allowLocalhost = false;
  /**
   * Profile the host asked for, or undefined for the sandbox. Kept when a
   * session closes: a lazy restart must not change the mode.
   */
  private requestedProfile: BrowserProfileLaunch | undefined;
  /** Profile of the running (or starting, or closing) browser. */
  private sessionProfile: BrowserProfileLaunch | undefined;
  /** Bumps on close(), so a profile browser that still starts is closed. */
  private closeGeneration = 0;
  /** The cleanup in progress. Timers, close() and a restart share it. */
  private cleanupPromise: Promise<void> | null = null;
  /** Proxy of the running sandbox browser. */
  private connectionProxy: BrowserConnectionProxy | undefined;
  /** What the status says about the connections of the running session. */
  private networkNotice: string | undefined;
  private releaseSandboxPort: (() => void) | undefined;

  constructor(
    private readonly getRecordingDir: () => string = () => '',
    /** Absent when the host has no system proxy settings to ask. */
    private readonly resolveSystemProxy?: SystemProxyResolver,
  ) {}

  configureSession(options: BrowserSessionOptions): void {
    if (options.allowLocalhost !== undefined) {
      this.allowLocalhost = options.allowLocalhost;
    }
    const frozenRoots = options.workspaceRoots
      ? Object.freeze([...options.workspaceRoots])
      : undefined;
    if ('profile' in options) {
      this.requestedProfile = options.profile;
      if (
        this.sessionProfile &&
        sameProfileLaunch(options.profile, this.sessionProfile)
      ) {
        // Same browser process, but the callbacks can carry a newer policy.
        this.sessionProfile = options.profile;
      }
    }
    this._pendingOptions = {
      ...this._pendingOptions,
      ...options,
      ...(frozenRoots ? { workspaceRoots: frozenRoots } : {}),
    };
    const nextRoots = this._pendingOptions.workspaceRoots ?? [];
    if (!sameWorkspaceRoots(nextRoots, this.sessionRoots)) {
      this.rootsGeneration += 1;
      if (this._connected) {
        this.rootsDirty = true;
      }
    }
  }

  async navigate(
    url: string,
    waitForLoad = true,
  ): Promise<{ success: boolean; url: string; title: string; error?: string }> {
    let watch: NavigationWatch | undefined;
    let loadTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await this.ensureSession();
      this.resetInactivityTimer();
      const destinationBlock = await this.blockFileDestination(url);
      if (destinationBlock) {
        return { success: false, url: '', title: '', error: destinationBlock };
      }

      const { Page, Runtime } = this.client;
      const navigationWatch = this.guard?.watchNavigation();
      watch = navigationWatch;
      const startNavigation = async (): Promise<void> => {
        const started: { frameId?: string } | undefined = await Page.navigate({
          url,
        });
        navigationWatch?.setTopFrame(started?.frameId);
      };

      if (waitForLoad) {
        const loadTimeout = new Promise<never>((_, reject) => {
          loadTimer = setTimeout(
            () => reject(new Error('Page load timed out after 30 seconds')),
            30000,
          );
        });
        await Promise.race([
          Promise.all([Page.loadEventFired(), startNavigation()]),
          loadTimeout,
          ...(navigationWatch ? [navigationWatch.whenBlocked] : []),
        ]);
      } else {
        await startNavigation();
      }
      if (watch?.blockedReason) {
        await this.blankEscapedPage();
        return {
          success: false,
          url: '',
          title: '',
          error: watch.blockedReason,
        };
      }
      const evalResult = await Runtime.evaluate({
        expression:
          'JSON.stringify({ url: location.href, title: document.title })',
        returnByValue: true,
      });

      const pageInfo = JSON.parse(evalResult.result.value as string) as {
        url: string;
        title: string;
      };
      if (
        !(await toolMayReadPage(
          pageInfo.url,
          this.sessionRoots,
          this.allowLocalhost,
        ))
      ) {
        await this.blankEscapedPage();
        return {
          success: false,
          url: '',
          title: '',
          error: watch?.blockedReason ?? ESCAPED_PAGE_MESSAGE,
        };
      }

      return { success: true, url: pageInfo.url, title: pageInfo.title };
    } catch (error) {
      if (watch?.blockedReason) {
        return {
          success: false,
          url: '',
          title: '',
          error: watch.blockedReason,
        };
      }
      return {
        success: false,
        url,
        title: '',
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      clearTimeout(loadTimer);
    }
  }

  async screenshot(options?: {
    format?: string;
    quality?: number;
    fullPage?: boolean;
  }): Promise<{ data: string; format: string; error?: string }> {
    const fmt = options?.format ?? 'png';
    try {
      await this.ensureSession();
      this.resetInactivityTimer();
      const escaped = await this.rejectIfPageEscaped();
      if (escaped) {
        return { data: '', format: fmt, error: escaped };
      }

      const { Page } = this.client;
      const result = await Page.captureScreenshot({
        format: fmt === 'png' ? 'png' : fmt === 'webp' ? 'webp' : 'jpeg',
        quality: fmt === 'png' ? undefined : (options?.quality ?? 80),
        captureBeyondViewport: options?.fullPage ?? false,
      });

      return { data: result.data, format: fmt };
    } catch (error) {
      return {
        data: '',
        format: fmt,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async evaluate(
    expression: string,
    returnByValue = true,
  ): Promise<{ value: unknown; type: string; error?: string }> {
    try {
      await this.ensureSession();
      this.resetInactivityTimer();
      const escaped = await this.rejectIfPageEscaped();
      if (escaped) {
        return { value: null, type: 'error', error: escaped };
      }

      const { Runtime } = this.client;
      const result = await Runtime.evaluate({
        expression,
        returnByValue,
        awaitPromise: true,
        timeout: 10000,
        ...this.heldContextParams(),
      });

      if (result.exceptionDetails) {
        return {
          value: null,
          type: 'error',
          error:
            result.exceptionDetails.exception?.description ??
            result.exceptionDetails.text ??
            'Evaluation error',
        };
      }

      return { value: result.result.value, type: result.result.type };
    } catch (error) {
      return {
        value: null,
        type: 'error',
        error: this.scriptErrorMessage(error),
      };
    }
  }

  async click(selector: string): Promise<{ success: boolean; error?: string }> {
    try {
      await this.ensureSession();
      this.resetInactivityTimer();

      const evalResult = await this.evaluate(
        `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return { found: false };
          el.click();
          return { found: true };
        })()`,
      );

      if (evalResult.error) {
        return { success: false, error: evalResult.error };
      }

      const val = evalResult.value as { found: boolean } | null;
      if (!val?.found) {
        return { success: false, error: `Element not found: ${selector}` };
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async type(
    selector: string,
    text: string,
  ): Promise<{ success: boolean; error?: string }> {
    try {
      await this.ensureSession();
      this.resetInactivityTimer();
      const focusResult = await this.evaluate(
        `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return { found: false };
          el.focus();
          return { found: true };
        })()`,
      );

      if (focusResult.error) {
        return { success: false, error: focusResult.error };
      }

      const val = focusResult.value as { found: boolean } | null;
      if (!val?.found) {
        return { success: false, error: `Element not found: ${selector}` };
      }
      const { Input, Runtime } = this.client;
      // No other await may sit between this check and the insert: page script
      // can move the focus in that time.
      if (this.sessionProfile && (await this.focusedFieldRefused(Runtime))) {
        this.reportCredentialFieldRefused();
        return { success: false, error: CREDENTIAL_FIELD_MESSAGE };
      }
      await Input.insertText({ text });

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async getContent(
    selector?: string,
  ): Promise<{ html: string; text: string; error?: string }> {
    try {
      await this.ensureSession();
      this.resetInactivityTimer();

      const sel = selector ? JSON.stringify(selector) : "'html'";

      const result = await this.evaluate(
        `(() => {
          const el = document.querySelector(${sel});
          if (!el) return { html: '', text: '', error: 'Element not found' };
          return { html: el.outerHTML, text: el.innerText || el.textContent || '' };
        })()`,
      );

      if (result.error) {
        return { html: '', text: '', error: result.error };
      }

      return result.value as { html: string; text: string; error?: string };
    } catch (error) {
      return {
        html: '',
        text: '',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async getNetworkRequests(limit = 50): Promise<{
    requests: Array<{
      url: string;
      method: string;
      status: number;
      type: string;
      size?: number;
    }>;
    error?: string;
  }> {
    if (!this.isConnected()) {
      return {
        requests: [],
        error: 'No active browser session. Navigate to a page first.',
      };
    }
    this.resetInactivityTimer();
    if (!(await this.currentPageAllowed())) {
      return { requests: [] };
    }
    const entries = this.networkEntries.slice(
      -Math.min(limit, MAX_NETWORK_ENTRIES),
    );
    const visible: NetworkEntry[] = [];
    for (const entry of entries) {
      if (entry.url.toLowerCase().startsWith('file:')) {
        const decision = await evaluateFileUrl(entry.url, this.sessionRoots);
        if (!decision.allowed) {
          continue;
        }
      }
      visible.push(entry);
    }
    return { requests: visible };
  }

  async close(): Promise<void> {
    this.closeGeneration += 1;
    if (this.sessionPromise && (this.requestedProfile || this.sessionProfile)) {
      // A profile browser still starts. createSession() sees the new
      // generation, stops, and closes what it launched.
      await Promise.allSettled([this.sessionPromise]);
    }
    await this.cleanup();
  }

  async status(): Promise<{
    connected: boolean;
    url?: string;
    title?: string;
    uptimeMs?: number;
    autoCloseInMs?: number;
    headless?: boolean;
    recording?: boolean;
    viewport?: { width: number; height: number };
    profile?: string;
    network?: string;
  }> {
    if (!this._connected || !this.client) {
      return { connected: false };
    }

    const uptimeMs = this.startedAt ? Date.now() - this.startedAt : 0;
    const autoCloseInMs = this.startedAt
      ? Math.max(0, this.maxLifetimeMs() - uptimeMs)
      : 0;
    const metadata = {
      connected: true,
      uptimeMs,
      autoCloseInMs,
      headless: this._headless,
      recording: this.recorder?.isRecording() ?? false,
      viewport: { ...this._viewport },
      ...(this.sessionProfile ? { profile: this.sessionProfile.id } : {}),
      ...(this.networkNotice ? { network: this.networkNotice } : {}),
    };
    if (!(await this.currentPageAllowed())) {
      return metadata;
    }

    try {
      const { Runtime } = this.client;
      const result = await Runtime.evaluate({
        expression:
          'JSON.stringify({ url: location.href, title: document.title })',
        returnByValue: true,
      });

      const pageInfo = JSON.parse(result.result.value as string) as {
        url: string;
        title: string;
      };

      return {
        ...metadata,
        url: pageInfo.url,
        title: pageInfo.title,
      };
    } catch {
      return metadata;
    }
  }

  isConnected(): boolean {
    return this._connected && !!this.client;
  }

  async getCurrentUrl(): Promise<string | undefined> {
    if (!this.isConnected()) {
      return undefined;
    }
    try {
      return await this.readCurrentUrl();
    } catch {
      // degradation-audit: optional-capability - the contract reports an
      // unreadable URL as undefined, and the caller then refuses.
      return undefined;
    }
  }

  activeProfileId(): string | undefined {
    return this.sessionProfile?.id;
  }

  /**
   * Clean up resources. Call on extension deactivation.
   */
  async dispose(): Promise<void> {
    await this.close();
  }

  private async ensureSession(): Promise<void> {
    for (;;) {
      if (
        !this.rootsDirty &&
        this.appliedRootsGeneration === this.rootsGeneration &&
        sameProfileLaunch(this.requestedProfile, this.sessionProfile) &&
        this._connected &&
        this.client &&
        this.chrome
      ) {
        return;
      }
      if (this.sessionPromise) {
        await this.sessionPromise;
        continue;
      }

      this.sessionPromise = this.createSession();
      try {
        await this.sessionPromise;
      } finally {
        this.sessionPromise = null;
      }
    }
  }

  private async createSession(): Promise<void> {
    const pendingOptions: BrowserSessionOptions = { ...this._pendingOptions };
    const profile = this.requestedProfile;
    const closeGeneration = this.closeGeneration;
    await this.cleanup();
    this.sessionProfile = profile;
    if (!profile) {
      await this.startSession(pendingOptions, undefined, closeGeneration);
      return;
    }
    try {
      await this.startSession(pendingOptions, profile, closeGeneration);
    } catch (error) {
      await this.cleanup();
      throw error;
    }
  }

  private async startSession(
    pendingOptions: BrowserSessionOptions,
    profile: BrowserProfileLaunch | undefined,
    closeGeneration: number,
  ): Promise<void> {
    const assertStillWanted = (): void => {
      if (profile && this.closeGeneration !== closeGeneration) {
        throw new Error('The browser was closed while it was starting.');
      }
    };

    await loadDependencies();

    if (!launchChrome || !CDPClient) {
      throw new Error(
        'Chrome dependencies not available. Ensure chrome-launcher and chrome-remote-interface are installed.',
      );
    }
    this._headless = pendingOptions.headless ?? false;
    this._viewport = pendingOptions.viewport
      ? { ...pendingOptions.viewport }
      : { ...DEFAULT_VIEWPORT };
    this.networkNotice = undefined;
    const proxy = profile ? undefined : await this.openConnectionProxy();
    try {
      if (profile) {
        this.chrome = await launchProfileChrome(
          profile,
          buildProfileChromeFlags(this._viewport, this._headless),
          launchChrome,
        );
      } else {
        this.chrome = await launchChrome({
          chromeFlags: [
            ...this.sandboxChromeFlags(),
            ...(proxy ? connectionProxyFlags(proxy.port) : []),
          ],
          prefs: NO_PRELOAD_PREFERENCES,
          port: 0,
        });
      }
    } catch (error) {
      await proxy?.stop();
      if (error instanceof BrowserProfileInUseError) {
        throw error;
      }
      throw new Error(
        `Chrome/Chromium not found. Please install Google Chrome to use browser automation tools. ` +
          `(${error instanceof Error ? error.message : String(error)})`,
      );
    }
    if (profile) {
      this.releaseDebugPort = blockProfileDebugPort(this.chrome.port);
    } else {
      this.connectionProxy = proxy;
      this.releaseSandboxPort = holdDevToolsPort(this.chrome.port);
    }
    assertStillWanted();
    try {
      this.client = profile
        ? await this.connectAgentTab(CDPClient, this.chrome.port)
        : await CDPClient({ port: this.chrome.port });
      this.browserClient = await this.connectBrowser(this.chrome.port);
    } catch (error) {
      await this.cleanup();
      throw new Error(
        `Failed to connect to Chrome: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    assertStillWanted();
    const { Page, Network, Runtime, Emulation } = this.client;
    const browserClient = this.browserClient;
    browserClient.on('disconnect', () => {
      // Without this connection a new popup has no guard: end the session.
      if (this.browserClient === browserClient) {
        this.cleanupInBackground();
      }
    });
    const guard = new BrowserRequestGuard(this.client, browserClient, {
      profile: () => this.sessionProfile,
      workspaceRoots: () => this.sessionRoots,
      allowLocalhost: () => this.allowLocalhost,
    });
    try {
      await Page.enable();
      await Network.enable();
      if (profile) {
        this.trackFrameContexts(Runtime);
      }
      await Runtime.enable();
      if (profile) {
        // A service worker that the profile already holds can answer a
        // navigation before the Fetch domain sees it.
        await Network.setBypassServiceWorker({ bypass: true });
      }
      await guard.install();
      this.guard = guard;
    } catch {
      await this.cleanup();
      throw new Error('Browser file-access guard could not be installed.');
    }
    if (profile) {
      await this.applyDownloadPolicy(this.client, profile);
      this.watchProfileClients(this.client, browserClient);
    }
    await Emulation.setDeviceMetricsOverride({
      width: this._viewport.width,
      height: this._viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    this.networkEntries = [];
    this.pendingResponses.clear();

    Network.requestWillBeSent(
      (
        params: {
          requestId: string;
          request: { url: string; method: string };
          type?: string;
        },
        sessionId?: string,
      ) => {
        if (sessionId !== undefined) {
          return; // a popup or an embedded frame, not the agent's tab
        }
        this.pendingResponses.set(params.requestId, {
          method: params.request.method,
          url: params.request.url,
          type: params.type ?? 'Other',
        });
      },
    );

    Network.responseReceived(
      (
        params: {
          requestId: string;
          response: {
            status: number;
            headers?: Record<string, string>;
          };
        },
        sessionId?: string,
      ) => {
        if (sessionId !== undefined) {
          return;
        }
        const pending = this.pendingResponses.get(params.requestId);
        if (pending) {
          const contentLength = params.response.headers?.['content-length'];
          this.networkEntries.push({
            url: pending.url,
            method: pending.method,
            status: params.response.status,
            type: pending.type,
            size: contentLength ? parseInt(contentLength, 10) : undefined,
          });

          if (this.networkEntries.length > MAX_NETWORK_ENTRIES) {
            this.networkEntries =
              this.networkEntries.slice(-MAX_NETWORK_ENTRIES);
          }

          this.pendingResponses.delete(params.requestId);
        }
      },
    );

    assertStillWanted();
    if (this.browserClient !== browserClient) {
      throw new Error('The browser closed while it was starting.');
    }
    // Re-read roots after the awaits. A configureSession during launch
    // updates _pendingOptions; publishing that list here keeps it.
    this.sessionRoots = Object.freeze([
      ...(this._pendingOptions.workspaceRoots ?? []),
    ]);
    this.appliedRootsGeneration = this.rootsGeneration;
    this.rootsDirty = false;
    // Consumed after the awaits, so a configureSession during launch is
    // published above and is not discarded by cleanup(). When the profile
    // changed during launch, ensureSession() starts again and needs them.
    if (sameProfileLaunch(this.requestedProfile, this.sessionProfile)) {
      this._pendingOptions = {};
    }
    this._connected = true;
    this.startedAt = Date.now();
    this.resetInactivityTimer();
    this.lifetimeTimer = setTimeout(
      () => this.cleanupInBackground(),
      this.maxLifetimeMs(),
    );
  }

  /**
   * The proxy of a sandbox session. With a system proxy (company network) the
   * browser keeps the system settings, and the status says so.
   */
  private async openConnectionProxy(): Promise<
    BrowserConnectionProxy | undefined
  > {
    if (
      this.resolveSystemProxy &&
      (await systemProxyInUse(this.resolveSystemProxy))
    ) {
      this.networkNotice =
        'A system proxy is in use, so the browser connects through it. ' +
        'Ptah applies its address rules to the requests that the browser reports.';
      return undefined;
    }
    return startBrowserConnectionProxy({
      allowLocalhost: () => this.allowLocalhost,
      lookup: createCachedLookup({ lookup: resolverProcessLookup }),
      ownPorts: ptahPorts,
      onFailure: (reason) => {
        this.networkNotice =
          `The browser connection proxy stopped (${reason}). New connections ` +
          'fail. Close the browser to start again.';
      },
    });
  }

  private sandboxChromeFlags(): string[] {
    // A file:// document has an opaque origin unless Chrome is launched with
    // --allow-file-access-from-files. That flag, and --disable-web-security,
    // stay absent: script fetch of another file fails. Request interception
    // is what stops a link, redirect, frame or subresource whose realpath
    // leaves the workspace. Do not cache that realpath.
    const chromeFlags = [
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-translate',
      '--disable-background-networking',
      `--window-size=${this._viewport.width},${this._viewport.height}`,
    ];
    if (this._headless) {
      chromeFlags.unshift('--headless');
    }
    return chromeFlags;
  }

  /**
   * Opens the agent's own tab and connects to it. A profile can restore old
   * tabs, and extensions can open pages: no tool may drive those.
   */
  private async connectAgentTab(
    cdp: NonNullable<typeof CDPClient>,
    port: number,
  ): Promise<any> {
    const tab = await cdp.New({ port, url: 'about:blank' });
    if (typeof tab?.id !== 'string' || tab.id.length === 0) {
      throw new Error('Chrome did not open a tab for the agent.');
    }
    return cdp({ port, target: tab.id });
  }

  private async applyDownloadPolicy(
    client: any,
    profile: BrowserProfileLaunch,
  ): Promise<void> {
    if (profile.allowDownloads && !profile.downloadDir) {
      throw new Error(
        'Browser downloads are allowed for this profile, but no download folder is set.',
      );
    }
    try {
      await client.Browser.setDownloadBehavior(
        profile.allowDownloads
          ? { behavior: 'allow', downloadPath: profile.downloadDir }
          : { behavior: 'deny' },
      );
    } catch (error) {
      throw new Error(
        `Browser download policy could not be applied: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private watchProfileClients(client: any, browserClient: any): void {
    type Navigated = { frame?: { url?: unknown; parentId?: string } };
    client.Page.frameNavigated(({ frame }: Navigated, sessionId?: string) => {
      if (sessionId === undefined) {
        this.reportFrameNavigated(frame, false);
      }
    });
    browserClient.Page.frameNavigated(({ frame }: Navigated) =>
      this.reportFrameNavigated(frame, true),
    );
    // The user can close the agent's tab. The next tool call then starts
    // again. The browser itself stays until a close or a timer.
    client.on('disconnect', () => {
      if (this.client === client) {
        this._connected = false;
      }
    });
  }

  private reportFrameNavigated(
    frame: { url?: unknown; parentId?: string } | undefined,
    popup: boolean,
  ): void {
    if (!frame || frame.parentId || typeof frame.url !== 'string') {
      return;
    }
    try {
      this.sessionProfile?.onFrameNavigated?.(frame.url, { popup });
    } catch {
      // degradation-audit: optional-capability - the report is best effort;
      // the document guard already decided about this navigation.
    }
  }

  private reportCredentialFieldRefused(): void {
    try {
      this.sessionProfile?.onCredentialFieldRefused?.();
    } catch {
      // degradation-audit: optional-capability - the report is best effort;
      // the field is refused in any case.
    }
  }

  /** Must run before Runtime.enable, which reports the contexts that exist. */
  private trackFrameContexts(runtime: any): void {
    this.frameContexts.clear();
    runtime.executionContextCreated(
      (
        params: {
          context: {
            uniqueId?: string;
            auxData?: { isDefault?: boolean; frameId?: string };
          };
        },
        sessionId?: string,
      ) => {
        const { uniqueId, auxData } = params.context;
        if (
          sessionId === undefined &&
          uniqueId &&
          auxData?.isDefault &&
          auxData.frameId
        ) {
          this.frameContexts.set(auxData.frameId, uniqueId);
        }
      },
    );
    runtime.executionContextsCleared((_params: unknown, sessionId?: string) => {
      if (sessionId === undefined) {
        this.frameContexts.clear();
      }
    });
  }

  async holdPage(): Promise<string | undefined> {
    this.heldContext = undefined;
    if (!this.isConnected()) {
      return undefined;
    }
    try {
      const { Page, Runtime } = this.client;
      const tree = await Page.getFrameTree();
      const context = this.frameContexts.get(tree?.frameTree?.frame?.id);
      if (context === undefined) {
        return undefined;
      }
      // The URL comes from the held document itself, so the two always match.
      const probe = await Runtime.evaluate({
        expression: 'location.href',
        returnByValue: true,
        timeout: 5000,
        uniqueContextId: context,
      });
      const href: unknown = probe.result?.value;
      if (probe.exceptionDetails || typeof href !== 'string') {
        return undefined;
      }
      this.heldContext = context;
      return href;
    } catch {
      // degradation-audit: optional-capability - the contract reports a page
      // that cannot be held as undefined, and the caller then refuses.
      return undefined;
    }
  }

  releasePage(): void {
    this.heldContext = undefined;
  }

  private heldContextParams(): { uniqueContextId?: string } {
    return this.heldContext === undefined
      ? {}
      : { uniqueContextId: this.heldContext };
  }

  /** Chrome reports a held document that is gone as an unknown context. */
  private scriptErrorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return this.heldContext !== undefined &&
      /uniqueContextId|context (?:with specified id|was destroyed)/i.test(
        message,
      )
      ? PAGE_CHANGED_MESSAGE
      : message;
  }

  /**
   * Keeps a frame of a recording. On a real profile a frame is dropped while
   * the page is one that the policy does not let the agent read.
   */
  private async keepRecordingFrame(data: string): Promise<void> {
    const { recorder, sessionProfile } = this;
    if (sessionProfile) {
      try {
        const url = await this.readCurrentUrl();
        if (
          url === undefined ||
          (await sessionProfile.allowDocumentRequest(url, {
            popup: false,
          })) !== true
        ) {
          return;
        }
      } catch {
        // degradation-audit: optional-capability - a frame whose page cannot
        // be checked is dropped (fail closed).
        return;
      }
    }
    if (recorder === this.recorder && recorder?.isRecording()) {
      recorder.addFrame(data);
    }
  }

  private maxLifetimeMs(): number {
    return this.sessionProfile ? PROFILE_MAX_LIFETIME_MS : MAX_LIFETIME_MS;
  }

  private resetInactivityTimer(): void {
    if (this.inactivityTimer) {
      clearTimeout(this.inactivityTimer);
    }
    const sandboxTimeout = this._headless
      ? INACTIVITY_TIMEOUT_MS
      : VISIBLE_INACTIVITY_TIMEOUT_MS;

    this.inactivityTimer = setTimeout(
      () => this.cleanupInBackground(),
      this.sessionProfile ? PROFILE_INACTIVITY_TIMEOUT_MS : sandboxTimeout,
    );
  }

  private cleanupInBackground(): void {
    // degradation-audit: optional-capability - an event has no caller to tell;
    // releaseSession() resets the session state also when a step fails.
    this.cleanup().catch((_cleanupError: unknown) => undefined);
  }

  /** Safe to call twice, at the same time, or from a timer. */
  private cleanup(): Promise<void> {
    this.cleanupPromise ??= this.releaseSession().finally(() => {
      this.cleanupPromise = null;
    });
    return this.cleanupPromise;
  }

  private async releaseSession(): Promise<void> {
    const { browserClient, chrome, client, recorder, connectionProxy } = this;
    const releaseSandboxPort = this.releaseSandboxPort;
    if (this.inactivityTimer) {
      clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }
    if (this.lifetimeTimer) {
      clearTimeout(this.lifetimeTimer);
      this.lifetimeTimer = null;
    }
    this._connected = false;
    try {
      if (recorder?.isRecording()) {
        const recordingDir = this.getRecordingDir();
        await recorder.stopRecording(recordingDir || undefined);
      }
    } finally {
      this.recorder = null;
      try {
        await this.stopBrowser(chrome, client, browserClient);
      } finally {
        // After Chrome: a browser that still runs keeps its only route.
        await connectionProxy?.stop();
        if (this.connectionProxy === connectionProxy) {
          this.connectionProxy = undefined;
        }
        releaseSandboxPort?.();
        if (this.releaseSandboxPort === releaseSandboxPort) {
          this.releaseSandboxPort = undefined;
        }
        // A sandbox launch can finish during this cleanup; keep its handles.
        if (this.client === client) {
          this.client = null;
          this.guard = null;
        }
        if (this.browserClient === browserClient) {
          this.browserClient = null;
        }
        if (this.chrome === chrome) {
          this.chrome = null;
        }
        this.releaseDebugPort?.();
        this.releaseDebugPort = undefined;
        this.heldContext = undefined;
        this.frameContexts.clear();
        this.sessionProfile = undefined;
        this.screencastListenerRegistered = false;
        this.startedAt = null;
        this.sessionRoots = Object.freeze([]);
        this.networkEntries = [];
        this.pendingResponses.clear();
      }
    }
  }

  private async stopBrowser(
    chrome: any,
    client: any,
    browserClient: any,
  ): Promise<void> {
    try {
      if (chrome && this.sessionProfile) {
        await closeProfileChrome(chrome, () =>
          this.requestBrowserClose(chrome.port, browserClient),
        );
      }
    } finally {
      try {
        await Promise.all([client?.close(), browserClient?.close()]);
      } finally {
        if (chrome && !this.sessionProfile) {
          await chrome.kill();
        }
      }
    }
  }

  private async requestBrowserClose(
    port: number,
    browserClient: any,
  ): Promise<void> {
    if (browserClient) {
      try {
        await browserClient.Browser.close();
        return;
      } catch {
        // degradation-audit: optional-capability - the connection is lost, or
        // Chrome already exits. A new connection works in the first case, and
        // closeProfileChrome() covers the rest.
      }
    }
    await (await this.connectBrowser(port)).Browser.close();
  }

  private async connectBrowser(port: number): Promise<any> {
    const version = await CDPClient?.Version({ port });
    if (!CDPClient || !version?.webSocketDebuggerUrl) {
      throw new Error('Chrome did not report its browser endpoint.');
    }
    return CDPClient({ port, target: version.webSocketDebuggerUrl });
  }

  /**
   * True when the focused element must not receive text. A probe that fails
   * refuses.
   */
  private async focusedFieldRefused(runtime: {
    evaluate(params: {
      expression: string;
      returnByValue: boolean;
      timeout: number;
      uniqueContextId?: string;
    }): Promise<{ result?: { value?: unknown }; exceptionDetails?: unknown }>;
  }): Promise<boolean> {
    try {
      const probe = await runtime.evaluate({
        expression: FOCUSED_FIELD_PROBE_EXPRESSION,
        returnByValue: true,
        timeout: 5000,
        ...this.heldContextParams(),
      });
      return (
        probe.exceptionDetails !== undefined ||
        isCredentialField(probe.result?.value).refuse
      );
    } catch {
      // degradation-audit: optional-capability - a field that cannot be read
      // is refused (fail closed), and type() reports the refusal.
      return true;
    }
  }

  private async blockFileDestination(url: string): Promise<string | undefined> {
    if (!url.toLowerCase().startsWith('file:')) {
      return undefined;
    }
    const decision = await evaluateFileUrl(url, this.sessionRoots);
    return decision.allowed ? undefined : FILE_URL_BLOCKED_MESSAGE;
  }

  private async rejectIfPageEscaped(): Promise<string | undefined> {
    let href: string | undefined;
    try {
      href = await this.readCurrentUrl();
    } catch {
      return ESCAPED_PAGE_MESSAGE;
    }
    if (href === undefined) {
      return ESCAPED_PAGE_MESSAGE;
    }
    if (await toolMayReadPage(href, this.sessionRoots, this.allowLocalhost)) {
      return undefined;
    }
    // A click or a script can lead to a refused document after navigate()
    // returned. Chrome then shows its error page.
    const blockedReason = href.startsWith('chrome-error:')
      ? this.guard?.takeBlockedReason()
      : undefined;
    await this.blankEscapedPage();
    return blockedReason ?? ESCAPED_PAGE_MESSAGE;
  }

  private async currentPageAllowed(): Promise<boolean> {
    let href: string | undefined;
    try {
      href = await this.readCurrentUrl();
    } catch {
      // degradation-audit: optional-capability - an unreadable current URL
      // withholds the page (fail closed).
      return false;
    }
    if (typeof href !== 'string') {
      return false;
    }
    return toolMayReadPage(href, this.sessionRoots, this.allowLocalhost);
  }

  private async readCurrentUrl(): Promise<string | undefined> {
    const page = this.client?.Page as
      | {
          getFrameTree?: () => Promise<{
            frameTree?: { frame?: { url?: unknown; urlFragment?: unknown } };
          }>;
        }
      | undefined;
    if (!page || typeof page.getFrameTree !== 'function') {
      return undefined;
    }
    const tree = await page.getFrameTree();
    const frame = tree?.frameTree?.frame;
    if (typeof frame?.url !== 'string') return undefined;
    // Chrome reports the fragment apart; with it this is `location.href`.
    const { url, urlFragment } = frame;
    return typeof urlFragment === 'string' ? url + urlFragment : url;
  }

  private async blankEscapedPage(): Promise<void> {
    try {
      const page = this.client?.Page as
        | { navigate?: (params: { url: string }) => Promise<unknown> }
        | undefined;
      if (page && typeof page.navigate === 'function') {
        await page.navigate({ url: 'about:blank' });
      }
    } catch {
      // degradation-audit: optional-capability - blanking is best-effort;
      // callers still withhold content, screenshots and evaluation.
    }
  }

  async startRecording(options?: {
    maxFrames?: number;
    frameDelay?: number;
  }): Promise<{ success: boolean; error?: string }> {
    if (this.recorder?.isRecording()) {
      return {
        success: false,
        error:
          'Recording already in progress. Stop the current recording first.',
      };
    }

    try {
      await this.ensureSession();
      this.resetInactivityTimer();
      const escaped = await this.rejectIfPageEscaped();
      if (escaped) {
        return { success: false, error: escaped };
      }
      this.recorder = new ScreenRecorderService();
      const startResult = this.recorder.startRecording(options);
      if (!startResult.success) {
        return startResult;
      }
      const { Page } = this.client;
      await Page.startScreencast({
        format: 'jpeg',
        quality: 60,
        maxWidth: 1280,
        maxHeight: 720,
        everyNthFrame: 3,
      });
      if (!this.screencastListenerRegistered) {
        Page.screencastFrame(
          (params: {
            data: string;
            metadata: { timestamp: number };
            sessionId: number;
          }) => {
            // degradation-audit: optional-capability - the CDP frame ack is a
            // protocol courtesy to keep Chrome's screencast stream flowing; a
            // single missed ack does not lose the frame, which is already
            // handed to this.recorder.addFrame below.
            Page.screencastFrameAck({ sessionId: params.sessionId }).catch(
              (_ackError: unknown) => {},
            );
            void this.keepRecordingFrame(params.data);
          },
        );
        this.screencastListenerRegistered = true;
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async stopRecording(): Promise<{
    filePath: string;
    frameCount: number;
    durationMs: number;
    fileSizeBytes: number;
    truncated: boolean;
    error?: string;
  }> {
    if (!this.recorder?.isRecording()) {
      return {
        filePath: '',
        frameCount: 0,
        durationMs: 0,
        fileSizeBytes: 0,
        truncated: false,
        error: 'No recording in progress.',
      };
    }

    try {
      const escaped = await this.rejectIfPageEscaped();
      if (escaped) {
        if (this._connected && this.client) {
          const { Page } = this.client;
          // degradation-audit: optional-capability - the captured content is
          // withheld, but the CDP screencast must still be stopped so frames
          // and acks cannot keep flowing once the recorder is cleared.
          await Page.stopScreencast().catch((_stopError: unknown) => {});
        }
        this.recorder = null;
        return {
          filePath: '',
          frameCount: 0,
          durationMs: 0,
          fileSizeBytes: 0,
          truncated: false,
          error: escaped,
        };
      }
      if (this._connected && this.client) {
        const { Page } = this.client;
        // degradation-audit: optional-capability - the frames are already
        // captured by this.recorder; failing to formally stop the CDP
        // screencast (e.g. the browser session already closed) must not block
        // returning the recording that was successfully captured.
        await Page.stopScreencast().catch((_stopError: unknown) => {});
      }
      const recordingDir = this.getRecordingDir();
      return await this.recorder.stopRecording(recordingDir || undefined);
    } catch (error) {
      return {
        filePath: '',
        frameCount: 0,
        durationMs: 0,
        fileSizeBytes: 0,
        truncated: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
