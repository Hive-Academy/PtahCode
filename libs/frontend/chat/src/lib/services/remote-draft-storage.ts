/**
 * Unsent composer text of a paired phone or browser, kept in the localStorage
 * of that browser. Text only: never files, images or upload ids.
 *
 * Each chat has its own entry, so two browser tabs cannot bring back or lose
 * each other's drafts. For the same chat the last write (or removal) wins.
 *
 * Each pairing has its own random id in the keys, so a page of an older pairing
 * can never write into the drafts of a newer one. A device that was paired
 * before the id existed gets one on first use, from the first page that needs it.
 */

/**
 * The key of a draft is this prefix, the pairing id, a dot and the tab id.
 * `remote-access/bridge.js` and `remote-access/pair.js` repeat the prefix and
 * remove every key that starts with it.
 */
export const REMOTE_DRAFTS_KEY_PREFIX = 'ptah.remote.drafts.v1.';
/** `remote-access/pair.js` stores a new value here for each pairing. */
export const REMOTE_DEVICE_TOKEN_STORAGE_KEY = 'ptah.remote.deviceToken.v1';
/** The random, non-secret id of the pairing, from `remote-access/pair.js`. */
export const REMOTE_PAIRING_ID_STORAGE_KEY = 'ptah.remote.pairingId.v1';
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
 * device token and the pairing id that were there at the start.
 */
export class RemoteDraftStorage {
  private readonly storage: DraftStorage | null = null;
  /** Kept in memory for comparison only. Never store, log or return it. */
  private readonly pairingToken: string | null = null;
  private readonly pairingId: string | null = null;

  constructor(host: { readonly localStorage: DraftStorage } = window) {
    try {
      this.storage = host.localStorage;
      this.pairingToken = this.storage.getItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY);
      if (this.pairingToken)
        this.pairingId = readOrCreatePairingId(this.storage, this.pairingToken);
    } catch {
      // degradation-audit: optional-capability — the browser blocks site
      // storage; drafts stay in memory for this page
    }
  }

  read(tabId: string): string | undefined {
    return this.whilePaired(
      (storage, ownPrefix) => readEntry(storage, ownPrefix + tabId)?.text,
    );
  }

  /** Blank or too long text removes the entry: an older version must not return. */
  write(tabId: string, text: string): void {
    this.whilePaired((storage, ownPrefix) => {
      const key = ownPrefix + tabId;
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
      evictOldest(storage, ownPrefix, key);
    });
  }

  remove(tabId: string): void {
    this.whilePaired((storage, ownPrefix) =>
      storage.removeItem(ownPrefix + tabId),
    );
  }

  /**
   * Removes expired and invalid entries, for chats that nobody opens again, and
   * every entry that does not belong to this pairing. The pairing is checked
   * again for each key: a new one can land meanwhile, and its drafts must stay.
   */
  prune(): void {
    const keys = this.whilePaired((storage) =>
      draftKeys(storage, REMOTE_DRAFTS_KEY_PREFIX),
    );
    for (const key of keys ?? []) {
      this.whilePaired((storage, ownPrefix) => {
        if (key.startsWith(ownPrefix)) readEntry(storage, key);
        else storage.removeItem(key);
      });
    }
  }

  private whilePaired<T>(
    action: (storage: DraftStorage, ownPrefix: string) => T,
  ): T | undefined {
    const { storage, pairingToken, pairingId } = this;
    if (!storage || !pairingToken || !pairingId) return undefined;
    try {
      if (
        storage.getItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY) !== pairingToken ||
        storage.getItem(REMOTE_PAIRING_ID_STORAGE_KEY) !== pairingId
      )
        return undefined;
      return action(storage, `${REMOTE_DRAFTS_KEY_PREFIX}${pairingId}.`);
    } catch {
      // degradation-audit: optional-capability — the browser blocks site
      // storage; drafts stay in memory for this page
      return undefined;
    }
  }
}

/**
 * A device paired before the id existed has a token only. It gets an id here,
 * unless the pairing changed or another tab created one at the same time.
 */
function readOrCreatePairingId(
  storage: DraftStorage,
  token: string,
): string | null {
  const existing = storage.getItem(REMOTE_PAIRING_ID_STORAGE_KEY);
  if (existing) return existing;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const created = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  if (storage.getItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY) !== token) return null;
  if (!storage.getItem(REMOTE_PAIRING_ID_STORAGE_KEY))
    storage.setItem(REMOTE_PAIRING_ID_STORAGE_KEY, created);
  // Read back: of two tabs that wrote at once, the last write is the id.
  return storage.getItem(REMOTE_PAIRING_ID_STORAGE_KEY);
}

function draftKeys(storage: DraftStorage, prefix: string): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(prefix)) keys.push(key);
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

function evictOldest(
  storage: DraftStorage,
  ownPrefix: string,
  writtenKey: string,
): void {
  const keys = draftKeys(storage, ownPrefix);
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
