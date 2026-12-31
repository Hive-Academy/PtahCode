/**
 * Unsent composer text of a paired phone or browser, kept in the localStorage
 * of that browser. Text only: never files, images or upload ids.
 *
 * Each chat has its own entry, so two browser tabs cannot bring back or lose
 * each other's drafts. For the same chat the last write (or removal) wins.
 */

/**
 * The key of a draft is this prefix and its tab id. `remote-access/bridge.js`
 * and `remote-access/pair.js` repeat it and remove every key that starts with it.
 */
export const REMOTE_DRAFTS_KEY_PREFIX = 'ptah.remote.drafts.v1.';
/** `remote-access/pair.js` stores a new value here for each pairing. */
export const REMOTE_DEVICE_TOKEN_STORAGE_KEY = 'ptah.remote.deviceToken.v1';
export const REMOTE_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const REMOTE_DRAFT_MAX_CHARS = 20_000;
export const REMOTE_DRAFTS_MAX = 50;
export const REMOTE_DRAFT_DEBOUNCE_MS = 300;

export type DraftStorage = Pick<
  Storage,
  'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'
>;

interface StoredDraft {
  text: string;
  updatedAt: number;
}

/**
 * The stored drafts of the pairing that this page was opened with. After a
 * sign-out or a new pairing in another tab, a page that is still open must not
 * touch the drafts: each call does nothing unless the browser still holds the
 * device token that was there at the start.
 */
export class RemoteDraftStorage {
  private readonly storage: DraftStorage | null = null;
  /** Kept in memory for comparison only. Never store, log or return it. */
  private readonly pairingToken: string | null = null;

  constructor(host: { readonly localStorage: DraftStorage } = window) {
    try {
      this.storage = host.localStorage;
      this.pairingToken = this.storage.getItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY);
    } catch {
      // degradation-audit: optional-capability — the browser blocks site
      // storage; drafts stay in memory for this page
    }
  }

  read(tabId: string): string | undefined {
    return this.whilePaired((storage) => {
      const key = REMOTE_DRAFTS_KEY_PREFIX + tabId;
      return readEntry(storage, key)?.text;
    });
  }

  /** Blank or too long text removes the entry: an older version must not return. */
  write(tabId: string, text: string): void {
    this.whilePaired((storage) => {
      const key = REMOTE_DRAFTS_KEY_PREFIX + tabId;
      if (!isStorableText(text)) {
        storage.removeItem(key);
        return;
      }
      const draft: StoredDraft = { text, updatedAt: Date.now() };
      try {
        storage.setItem(key, JSON.stringify(draft));
      } catch {
        // degradation-audit: optional-capability — the storage is full; the
        // draft stays in memory and its older version must not return
        storage.removeItem(key);
        return;
      }
      evictOldest(storage, key);
    });
  }

  remove(tabId: string): void {
    this.whilePaired((storage) =>
      storage.removeItem(REMOTE_DRAFTS_KEY_PREFIX + tabId),
    );
  }

  /** Removes expired and invalid entries, for chats that nobody opens again. */
  prune(): void {
    this.whilePaired((storage) => {
      for (const key of draftKeys(storage)) readEntry(storage, key);
    });
  }

  private whilePaired<T>(action: (storage: DraftStorage) => T): T | undefined {
    if (!this.storage || !this.pairingToken) return undefined;
    try {
      const current = this.storage.getItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY);
      return current === this.pairingToken ? action(this.storage) : undefined;
    } catch {
      // degradation-audit: optional-capability — the browser blocks site
      // storage; drafts stay in memory for this page
      return undefined;
    }
  }
}

function draftKeys(storage: DraftStorage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(REMOTE_DRAFTS_KEY_PREFIX)) keys.push(key);
  }
  return keys;
}

/** Reads one entry. Expired or invalid content is removed, not only skipped. */
function readEntry(
  storage: DraftStorage,
  key: string,
): StoredDraft | undefined {
  const raw = storage.getItem(key);
  if (raw === null) return undefined;
  const value = parseJson(raw);
  if (isStoredDraft(value)) return value;
  storage.removeItem(key);
  return undefined;
}

function evictOldest(storage: DraftStorage, writtenKey: string): void {
  const keys = draftKeys(storage);
  if (keys.length <= REMOTE_DRAFTS_MAX) return;
  const others: { key: string; updatedAt: number }[] = [];
  for (const key of keys) {
    const draft = key === writtenKey ? undefined : readEntry(storage, key);
    if (draft) others.push({ key, updatedAt: draft.updatedAt });
  }
  others.sort((a, b) => b.updatedAt - a.updatedAt);
  for (const { key } of others.slice(REMOTE_DRAFTS_MAX - 1)) {
    storage.removeItem(key);
  }
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    // degradation-audit: optional-capability — bad JSON is not a draft; the
    // caller removes the entry
    return undefined;
  }
}

function isStorableText(text: string): boolean {
  return text.trim() !== '' && text.length <= REMOTE_DRAFT_MAX_CHARS;
}

function isStoredDraft(value: unknown): value is StoredDraft {
  if (typeof value !== 'object' || value === null) return false;
  const { text, updatedAt } = value as Partial<Record<string, unknown>>;
  const now = Date.now();
  return (
    typeof text === 'string' &&
    isStorableText(text) &&
    typeof updatedAt === 'number' &&
    updatedAt <= now &&
    now - updatedAt < REMOTE_DRAFT_TTL_MS
  );
}
