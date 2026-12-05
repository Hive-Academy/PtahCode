import type {
  IMcpAttachmentProbe,
  McpAttachment,
  McpAttachmentAttempt,
} from '@ptah-extension/cli-agent-runtime';
import { normalizeWorkspaceRoot } from '@ptah-extension/shared';

export type { McpAttachmentAttempt };

const RETENTION_MS = 60 * 60 * 1000;
const MAX_SESSION_EVIDENCE = 512;

export interface McpSessionEvidenceKey {
  readonly port: number;
  readonly sessionId: string;
  readonly workspaceRoot: string | undefined;
  readonly toolProfile: 'coding' | 'apps';
  /** Optional credential issue identity; present for per-opening catalog waits. */
  readonly credentialSubject?: string;
}

export interface McpSessionEvidence {
  readonly port: number;
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly toolProfile: 'coding' | 'apps';
  readonly credentialSubject?: string;
  readonly initializedAt?: number;
  /** The authenticated HTTP handler served a catalog containing ptah_grep. */
  readonly catalogServedAt?: number;
  /** The catalog request entered the HTTP handler before asynchronous tool listing. */
  readonly catalogRequestedAt?: number;
  readonly lastToolCall?: Readonly<{
    time: number;
    outcome: 'success' | 'error' | 'denied';
    category: 'ptah' | 'gateway' | 'other';
  }>;
  readonly lastObservedAt: number;
}

export type McpSessionEvidenceEvent =
  | { readonly kind: 'initialize'; readonly time: number }
  | { readonly kind: 'catalog-served'; readonly time: number; readonly requestedAt: number }
  | {
      readonly kind: 'tool-call';
      readonly time: number;
      readonly outcome: 'success' | 'error' | 'denied';
      readonly category: 'ptah' | 'gateway' | 'other';
    };

class McpAttachmentObserver implements IMcpAttachmentProbe {
  private readonly entries = new Map<string, McpAttachment>();
  private readonly catalogs = new Map<string, McpAttachment>();
  private readonly attempts = new Map<string, McpAttachmentAttempt>();
  private readonly rejectedAttempts = new Map<string, McpAttachmentAttempt>();
  private readonly sessionEvidence = new Map<string, McpSessionEvidence>();
  private readonly listeners = new Map<
    string,
    Set<(entry?: McpAttachment) => void>
  >();
  private readonly catalogListeners = new Map<
    string,
    Set<(entry?: McpAttachment) => void>
  >();
  private readonly sessionCatalogListeners = new Map<
    string,
    Set<(evidence?: McpSessionEvidence) => void>
  >();

  private key(agentId: string, port: number): string {
    return `${port}:${agentId}`;
  }

  private sessionKey(key: McpSessionEvidenceKey): string {
    return JSON.stringify([
      key.port,
      key.sessionId,
      normalizeWorkspaceRoot(key.workspaceRoot),
      key.toolProfile,
      key.credentialSubject ?? null,
    ]);
  }

  getSessionEvidence(key: McpSessionEvidenceKey): McpSessionEvidence | undefined {
    const storedKey = this.sessionKey(key);
    const evidence = this.sessionEvidence.get(storedKey);
    if (evidence && Date.now() - evidence.lastObservedAt > RETENTION_MS) {
      this.sessionEvidence.delete(storedKey);
      return undefined;
    }
    return evidence === undefined
      ? undefined
      : { ...evidence, lastToolCall: evidence.lastToolCall && { ...evidence.lastToolCall } };
  }

