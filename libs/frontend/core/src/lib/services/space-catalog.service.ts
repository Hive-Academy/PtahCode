import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import type {
  SpaceConnection,
  SpaceConnectionState,
  SpaceListItem,
  SpaceManifestSnapshot,
  SpaceRemoveConnectionResult,
  SpaceSaveConnectionParams,
  SpaceSaveConnectionResult,
} from '@ptah-extension/shared';
import { ClaudeRpcService } from './claude-rpc.service';
import { VSCodeService } from './vscode.service';

const SPACE_LIST_RPC_TIMEOUT_MS = 360_000;
const SPACE_CATALOG_REFRESH_INTERVAL_MS = 60_000;
const LOOPBACK_DEV_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Lightweight navbar representation of one discovered Space.
 *
 * Lives in `@ptah-extension/core` (importing only `@ptah-extension/shared`
 * types) so `libs/frontend/chat`, `libs/frontend/mcp-apps-page`, and
 * `libs/frontend/spaces` stay acyclic and `@ptah-extension/spaces` stays
 * lazy-loaded.
 */
export interface SpaceNavEntry {
  readonly spaceId: string;
  readonly connectionId: string;
  readonly connectionName: string;
  readonly serverUrl: string;
  readonly isDevelopment: boolean;
  readonly title: string;
  readonly iconName?: string;
  /** Present only when a numeric count exists and the Space is not offline. */
  readonly count?: number;
  readonly state: SpaceConnectionState;
}

/**
 * Returns `true` for loopback HTTP development servers (`http://127.0.0.1`,
 * `http://localhost`, `http://[::1]`) per Spaces Plan Q4.
 */
export function isDevelopmentSpaceUrl(serverUrl: string): boolean {
  if (!serverUrl) return false;
  try {
    const url = new URL(serverUrl);
    if (url.protocol !== 'http:') return false;
    const host = (
      url.hostname.endsWith('.') ? url.hostname.slice(0, -1) : url.hostname
    ).toLowerCase();
    return LOOPBACK_DEV_HOSTS.has(host);
  } catch {
    // degradation-audit: optional-capability - invalid URL simply does not get a dev badge.
    return false;
  }
}

/**
 * Picks localized manifest text in order: exact locale (`ar-EG`), language
 * (`ar`), `en`, first key, then `fallbackName`, then `'Space'`.
 */
export function resolveSpaceLocalizedTitle(
  manifest: SpaceManifestSnapshot | null,
  fallbackName: string,
  locale: string,
): string {
  const title = manifest?.title;
  if (title) {
    const entries = Object.entries(title);
    const find = (key: string): string | undefined =>
      entries.find(
        ([candidate]) => candidate.toLowerCase() === key.toLowerCase(),
      )?.[1];
    const language = locale.split('-')[0] ?? '';
    const resolved =
      find(locale) ?? find(language) ?? find('en') ?? entries[0]?.[1];
    if (resolved) return resolved;
  }
  return fallbackName || 'Space';
}

/**
 * Resolves the Lucide icon name for a Space entry: top-level `manifest.icon`
 * (if present), else the home menu item's icon, else the first menu item with
 * an icon.
 */
export function extractSpaceIconName(
  manifest: SpaceManifestSnapshot | null,
): string | undefined {
  if (!manifest) return undefined;
  const topLevelIcon = (manifest as { readonly icon?: unknown }).icon;
  if (typeof topLevelIcon === 'string' && topLevelIcon.trim().length > 0) {
    return topLevelIcon;
  }
  const items = manifest.menu.flatMap((group) => group.items);
  const homeItem = items.find((item) => item.path === manifest.home);
  if (homeItem?.icon) return homeItem.icon;
  return items.find((item) => Boolean(item.icon))?.icon;
}

/**
 * Resolves the numeric badge count for a Space entry.
 *
 * Returns `undefined` when the Space is offline or has no numeric count
 * (never fabricates `0` when count is missing). Returns `0` when an explicit
 * numeric count of `0` is present and the Space is not offline.
 */
