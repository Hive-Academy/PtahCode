/**
 * Spaces (issue 2016): manages MCP App connections in the Electron main process.
 *
 * Uses plain `@modelcontextprotocol/sdk` `Client` + `StreamableHTTPClientTransport`
 * with static Bearer headers (no `authProvider`), `maxRetries: 0`, and
 * `spaceFetch` (`redirect: 'error'` + per-POST `AbortController`).
 *
 * Redaction invariant: never log, throw, or return raw `StreamableHTTPError.message`,
 * HTTP response bodies, server URLs, or app keys.
 */
import { createHash, randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  ErrorCode,
  McpError,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { IStateStorage } from '@ptah-extension/platform-core';
import type {
  SpaceAppRequestError,
  SpaceAppRequestParams,
  SpaceAppRequestResult,
  SpaceCloseParams,
  SpaceCloseResult,
  SpaceConnection,
  SpaceConnectionState,
  SpaceLaunchToolInfo,
  SpaceListConnectionStatus,
  SpaceListItem,
  SpaceListParams,
  SpaceListResult,
  SpaceManifestSnapshot,
  SpaceOpenParams,
  SpaceOpenResult,
  SpaceReportStateParams,
  SpaceReportStateResult,
  SpaceTransportErrorReason,
} from '@ptah-extension/shared';
import {
  buildSpaceCsp,
  buildSpaceDocumentUrl,
  classifySpaceServer,
  isAppVisibleTool,
  isValidSpacePath,
  parseSpaceLaunchTool,
  SpaceManifestSchema,
  spaceKeyFromDigest,
  type SpaceCspInput,
  type SpaceManifest,
} from '@ptah-extension/shared/mcp-apps-contracts';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  spaceAllowedHostsKey,
  spaceConnectionHost,
  spaceLastPathKey,
  spaceManifestKey,
} from './space-connection-store';
import { SPACE_APP_MIME_TYPE } from './space-document-source';
import {
  SPACE_REGISTRY_MAX_BYTES,
  type SpaceDocumentRegistry,
} from './space-document-registry';
import { createSpaceFetch, runWithSpaceFetchSignal } from './space-fetch';
import { isPublicSuffixHost } from './space-public-suffix';

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_MANIFEST_POLL_MS = 60_000;
const DEFAULT_OFFLINE_BACKOFF_MS: readonly number[] = [
  60_000, 120_000, 300_000,
];
const DEFAULT_REPORT_STATE_THROTTLE_MS = 1_000;
const MAX_CONCURRENT_APP_REQUESTS = 8;
const MAX_TOOL_PAGES = 100;
const MAX_UPSTREAM_ERROR_DEPTH = 16;
const MAX_UPSTREAM_STRING_LENGTH = 2048;
const MAX_UPSTREAM_ARRAY_LENGTH = 100;
const MAX_UPSTREAM_OBJECT_KEYS = 100;

const RECONNECTION_OPTIONS = {
  maxRetries: 0,
  initialReconnectionDelay: 1000,
  maxReconnectionDelay: 1000,
  reconnectionDelayGrowFactor: 1,
} as const;

type DiscoveredTool = Awaited<ReturnType<Client['listTools']>>['tools'][number];

interface DiscoveredLaunchSpace {
  readonly spaceId: string;
  readonly spaceKey: string;
  readonly launchToolName: string;
  readonly manifestToolName: string;
  readonly resourceUri: string;
  readonly tool: DiscoveredTool;
}

interface ManifestState {
  manifest: SpaceManifest | null;
  warning: string | null;
  inFlight: Promise<unknown | null> | null;
  queued: boolean;
  queuedExecution: {
    promise: Promise<unknown | null>;
    resolve: (err: unknown | null) => void;
    generation: number;
    connection: SpaceConnection;
    space: DiscoveredLaunchSpace;
  } | null;
  sequence: number;
}

interface InFlightConnect {
  readonly abortController: AbortController;
  readonly transport: StreamableHTTPClientTransport;
  readonly client: Client;
}

interface ConnectionSession {
  readonly connectionId: string;
  serverUrl: string;
  client: Client | null;
  transport: StreamableHTTPClientTransport | null;
  abortController: AbortController | null;
  inFlightConnect: InFlightConnect | null;
  connectPromise: Promise<void> | null;
  toolsPromise: Promise<void> | null;
  toolsGeneration: number | null;
  state: SpaceConnectionState;
  lastErrorReason: SpaceTransportErrorReason | null;
  offlineFailures: number;
  pollTimer: ReturnType<typeof setTimeout> | null;
  pollInFlight: boolean;
  nextPollDeadline: number | null;
  expectedPostErrorReconnects: number;
  activeRequests: number;
  toolsByName: Map<string, DiscoveredTool>;
  launchSpaces: Map<string, DiscoveredLaunchSpace>;
  manifests: Map<string, ManifestState>;
  knownKeys: Set<string>;
  droppedStream: boolean;
  disposingTransport: boolean;
  generation: number;
}

interface ActiveSpaceInstance {
  readonly instanceId: string;
  readonly spaceId: string;
  readonly connectionId: string;
  readonly host: string;
  readonly spaceKey: string;
  readonly abortController: AbortController;
  readonly openedOrder: number;
  inFlight: number;
}

interface ThrottleState {
  lastPersistedAt: number;
  pendingPath: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface SpaceTeardownEvent {
  readonly instanceId: string;
  readonly spaceId: string;
  readonly host: string;
  readonly spaceKey: string;
}

export interface AppConnectionManagerDeps {
  readonly store: {
    listConnections(): Promise<readonly SpaceConnection[]>;
    readKey(connectionId: string): Promise<string | undefined>;
    isRemoving?(connectionId: string): boolean;
    hasConnection?(connectionId: string): boolean;
    getRemovalGeneration?(connectionId: string): number;
  };
  readonly state: IStateStorage;
  readonly registry: SpaceDocumentRegistry;
  readonly logger: Pick<Logger, 'warn' | 'error'>;
  readonly fetch?: FetchLike;
  readonly requestTimeoutMs?: number;
  readonly manifestPollMs?: number;
  readonly offlineBackoffMs?: readonly number[];
  readonly reportStateThrottleMs?: number;
  readonly now?: () => number;
  readonly onInstanceClosed?: (instanceId: string) => void;
  readonly onSpaceTeardown?: (event: SpaceTeardownEvent) => void;
}

class InvalidResourceError extends Error {}
class InvalidResponseError extends Error {}
class RequestTimeoutError extends Error {}

function parseSpaceId(
  spaceId: string,
): { connectionId: string; launchToolName: string } | null {
  const separator = spaceId.indexOf(':');
  if (separator <= 0 || separator === spaceId.length - 1) return null;
  return {
    connectionId: spaceId.slice(0, separator),
    launchToolName: spaceId.slice(separator + 1),
  };
}

function decodeBase64Strict(raw: string): Uint8Array | null {
  const normalized = raw.replace(/\s+/g, '');
  const len = normalized.length;
  if (len === 0) return new Uint8Array(0);

  const maxEncodedLength = Math.ceil(SPACE_REGISTRY_MAX_BYTES / 3) * 4;
  if (len > maxEncodedLength) {
    throw new InvalidResourceError('size');
  }
  if (len % 4 !== 0) return null;

  let padding = 0;
  if (normalized.charCodeAt(len - 1) === 61 /* '=' */) {
    padding = 1;
    if (normalized.charCodeAt(len - 2) === 61 /* '=' */) {
      padding = 2;
    }
  }

  const dataEnd = len - padding;
  for (let i = 0; i < dataEnd; i++) {
    const code = normalized.charCodeAt(i);
    const isUpper = code >= 65 && code <= 90;
    const isLower = code >= 97 && code <= 122;
    const isDigit = code >= 48 && code <= 57;
    const isPlusOrSlash = code === 43 || code === 47;
    if (!isUpper && !isLower && !isDigit && !isPlusOrSlash) {
      return null;
    }
  }

  const estimatedBytes = (len * 3) / 4 - padding;
  if (estimatedBytes > SPACE_REGISTRY_MAX_BYTES) {
    throw new InvalidResourceError('size');
  }
  const decoded = Buffer.from(normalized, 'base64');
  if (decoded.byteLength > SPACE_REGISTRY_MAX_BYTES) {
    throw new InvalidResourceError('size');
  }
  return new Uint8Array(decoded);
}

function resourceContentBytes(item: unknown): Uint8Array | null {
  if (item === null || typeof item !== 'object') return null;
  const record = item as Record<string, unknown>;
  if (typeof record['text'] === 'string') {
    const encoded = new TextEncoder().encode(record['text']);
    if (encoded.byteLength > SPACE_REGISTRY_MAX_BYTES) {
      throw new InvalidResourceError('size');
    }
    return encoded;
  }
  if (typeof record['blob'] === 'string') {
    return decodeBase64Strict(record['blob']);
  }
  return null;
}

function extractCspMeta(item: unknown): SpaceCspInput | undefined {
  if (item === null || typeof item !== 'object') return undefined;
  const meta = (item as Record<string, unknown>)['_meta'];
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
    return undefined;
  }
  const ui = (meta as Record<string, unknown>)['ui'];
  if (ui === null || typeof ui !== 'object' || Array.isArray(ui)) {
    return undefined;
  }
  const csp = (ui as Record<string, unknown>)['csp'];
  if (csp === null || typeof csp !== 'object' || Array.isArray(csp)) {
    return undefined;
  }
  return csp as SpaceCspInput;
}

