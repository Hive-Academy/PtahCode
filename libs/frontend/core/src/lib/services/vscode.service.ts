import { Injectable, inject, signal } from '@angular/core';
import {
  isSafeExternalUrl,
  MESSAGE_TYPES,
  type RemoteCapabilitySnapshot,
} from '@ptah-extension/shared';
import { LoggingService } from './logging.service';
import type { MessageHandler } from './message-router.types';

/**
 * Webview Configuration
 */
export interface WebviewConfig {
  isVSCode: boolean;
  theme: 'light' | 'dark' | 'high-contrast';
  workspaceRoot: string;
  workspaceName: string;
  extensionUri: string;
  baseUri: string;
  iconUri: string;
  userIconUri: string;
  /** Unique panel identifier for multi-webview support. Empty string for sidebar. */
  panelId?: string;
  /** Session ID to auto-load when panel opens (used by pop-out feature). */
  initialSessionId?: string | null;
  /** Session name for auto-loaded session tab title. */
  initialSessionName?: string | null;
  /** Whether the webview is running inside Electron (set by preload script). */
  isElectron?: boolean;
  /** OS platform from Electron main process: 'darwin', 'win32', 'linux'. */
  platform?: string;
  gpuCompositing?: 'hardware' | 'software' | 'disabled';
  /** Temporary bootstrap-only rollback switch for the zoneless webview. */
  zoneChangeDetectionFallback?: boolean;
  /** Electron dev instance only (unpackaged, NODE_ENV=development). */
  isDevInstance?: boolean;
  /**
   * Set only by the remote-access browser bridge (a paired phone or browser). Such a client
   * also reports `isElectron: true`, so desktop-only admin surfaces must check this flag first.
   */
  isRemoteClient?: boolean;
  remoteCapabilities?:
    | RemoteCapabilitySnapshot
    | { incomplete: true; permissionCeiling: 'auto-edit'; alwaysAllow: false };
}

/**
 * VS Code Webview API interface
 * This is the API provided by VS Code to webviews
 */
interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

/**
 * Extended window interface with VS Code globals
 * These are injected by the extension host before Angular bootstraps
 */
interface PtahWindow extends Window {
  vscode?: VsCodeApi;
  ptahConfig?: WebviewConfig;
  ptahPreviousState?: unknown;
}

/**
 * Safely get the extended window object
 */
function getPtahWindow(): PtahWindow {
  return window as unknown as PtahWindow;
}

/**
 * VSCodeService - Bridge between Angular webview and VS Code extension host
 *
 * Core responsibilities:
 * 1. Provide webview configuration (workspaceRoot, theme, URIs)
 * 2. Expose VS Code API for message sending (used by ClaudeRpcService)
 * 3. Manage webview state persistence (getState/setState)
 *
 * Message routing is handled by MessageRouterService (decoupled via handler pattern).
 * This service is initialized via APP_INITIALIZER before Angular bootstrap.
 */
@Injectable({
  providedIn: 'root',
})
export class VSCodeService implements MessageHandler {
  private vscode: VsCodeApi | null = null;
  // Electron getState is synchronous IPC. Read once per workspace and merge
  // pending async writes into this cache so later writes preserve every key.
  private pendingElectronState: {
    root: string;
    state: Record<string, unknown>;
  } | null = null;
  private readonly logger = inject(LoggingService);
  private readonly _config = signal<WebviewConfig>({
    isVSCode: false,
    theme: 'dark',
    workspaceRoot: '',
    workspaceName: '',
    extensionUri: '',
    baseUri: '',
    iconUri: '',
    userIconUri: '',
    panelId: '',
    isElectron: false,
  });

  private readonly _isConnected = signal(false);
  readonly config = this._config.asReadonly();
  readonly isConnected = this._isConnected.asReadonly();
  readonly handledMessageTypes = [
    MESSAGE_TYPES.WORKSPACE_CHANGED,
    MESSAGE_TYPES.REMOTE_RECONNECTED,
  ] as const;

  /**
   * WORKSPACE_CHANGED handler — intentionally no origin-drop logic.
   *
   * `updateWorkspaceRoot` is idempotent: it sets the same signal value,
   * which Angular's signal equality check (Object.is) silently no-ops.
   * Self-echo suppression is the responsibility of ElectronLayoutService,
   * which owns the user-initiated switch flow. This handler only updates
   * the workspace root string for the VS Code host context.
   */
  handleMessage(message: { type: string; payload?: unknown }): void {
    if (message.type === MESSAGE_TYPES.REMOTE_RECONNECTED) {
      this.refreshRemoteCapabilities();
      return;
    }
    const payload = message.payload as
      { workspaceInfo?: { path?: string } | null } | undefined;
    const path = payload?.workspaceInfo?.path;
    if (path) {
      this.updateWorkspaceRoot(path);
    }
  }