export function extractSpaceCount(
  manifest: SpaceManifestSnapshot | null,
  state: SpaceConnectionState,
): number | undefined {
  if (state === 'offline' || !manifest) return undefined;
  const topLevelCount = (manifest as { readonly count?: unknown }).count;
  if (
    typeof topLevelCount === 'number' &&
    Number.isFinite(topLevelCount) &&
    topLevelCount >= 0
  ) {
    return topLevelCount;
  }
  let total = 0;
  let foundNumeric = false;
  for (const group of manifest.menu) {
    for (const item of group.items) {
      if (
        typeof item.count === 'number' &&
        Number.isFinite(item.count) &&
        item.count >= 0
      ) {
        total += item.count;
        foundNumeric = true;
      }
    }
  }
  return foundNumeric ? total : undefined;
}

export function toSpaceNavEntry(
  item: SpaceListItem,
  connection: SpaceConnection | undefined,
  locale: string,
): SpaceNavEntry {
  const serverUrl = connection?.serverUrl ?? '';
  const iconName = extractSpaceIconName(item.manifest);
  const count = extractSpaceCount(item.manifest, item.state);
  return {
    spaceId: item.spaceId,
    connectionId: item.connectionId,
    connectionName: item.connectionName,
    serverUrl,
    isDevelopment: isDevelopmentSpaceUrl(serverUrl),
    title: resolveSpaceLocalizedTitle(
      item.manifest,
      item.connectionName,
      locale,
    ),
    ...(iconName !== undefined ? { iconName } : {}),
    ...(count !== undefined ? { count } : {}),
    state: item.state,
  };
}

@Injectable({ providedIn: 'root' })
export class SpaceCatalogService {
  private readonly rpc = inject(ClaudeRpcService, { optional: true });
  private readonly vscode = inject(VSCodeService, { optional: true });
  private readonly document = inject(DOCUMENT, { optional: true });
  private readonly destroyRef = inject(DestroyRef, { optional: true });

  private readonly _connections = signal<readonly SpaceConnection[]>([]);
  private readonly _spaces = signal<readonly SpaceNavEntry[]>([]);
  private readonly _loading = signal(false);

  private refreshGeneration = 0;
  private initialized = false;
  private syncStarted = false;

  readonly connections = this._connections.asReadonly();
  readonly spaces = this._spaces.asReadonly();
  readonly loading = this._loading.asReadonly();

  /** Spaces are desktop Electron only (never VS Code or remote browser clients). */
  get isDesktopAvailable(): boolean {
    return Boolean(this.vscode?.isElectron && !this.vscode?.isRemoteClient);
  }

  /**
   * Triggers a single initial catalog fetch on desktop Electron. Safe no-op on
   * VS Code, remote clients, and unit tests whose VSCodeService stub does not
   * expose a real postMessage bridge.
   */
  ensureLoaded(): void {
    if (this.initialized || !this.isDesktopAvailable || !this.rpc) return;
    if (
      this.rpc instanceof ClaudeRpcService &&
      typeof (this.vscode as { postMessage?: unknown } | null)?.postMessage !==
        'function'
    ) {
      return;
    }
    this.initialized = true;
    this.startSyncLifecycle();
    void this.refresh();
  }

  private startSyncLifecycle(): void {
    if (this.syncStarted) return;
    this.syncStarted = true;
    const doc = this.document;
    const win = doc?.defaultView;
    const onVisibilityChange = (): void => {
      if (
        doc?.visibilityState === 'visible' &&
        this._connections().length > 0 &&
        !this._loading()
      ) {
        void this.refresh();
      }
    };
    doc?.addEventListener('visibilitychange', onVisibilityChange);
    const intervalId = win
      ? win.setInterval(() => {
          if (
            doc?.visibilityState !== 'hidden' &&
            this._connections().length > 0 &&
            !this._loading()
          ) {
            void this.refresh();
          }
        }, SPACE_CATALOG_REFRESH_INTERVAL_MS)
      : null;
    this.destroyRef?.onDestroy(() => {
      doc?.removeEventListener('visibilitychange', onVisibilityChange);
      if (intervalId !== null && win) {
        win.clearInterval(intervalId);
      }
    });
  }