function toLaunchToolInfo(tool: DiscoveredTool): SpaceLaunchToolInfo {
  return {
    name: tool.name,
    ...(tool.title !== undefined ? { title: tool.title } : {}),
    ...(tool.description !== undefined
      ? { description: tool.description }
      : {}),
    ...(tool.inputSchema !== undefined
      ? { inputSchema: tool.inputSchema }
      : {}),
    ...(tool._meta !== undefined ? { _meta: tool._meta } : {}),
  };
}

function isStreamDropError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof StreamableHTTPError) return false;
  return (
    error.message.includes('SSE stream disconnected') ||
    error.message.includes('Failed to reconnect SSE stream') ||
    error.message.includes('Failed to open SSE stream') ||
    error.message.includes('Maximum reconnection attempts') ||
    error instanceof TypeError
  );
}

function buildSensitivityMatcher(
  session: ConnectionSession | undefined,
): (text: string) => boolean {
  const urlTokens: string[] = [];
  if (session?.serverUrl) {
    urlTokens.push(session.serverUrl.toLowerCase());
    try {
      const parsed = new URL(session.serverUrl);
      urlTokens.push(parsed.origin.toLowerCase(), parsed.host.toLowerCase());
      if (parsed.hostname.length >= 3) {
        urlTokens.push(parsed.hostname.toLowerCase());
      }
    } catch {
      // Ignore unparseable URL; raw serverUrl still checked.
    }
  }

  const literalKeys: string[] = [];
  if (session?.knownKeys) {
    for (const key of session.knownKeys) {
      if (key.length > 0) {
        literalKeys.push(key);
      }
    }
  }

  return (text: string): boolean => {
    if (/\bbearer\s+\S/i.test(text) || /\bauthorization\b/i.test(text)) {
      return true;
    }
    for (const key of literalKeys) {
      if (text.includes(key)) return true;
    }
    if (urlTokens.length > 0) {
      const lower = text.toLowerCase();
      for (const token of urlTokens) {
        if (lower.includes(token)) return true;
      }
    }
    return false;
  };
}

function sanitizeUpstreamData(
  value: unknown,
  isSensitive: (text: string) => boolean,
  depth: number,
  seen: WeakSet<object>,
): { safe: boolean; value: unknown } {
  if (value === undefined || value === null || typeof value === 'boolean') {
    return { safe: true, value };
  }
  if (typeof value === 'number') {
    return { safe: true, value: Number.isFinite(value) ? value : null };
  }
  if (typeof value === 'string') {
    if (isSensitive(value)) return { safe: false, value: undefined };
    return {
      safe: true,
      value:
        value.length > MAX_UPSTREAM_STRING_LENGTH
          ? value.slice(0, MAX_UPSTREAM_STRING_LENGTH)
          : value,
    };
  }
  if (typeof value !== 'object') {
    return { safe: false, value: undefined };
  }
  if (depth >= MAX_UPSTREAM_ERROR_DEPTH || seen.has(value)) {
    return { safe: false, value: undefined };
  }
  seen.add(value);

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    const limit = Math.min(value.length, MAX_UPSTREAM_ARRAY_LENGTH);
    for (let i = 0; i < limit; i++) {
      const item = sanitizeUpstreamData(value[i], isSensitive, depth + 1, seen);
      if (!item.safe) return { safe: false, value: undefined };
      out.push(item.value);
    }
    return { safe: true, value: out };
  }

  const entries = Object.entries(value);
  const limit = Math.min(entries.length, MAX_UPSTREAM_OBJECT_KEYS);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < limit; i++) {
    const [key, entryValue] = entries[i];
    if (isSensitive(key)) return { safe: false, value: undefined };
    const sanitized = sanitizeUpstreamData(
      entryValue,
      isSensitive,
      depth + 1,
      seen,
    );
    if (!sanitized.safe) return { safe: false, value: undefined };
    out[key] = sanitized.value;
  }
  return { safe: true, value: out };
}

function extractUpstreamMcpError(
  error: McpError,
  session: ConnectionSession | undefined,
): SpaceAppRequestError | null {
  const prefix = `MCP error ${error.code}: `;
  const rawMessage = error.message.startsWith(prefix)
    ? error.message.slice(prefix.length)
    : error.message;

  const isSensitive = buildSensitivityMatcher(session);
  if (isSensitive(rawMessage)) {
    return null;
  }

  const message =
    rawMessage.length > MAX_UPSTREAM_STRING_LENGTH
      ? rawMessage.slice(0, MAX_UPSTREAM_STRING_LENGTH)
      : rawMessage;

  if (error.data !== undefined) {
    const sanitized = sanitizeUpstreamData(
      error.data,
      isSensitive,
      0,
      new WeakSet(),
    );
    if (!sanitized.safe) {
      return null;
    }
    return { code: error.code, message, data: sanitized.value };
  }

  return { code: error.code, message };
}

function toClosedAppError(
  reason: SpaceTransportErrorReason,
): SpaceAppRequestError {
  if (reason === 'unauthorized') {
    return { code: -32001, message: 'Unauthorized', data: { httpStatus: 401 } };
  }
  return {
    code: -32002,
    message: 'App server unreachable',
    data: { reason },
  };
}

export class AppConnectionManager {
  private readonly sessions = new Map<string, ConnectionSession>();
  private readonly instances = new Map<string, ActiveSpaceInstance>();
  private readonly reportThrottles = new Map<string, ThrottleState>();
  private readonly removingConnections = new Set<string>();
  private readonly connectionGenerations = new Map<string, number>();
  private readonly allowedHostWrites = new Map<string, Promise<boolean>>();
  private readonly pendingHostDisclosures = new Set<string>();
  private readonly pendingStateWrites = new Map<
    string,
    Set<Promise<unknown>>
  >();
  private readonly requestTimeoutMs: number;
  private readonly manifestPollMs: number;
  private readonly offlineBackoffMs: readonly number[];
  private readonly reportStateThrottleMs: number;
  private readonly now: () => number;
  private instanceCounter = 0;
  private disposed = false;

  constructor(private readonly deps: AppConnectionManagerDeps) {
    this.requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.manifestPollMs = deps.manifestPollMs ?? DEFAULT_MANIFEST_POLL_MS;
    this.offlineBackoffMs = deps.offlineBackoffMs ?? DEFAULT_OFFLINE_BACKOFF_MS;
    this.reportStateThrottleMs =
      deps.reportStateThrottleMs ?? DEFAULT_REPORT_STATE_THROTTLE_MS;
    this.now = deps.now ?? (() => Date.now());
  }

  async listSpaces(params: SpaceListParams = {}): Promise<SpaceListResult> {
    const connections = await this.deps.store.listConnections();
    const targets = params.connectionId
      ? connections.filter((c) => c.id === params.connectionId)
      : connections;

    const snapshots = new Map<
      string,
      { readonly connGen: number; readonly removalGen: number }
    >();
    for (const connection of targets) {
      snapshots.set(connection.id, {
        connGen: this.getConnectionGeneration(connection.id),
        removalGen: this.deps.store.getRemovalGeneration?.(connection.id) ?? 0,
      });
    }

    const isSnapshotValid = (
      connectionId: string,
      session?: ConnectionSession,
    ): boolean => {
      const snap = snapshots.get(connectionId);
      if (!snap || this.isConnectionUnavailable(connectionId)) return false;
      if (this.getConnectionGeneration(connectionId) !== snap.connGen) {
        return false;
      }
      if (
        (this.deps.store.getRemovalGeneration?.(connectionId) ?? 0) !==
        snap.removalGen
      ) {
        return false;
      }
      if (session && this.sessions.get(connectionId) !== session) return false;
      return true;
    };

    const spaces: SpaceListItem[] = [];
    const statuses: SpaceListConnectionStatus[] = [];

    for (const connection of targets) {
      if (!isSnapshotValid(connection.id)) continue;
      const session = this.getOrCreateSession(connection);
      if (session.state !== 'unauthorized') {
        try {
          await this.ensureDiscovered(connection, session);
        } catch {
          // Transport outcome already recorded in `session`.
        }
      }

      if (!isSnapshotValid(connection.id, session)) {
        continue;
      }

      statuses.push({
        connectionId: connection.id,
        state: session.state,
        ...(session.lastErrorReason ? { reason: session.lastErrorReason } : {}),
      });

      const host = spaceConnectionHost(connection.id, connection.serverUrl);
      for (const space of [...session.launchSpaces.values()]) {
        if (!isSnapshotValid(connection.id, session)) {
          break;
        }
        const manifestState = this.getManifestState(session, space.spaceId);
        if (
          manifestState.manifest === null &&
          session.state === 'connected' &&
          !manifestState.inFlight
        ) {
          await this.refreshManifest(space.spaceId);
        }
        if (!isSnapshotValid(connection.id, session)) {
          break;
        }
        const rawLastPath = this.deps.state.get<unknown>(
          spaceLastPathKey(space.spaceId),
        );
        const lastPath = isValidSpacePath(rawLastPath) ? rawLastPath : null;
        spaces.push({
          spaceId: space.spaceId,
          connectionId: connection.id,
          connectionName: connection.name,
          host,
          spaceKey: space.spaceKey,
          launchToolName: space.launchToolName,
          manifestToolName: space.manifestToolName,
          resourceUri: space.resourceUri,
          manifest: manifestState.manifest as SpaceManifestSnapshot | null,
          manifestWarning: manifestState.warning,
          lastPath,
          state: session.state,
        });
      }
    }

    return {
      spaces: spaces.filter((s) => isSnapshotValid(s.connectionId)),
      connections: statuses.filter((c) => isSnapshotValid(c.connectionId)),
    };
  }

