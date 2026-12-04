import type {
  IMcpAttachmentProbe,
  McpAttachment,
  McpAttachmentAttempt,
} from '@ptah-extension/cli-agent-runtime';

export type { McpAttachmentAttempt };

const RETENTION_MS = 60 * 60 * 1000;

class McpAttachmentObserver implements IMcpAttachmentProbe {
  private readonly entries = new Map<string, McpAttachment>();
  private readonly catalogs = new Map<string, McpAttachment>();
  private readonly attempts = new Map<string, McpAttachmentAttempt>();
  private readonly rejectedAttempts = new Map<string, McpAttachmentAttempt>();
  private readonly listeners = new Map<
    string,
    Set<(entry?: McpAttachment) => void>
  >();
  private readonly catalogListeners = new Map<
    string,
    Set<(entry?: McpAttachment) => void>
  >();

  private key(agentId: string, port: number): string {
    return `${port}:${agentId}`;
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
    for (const listeners of this.listeners.values()) {
      for (const listener of [...listeners]) listener();
    }
    for (const listeners of this.catalogListeners.values()) {
      for (const listener of [...listeners]) listener();
    }
  }
  clearPort(port: number): void {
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
  }
}

export const mcpAttachmentObserver = new McpAttachmentObserver();
