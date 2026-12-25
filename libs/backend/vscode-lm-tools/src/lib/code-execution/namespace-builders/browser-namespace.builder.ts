/**
 * Browser Namespace Builder
 *
 * CDP browser integration for AI agent access.
 * Builds the browser namespace with navigate, screenshot, evaluate, click,
 * type, getContent, networkRequests, close, and status methods.
 *
 * When IBrowserCapabilities is provided, delegates to the platform implementation.
 * When IBrowserCapabilities is absent, returns graceful degradation stubs
 * that return error objects with descriptive messages.
 *
 * Pattern: ide-namespace.builder.ts (IIDECapabilities + graceful degradation)
 */

import type {
  BrowserNamespace,
  BrowserNavigateResult,
  BrowserScreenshotResult,
  BrowserEvaluateResult,
  BrowserClickResult,
  BrowserTypeResult,
  BrowserContentResult,
  BrowserNetworkResult,
  BrowserStatusResult,
  BrowserRecordStartResult,
  BrowserRecordStopResult,
  ViewportDimensions,
} from '../types';
import { evaluateFileUrl, FILE_URL_BLOCKED_MESSAGE } from './browser-file-url';
import {
  BrowserProfileGate,
  type BrowserProfileHost,
} from './browser-profile-gate';
import { urlBlockedReason } from './private-network';

/**
 * Platform-specific browser automation capabilities interface.
 *
 * In Electron, this is implemented by ElectronBrowserCapabilities which uses
 * a dedicated hidden BrowserWindow with webContents.debugger for CDP access.
 *
 * In VS Code, this is implemented by ChromeLauncherBrowserCapabilities which
 * uses chrome-launcher to auto-discover Chrome and chrome-remote-interface
 * for CDP communication over WebSocket.
 *
 * In standalone/fallback mode, this interface is NOT provided, and
 * buildBrowserNamespace() returns graceful degradation stubs instead.
 */
/**
 * Session options that the agent can configure before a browser session is created.
 * These only take effect when creating a NEW session — if a session already exists,
 * they are stored for the next session creation.
 */
export interface BrowserSessionOptions {
  /** Whether to run in headless mode (default: false — visible browser) */
  headless?: boolean;
  /** Viewport dimensions (default: 1920x1080 — desktop) */
  viewport?: ViewportDimensions;
  /**
   * Host workspace roots snapshotted for the next browser session.
   * file: URLs are allowed only inside these roots. A later change
   * starts a new session; callers cannot widen the snapshot in place.
   */
  workspaceRoots?: readonly string[];
  /**
   * Mirrors ptah.browser.allowLocalhost for a follow-on http(s) URL.
   * Direct navigation still applies the same rule before this runs.
   */
  allowLocalhost?: boolean;
  /**
   * Persistent real-Chrome profile. Set by the host from policy, never from a
   * tool argument. An absent key changes nothing. An explicit `undefined`
   * selects the sandbox. A change starts a new browser on the next call.
   */
  profile?: BrowserProfileLaunch;
}

/** How the host wants a persistent Chrome profile to run. */
export interface BrowserProfileLaunch {
  readonly id: string;
  readonly userDataDir: string;
  /** Chrome executable. Absent: the installed Chrome is found. */
  readonly chromePath?: string;
  readonly allowDownloads: boolean;
  /** Required when `allowDownloads` is true. */
  readonly downloadDir?: string;
  /**
   * Asked before each non-file document request leaves the browser, also for
   * a redirect and for an embedded frame. Private hosts are already refused
   * then. Only `true` lets the request go; a throw or a rejection blocks it.
   * `popup` is true for a request inside a window that the agent tab opened.
   */
  readonly allowDocumentRequest: (
    url: string,
    context: { popup: boolean },
  ) => boolean | Promise<boolean>;
  /** Called after a top frame navigates. Best effort. */
  readonly onFrameNavigated?: (
    url: string,
    context: { popup: boolean },
  ) => void;
  /** Called when `type` refuses a credential field. Best effort. */
  readonly onCredentialFieldRefused?: () => void;
}

export interface IBrowserCapabilities {
  /**
   * Configure session options for the next browser session creation.
   * These options are consumed by ensureSession()/createSession() when
   * a new session is lazily started (e.g., on first navigate call).
   *
   * If a session already exists, the options are stored and will apply
   * when the current session is closed and a new one is created.
   */
  configureSession(options: BrowserSessionOptions): void;

  navigate(
    url: string,
    waitForLoad?: boolean,
  ): Promise<{ success: boolean; url: string; title: string; error?: string }>;

  screenshot(options?: {
    format?: string;
    quality?: number;
    fullPage?: boolean;
  }): Promise<{ data: string; format: string; error?: string }>;

