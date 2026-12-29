/**
 * Spaces (issue 2016): in-memory registry of pending one-shot Space documents.
 *
 * Keyed by `(host, spaceKey)` so one connection (`host`) can host multiple
 * Spaces (`spaceKey`). Enforces the MCP App MIME type and 5 MiB size limit
 * before storing and on `take`.
 */
import {
  isValidSpaceHost,
  isValidSpaceKey,
} from '@ptah-extension/shared/mcp-apps-contracts';
import {
  SPACE_APP_MIME_TYPE,
  type SpaceDocument,
  type SpaceDocumentSource,
} from './space-document-source';

export const SPACE_REGISTRY_MAX_BYTES = 5 * 1024 * 1024;

export type SpaceTeardownListener = (host: string, spaceKey: string) => void;

export interface SpaceDocumentRegistryOptions {
  readonly onTeardown?: SpaceTeardownListener;
}

function entryKey(host: string, spaceKey: string): string {
  return `${host}/${spaceKey}`;
}

export class SpaceDocumentRegistry implements SpaceDocumentSource {
  private readonly documents = new Map<string, SpaceDocument>();
  private readonly teardownListeners = new Set<SpaceTeardownListener>();

  constructor(options: SpaceDocumentRegistryOptions = {}) {
    if (options.onTeardown) {
      this.teardownListeners.add(options.onTeardown);
    }
  }

  get size(): number {
    return this.documents.size;
  }

  subscribeTeardown(listener: SpaceTeardownListener): () => void {
    this.teardownListeners.add(listener);
    return () => {
      this.teardownListeners.delete(listener);
    };
  }

  register(host: string, spaceKey: string, document: SpaceDocument): void {
    if (!isValidSpaceHost(host)) {
      throw new TypeError('Invalid Space host');
    }
    if (!isValidSpaceKey(spaceKey)) {
      throw new TypeError('Invalid Space key');
    }
    if (document.mimeType !== SPACE_APP_MIME_TYPE) {
      throw new Error('Unsupported Space document MIME type');
    }
    if (document.body.byteLength > SPACE_REGISTRY_MAX_BYTES) {
      throw new RangeError('Space document exceeds maximum allowed size');
    }
    this.documents.set(entryKey(host, spaceKey), {
      ...document,
      body: Uint8Array.from(document.body),
    });
  }

  isOpen(host: string, spaceKey: string): boolean {
    if (!isValidSpaceHost(host) || !isValidSpaceKey(spaceKey)) return false;
    return this.documents.has(entryKey(host, spaceKey));
  }

  take(host: string, spaceKey: string): SpaceDocument | null {
    if (!isValidSpaceHost(host) || !isValidSpaceKey(spaceKey)) return null;
    const key = entryKey(host, spaceKey);
    const document = this.documents.get(key);
    if (!document) return null;
    this.documents.delete(key);
    if (
      document.mimeType !== SPACE_APP_MIME_TYPE ||
      document.body.byteLength > SPACE_REGISTRY_MAX_BYTES
    ) {
      return null;
    }
    return document;
  }

  notifyTeardown(host: string, spaceKey: string): void {
    if (isValidSpaceHost(host) && isValidSpaceKey(spaceKey)) {
      this.documents.delete(entryKey(host, spaceKey));
    }
    for (const listener of [...this.teardownListeners]) {
      listener(host, spaceKey);
    }
  }

  evict(host: string, spaceKey: string): boolean {
    if (!isValidSpaceHost(host) || !isValidSpaceKey(spaceKey)) return false;
    return this.documents.delete(entryKey(host, spaceKey));
  }

  /** Step 4 of connection removal: drops all documents for `host`. */
  evictHost(host: string): number {
    if (!isValidSpaceHost(host)) return 0;
    const prefix = `${host}/`;
    let removed = 0;
    for (const key of [...this.documents.keys()]) {
      if (key.startsWith(prefix)) {
        this.documents.delete(key);
        removed++;
      }
    }
    return removed;
  }
}