  async openSpace(params: SpaceOpenParams): Promise<SpaceOpenResult> {
    const parsedId = parseSpaceId(params.spaceId);
    if (!parsedId) {
      return {
        ok: false,
        reason: 'not-found',
        message: 'This Space does not exist.',
      };
    }

    if (this.isConnectionUnavailable(parsedId.connectionId)) {
      return {
        ok: false,
        reason: 'not-found',
        message: 'This connection does not exist.',
      };
    }

    const connection = await this.findConnection(parsedId.connectionId);
    if (!connection || this.isConnectionUnavailable(connection.id)) {
      return {
        ok: false,
        reason: 'not-found',
        message: 'This connection does not exist.',
      };
    }

    const session = this.getOrCreateSession(connection);
    const connGen = this.getConnectionGeneration(connection.id);
    try {
      await this.ensureDiscovered(connection, session);
    } catch (error) {
      if (this.isConnectionUnavailable(connection.id)) {
        return {
          ok: false,
          reason: 'not-found',
          message: 'This connection does not exist.',
        };
      }
      return this.toOpenFailure(session, error, false);
    }

    if (
      this.isConnectionUnavailable(connection.id) ||
      this.sessions.get(connection.id) !== session ||
      this.getConnectionGeneration(connection.id) !== connGen
    ) {
      return {
        ok: false,
        reason: 'not-found',
        message: 'This connection does not exist.',
      };
    }

    if (
      session.toolsGeneration === null ||
      session.toolsGeneration !== session.generation ||
      session.client === null ||
      session.transport === null
    ) {
      return this.toOpenFailure(
        session,
        new StreamableHTTPError(
          session.state === 'unauthorized' ? 401 : 404,
          'Session closed',
        ),
        false,
      );
    }

    const discoveredGen = session.generation;
    const isOpenSessionCurrent = () =>
      this.isSessionCurrent(connection.id, session, discoveredGen, connGen) &&
      session.toolsGeneration === discoveredGen &&
      session.client !== null &&
      session.transport !== null &&
      session.state !== 'unauthorized';

    const space = session.launchSpaces.get(params.spaceId);
    if (!space) {
      return {
        ok: false,
        reason: 'not-found',
        message: 'This Space does not exist.',
      };
    }

    const manifestError = await this.enqueueManifestRefresh(
      connection,
      session,
      space,
    );
    if (this.isConnectionUnavailable(connection.id)) {
      return {
        ok: false,
        reason: 'not-found',
        message: 'This connection does not exist.',
      };
    }
    if (manifestError !== null) {
      return this.toOpenFailure(session, manifestError, false);
    }
    if (!isOpenSessionCurrent()) {
      return this.toOpenFailure(
        session,
        new StreamableHTTPError(
          session.state === 'unauthorized' ? 401 : 404,
          'Session closed',
        ),
        false,
      );
    }

    const manifestState = this.getManifestState(session, space.spaceId);
    const resolvedPath = this.resolveLaunchPath(
      params.path,
      space.spaceId,
      manifestState.manifest,
    );

    const instanceAbort = new AbortController();
    const sessionAbort = session.abortController;
    const onSessionAbort = () =>
      instanceAbort.abort(sessionAbort?.signal.reason);
    if (sessionAbort?.signal.aborted) {
      instanceAbort.abort(sessionAbort.signal.reason);
    } else {
      sessionAbort?.signal.addEventListener('abort', onSessionAbort, {
        once: true,
      });
    }

    try {
      const launchResult = await this.runSessionRequest(
        connection,
        session,
        instanceAbort.signal,
        (client, signal, timeout) =>
          client.callTool(
            {
              name: space.launchToolName,
              arguments: { path: resolvedPath },
            },
            undefined,
            { signal, timeout },
          ),
        discoveredGen,
      );

      if (
        this.isConnectionUnavailable(connection.id) ||
        this.getConnectionGeneration(connection.id) !== connGen
      ) {
        return {
          ok: false,
          reason: 'not-found',
          message: 'This connection does not exist.',
        };
      }
      if (!isOpenSessionCurrent() || instanceAbort.signal.aborted) {
        return this.toOpenFailure(
          session,
          new StreamableHTTPError(
            session.state === 'unauthorized' ? 401 : 404,
            'Session closed',
          ),
          false,
        );
      }

      const resourceResult = await this.runSessionRequest(
        connection,
        session,
        instanceAbort.signal,
        (client, signal, timeout) =>
          client.readResource({ uri: space.resourceUri }, { signal, timeout }),
        discoveredGen,
      );

      if (
        this.isConnectionUnavailable(connection.id) ||
        this.getConnectionGeneration(connection.id) !== connGen
      ) {
        return {
          ok: false,
          reason: 'not-found',
          message: 'This connection does not exist.',
        };
      }
      if (!isOpenSessionCurrent() || instanceAbort.signal.aborted) {
        return this.toOpenFailure(
          session,
          new StreamableHTTPError(
            session.state === 'unauthorized' ? 401 : 404,
            'Session closed',
          ),
          false,
        );
      }

      const firstContent = resourceResult.contents[0];
      if (!firstContent || firstContent.mimeType !== SPACE_APP_MIME_TYPE) {
        return {
          ok: false,
          reason: 'invalid-resource',
          message: 'The app did not return a valid MCP App document.',
        };
      }

      const body = resourceContentBytes(firstContent);
      if (!body) {
        return {
          ok: false,
          reason: 'invalid-resource',
          message: 'The app did not return a valid MCP App document.',
        };
      }

      const csp = extractCspMeta(firstContent);
      const serverClass = classifySpaceServer(connection.serverUrl);
      if (!serverClass) {
        return {
          ok: false,
          reason: 'invalid-resource',
          message: 'The app server address is invalid.',
        };
      }
      const { connectDomains, resourceDomains } = buildSpaceCsp(csp, {
        serverClass,
        isPublicSuffix: isPublicSuffixHost,
      });
      const signature = JSON.stringify([
        [...connectDomains].sort(),
        [...resourceDomains].sort(),
      ]);
      const persistedHostsChanged = await this.persistAllowedHosts(
        connection.id,
        space.spaceId,
        signature,
        isOpenSessionCurrent,
      );
      const hostsChanged =
        persistedHostsChanged || this.pendingHostDisclosures.has(space.spaceId);
      if (!isOpenSessionCurrent() || instanceAbort.signal.aborted) {
        if (hostsChanged && !this.isConnectionUnavailable(connection.id)) {
          this.pendingHostDisclosures.add(space.spaceId);
        }
        if (this.isConnectionUnavailable(connection.id)) {
          return {
            ok: false,
            reason: 'not-found',
            message: 'This connection is no longer available.',
          };
        }
        return this.toOpenFailure(
          session,
          new StreamableHTTPError(
            session.state === 'unauthorized' ? 401 : 404,
            'Session closed',
          ),
          false,
        );
      }
      this.pendingHostDisclosures.delete(space.spaceId);

      const host = spaceConnectionHost(connection.id, connection.serverUrl);
      this.deps.registry.register(host, space.spaceKey, {
        body,
        mimeType: SPACE_APP_MIME_TYPE,
        serverUrl: connection.serverUrl,
        csp,
      });

      const instanceId = randomUUID();
      this.instances.set(instanceId, {
        instanceId,
        spaceId: space.spaceId,
        connectionId: connection.id,
        host,
        spaceKey: space.spaceKey,
        abortController: instanceAbort,
        openedOrder: ++this.instanceCounter,
        inFlight: 0,
      });

      return {
        ok: true,
        instanceId,
        spaceId: space.spaceId,
        host,
        spaceKey: space.spaceKey,
        documentUrl: buildSpaceDocumentUrl(host, space.spaceKey),
        serverOrigin: new URL(connection.serverUrl).origin,
        path: resolvedPath,
        ...(hostsChanged ? { hostsChanged } : {}),
        manifest: manifestState.manifest as SpaceManifestSnapshot | null,
        manifestWarning: manifestState.warning,
        launchResult: launchResult as Record<string, unknown>,
        toolInfo: toLaunchToolInfo(space.tool),
      };
    } catch (error) {
      if (error instanceof InvalidResourceError) {
        return {
          ok: false,
          reason: 'invalid-resource',
          message: 'The app document exceeds the 5 MiB limit.',
        };
      }
      return this.toOpenFailure(session, error, false);
    } finally {
      sessionAbort?.signal.removeEventListener('abort', onSessionAbort);
    }
  }