  evaluate(
    expression: string,
    returnByValue?: boolean,
  ): Promise<{ value: unknown; type: string; error?: string }>;

  click(selector: string): Promise<{ success: boolean; error?: string }>;

  type(
    selector: string,
    text: string,
  ): Promise<{ success: boolean; error?: string }>;

  getContent(
    selector?: string,
  ): Promise<{ html: string; text: string; error?: string }>;

  getNetworkRequests(limit?: number): Promise<{
    requests: Array<{
      url: string;
      method: string;
      status: number;
      type: string;
      size?: number;
    }>;
    error?: string;
  }>;

  close(): Promise<void>;

  status(): Promise<{
    connected: boolean;
    url?: string;
    title?: string;
    uptimeMs?: number;
    autoCloseInMs?: number;
    headless?: boolean;
    recording?: boolean;
    viewport?: ViewportDimensions;
    /** Id of the persistent profile. Absent for a sandbox session. */
    profile?: string;
    /** How the browser connects, when that needs the caller's attention. */
    network?: string;
  }>;

  isConnected(): boolean;

  /**
   * URL of the top frame in the agent's tab. Never starts a browser:
   * `undefined` when none runs or when the URL cannot be read.
   */
  getCurrentUrl?(): Promise<string | undefined>;

  /**
   * Ties the next script, click and typing calls to the document that is open
   * now, and returns its URL. After a navigation these calls fail, so that an
   * action which was checked for one page never runs on another one.
   * `undefined` when no document can be held.
   */
  holdPage?(): Promise<string | undefined>;

  /** Ends {@link holdPage}. */
  releasePage?(): void;

  /**
   * Id of the profile that the current browser process uses, also while it
   * starts or closes. `undefined` for a sandbox browser or no browser.
   */
  activeProfileId?(): string | undefined;

  /** Start recording browser session frames for GIF assembly */
  startRecording(options?: {
    maxFrames?: number;
    frameDelay?: number;
  }): Promise<{ success: boolean; error?: string }>;

  /** Stop recording and assemble captured frames into a GIF file */
  stopRecording(): Promise<{
    filePath: string;
    frameCount: number;
    durationMs: number;
    fileSizeBytes: number;
    truncated: boolean;
    error?: string;
  }>;
}

const BLOCKED_SCHEMES = [
  'chrome:',
  'chrome-extension:',
  'about:',
  'data:',
  'javascript:',
];
const MAX_EXPRESSION_LENGTH = 64 * 1024; // 64KB
/**
 * Screenshot defaults when the caller names no format or quality. JPEG at
 * quality 60 is several times smaller than PNG for rendered UI, and every
 * screenshot is sent back to the model inline (TASK_2026_559 User Decision 3).
 */
const DEFAULT_SCREENSHOT_FORMAT = 'jpeg';
const DEFAULT_SCREENSHOT_QUALITY = 60;

/**
 * Validate a URL against the security blocklist.
 * http: and https: are allowed. file: is allowed only when the target exists
 * and its realpath stays inside a trusted host workspace root.
 * Loopback and private network hosts are blocked by default (configurable via
 * allowLocalhost). Cloud metadata hosts are always blocked. A DNS name is judged
 * by the addresses it resolves to.
 *
 * @param url - URL to validate
 * @param allowLocalhost - Whether to allow loopback and private network URLs (default: false)
 * @param workspaceRoots - Host-recorded workspace roots for file: containment
 * @returns Error message if URL is blocked, undefined if allowed
 */
export async function validateBrowserUrl(
  url: string,
  allowLocalhost = false,
  workspaceRoots: readonly string[] = [],
): Promise<string | undefined> {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'file:') {
      const decision = await evaluateFileUrl(url, workspaceRoots);
      return decision.allowed ? undefined : FILE_URL_BLOCKED_MESSAGE;
    }
    if (BLOCKED_SCHEMES.includes(parsed.protocol)) {
      return `Blocked: ${parsed.protocol} URLs are not allowed for security reasons. Only http:, https:, and workspace file: URLs are permitted.`;
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return `Blocked: ${parsed.protocol} URLs are not allowed. Only http:, https:, and workspace file: URLs are permitted.`;
    }
    return await urlBlockedReason(parsed, allowLocalhost);
  } catch {
    return `Blocked: Invalid URL "${url}". Only valid http:, https:, and workspace file: URLs are allowed.`;
  }
}

const BROWSER_NOT_AVAILABLE_MSG =
  'Browser capabilities not available on this platform. Browser automation requires either the Electron app (built-in) or Chrome installed on your system (VS Code extension).';