  constructor() {
    this.initializeFromGlobals();
  }

  /**
   * Initialize from VS Code injected globals
   *
   * IMPORTANT: The extension host injects these globals BEFORE Angular bootstraps:
   * - window.vscode: The VS Code API (from acquireVsCodeApi())
   * - window.ptahConfig: Webview configuration (theme, workspace, URIs)
   * - window.ptahPreviousState: Restored state from previous session
   *
   * This approach is safer than calling acquireVsCodeApi() because:
   * 1. acquireVsCodeApi() can only be called once per webview lifetime
   * 2. Extension host calls it in the bootstrap script before Angular loads
   * 3. We just reference the already-acquired API from window.vscode
   */
  private initializeFromGlobals(): void {
    const ptahWindow = getPtahWindow();
    if (ptahWindow.vscode) {
      this.vscode = ptahWindow.vscode;
      this._isConnected.set(true);
      if (ptahWindow.ptahConfig) {
        this._config.set(ptahWindow.ptahConfig);
      } else {
        console.warn('VSCodeService: VS Code API found but no ptahConfig');
      }
    } else {
      this._isConnected.set(false);
    }
  }

  /**
   * After an in-place reconnect the remote bridge replaces `window.ptahConfig`
   * with a freshly validated one. Take only the capability snapshot from that
   * global (never from the message payload) so the permission getters follow
   * the host as it is now. This must run before the other reconnect handlers
   * re-pull data: this service is registered ahead of them. A desktop or
   * non-remote renderer is left untouched.
   */
  private refreshRemoteCapabilities(): void {
    if (!this._config().isRemoteClient) return;
    const fresh = getPtahWindow().ptahConfig;
    if (!fresh || fresh.isRemoteClient !== true) return;
    const next = fresh.remoteCapabilities;
    if (this._config().remoteCapabilities === next) return;
    this._config.update((current) => ({
      ...current,
      remoteCapabilities: next,
    }));
  }

  getAssetUri(relativePath: string): string {
    const config = this.config();
    if (config.isElectron) {
      return `./${relativePath}`;
    }
    if (this.isConnected() && config.extensionUri) {
      return `${config.extensionUri}/${relativePath}`;
    }
    return `/${relativePath}`;
  }

  /**
   * Update the workspace root and name in the config signal.
   * Called by ElectronLayoutService after workspace:switch RPC succeeds.
   * All consumers reading config().workspaceRoot will reactively see the new value.
   *
   * @param newPath - The new workspace folder path
   */
  updateWorkspaceRoot(newPath: string): void {
    if (this.config().workspaceRoot !== newPath) {
      this.pendingElectronState = null;
    }
    const workspaceName = newPath.split(/[/\\]/).pop() ?? 'Workspace';
    this._config.update((current) => ({
      ...current,
      workspaceRoot: newPath,
      workspaceName,
    }));
  }

  /**
   * Whether the webview is running inside Electron desktop app
   */
  get isElectron(): boolean {
    return this._config().isElectron === true;
  }

  /**
   * Whether this renderer runs in a remote browser paired through remote access.
   * Desktop-only admin surfaces (remote access settings, its pushes and RPCs) stay off here.
   */
  get isRemoteClient(): boolean {
    return this._config().isRemoteClient === true;
  }

  get remoteCapabilities(): WebviewConfig['remoteCapabilities'] {
    return this._config().remoteCapabilities;
  }

  /** Session-wide approval is available on desktop or with a complete version 2 host capability. */
  get alwaysAllowAvailable(): boolean {
    if (!this.isRemoteClient) return true;
    const capabilities = this.remoteCapabilities;
    return !!(
      capabilities &&
      !('incomplete' in capabilities) &&
      capabilities.v === 2 &&
      capabilities.alwaysAllow === true
    );
  }

  /** Full Auto is available on desktop or with a complete version 2 host capability. */
  get fullAutoAvailable(): boolean {
    if (!this.isRemoteClient) return true;
    const capabilities = this.remoteCapabilities;
    return !!(
      capabilities &&
      !('incomplete' in capabilities) &&
      capabilities.v === 2 &&
      capabilities.permissionCeiling === 'yolo'
    );
  }