  async appRequest(
    params: SpaceAppRequestParams,
  ): Promise<SpaceAppRequestResult> {
    const instance = this.instances.get(params.instanceId);
    if (!instance) {
      return {
        ok: false,
        error: {
          code: -32002,
          message: 'App server unreachable',
          data: { reason: 'session-expired' },
        },
      };
    }
    if (
      params.connectionId !== undefined &&
      params.connectionId !== instance.connectionId
    ) {
      return {
        ok: false,
        error: { code: -32602, message: 'Invalid params' },
      };
    }

    if (this.isConnectionUnavailable(instance.connectionId)) {
      return {
        ok: false,
        error: toClosedAppError('session-expired'),
      };
    }

    const connection = await this.findConnection(instance.connectionId);
    if (!connection || this.isConnectionUnavailable(connection.id)) {
      return {
        ok: false,
        error: {
          code: -32002,
          message: 'App server unreachable',
          data: { reason: 'session-expired' },
        },
      };
    }

    if (instance.inFlight >= MAX_CONCURRENT_APP_REQUESTS) {
      return { ok: false, error: { code: -32000, message: 'busy' } };
    }

    instance.inFlight++;
    try {
      const session = this.getOrCreateSession(connection);
      try {
        await this.ensureDiscovered(connection, session);
      } catch (error) {
        return { ok: false, error: this.toAppError(session, error, false) };
      }

      if (
        this.isConnectionUnavailable(connection.id) ||
        this.sessions.get(connection.id) !== session ||
        session.client === null ||
        session.toolsGeneration !== session.generation
      ) {
        return {
          ok: false,
          error: toClosedAppError(session.lastErrorReason ?? 'session-expired'),
        };
      }

      const discoveredGen = session.generation;
      if (params.method === 'tools/call') {
        const tool = session.toolsByName.get(params.params.name);
        if (!tool) {
          return {
            ok: false,
            error: { code: -32602, message: 'Unknown tool' },
          };
        }
        if (!isAppVisibleTool(tool)) {
          return {
            ok: false,
            error: {
              code: -32602,
              message: 'Tool is not available to the app',
            },
          };
        }

        const result = await this.runSessionRequest(
          connection,
          session,
          instance.abortController.signal,
          (client, signal, timeout) =>
            client.callTool(
              {
                name: params.params.name,
                arguments: params.params.arguments,
              },
              undefined,
              { signal, timeout },
            ),
          discoveredGen,
        );
        return { ok: true, result };
      }

      const result = await this.runSessionRequest(
        connection,
        session,
        instance.abortController.signal,
        (client, signal, timeout) =>
          client.readResource({ uri: params.params.uri }, { signal, timeout }),
        discoveredGen,
      );

      let totalBytes = 0;
      for (const item of result.contents) {
        const bytes = resourceContentBytes(item);
        if (!bytes) {
          return {
            ok: false,
            error: toClosedAppError('invalid-response'),
          };
        }
        totalBytes += bytes.byteLength;
        if (totalBytes > SPACE_REGISTRY_MAX_BYTES) {
          return {
            ok: false,
            error: toClosedAppError('invalid-response'),
          };
        }
      }

      return { ok: true, result };
    } catch (error) {
      if (error instanceof InvalidResourceError) {
        return { ok: false, error: toClosedAppError('invalid-response') };
      }
      const session = this.sessions.get(instance.connectionId);
      return {
        ok: false,
        error: this.toAppError(session, error, false),
      };
    } finally {
      instance.inFlight--;
    }
  }

  hasInstance(instanceId: string): boolean {
    return this.instances.has(instanceId);
  }

  activeInstanceId(spaceId: string): string | undefined {
    let newest: ActiveSpaceInstance | undefined;
    for (const instance of this.instances.values()) {
      if (instance.spaceId !== spaceId) continue;
      if (!newest || instance.openedOrder > newest.openedOrder) {
        newest = instance;
      }
    }
    return newest?.instanceId;
  }

  /** A navigation guard has revoked every frame using this document. */
  teardownDocument(host: string, spaceKey: string): void {
    for (const [instanceId, instance] of this.instances) {
      if (instance.host !== host || instance.spaceKey !== spaceKey) continue;
      this.instances.delete(instanceId);
      this.deps.onInstanceClosed?.(instanceId);
      instance.abortController.abort(new Error('Space document closed'));
    }
  }

  async closeSpace(params: SpaceCloseParams): Promise<SpaceCloseResult> {
    const instance = this.instances.get(params.instanceId);
    if (!instance) return { closed: false };

    this.instances.delete(params.instanceId);
    this.deps.onInstanceClosed?.(params.instanceId);
    instance.abortController.abort(new Error('Space closed'));
    this.deps.onSpaceTeardown?.({
      instanceId: instance.instanceId,
      spaceId: instance.spaceId,
      host: instance.host,
      spaceKey: instance.spaceKey,
    });

    const hasNewerInstance = [...this.instances.values()].some(
      (other) =>
        other.spaceId === instance.spaceId &&
        other.openedOrder > instance.openedOrder,
    );
    if (!hasNewerInstance) {
      this.deps.registry.evict(instance.host, instance.spaceKey);
    }

    return { closed: true };
  }

  async reportSpaceState(
    params: SpaceReportStateParams,
  ): Promise<SpaceReportStateResult> {
    if ('menuChanged' in params) {
      return this.refreshManifest(params.spaceId);
    }
    const parsedId = parseSpaceId(params.spaceId);
    if (!parsedId || !isValidSpacePath(params.path)) {
      return { ok: false };
    }
    if (this.isConnectionUnavailable(parsedId.connectionId)) {
      return { ok: false };
    }
    const connection = await this.findConnection(parsedId.connectionId);
    if (!connection || this.isConnectionUnavailable(connection.id)) {
      return { ok: false };
    }

    const key = spaceLastPathKey(params.spaceId);
    const now = this.now();
    let throttle = this.reportThrottles.get(params.spaceId);
    if (!throttle) {
      throttle = {
        lastPersistedAt: Number.NEGATIVE_INFINITY,
        pendingPath: null,
        timer: null,
      };
      this.reportThrottles.set(params.spaceId, throttle);
    }

    const elapsed = now - throttle.lastPersistedAt;
    if (elapsed >= this.reportStateThrottleMs) {
      if (throttle.timer) {
        clearTimeout(throttle.timer);
        throttle.timer = null;
      }
      throttle.pendingPath = null;
      throttle.lastPersistedAt = now;
      await this.trackStateWrite(
        connection.id,
        this.deps.state.update(key, params.path),
      );
      return { ok: true };
    }

    throttle.pendingPath = params.path;
    if (!throttle.timer) {
      const waitMs = Math.max(0, this.reportStateThrottleMs - elapsed);
      const timer = setTimeout(() => {
        const current = this.reportThrottles.get(params.spaceId);
        if (!current || current.timer !== timer) return;
        current.timer = null;
        const pathToWrite = current.pendingPath;
        current.pendingPath = null;
        if (
          pathToWrite === null ||
          this.isConnectionUnavailable(connection.id)
        ) {
          return;
        }
        current.lastPersistedAt = this.now();
        void this.trackStateWrite(
          connection.id,
          this.deps.state.update(key, pathToWrite),
        ).catch(() => {
          this.deps.logger.warn('[Spaces] Could not save last path');
        });
      }, waitMs);
      timer.unref?.();
      throttle.timer = timer;
    }

    return { ok: true };
  }

  getConnectionState(connectionId: string): SpaceConnectionState {
    return this.sessions.get(connectionId)?.state ?? 'idle';
  }

  /** Triggered by `ptah/space/menu-changed`: max 1 in-flight + 1 queued per Space. */
  async refreshManifest(spaceId: string): Promise<SpaceReportStateResult> {
    const parsedId = parseSpaceId(spaceId);
    if (!parsedId || this.isConnectionUnavailable(parsedId.connectionId)) {
      return { ok: false };
    }
    const connection = await this.findConnection(parsedId.connectionId);
    if (!connection || this.isConnectionUnavailable(connection.id)) {
      return { ok: false };
    }
    const session = this.getOrCreateSession(connection);
    const space = session.launchSpaces.get(spaceId);
    if (!space || session.state === 'unauthorized') return { ok: false };

    const generation = session.generation;
    const connGen = this.getConnectionGeneration(connection.id);
    const error = await this.enqueueManifestRefresh(connection, session, space);
    if (
      error !== null ||
      !this.isSessionCurrent(connection.id, session, generation, connGen)
    ) {
      return { ok: false };
    }

    const state = this.getManifestState(session, spaceId);
    return {
      ok: true,
      manifest: state.manifest,
      manifestWarning: state.warning,
    };
  }

  /** Called when a connection is updated (e.g. key rotation) to drop stale credentials. */
  onConnectionUpdated(connection: SpaceConnection): void {
    if (this.isConnectionUnavailable(connection.id)) return;
    const session = this.sessions.get(connection.id);
    if (!session) return;
    session.serverUrl = connection.serverUrl;
    session.state = 'idle';
    session.lastErrorReason = null;
    session.offlineFailures = 0;
    session.nextPollDeadline = null;
    this.stopPollTimer(session);
    void this.disposeTransport(session);
  }