  recordSessionEvidence(
    key: McpSessionEvidenceKey,
    event: McpSessionEvidenceEvent,
  ): void {
    const storedKey = this.sessionKey(key);
    const existing = this.getSessionEvidence(key);
    for (const [candidate, evidence] of this.sessionEvidence) {
      if (event.time - evidence.lastObservedAt > RETENTION_MS)
        this.sessionEvidence.delete(candidate);
    }
    if (!existing && this.sessionEvidence.size >= MAX_SESSION_EVIDENCE)
      this.sessionEvidence.delete(this.sessionEvidence.keys().next().value ?? '');
    const evidence: McpSessionEvidence = {
      port: key.port,
      sessionId: key.sessionId,
      workspaceRoot: normalizeWorkspaceRoot(key.workspaceRoot),
      toolProfile: key.toolProfile,
      ...(key.credentialSubject === undefined ? {} : { credentialSubject: key.credentialSubject }),
      ...(existing?.initializedAt === undefined ? {} : { initializedAt: existing.initializedAt }),
      ...(existing?.catalogServedAt === undefined ? {} : { catalogServedAt: existing.catalogServedAt }),
      ...(existing?.catalogRequestedAt === undefined ? {} : { catalogRequestedAt: existing.catalogRequestedAt }),
      ...(existing?.lastToolCall === undefined ? {} : { lastToolCall: existing.lastToolCall }),
      lastObservedAt: event.time,
    };
    const updated: McpSessionEvidence = event.kind === 'initialize'
      ? { ...evidence, initializedAt: event.time }
      : event.kind === 'catalog-served'
        ? event.requestedAt >= (existing?.catalogRequestedAt ?? -Infinity)
          ? { ...evidence, catalogServedAt: event.time, catalogRequestedAt: event.requestedAt }
          : evidence
        : { ...evidence, lastToolCall: { time: event.time, outcome: event.outcome, category: event.category } };
    this.sessionEvidence.delete(storedKey);
    this.sessionEvidence.set(storedKey, updated);
    if (event.kind === 'catalog-served') {
      for (const listener of this.sessionCatalogListeners.get(storedKey) ?? [])
        listener(updated);
    }
  }