/**
 * Dependencies required to build the browser namespace.
 *
 * @property capabilities - Optional IBrowserCapabilities from DI.
 *   Provided in Electron (ElectronBrowserCapabilities) and VS Code (ChromeLauncherBrowserCapabilities).
 *   Undefined when no browser capabilities are available (graceful degradation).
 * @property getAllowLocalhost - Function returning the ptah.browser.allowLocalhost setting value.
 * @property getWorkspaceRoots - Host-recorded workspace roots. Caller-declared MCP roots are not included.
 */
export interface BrowserNamespaceDependencies {
  capabilities?: IBrowserCapabilities;
  getAllowLocalhost?: () => boolean;
  getWorkspaceRoots?: () => readonly string[];
  /** Real Chrome profiles. Absent: every caller gets `capabilities`. */
  profileHost?: BrowserProfileHost;
}

/**
 * Build the browser namespace with CDP-backed browser automation methods.
 *
 * When capabilities are provided, delegates all operations to the platform
 * implementation (Electron webContents.debugger or chrome-launcher + chrome-remote-interface).
 *
 * When capabilities are undefined, returns graceful degradation stubs that
 * return error objects with descriptive messages.
 *
 * @param deps - Dependencies (capabilities + config accessors)
 * @returns BrowserNamespace with all 9 methods
 */
export function buildBrowserNamespace(
  deps: BrowserNamespaceDependencies,
): BrowserNamespace {
  const { capabilities, getAllowLocalhost, getWorkspaceRoots, profileHost } =
    deps;

  // A host may register a placeholder under the browser token that has none
  // of these methods (the CLI does); treat it as no browser at all so every
  // tool answers with the not-available message instead of a TypeError.
  if (!capabilities || !implementsBrowserCapabilities(capabilities)) {
    return buildGracefulBrowserNamespace();
  }

  return buildCapabilityBackedBrowserNamespace(
    new BrowserProfileGate(capabilities, profileHost),
    getAllowLocalhost,
    getWorkspaceRoots,
  );
}

const BROWSER_CAPABILITY_METHODS: ReadonlyArray<keyof IBrowserCapabilities> = [
  'configureSession',
  'navigate',
  'screenshot',
  'evaluate',
  'click',
  'type',
  'getContent',
  'getNetworkRequests',
  'close',
  'status',
  'isConnected',
  'startRecording',
  'stopRecording',
];

function implementsBrowserCapabilities(
  capabilities: IBrowserCapabilities,
): boolean {
  return BROWSER_CAPABILITY_METHODS.every(
    (method) => typeof capabilities[method] === 'function',
  );
}