  /** Step 1 of connection removal: teardown open Spaces, stop timers, close transport. */
  async teardownConnection(connectionId: string): Promise<void> {
    this.removingConnections.add(connectionId);
    this.nextConnectionGeneration(connectionId);
    try {
      this.clearConnectionThrottles(connectionId);
      for (const spaceId of [...this.pendingHostDisclosures]) {
        if (spaceId.startsWith(`${connectionId}:`)) {
          this.pendingHostDisclosures.delete(spaceId);
        }
      }

      for (const [instanceId, instance] of [...this.instances.entries()]) {
        if (instance.connectionId !== connectionId) continue;
        this.instances.delete(instanceId);
        this.deps.onInstanceClosed?.(instanceId);
        this.deps.registry.notifyTeardown(instance.host, instance.spaceKey);
        this.deps.onSpaceTeardown?.({
          instanceId: instance.instanceId,
          spaceId: instance.spaceId,
          host: instance.host,
          spaceKey: instance.spaceKey,
        });
        instance.abortController.abort(new Error('Connection removed'));
      }

      const session = this.sessions.get(connectionId);
      if (session) {
        this.sessions.delete(connectionId);
        this.stopPollTimer(session);
        session.manifests.clear();
        session.knownKeys.clear();
        await this.disposeTransport(session);
      }

      await this.drainPendingStateWrites(connectionId);
    } finally {
      this.removingConnections.delete(connectionId);
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    // Before the ids are read: each flushed write registers its connection in
    // `pendingStateWrites`, so the teardown loop below drains it. Teardown
    // clears the throttles, so a path still waiting in one is written here.
    for (const [spaceId, throttle] of this.reportThrottles) {
      this.flushReportThrottle(spaceId, throttle);
    }
    const ids = new Set<string>([
      ...this.sessions.keys(),
      ...this.pendingStateWrites.keys(),
    ]);
    for (const connectionId of ids) {
      await this.teardownConnection(connectionId);
    }
    this.reportThrottles.clear();
  }

  /**
   * Stops a throttle timer and writes its waiting path. Unlike the timer
   * path, it does not check {@link isConnectionUnavailable}: the quit that
   * calls {@link dispose} marks every connection unavailable, and the last
   * path must still reach storage.
   */
  private flushReportThrottle(spaceId: string, throttle: ThrottleState): void {
    if (throttle.timer) {
      clearTimeout(throttle.timer);
      throttle.timer = null;
    }
    const pathToWrite = throttle.pendingPath;
    throttle.pendingPath = null;
    const parsed = parseSpaceId(spaceId);
    if (pathToWrite === null || !parsed) return;
    // A connection that is being removed, or already gone, must not get a
    // write: the removal deletes its keys and does not drain this write.
    if (this.isConnectionRemoved(parsed.connectionId)) return;
    void this.trackStateWrite(
      parsed.connectionId,
      this.deps.state.update(spaceLastPathKey(spaceId), pathToWrite),
    ).catch(() => {
      this.deps.logger.warn('[Spaces] Could not save last path');
    });
  }

  private nextConnectionGeneration(connectionId: string): number {
    const next = (this.connectionGenerations.get(connectionId) ?? 0) + 1;
    this.connectionGenerations.set(connectionId, next);
    return next;
  }

  private getConnectionGeneration(connectionId: string): number {
    return this.connectionGenerations.get(connectionId) ?? 0;
  }

  /** True when the connection is being removed or no longer exists in the store. */
  private isConnectionRemoved(connectionId: string): boolean {
    return (
      this.removingConnections.has(connectionId) ||
      (this.deps.store.isRemoving?.(connectionId) ?? false) ||
      this.deps.store.hasConnection?.(connectionId) === false
    );
  }

  private isConnectionUnavailable(connectionId: string): boolean {
    return this.disposed || this.isConnectionRemoved(connectionId);
  }

  private isSessionCurrent(
    connectionId: string,
    session: ConnectionSession,
    sessionGeneration: number,
    connGeneration: number,
  ): boolean {
    return (
      !this.isConnectionUnavailable(connectionId) &&
      this.sessions.get(connectionId) === session &&
      session.generation === sessionGeneration &&
      this.getConnectionGeneration(connectionId) === connGeneration
    );
  }

  private async persistAllowedHosts(
    connectionId: string,
    spaceId: string,
    signature: string,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    const key = spaceAllowedHostsKey(spaceId);
    const write = async () => {
      if (!isCurrent()) return false;
      const previous = this.deps.state.get<string>(key);
      if (previous === signature) return false;
      await this.deps.state.update(key, signature);
      return previous !== undefined;
    };
    const previousWrite = this.allowedHostWrites.get(spaceId);
    const pending = previousWrite ? previousWrite.then(write, write) : write();
    this.allowedHostWrites.set(spaceId, pending);
    try {
      await this.trackStateWrite(connectionId, pending);
      return await pending;
    } finally {
      if (this.allowedHostWrites.get(spaceId) === pending) {
        this.allowedHostWrites.delete(spaceId);
      }
    }
  }

  private async trackStateWrite(
    connectionId: string,
    writePromise: Promise<unknown>,
  ): Promise<void> {
    let pending = this.pendingStateWrites.get(connectionId);
    if (!pending) {
      pending = new Set();
      this.pendingStateWrites.set(connectionId, pending);
    }
    pending.add(writePromise);
    try {
      await writePromise;
    } finally {
      pending.delete(writePromise);
      if (pending.size === 0) {
        this.pendingStateWrites.delete(connectionId);
      }
    }
  }

  private async drainPendingStateWrites(connectionId: string): Promise<void> {
    while (true) {
      const pending = this.pendingStateWrites.get(connectionId);
      if (!pending || pending.size === 0) break;
      await Promise.allSettled([...pending]);
    }
  }

  private async findConnection(
    connectionId: string,
  ): Promise<SpaceConnection | undefined> {
    if (this.isConnectionUnavailable(connectionId)) return undefined;
    const connections = await this.deps.store.listConnections();
    if (this.isConnectionUnavailable(connectionId)) return undefined;
    return connections.find((c) => c.id === connectionId);
  }

  private getOrCreateSession(connection: SpaceConnection): ConnectionSession {
    let session = this.sessions.get(connection.id);
    if (!session) {
      session = {
        connectionId: connection.id,
        serverUrl: connection.serverUrl,
        client: null,
        transport: null,
        abortController: null,
        inFlightConnect: null,
        connectPromise: null,
        toolsPromise: null,
        toolsGeneration: null,
        state: 'idle',
        lastErrorReason: null,
        offlineFailures: 0,
        pollTimer: null,
        pollInFlight: false,
        nextPollDeadline: null,
        expectedPostErrorReconnects: 0,
        activeRequests: 0,
        toolsByName: new Map(),
        launchSpaces: new Map(),
        manifests: new Map(),
        knownKeys: new Set(),
        droppedStream: false,
        disposingTransport: false,
        generation: 0,
      };
      this.sessions.set(connection.id, session);
    } else {
      session.serverUrl = connection.serverUrl;
    }
    return session;
  }

  private getManifestState(
    session: ConnectionSession,
    spaceId: string,
  ): ManifestState {
    let state = session.manifests.get(spaceId);
    if (!state) {
      const stored = this.deps.state.get<unknown>(spaceManifestKey(spaceId));
      const parsed = SpaceManifestSchema.safeParse(stored);
      state = {
        manifest: parsed.success ? parsed.data : null,
        warning: null,
        inFlight: null,
        queued: false,
        queuedExecution: null,
        sequence: 0,
      };
      session.manifests.set(spaceId, state);
    }
    return state;
  }

  private async ensureDiscovered(
    connection: SpaceConnection,
    session: ConnectionSession,
  ): Promise<void> {
    await this.ensureConnected(connection, session);
    if (session.toolsGeneration !== session.generation) {
      await this.refreshTools(connection, session);
    }
  }

  private async ensureConnected(
    connection: SpaceConnection,
    session: ConnectionSession,
  ): Promise<Client> {
    if (this.isConnectionUnavailable(connection.id)) {
      throw new Error('Connection removed');
    }
    if (session.state === 'unauthorized') {
      throw new StreamableHTTPError(401, 'Unauthorized');
    }
    if (session.connectPromise) {
      await session.connectPromise;
      if (
        !this.isConnectionUnavailable(connection.id) &&
        this.sessions.get(connection.id) === session &&
        session.client &&
        session.transport
      ) {
        return session.client;
      }
      throw new Error('Connection failed');
    }
    if (session.client && session.transport) {
      return session.client;
    }

    const connGen = this.getConnectionGeneration(connection.id);
    const removalGen =
      this.deps.store.getRemovalGeneration?.(connection.id) ?? 0;
    const generation = ++session.generation;
    const promise = (async () => {
      const key = await this.deps.store.readKey(connection.id);
      if (
        !this.isSessionCurrent(connection.id, session, generation, connGen) ||
        (this.deps.store.getRemovalGeneration?.(connection.id) ?? 0) !==
          removalGen
      ) {
        throw new Error('Connection removed');
      }
      if (key !== undefined) {
        session.knownKeys.add(key);
      }

      const abortController = new AbortController();
      const headers: Record<string, string> = {};
      if (key !== undefined) {
        headers['Authorization'] = `Bearer ${key}`;
      }

      const pendingPostHeaders = new Set<Promise<number | null>>();
      let observedPostTerminalStatus: 401 | 404 | null = null;
      let reconcilingStreamDrop: Promise<void> | null = null;

      const handleStreamDrop = () => {
        if (
          session.disposingTransport ||
          !this.isSessionCurrent(connection.id, session, generation, connGen)
        ) {
          return;
        }
        if (!session.droppedStream) {
          session.droppedStream = true;
          this.markOffline(session, 'network');
        }
        void this.disposeTransport(session);
      };

      const waitForPendingPostHeaders = async () => {
        const deadline = this.now() + this.requestTimeoutMs;
        while (pendingPostHeaders.size > 0) {
          if (
            abortController.signal.aborted ||
            session.disposingTransport ||
            !this.isSessionCurrent(connection.id, session, generation, connGen)
          ) {
            return;
          }
          const remainingMs = Math.max(0, deadline - this.now());
          if (remainingMs === 0) return;
          const batch = [...pendingPostHeaders];
          let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
          let onAbort: (() => void) | undefined;
          try {
            await Promise.race([
              Promise.allSettled(batch),
              new Promise<void>((resolve) => {
                timeoutHandle = setTimeout(resolve, remainingMs);
                timeoutHandle.unref?.();
                onAbort = () => resolve();
                abortController.signal.addEventListener('abort', onAbort, {
                  once: true,
                });
              }),
            ]);
          } finally {
            if (timeoutHandle) clearTimeout(timeoutHandle);
            if (onAbort) {
              abortController.signal.removeEventListener('abort', onAbort);
            }
          }
        }
      };

      const reconcileStreamDrop = () => {
        if (reconcilingStreamDrop) return reconcilingStreamDrop;
        reconcilingStreamDrop = (async () => {
          if (pendingPostHeaders.size > 0) {
            await waitForPendingPostHeaders();
          }
          if (
            session.disposingTransport ||
            !this.isSessionCurrent(connection.id, session, generation, connGen)
          ) {
            return;
          }
          if (observedPostTerminalStatus === 401) {
            this.markUnauthorized(session);
            await this.disposeTransport(session);
            return;
          }
          if (observedPostTerminalStatus === 404) {
            session.lastErrorReason = 'session-expired';
            await this.disposeTransport(session);
            return;
          }
          handleStreamDrop();
        })();
        return reconcilingStreamDrop;
      };

      const spaceFetch = createSpaceFetch({
        baseFetch: this.deps.fetch,
        signal: abortController.signal,
        onPrematureSseEof: () => {
          handleStreamDrop();
        },
        onExpectedErrorReconnect: () => {
          if (
            !session.disposingTransport &&
            this.isSessionCurrent(connection.id, session, generation, connGen)
          ) {
            session.expectedPostErrorReconnects++;
          }
        },
        onPostPending: (statusPromise) => {
          pendingPostHeaders.add(statusPromise);
          void statusPromise
            .then((status) => {
              if (
                !this.isSessionCurrent(
                  connection.id,
                  session,
                  generation,
                  connGen,
                )
              ) {
                return;
              }
              if (status === 401) {
                observedPostTerminalStatus = 401;
              } else if (status === 404 && observedPostTerminalStatus !== 401) {
                observedPostTerminalStatus = 404;
              }
            })
            .finally(() => {
              pendingPostHeaders.delete(statusPromise);
            });
        },
      });

      const transport = new StreamableHTTPClientTransport(
        new URL(connection.serverUrl),
        {
          requestInit: {
            headers,
            redirect: 'error',
          },
          fetch: spaceFetch,
          reconnectionOptions: RECONNECTION_OPTIONS,
        },
      );

      const client = new Client(
        { name: 'ptah-spaces', version: '1.0.0' },
        {
          capabilities: {
            extensions: {
              'io.modelcontextprotocol/ui': {
                mimeTypes: [SPACE_APP_MIME_TYPE],
              },
            },
          },
        },
      );

      session.abortController = abortController;
      session.inFlightConnect = { abortController, transport, client };
      session.droppedStream = false;

      client.setNotificationHandler(
        ToolListChangedNotificationSchema,
        async () => {
          if (
            !this.isSessionCurrent(connection.id, session, generation, connGen)
          ) {
            return;
          }
          const latest = await this.findConnection(connection.id);
          if (
            !latest ||
            !this.isSessionCurrent(connection.id, session, generation, connGen)
          ) {
            return;
          }
          // degradation-audit: reported - logged at warn; notification-driven refresh is best-effort and transport errors update session state
          await this.refreshTools(latest, session).catch(() => {
            this.deps.logger.warn(
              '[Spaces] Tool list refresh after notification failed',
              { connectionId: connection.id },
            );
          });
        },
      );

      client.onerror = (error: Error) => {
        if (
          session.disposingTransport ||
          !this.isSessionCurrent(connection.id, session, generation, connGen)
        ) {
          return;
        }
        if (error instanceof StreamableHTTPError) {
          if (error.code === 401) {
            this.markUnauthorized(session);
            void this.disposeTransport(session);
          } else if (error.code === 404) {
            session.lastErrorReason = 'session-expired';
            void this.disposeTransport(session);
          } else if (error.code === -1) {
            session.lastErrorReason = 'invalid-response';
          } else {
            session.lastErrorReason = 'http-error';
          }
          return;
        }
        if (isStreamDropError(error)) {
          if (
            error.message.includes('Maximum reconnection attempts') &&
            session.expectedPostErrorReconnects > 0
          ) {
            session.expectedPostErrorReconnects--;
            return;
          }
          if (
            pendingPostHeaders.size > 0 ||
            observedPostTerminalStatus !== null
          ) {
            void reconcileStreamDrop();
          } else {
            handleStreamDrop();
          }
        }
      };

      try {
        await runWithSpaceFetchSignal(abortController.signal, () =>
          client.connect(transport, {
            signal: abortController.signal,
            timeout: this.requestTimeoutMs,
          }),
        );
        if (
          !this.isSessionCurrent(connection.id, session, generation, connGen) ||
          abortController.signal.aborted
        ) {
          session.inFlightConnect = null;
          await this.closeTransportObjects(
            session,
            abortController,
            transport,
            client,
          );
          throw new Error('Connection removed');
        }
        session.inFlightConnect = null;
        session.client = client;
        session.transport = transport;
        session.abortController = abortController;
        session.state = 'connected';
        session.lastErrorReason = null;
        session.offlineFailures = 0;
        if (!session.pollInFlight) {
          this.scheduleManifestPoll(connection.id, session);
        }
      } catch (error) {
        session.inFlightConnect = null;
        await this.closeTransportObjects(
          session,
          abortController,
          transport,
          client,
        );
        if (session.abortController === abortController) {
          session.abortController = null;
        }
        if (
          this.isSessionCurrent(connection.id, session, generation, connGen)
        ) {
          await this.handleTransportError(session, error, false);
        }
        throw error;
      }
    })();

    session.connectPromise = promise;
    try {
      await promise;
    } finally {
      if (session.connectPromise === promise) {
        session.connectPromise = null;
      }
    }

    if (
      this.isConnectionUnavailable(connection.id) ||
      this.sessions.get(connection.id) !== session ||
      !session.client ||
      !session.transport
    ) {
      throw new Error('Connection failed');
    }
    return session.client;
  }

  private async refreshTools(
    connection: SpaceConnection,
    session: ConnectionSession,
  ): Promise<void> {
    await this.ensureConnected(connection, session);
    if (session.toolsPromise) {
      await session.toolsPromise;
      if (session.toolsGeneration === session.generation) return;
    }

    const generation = session.generation;
    const connGen = this.getConnectionGeneration(connection.id);
    const promise = (async () => {
      const tools: DiscoveredTool[] = [];
      const seenCursors = new Set<string>();
      let cursor: string | undefined;

      for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        if (
          !this.isSessionCurrent(connection.id, session, generation, connGen)
        ) {
          return;
        }
        const result = await this.runSessionRequest(
          connection,
          session,
          undefined,
          (client, signal, timeout) =>
            client.listTools(cursor === undefined ? undefined : { cursor }, {
              signal,
              timeout,
            }),
        );
        if (
          !this.isSessionCurrent(connection.id, session, generation, connGen)
        ) {
          return;
        }
        tools.push(...result.tools);
        if (!result.nextCursor) break;
        if (seenCursors.has(result.nextCursor)) {
          throw new InvalidResponseError('Repeated cursor');
        }
        seenCursors.add(result.nextCursor);
        cursor = result.nextCursor;
      }

      if (!this.isSessionCurrent(connection.id, session, generation, connGen)) {
        return;
      }

      session.toolsByName.clear();
      session.launchSpaces.clear();
      for (const tool of tools) {
        session.toolsByName.set(tool.name, tool);
        const parsed = parseSpaceLaunchTool(tool);
        if (!parsed) continue;
        if (parsed.kind !== 'launch') {
          this.deps.logger.warn('[Spaces] Ignored invalid launch tool', {
            connectionId: connection.id,
            kind: parsed.kind,
          });
          continue;
        }
        const spaceId = `${connection.id}:${parsed.toolName}`;
        const spaceKey = spaceKeyFromDigest(
          createHash('sha256').update(parsed.toolName).digest(),
        );
        session.launchSpaces.set(spaceId, {
          spaceId,
          spaceKey,
          launchToolName: parsed.toolName,
          manifestToolName: parsed.manifestTool,
          resourceUri: parsed.resourceUri,
          tool,
        });
      }
      session.toolsGeneration = generation;
    })();

    session.toolsPromise = promise;
    try {
      await promise;
    } finally {
      if (session.toolsPromise === promise) {
        session.toolsPromise = null;
      }
    }
  }

