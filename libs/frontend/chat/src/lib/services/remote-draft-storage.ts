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
/** One draft: a pasted log or file must survive a reload. */
export const REMOTE_DRAFT_MAX_CHARS = 200_000;
/** All drafts together; the oldest go first when a write would pass it. */
export const REMOTE_DRAFTS_TOTAL_CHARS = 1_000_000;
export const REMOTE_DRAFTS_MAX = 50;
export const REMOTE_DRAFT_DEBOUNCE_MS = 300;

export type DraftStorage = Pick<
  Storage,
  'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'
>;

interface StoredDraft {
  text: string;
  updatedAt: number;
  /** The text was submitted and the host has not said yet whether it took it. */
  sending?: true;
}

/** A stored draft as a page reads it. */
export interface ReadDraft {
  text: string;
  /** Set when the page that stored it died during the send of this text. */
  sending: boolean;
  /** When the text was stored (epoch ms, the clock of this browser). */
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
  /** Per chat, the text this page last wrote or read: the only text it marks or removes. */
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
    return this.readDraft(tabId)?.text;
  }

  readDraft(tabId: string): ReadDraft | undefined {
    const entry = this.whilePaired((storage, ownPrefix) =>
      readEntry(storage, ownPrefix + tabId),
    );
    if (!entry) return undefined;
    this.ownText.set(tabId, entry.text);
    return {
      text: entry.text,
      sending: entry.sending === true,
      updatedAt: entry.updatedAt,
    };
  }

  /**
   * Returns false if another page replaced the text before a mark change, or
   * if the text exceeds the limit or the available storage. Only a send in
   * flight keeps an older copy of this page's text on failure, so a refused
   * send and a dead page still leave a draft to restore.
   */
  write(
    tabId: string,
    text: string,
    options?: { sending?: boolean; onlyIfUnchanged?: boolean },
  ): boolean {
    if (text.trim() === '') {
      this.remove(tabId);
      return true;
    }
    if (text.length > REMOTE_DRAFT_MAX_CHARS) {
      if (!options?.sending) this.remove(tabId);
      return false;
    }
    return (
      this.whilePaired((storage, ownPrefix) => {
        const key = ownPrefix + tabId;
        // A save effect can also repeat the same text during a send. Like a
        // mark change, that is not a new edit that may replace another page's.
        const own = this.ownText.get(tabId);
        if (
          (options?.onlyIfUnchanged || text === own) &&
          readEntry(storage, key)?.text !== own
        )
          return false;
        const draft: StoredDraft = {
          text,
          updatedAt: Date.now(),
          ...(options?.sending && { sending: true as const }),
        };
        let written = false;
        try {
          written = setWithRoom(
            storage,
            ownPrefix,
            key,
            JSON.stringify(draft),
            text.length,
          );
        } catch {
          // degradation-audit: optional-capability — browser storage failed.
          // The draft stays in memory and the composer can report the failure.
        }
        if (!written) {
          // The older version of this page must not return, unless the text
          // goes out; a newer text of another page stays (see `remove`).
          if (!options?.sending) this.remove(tabId);
          return false;
        }
        this.ownText.set(tabId, text);
        return true;
      }) ?? true
    );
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

/**
 * Writes `value` (a draft of `size` characters of text) under `key`. The oldest
 * other drafts go while there are more than `REMOTE_DRAFTS_MAX`, while the text
 * of all drafts passes the total budget, and while the browser says the storage
 * is full. A draft marked "being sent" goes last: its text is not stored
 * anywhere else. Returns false when nothing more can go and the write still fails.
 */
function setWithRoom(
  storage: DraftStorage,
  ownPrefix: string,
  key: string,
  value: string,
  size: number,
): boolean {
  const others: {
    key: string;
    updatedAt: number;
    size: number;
    sending: boolean;
  }[] = [];
  for (const other of draftKeys(storage, ownPrefix)) {
    if (other === key) continue;
    const entry = readEntry(storage, other);
    if (entry)
      others.push({
        key: other,
        updatedAt: entry.updatedAt,
        size: entry.text.length,
        sending: entry.sending === true,
      });
  }
  // The next to go last, so `pop` takes it: plain drafts go before marked
  // ones, the oldest first.
  others.sort(
    (a, b) =>
      Number(b.sending) - Number(a.sending) || b.updatedAt - a.updatedAt,
  );
  let total = others.reduce((sum, entry) => sum + entry.size, 0) + size;
  // Try the write before enforcing our own limits. A blocked write cannot
  // be fixed by deleting drafts, even if we are at the draft count limit.
  for (;;) {
    try {
      storage.setItem(key, value);
      break;
    } catch (error) {
      if (
        !(error instanceof DOMException) ||
        error.name !== 'QuotaExceededError'
      )
        throw error;
    }
    const oldest = others.pop();
    if (!oldest) return false;
    storage.removeItem(oldest.key);
    total -= oldest.size;
  }
  while (
    others.length > REMOTE_DRAFTS_MAX - 1 ||
    (total > REMOTE_DRAFTS_TOTAL_CHARS && others.length > 0)
  ) {
    const oldest = others.pop();
    if (!oldest) break;
    storage.removeItem(oldest.key);
    total -= oldest.size;
  }
  return true;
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

function isStoredDraft(value: unknown): value is StoredDraft {
  if (typeof value !== 'object' || value === null) return false;
  const { text, updatedAt, sending } = value as Partial<
    Record<string, unknown>
  >;
  const now = Date.now();
  return (
    typeof text === 'string' &&
    text.trim() !== '' &&
    text.length <= REMOTE_DRAFT_MAX_CHARS &&
    (sending === undefined || sending === true) &&
    typeof updatedAt === 'number' &&
    updatedAt <= now + REMOTE_DRAFT_CLOCK_SKEW_MS &&
    now - updatedAt < REMOTE_DRAFT_TTL_MS
  );
}