function buildCapabilityBackedBrowserNamespace(
  gate: BrowserProfileGate,
  getAllowLocalhost?: () => boolean,
  getWorkspaceRoots?: () => readonly string[],
): BrowserNamespace {
  return {
    navigate: async (params): Promise<BrowserNavigateResult> => {
      const allowLocalhost = getAllowLocalhost?.() ?? false;
      const workspaceRoots = getWorkspaceRoots?.() ?? [];
      const validationError = await validateBrowserUrl(
        params.url,
        allowLocalhost,
        workspaceRoots,
      );
      if (validationError) {
        return {
          success: false,
          url: params.url,
          title: '',
          error: validationError,
        };
      }
      if (params.viewport) {
        const { width, height } = params.viewport;
        if (
          !Number.isInteger(width) ||
          !Number.isInteger(height) ||
          width < 1 ||
          height < 1 ||
          width > 7680 ||
          height > 7680
        ) {
          return {
            success: false,
            url: params.url,
            title: '',
            error:
              'Invalid viewport dimensions. Width and height must be positive integers between 1 and 7680.',
          };
        }
      }

      try {
        return await gate.run(
          { tool: 'navigate', targetUrl: params.url },
          async (browser, profile) => {
            browser.configureSession({
              // The user must see each window of a real profile.
              ...(params.headless !== undefined &&
                !profile && { headless: params.headless }),
              ...(params.viewport && { viewport: params.viewport }),
              workspaceRoots,
              allowLocalhost,
              ...(profile && { profile }),
            });
            return browser.navigate(params.url, params.waitForLoad ?? true);
          },
        );
      } catch (error) {
        return {
          success: false,
          url: params.url,
          title: '',
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    screenshot: async (params): Promise<BrowserScreenshotResult> => {
      const format = params?.format ?? DEFAULT_SCREENSHOT_FORMAT;
      // png is lossless and ignores quality, so any value passed with it is
      // dropped unchecked; jpeg/webp need an integer 0-100 (CDP's range).
      const quality =
        format === 'png'
          ? undefined
          : (params?.quality ?? DEFAULT_SCREENSHOT_QUALITY);
      if (
        quality !== undefined &&
        (!Number.isInteger(quality) || quality < 0 || quality > 100)
      ) {
        return {
          data: '',
          format,
          error: 'Invalid quality. Must be an integer between 0 and 100.',
        };
      }

      try {
        return await gate.run({ tool: 'screenshot' }, (browser) =>
          browser.screenshot({ ...params, format, quality }),
        );
      } catch (error: unknown) {
        return {
          data: '',
          format,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    evaluate: async (params): Promise<BrowserEvaluateResult> => {
      if (params.expression.length > MAX_EXPRESSION_LENGTH) {
        return {
          value: null,
          type: 'error',
          error: `Expression exceeds maximum length of ${MAX_EXPRESSION_LENGTH} bytes (${params.expression.length} bytes provided).`,
        };
      }

      try {
        return await gate.run(
          { tool: 'evaluate', detail: { expression: params.expression } },
          (browser) =>
            browser.evaluate(params.expression, params.returnByValue ?? true),
        );
      } catch (error) {
        return {
          value: null,
          type: 'error',
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    click: async (params): Promise<BrowserClickResult> => {
      if (!params.selector || params.selector.trim().length === 0) {
        return { success: false, error: 'Selector cannot be empty' };
      }
      try {
        return await gate.run(
          { tool: 'click', detail: { selector: params.selector } },
          (browser) => browser.click(params.selector),
        );
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    type: async (params): Promise<BrowserTypeResult> => {
      if (!params.selector || params.selector.trim().length === 0) {
        return { success: false, error: 'Selector cannot be empty' };
      }
      if (params.text === undefined || params.text === null) {
        return { success: false, error: 'Text cannot be empty' };
      }
      try {
        return await gate.run(
          {
            tool: 'type',
            detail: { selector: params.selector, text: params.text },
          },
          (browser) => browser.type(params.selector, params.text),
        );
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    getContent: async (params): Promise<BrowserContentResult> => {
      try {
        return await gate.run({ tool: 'content' }, (browser) =>
          browser.getContent(params?.selector),
        );
      } catch (error) {
        return {
          html: '',
          text: '',
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    networkRequests: async (params): Promise<BrowserNetworkResult> => {
      try {
        return await gate.run({ tool: 'network' }, (browser) =>
          browser.getNetworkRequests(params?.limit ?? 50),
        );
      } catch (error) {
        return {
          requests: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    close: async (): Promise<{ success: boolean; error?: string }> => {
      try {
        await gate.close();
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    status: async (): Promise<BrowserStatusResult> => {
      try {
        return await gate.status();
      } catch (error) {
        return {
          connected: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    recordStart: async (params): Promise<BrowserRecordStartResult> => {
      try {
        return await gate.run({ tool: 'record_start' }, (browser) =>
          browser.startRecording(params),
        );
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },

    recordStop: async (): Promise<BrowserRecordStopResult> => {
      try {
        return await gate.run({ tool: 'record_stop' }, (browser) =>
          browser.stopRecording(),
        );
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
    },
  };
}

function buildGracefulBrowserNamespace(): BrowserNamespace {
  return {
    navigate: async (params) => ({
      success: false,
      url: params.url,
      title: '',
      error: BROWSER_NOT_AVAILABLE_MSG,
    }),
    screenshot: async () => ({
      data: '',
      format: 'png',
      error: BROWSER_NOT_AVAILABLE_MSG,
    }),
    evaluate: async () => ({
      value: null,
      type: 'error',
      error: BROWSER_NOT_AVAILABLE_MSG,
    }),
    click: async () => ({
      success: false,
      error: BROWSER_NOT_AVAILABLE_MSG,
    }),
    type: async () => ({
      success: false,
      error: BROWSER_NOT_AVAILABLE_MSG,
    }),
    getContent: async () => ({
      html: '',
      text: '',
      error: BROWSER_NOT_AVAILABLE_MSG,
    }),
    networkRequests: async () => ({
      requests: [],
      error: BROWSER_NOT_AVAILABLE_MSG,
    }),
    close: async () => ({
      success: false,
      error: BROWSER_NOT_AVAILABLE_MSG,
    }),
    status: async () => ({
      connected: false,
    }),
    recordStart: async () => ({
      success: false,
      error: BROWSER_NOT_AVAILABLE_MSG,
    }),
    recordStop: async () => ({
      filePath: '',
      frameCount: 0,
      durationMs: 0,
      fileSizeBytes: 0,
      truncated: false,
      error: BROWSER_NOT_AVAILABLE_MSG,
    }),
  };
}