  private enqueueManifestRefresh(
    connection: SpaceConnection,
    session: ConnectionSession,
    space: DiscoveredLaunchSpace,
  ): Promise<unknown | null> {
    const state = this.getManifestState(session, space.spaceId);
    const generation = session.generation;
    if (state.inFlight) {
      state.queued = true;
      if (
        state.queuedExecution &&
        state.queuedExecution.generation !== generation
      ) {
        state.queuedExecution.resolve(
          new StreamableHTTPError(
            session.lastErrorReason === 'unauthorized' ? 401 : 404,
            'Session closed',
          ),
        );
        state.queuedExecution = null;
      }
      if (!state.queuedExecution) {
        let resolveQueued!: (err: unknown | null) => void;
        const promise = new Promise<unknown | null>((resolve) => {
          resolveQueued = resolve;
        });
        state.queuedExecution = {
          promise,
          resolve: resolveQueued,
          generation,
          connection,
          space,
        };
      } else {
        state.queuedExecution.connection = connection;
        state.queuedExecution.space = space;
      }
      return state.queuedExecution.promise;
    }

    const run = this.runManifestQueue(connection, session, space, state);
    state.inFlight = run;
    return run;
  }

  private async runManifestQueue(
    connection: SpaceConnection,
    session: ConnectionSession,
    space: DiscoveredLaunchSpace,
    state: ManifestState,
  ): Promise<unknown | null> {
    const connGen = this.getConnectionGeneration(connection.id);
    let resultError: unknown | null = null;
    try {
      resultError = await this.refreshManifestInternal(
        connection,
        session,
        space,
        state,
      );
      return resultError;
    } finally {
      state.inFlight = null;
      const queued = state.queuedExecution;
      const shouldRunQueued = state.queued;
      state.queued = false;
      state.queuedExecution = null;
      if (shouldRunQueued) {
        if (
          this.isConnectionUnavailable(connection.id) ||
          this.sessions.get(connection.id) !== session ||
          this.getConnectionGeneration(connection.id) !== connGen
        ) {
          queued?.resolve(new Error('Connection removed'));
        } else if (this.isUnauthorized(session)) {
          queued?.resolve(new StreamableHTTPError(401, 'Unauthorized'));
        } else if (
          queued &&
          (session.generation !== queued.generation ||
            session.toolsGeneration !== queued.generation)
        ) {
          queued.resolve(
            resultError ??
              new StreamableHTTPError(
                session.lastErrorReason === 'unauthorized' ? 401 : 404,
                'Session closed',
              ),
          );
        } else {
          const nextConnection = queued?.connection ?? connection;
          const nextSpace =
            session.launchSpaces.get(space.spaceId) ?? queued?.space ?? space;
          const nextRun = this.runManifestQueue(
            nextConnection,
            session,
            nextSpace,
            state,
          );
          state.inFlight = nextRun;
          void nextRun.then(
            (err) => queued?.resolve(err),
            (err) => queued?.resolve(err),
          );
        }
      }
    }
  }

