/**
 * Unsent composer text of a paired phone or browser, kept in the localStorage
 * of that browser. Text only: never files, images or upload ids.
 *
 * Each chat has its own entry, so two browser tabs cannot bring back or lose
 * each other's drafts. For the same chat the last write wins. A page removes
 * only text that it wrote or read itself: the entry holds the newest unsent
 * text, and a removal for text that has gone out must not take a newer edit
 * of another page with it.
 *
 * Only pair.js writes the pairing id. Older devices have a token alone.
 */

import { v5 as uuidv5 } from 'uuid';

/**
 * The key of a draft is this prefix, a pairing UUID, a dot and the tab id.
 * `remote-access/bridge.js` and `remote-access/pair.js` repeat the prefix and
 * remove every key that starts with it.
 */
export const REMOTE_DRAFTS_KEY_PREFIX = 'ptah.remote.drafts.v1.';
/** `remote-access/pair.js` stores a new value here for each pairing. */
export const REMOTE_DEVICE_TOKEN_STORAGE_KEY = 'ptah.remote.deviceToken.v1';
/** The random, non-secret id of the pairing, from `remote-access/pair.js`. */
export const REMOTE_PAIRING_ID_STORAGE_KEY = 'ptah.remote.pairingId.v1';
/** A phone clock set back by this much does not make a stored draft invalid. */
export const REMOTE_DRAFT_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;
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
  /** Kept in memory for comparison and UUID derivation. Never store, log or return it. */
  private readonly pairingToken: string | null = null;
  private readonly pairingId: string | null = null;
  private readonly ownPrefix: string | null = null;
  /** Per chat, the text this page last wrote or read: the only text it removes. */
  private readonly ownText = new Map<string, string>();

  constructor(host: { readonly localStorage: DraftStorage } = window) {
    try {
      this.storage = host.localStorage;
      this.pairingToken = this.storage.getItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY);
      if (!this.pairingToken) return;
      this.pairingId = this.storage.getItem(REMOTE_PAIRING_ID_STORAGE_KEY);
      // All legacy tabs agree before their first write, without racing pair.js.
      // Include the token even with an id: pair.js publishes the new id first,
      // so a page can briefly see it alongside the previous token.
      const name = JSON.stringify([this.pairingId, this.pairingToken]);
      this.ownPrefix =
        REMOTE_DRAFTS_KEY_PREFIX + uuidv5(name, uuidv5.URL) + '.';
    } catch {
      // degradation-audit: optional-capability — the browser blocks site
      // storage; drafts stay in memory for this page
    }
  }

  read(tabId: string): string | undefined {
    const text = this.whilePaired(
      (storage, ownPrefix) => readEntry(storage, ownPrefix + tabId)?.text,
    );
    if (text !== undefined) this.ownText.set(tabId, text);
    return text;
  }

  /** Blank or too long text removes the entry: an older version must not return. */
  write(tabId: string, text: string): void {
    if (!isStorableText(text)) {
      this.remove(tabId);
      return;
    }
    this.whilePaired((storage, ownPrefix) => {
      const key = ownPrefix + tabId;
      const draft: StoredDraft = { text, updatedAt: Date.now() };
      try {
        storage.setItem(key, JSON.stringify(draft));
        this.ownText.set(tabId, text);
      } catch {
        // degradation-audit: optional-capability — the storage is full; the
        // draft stays in memory and its older version must not return
        storage.removeItem(key);
        this.ownText.delete(tabId);
        return;
      }
      evictOldest(storage, ownPrefix, key);
    });
  }

  /** The chat is gone: removes its entry, whoever wrote it. */
  discard(tabId: string): void {
    this.ownText.delete(tabId);
    this.whilePaired((storage, ownPrefix) =>
      storage.removeItem(ownPrefix + tabId),
    );
  }

  /**
   * Removes the entry of a chat if it still holds the text this page wrote or
   * read. A different text is a newer edit of another page and stays.
   */
  remove(tabId: string): void {
    const own = this.ownText.get(tabId);
    this.ownText.delete(tabId);
    this.whilePaired((storage, ownPrefix) => {
      const key = ownPrefix + tabId;
      // An invalid entry is removed by the read.
      const stored = readEntry(storage, key);
      if (stored && stored.text === own) storage.removeItem(key);
    });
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
    const { storage, pairingToken, ownPrefix } = this;
    if (!storage || !pairingToken || !ownPrefix) return undefined;
    try {
      if (storage.getItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY) !== pairingToken)
        return undefined;
      if (storage.getItem(REMOTE_PAIRING_ID_STORAGE_KEY) !== this.pairingId)
        return undefined;
      return action(storage, ownPrefix);
    } catch {
      // degradation-audit: optional-capability — the browser blocks site
      // storage; drafts stay in memory for this page
      return undefined;
    }
  }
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
    updatedAt <= now + REMOTE_DRAFT_CLOCK_SKEW_MS &&
    now - updatedAt < REMOTE_DRAFT_TTL_MS
  );
}