  /** Wait for an authenticated session's served Ptah catalog, not a URL claim. */
  waitForSessionCatalog(
    key: McpSessionEvidenceKey,
    timeoutMs: number,
    signal?: AbortSignal,
    notBefore = 0,
  ): Promise<McpSessionEvidence | undefined> {
    // A credential subject identifies one opening without a wall-clock cutoff.
    const minimumRequestedAt = key.credentialSubject === undefined ? notBefore : 0;
    const existing = this.getSessionEvidence(key);
    if (existing?.catalogRequestedAt !== undefined && existing.catalogRequestedAt >= minimumRequestedAt)
      return Promise.resolve(existing);
    if (signal?.aborted) return Promise.resolve(undefined);
    const storedKey = this.sessionKey(key);
    return new Promise((resolve) => {
      const listeners = this.sessionCatalogListeners.get(storedKey)
        ?? new Set<(evidence?: McpSessionEvidence) => void>();
      const finish = (evidence?: McpSessionEvidence): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        listeners.delete(onEvidence);
        if (listeners.size === 0) this.sessionCatalogListeners.delete(storedKey);
        resolve(evidence);
      };
      const onEvidence = (evidence?: McpSessionEvidence): void => {
        // `clear`/`clearPort` call listeners without evidence on server
        // teardown: settle now instead of waiting for the timeout.
        if (evidence === undefined) {
          finish();
          return;
        }
        if (evidence.catalogRequestedAt === undefined || evidence.catalogRequestedAt < minimumRequestedAt)
          return;
        finish(evidence);
      };
      const onAbort = (): void => finish();
      listeners.add(onEvidence);
      this.sessionCatalogListeners.set(storedKey, listeners);
      const timer = setTimeout(() => finish(), timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) finish();
    });
  }

  get(agentId: string, port: number): McpAttachment | undefined {
    const key = this.key(agentId, port);
    const entry = this.entries.get(key);
    if (entry && Date.now() - entry.time > RETENTION_MS) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  getAttempt(agentId: string, port: number): McpAttachmentAttempt | undefined {
    const key = this.key(agentId, port);
    const authenticated = this.attempts.get(key);
    if (authenticated && Date.now() - authenticated.time > RETENTION_MS)
      this.attempts.delete(key);
    const rejected = this.rejectedAttempts.get(key);
    if (rejected && Date.now() - rejected.time > RETENTION_MS)
      this.rejectedAttempts.delete(key);
    return this.attempts.get(key) ?? this.rejectedAttempts.get(key);
  }

  recordAttempt(attempt: McpAttachmentAttempt): void {
    const key = this.key(attempt.agentId, attempt.port);
    if (this.attempts.size >= 512 && !this.attempts.has(key))
      this.attempts.delete(this.attempts.keys().next().value ?? '');
    this.attempts.set(key, attempt);
  }

  recordRejectedAttempt(attempt: McpAttachmentAttempt): void {
    const key = this.key(attempt.agentId, attempt.port);
    if (this.rejectedAttempts.size >= 512 && !this.rejectedAttempts.has(key))
      this.rejectedAttempts.delete(
        this.rejectedAttempts.keys().next().value ?? '',
      );
    this.rejectedAttempts.set(key, attempt);
  }

  record(entry: McpAttachment): void {
    // Only initialize confirms the MCP handshake. A tool list can be returned
    // while the catalog is still settling and must not release waiters.
    if (entry.method !== 'initialize') return;
    const key = this.key(entry.agentId, entry.port);
    if (this.get(entry.agentId, entry.port)) return;
    for (const [storedKey, stored] of this.entries) {
      if (entry.time - stored.time > RETENTION_MS)
        this.entries.delete(storedKey);
    }
    if (this.entries.size >= 512)
      this.entries.delete(this.entries.keys().next().value ?? '');
    this.entries.set(key, entry);
    for (const listener of this.listeners.get(key) ?? []) listener(entry);
  }

  recordCatalog(entry: McpAttachment): void {
    if (entry.method !== 'tools/list') return;
    const key = this.key(entry.agentId, entry.port);
    for (const [storedKey, stored] of this.catalogs) {
      if (entry.time - stored.time > RETENTION_MS)
        this.catalogs.delete(storedKey);
    }
    if (this.catalogs.size >= 512 && !this.catalogs.has(key))
      this.catalogs.delete(this.catalogs.keys().next().value ?? '');
    this.catalogs.set(key, entry);
    for (const listener of this.catalogListeners.get(key) ?? []) listener(entry);
  }

  waitForCatalog(
    agentId: string,
    port: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<McpAttachment | undefined> {
    const key = this.key(agentId, port);
    const existing = this.catalogs.get(key);
    if (existing && Date.now() - existing.time <= RETENTION_MS)
      return Promise.resolve(existing);
    if (signal?.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const listeners = this.catalogListeners.get(key) ?? new Set<(entry?: McpAttachment) => void>();
      const finish = (entry?: McpAttachment): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        listeners.delete(onEntry);
        if (listeners.size === 0) this.catalogListeners.delete(key);
        resolve(entry);
      };
      const onEntry = (entry?: McpAttachment): void => finish(entry);
      const onAbort = (): void => finish();
      listeners.add(onEntry);
      this.catalogListeners.set(key, listeners);
      const timer = setTimeout(() => finish(), timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  waitFor(
    agentId: string,
    port: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<McpAttachment | undefined> {
    const existing = this.get(agentId, port);
    if (existing) return Promise.resolve(existing);
    if (signal?.aborted) return Promise.resolve(undefined);
    const key = this.key(agentId, port);
    return new Promise((resolve) => {
      const listeners =
        this.listeners.get(key) ?? new Set<(entry?: McpAttachment) => void>();
      const finish = (entry?: McpAttachment): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        listeners.delete(onEntry);
        if (listeners.size === 0) this.listeners.delete(key);
        resolve(entry);
      };
      const onEntry = (entry?: McpAttachment): void => finish(entry);
      const onAbort = (): void => finish();
      listeners.add(onEntry);
      this.listeners.set(key, listeners);
      const timer = setTimeout(() => finish(), timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  clear(): void {
    this.entries.clear();
    this.catalogs.clear();
    this.attempts.clear();
    this.rejectedAttempts.clear();
    this.sessionEvidence.clear();
    for (const listeners of this.listeners.values()) {
      for (const listener of [...listeners]) listener();
    }
    for (const listeners of this.catalogListeners.values()) {
      for (const listener of [...listeners]) listener();
    }
    for (const listeners of this.sessionCatalogListeners.values()) {
      for (const listener of [...listeners]) listener();
    }
  }
  clearPort(port: number): void {
    for (const [key, evidence] of this.sessionEvidence) {
      if (evidence.port === port) this.sessionEvidence.delete(key);
    }
    for (const [key, entry] of this.catalogs) {
      if (entry.port === port) this.catalogs.delete(key);
    }
    for (const [key, attempt] of this.rejectedAttempts) {
      if (attempt.port === port) this.rejectedAttempts.delete(key);
    }
    for (const [key, attempt] of this.attempts) {
      if (attempt.port === port) this.attempts.delete(key);
    }
    for (const [key, entry] of this.entries) {
      if (entry.port === port) this.entries.delete(key);
    }
    for (const [key, listeners] of this.listeners) {
      if (key.startsWith(`${port}:`)) {
        for (const listener of [...listeners]) listener();
      }
    }
    for (const [key, listeners] of this.catalogListeners) {
      if (key.startsWith(`${port}:`)) {
        for (const listener of [...listeners]) listener();
      }
    }
    for (const [key, listeners] of this.sessionCatalogListeners) {
      if (key.startsWith(`[${port},`)) {
        for (const listener of [...listeners]) listener();
      }
    }
  }
}

export const mcpAttachmentObserver = new McpAttachmentObserver();