  private async refreshManifestInternal(
    connection: SpaceConnection,
    session: ConnectionSession,
    space: DiscoveredLaunchSpace,
    state: ManifestState = this.getManifestState(session, space.spaceId),
  ): Promise<unknown | null> {
    const connGen = this.getConnectionGeneration(connection.id);
    const generation = session.generation;
    const seq = ++state.sequence;
    if (!this.isSessionCurrent(connection.id, session, generation, connGen)) {
      return new Error('Connection removed');
    }

    const manifestTool = session.toolsByName.get(space.manifestToolName);
    if (!manifestTool || !isAppVisibleTool(manifestTool)) {
      state.warning =
        'Manifest could not be updated; showing last valid manifest.';
      return null;
    }

    try {
      const result = await this.runSessionRequest(
        connection,
        session,
        undefined,
        (client, signal, timeout) =>
          client.callTool(
            { name: space.manifestToolName, arguments: {} },
            undefined,
            { signal, timeout },
          ),
        generation,
      );
      if (
        !this.isSessionCurrent(connection.id, session, generation, connGen) ||
        seq !== state.sequence
      ) {
        return new Error('Stale manifest refresh');
      }
      const structured =
        'structuredContent' in result ? result.structuredContent : undefined;
      const parsed = SpaceManifestSchema.safeParse(structured);
      if (result.isError || !parsed.success) {
        state.warning =
          'Manifest could not be updated; showing last valid manifest.';
        this.deps.logger.warn('[Spaces] Invalid Space manifest', {
          spaceId: space.spaceId,
        });
        return null;
      }
      state.manifest = parsed.data;
      state.warning = null;
      await this.trackStateWrite(
        connection.id,
        this.deps.state.update(spaceManifestKey(space.spaceId), parsed.data),
      );
      if (
        !this.isSessionCurrent(connection.id, session, generation, connGen) ||
        seq !== state.sequence
      ) {
        return new StreamableHTTPError(
          session.state === 'unauthorized' ? 401 : 404,
          'Session closed',
        );
      }
      return null;
    } catch (error) {
      // degradation-audit: reported - upstream tool error logged and surfaced via state.warning while preserving last valid manifest
      const classified = this.classifyError(session, error, false);
      if (classified.kind === 'transport') {
        return error;
      }
      // Upstream tool error: keep last good manifest + warning.
      this.deps.logger.warn(
        '[Spaces] Manifest refresh returned upstream tool error',
        { connectionId: connection.id, spaceId: space.spaceId },
      );
      state.warning =
        'Manifest could not be updated; showing last valid manifest.';
      return null;
    }
  }

  private async runSessionRequest<T>(
    connection: SpaceConnection,
    session: ConnectionSession,
    spaceSignal: AbortSignal | undefined,
    exec: (
      client: Client,
      signal: AbortSignal,
      timeoutMs: number,
    ) => Promise<T>,
    expectedGeneration?: number,
  ): Promise<T> {
    let client: Client;
    if (expectedGeneration !== undefined) {
      const connGen = this.getConnectionGeneration(connection.id);
      if (
        !this.isSessionCurrent(
          connection.id,
          session,
          expectedGeneration,
          connGen,
        ) ||
        !session.client ||
        !session.transport
      ) {
        throw new StreamableHTTPError(
          session.state === 'unauthorized' ? 401 : 404,
          'Session closed',
        );
      }
      client = session.client;
    } else {
      client = await this.ensureConnected(connection, session);
    }
    const generation = session.generation;
    const connGen = this.getConnectionGeneration(connection.id);

    const requestController = new AbortController();
    let timedOut = false;

    const onSpaceAbort = () => {
      requestController.abort(spaceSignal?.reason);
    };
    if (spaceSignal) {
      if (spaceSignal.aborted) {
        requestController.abort(spaceSignal.reason);
      } else {
        spaceSignal.addEventListener('abort', onSpaceAbort, { once: true });
      }
    }

    const timer = setTimeout(() => {
      timedOut = true;
      requestController.abort(new Error('Request timed out'));
    }, this.requestTimeoutMs);
    timer.unref?.();

    session.activeRequests++;
    try {
      const value = await runWithSpaceFetchSignal(
        requestController.signal,
        () => exec(client, requestController.signal, this.requestTimeoutMs),
      );
      if (this.isSessionCurrent(connection.id, session, generation, connGen)) {
        const wasOffline = session.state === 'offline';
        session.state = 'connected';
        session.lastErrorReason = null;
        session.offlineFailures = 0;
        if (wasOffline || (!session.pollTimer && !session.pollInFlight)) {
          this.scheduleManifestPoll(connection.id, session);
        }
      }
      return value;
    } catch (error) {
      if (this.isSessionCurrent(connection.id, session, generation, connGen)) {
        await this.handleTransportError(session, error, timedOut);
      }
      if (timedOut) {
        throw new RequestTimeoutError('Request timed out');
      }
      throw error;
    } finally {
      session.activeRequests = Math.max(0, session.activeRequests - 1);
      clearTimeout(timer);
      spaceSignal?.removeEventListener('abort', onSpaceAbort);
    }
  }

  private async handleTransportError(
    session: ConnectionSession,
    error: unknown,
    timedOut: boolean,
  ): Promise<void> {
    if (error instanceof StreamableHTTPError) {
      if (error.code === 401) {
        this.markUnauthorized(session);
        await this.disposeTransport(session);
        return;
      }
      if (error.code === 404) {
        session.lastErrorReason = 'session-expired';
        await this.disposeTransport(session);
        return;
      }
      if (error.code === -1) {
        this.markOffline(session, 'invalid-response');
        return;
      }
      this.markOffline(session, 'http-error');
      return;
    }

    if (timedOut) {
      this.markOffline(session, 'timeout');
      return;
    }

    if (
      error instanceof McpError &&
      error.code === ErrorCode.ConnectionClosed &&
      (session.lastErrorReason === 'session-expired' ||
        session.lastErrorReason === 'unauthorized')
    ) {
      return;
    }

    if (
      session.droppedStream ||
      isStreamDropError(error) ||
      (error instanceof McpError && error.code === ErrorCode.ConnectionClosed)
    ) {
      this.markOffline(session, 'network');
      await this.disposeTransport(session);
      return;
    }

    if (
      error instanceof InvalidResponseError ||
      error instanceof SyntaxError ||
      (error instanceof Error && error.name === 'ZodError')
    ) {
      this.markOffline(session, 'invalid-response');
    }
  }