  async refresh(locale?: string): Promise<void> {
    if (!this.isDesktopAvailable || !this.rpc) {
      this._connections.set([]);
      this._spaces.set([]);
      return;
    }
    const generation = ++this.refreshGeneration;
    this._loading.set(true);
    try {
      const connResult = await this.rpc.call('space:listConnections', {});
      if (generation !== this.refreshGeneration) return;
      if (!connResult.success || !connResult.data) return;

      const connections = connResult.data.connections;
      this._connections.set(connections);
      if (connections.length === 0) {
        this._spaces.set([]);
        return;
      }
      const activeIds = new Set(connections.map((conn) => conn.id));
      this._spaces.update((entries) =>
        entries.filter((entry) => activeIds.has(entry.connectionId)),
      );

      const listResult = await this.rpc.call(
        'space:list',
        {},
        { timeout: SPACE_LIST_RPC_TIMEOUT_MS },
      );
      if (generation !== this.refreshGeneration) return;
      if (!listResult.success || !listResult.data) return;

      const resolvedLocale =
        locale || this.document?.defaultView?.navigator.language || 'en';
      const byId = new Map(connections.map((conn) => [conn.id, conn]));
      const entries = listResult.data.spaces.map((item) =>
        toSpaceNavEntry(item, byId.get(item.connectionId), resolvedLocale),
      );
      this._spaces.set(entries);
    } catch {
      // degradation-audit: optional-capability - Space catalog refresh failure keeps last known navbar entries.
    } finally {
      if (generation === this.refreshGeneration) {
        this._loading.set(false);
      }
    }
  }

  async saveConnection(
    params: SpaceSaveConnectionParams,
  ): Promise<SpaceSaveConnectionResult> {
    if (!this.isDesktopAvailable || !this.rpc) {
      return {
        ok: false,
        reason: 'key-not-saved',
        message: 'Spaces are available in the Ptah desktop app only.',
      };
    }
    try {
      const result = await this.rpc.call('space:saveConnection', params);
      if (!result.success || !result.data) {
        return {
          ok: false,
          reason: 'key-not-saved',
          message: 'Ptah could not save the connection.',
        };
      }
      if (result.data.ok) {
        const saved = result.data.connection;
        this._connections.update((current) => {
          const exists = current.some((entry) => entry.id === saved.id);
          return exists
            ? current.map((entry) => (entry.id === saved.id ? saved : entry))
            : [...current, saved];
        });
        void this.refresh();
      }
      return result.data;
    } catch {
      // degradation-audit: reported - caller renders the closed user-facing failure message.
      return {
        ok: false,
        reason: 'key-not-saved',
        message: 'Ptah could not save the connection.',
      };
    }
  }

  async removeConnection(
    connectionId: string,
  ): Promise<SpaceRemoveConnectionResult> {
    if (!this.isDesktopAvailable || !this.rpc) {
      return { ok: false, reason: 'not-found' };
    }
    try {
      const result = await this.rpc.call('space:removeConnection', {
        connectionId,
      });
      if (!result.success || !result.data) {
        return { ok: false, reason: 'not-found' };
      }
      if (result.data.ok) {
        this._connections.update((current) =>
          current.filter((entry) => entry.id !== connectionId),
        );
        this._spaces.update((current) =>
          current.filter((entry) => entry.connectionId !== connectionId),
        );
        void this.refresh();
      }
      return result.data;
    } catch {
      // degradation-audit: reported - caller surfaces connection removal failure.
      return { ok: false, reason: 'not-found' };
    }
  }
}