  /**
   * Whether a remote client can reach `method` on the host right now. Always
   * true on desktop. On a remote client, a missing, old, or `incomplete` snapshot
   * means we do not yet know which methods the host allows, so every method
   * is treated as unavailable until a real snapshot arrives — the host's own
   * RPC gate refuses a disallowed method regardless, so failing closed here
   * only hides a UI affordance, never a security boundary.
   */
  isAvailableRemotely(method: string): boolean {
    if (!this.isRemoteClient) return true;

    const capabilities = this.remoteCapabilities;
    if (!capabilities || 'incomplete' in capabilities || capabilities.v !== 2)
      return false;
    return !capabilities.unavailable.some((entry) => entry.method === method);
  }

  /**
   * Opens `url` directly in a browser tab when a remote client cannot reach
   * `artifacts:openLink` on the host. Returns true when it handled the open
   * itself; false when the caller should still request the host RPC. A
   * non-http(s) URL is rejected here too (`isSafeExternalUrl`, the same rule
   * the host's own `ArtifactOpenLinkMessageSchema` enforces), as a local
   * backstop rather than relying on the host round-trip to catch it.
   */
  openExternalLinkFallback(url: string): boolean {
    if (this.isAvailableRemotely('artifacts:openLink')) return false;
    if (!isSafeExternalUrl(url)) return false;
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }

  /**
   * Get Ptah icon URI
   */
  getPtahIconUri(): string {
    return this.config().iconUri || this.getAssetUri('assets/ptah-icon.svg');
  }

  /**
   * Get Ptah user icon URI
   */
  getPtahUserIconUri(): string {
    return (
      this.config().userIconUri || this.getAssetUri('assets/user-icon.png')
    );
  }

  /**
   * Send message to VS Code extension host
   * Public wrapper for vscode.postMessage() to avoid type assertions
   */
  public postMessage(message: unknown): void {
    if (this.vscode) {
      this.vscode.postMessage(message);
    } else {
      console.warn(
        '[VSCodeService] postMessage called but VS Code API not available',
      );
    }
  }

  /**
   * Get a value from the webview state by key
   *
   * VS Code webview state is persisted across webview lifecycles.
   * This method provides keyed access to the state object.
   *
   * @param key - The key to retrieve from state
   * @returns The value if found, undefined otherwise
   */
  public getState<T>(key: string): T | undefined {
    if (!this.vscode) {
      return undefined;
    }

    if (this.config().isElectron) {
      return this.electronState()[key] as T | undefined;
    }
    const state = this.vscode.getState() as Record<string, unknown> | undefined;
    if (!state) {
      return undefined;
    }

    return state[key] as T | undefined;
  }

  private electronState(): Record<string, unknown> {
    if (!this.vscode) return {};
    const root = this.config().workspaceRoot;
    if (this.pendingElectronState?.root === root) {
      return this.pendingElectronState.state;
    }
    const start = performance.now();
    const value = this.vscode.getState();
    const duration = performance.now() - start;
    if (duration > 200) {
      // The Electron console bridge forwards text only, so the value is in the message.
      this.logger.warn(
        'VSCodeService',
        `slow sync state read ${JSON.stringify({ durationMs: Math.round(duration) })}`,
      );
    }
    const state =
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    this.pendingElectronState = { root, state };
    return state;
  }

  /**
   * Set a value in the webview state by key
   *
   * VS Code webview state is persisted across webview lifecycles.
   * This method provides keyed access to the state object, merging
   * with existing state to preserve other keys.
   *
   * @param key - The key to set in state
   * @param value - The value to store
   */
  public setState<T>(key: string, value: T): void {
    if (!this.vscode) {
      console.warn(
        '[VSCodeService] setState called but VS Code API not available',
      );
      return;
    }
    const config = this.config();
    const currentState = config.isElectron
      ? this.electronState()
      : (this.vscode.getState() as Record<string, unknown>) || {};
    const newState = { ...currentState, [key]: value };
    this.vscode.setState(newState);
    if (config.isElectron) {
      this.pendingElectronState = {
        root: config.workspaceRoot,
        state: newState,
      };
    }
  }
}

/**
 * Factory function for APP_INITIALIZER
 * Ensures VSCodeService is initialized before application bootstrap.
 */
export function initializeVSCodeService(
  _vscodeService: VSCodeService,
): () => void {
  return () => {};
}

/**
 * Provider function for VSCodeService with APP_INITIALIZER
 */
export function provideVSCodeService() {
  return [
    VSCodeService,
    {
      provide: 'APP_INITIALIZER',
      useFactory: initializeVSCodeService,
      deps: [VSCodeService],
      multi: true,
    },
  ];
}