  private classifyError(
    session: ConnectionSession | undefined,
    error: unknown,
    timedOut: boolean,
  ):
    | {
        kind: 'transport';
        reason: SpaceTransportErrorReason;
      }
    | {
        kind: 'upstream';
        error: SpaceAppRequestError;
      } {
    if (error instanceof StreamableHTTPError) {
      if (error.code === 401)
        return { kind: 'transport', reason: 'unauthorized' };
      if (error.code === 404)
        return { kind: 'transport', reason: 'session-expired' };
      if (error.code === -1)
        return { kind: 'transport', reason: 'invalid-response' };
      return { kind: 'transport', reason: 'http-error' };
    }
    if (timedOut || error instanceof RequestTimeoutError) {
      return { kind: 'transport', reason: 'timeout' };
    }
    if (session?.droppedStream) return { kind: 'transport', reason: 'network' };
    if (error instanceof McpError) {
      if (
        error.code === ErrorCode.RequestTimeout &&
        error.message.includes('Request timed out')
      ) {
        return { kind: 'transport', reason: 'timeout' };
      }
      if (error.code === ErrorCode.ConnectionClosed) {
        return {
          kind: 'transport',
          reason: session?.lastErrorReason ?? 'network',
        };
      }
      const upstream = extractUpstreamMcpError(error, session);
      if (!upstream) {
        return { kind: 'transport', reason: 'invalid-response' };
      }
      return { kind: 'upstream', error: upstream };
    }
    if (
      error instanceof InvalidResponseError ||
      error instanceof SyntaxError ||
      (error instanceof Error && error.name === 'ZodError')
    ) {
      return { kind: 'transport', reason: 'invalid-response' };
    }
    if (session && !session.droppedStream) {
      if (
        session.state === 'unauthorized' ||
        session.lastErrorReason === 'unauthorized'
      ) {
        return { kind: 'transport', reason: 'unauthorized' };
      }
      if (session.lastErrorReason === 'session-expired') {
        return { kind: 'transport', reason: 'session-expired' };
      }
    }
    return { kind: 'transport', reason: 'network' };
  }

  private toAppError(
    session: ConnectionSession | undefined,
    error: unknown,
    timedOut: boolean,
  ): SpaceAppRequestError {
    const classified = this.classifyError(session, error, timedOut);
    if (classified.kind === 'upstream') return classified.error;
    return toClosedAppError(classified.reason);
  }

  private toOpenFailure(
    session: ConnectionSession | undefined,
    error: unknown,
    timedOut: boolean,
  ): Extract<SpaceOpenResult, { ok: false }> {
    const classified = this.classifyError(session, error, timedOut);
    const reason: SpaceTransportErrorReason =
      classified.kind === 'transport' ? classified.reason : 'invalid-response';
    if (reason === 'unauthorized') {
      return {
        ok: false,
        reason,
        message: 'Unauthorized',
        httpStatus: 401,
      };
    }
    return {
      ok: false,
      reason,
      message: 'App server unreachable',
    };
  }

  private markUnauthorized(session: ConnectionSession): void {
    if (
      this.isConnectionUnavailable(session.connectionId) ||
      this.sessions.get(session.connectionId) !== session
    ) {
      return;
    }
    session.state = 'unauthorized';
    session.lastErrorReason = 'unauthorized';
    session.offlineFailures = 0;
    this.stopPollTimer(session);
    this.deps.logger.warn('[Spaces] Connection unauthorized', {
      connectionId: session.connectionId,
    });
  }

  private markOffline(
    session: ConnectionSession,
    reason: SpaceTransportErrorReason,
  ): void {
    if (
      this.isConnectionUnavailable(session.connectionId) ||
      this.sessions.get(session.connectionId) !== session ||
      session.state === 'unauthorized'
    ) {
      return;
    }
    session.state = 'offline';
    session.lastErrorReason = reason;
    session.offlineFailures++;
    this.deps.logger.warn('[Spaces] Connection offline', {
      connectionId: session.connectionId,
      reason,
    });
    if (!session.pollInFlight) {
      this.scheduleManifestPoll(session.connectionId, session);
    }
  }

  private scheduleManifestPoll(
    connectionId: string,
    session: ConnectionSession,
    options?: { readonly fromDeadline?: boolean },
  ): void {
    if (
      this.isConnectionUnavailable(connectionId) ||
      this.sessions.get(connectionId) !== session ||
      session.state === 'unauthorized'
    ) {
      this.stopPollTimer(session);
      return;
    }
    this.stopPollTimer(session);

    const intervalMs =
      session.state === 'offline' && session.offlineFailures > 0
        ? this.offlineBackoffMs[
            Math.min(
              session.offlineFailures - 1,
              this.offlineBackoffMs.length - 1,
            )
          ]
        : this.manifestPollMs;

    const now = this.now();
    let nextDeadline: number;
    if (options?.fromDeadline && session.nextPollDeadline !== null) {
      nextDeadline = session.nextPollDeadline + intervalMs;
      if (nextDeadline < now) {
        nextDeadline = now + intervalMs;
      }
    } else {
      nextDeadline = now + intervalMs;
    }
    session.nextPollDeadline = nextDeadline;
    const delayMs = Math.max(0, nextDeadline - now);

    const timer = setTimeout(() => {
      if (
        this.isConnectionUnavailable(connectionId) ||
        session.pollTimer !== timer ||
        this.sessions.get(connectionId) !== session ||
        session.state === 'unauthorized'
      ) {
        return;
      }
      session.pollTimer = null;
      void this.pollConnectionManifests(connectionId, session);
    }, delayMs);
    timer.unref?.();
    session.pollTimer = timer;
  }

  private async pollConnectionManifests(
    connectionId: string,
    session: ConnectionSession,
  ): Promise<void> {
    if (
      this.isConnectionUnavailable(connectionId) ||
      this.sessions.get(connectionId) !== session ||
      session.state === 'unauthorized'
    ) {
      return;
    }
    session.pollInFlight = true;
    try {
      const connection = await this.findConnection(connectionId);
      if (
        !connection ||
        this.isConnectionUnavailable(connectionId) ||
        this.sessions.get(connectionId) !== session ||
        this.isUnauthorized(session)
      ) {
        return;
      }
      if (
        !session.client ||
        !session.transport ||
        session.toolsGeneration !== session.generation
      ) {
        try {
          await this.ensureDiscovered(connection, session);
        } catch {
          // degradation-audit: reported - logged at warn; transport state already updated and finally block reschedules polling
          this.deps.logger.warn(
            '[Spaces] Manifest poll discovery failed; retry scheduled',
            { connectionId },
          );
          return;
        }
        if (
          this.isUnauthorized(session) ||
          this.isConnectionUnavailable(connectionId) ||
          this.sessions.get(connectionId) !== session
        ) {
          return;
        }
      }
      for (const space of [...session.launchSpaces.values()]) {
        if (
          this.isUnauthorized(session) ||
          this.isConnectionUnavailable(connectionId) ||
          this.sessions.get(connectionId) !== session
        ) {
          return;
        }
        const error = await this.enqueueManifestRefresh(
          connection,
          session,
          space,
        );
        if (error !== null) break;
      }
    } finally {
      session.pollInFlight = false;
      if (
        !this.isConnectionUnavailable(connectionId) &&
        this.sessions.get(connectionId) === session &&
        !this.isUnauthorized(session) &&
        session.pollTimer === null
      ) {
        this.scheduleManifestPoll(connectionId, session, {
          fromDeadline: session.state === 'connected',
        });
      }
    }
  }

  private isUnauthorized(session: ConnectionSession): boolean {
    return session.state === 'unauthorized';
  }

  private stopPollTimer(session: ConnectionSession): void {
    if (session.pollTimer) {
      clearTimeout(session.pollTimer);
      session.pollTimer = null;
    }
  }

  private clearConnectionThrottles(connectionId: string): void {
    const prefix = `${connectionId}:`;
    for (const [spaceId, throttle] of [...this.reportThrottles.entries()]) {
      if (!spaceId.startsWith(prefix)) continue;
      if (throttle.timer) clearTimeout(throttle.timer);
      this.reportThrottles.delete(spaceId);
    }
  }

  private async closeTransportObjects(
    session: ConnectionSession,
    abortController: AbortController | null,
    transport: StreamableHTTPClientTransport | null,
    client: Client | null,
  ): Promise<void> {
    const prevDisposing = session.disposingTransport;
    session.disposingTransport = true;
    try {
      abortController?.abort(new Error('Transport disposed'));
      // degradation-audit: optional-capability - best-effort transport close during teardown after abort
      await transport?.close().catch(() => undefined);
      // degradation-audit: optional-capability - best-effort client close during teardown after abort
      await client?.close().catch(() => undefined);
    } finally {
      session.disposingTransport = prevDisposing;
    }
  }

  private async disposeTransport(session: ConnectionSession): Promise<void> {
    session.expectedPostErrorReconnects = 0;
    session.generation++;
    session.toolsByName.clear();
    session.launchSpaces.clear();
    session.toolsGeneration = null;
    session.toolsPromise = null;

    const inFlight = session.inFlightConnect;
    const client = session.client;
    const transport = session.transport;
    const abortController = session.abortController;
    session.inFlightConnect = null;
    session.client = null;
    session.transport = null;
    session.abortController = null;

    await this.closeTransportObjects(
      session,
      abortController,
      transport,
      client,
    );
    if (inFlight) {
      await this.closeTransportObjects(
        session,
        inFlight.abortController,
        inFlight.transport,
        inFlight.client,
      );
    }
  }

  private resolveLaunchPath(
    requestedPath: string | undefined,
    spaceId: string,
    manifest: SpaceManifest | null,
  ): string {
    if (isValidSpacePath(requestedPath)) return requestedPath;
    const stored = this.deps.state.get<unknown>(spaceLastPathKey(spaceId));
    if (isValidSpacePath(stored)) return stored;
    if (manifest && isValidSpacePath(manifest.home)) return manifest.home;
    return '/';
  }
}
