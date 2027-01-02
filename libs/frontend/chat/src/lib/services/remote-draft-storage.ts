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
/** All drafts together. A write that would pass it is refused, never another draft removed. */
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
    const draft = this.peekDraft(tabId);
    if (draft) this.ownText.set(tabId, draft.text);
    return draft;
  }

  /** Reads without making the text this page's own, so it cannot remove it later. */
  peekDraft(tabId: string): ReadDraft | undefined {
    const entry = this.whilePaired((storage, ownPrefix) =>
      readEntry(storage, ownPrefix + tabId),
    );
    if (!entry) return undefined;
    return {
      text: entry.text,
      sending: entry.sending === true,
      updatedAt: entry.updatedAt,
    };
  }

  /**
   * Returns false when nonblank text cannot be saved, including when storage
   * is blocked or full, all places are taken, or this page no longer owns the
   * pairing. Drafts of other chats never make room: their loss would go
   * unseen, while the composer of this text can report it. Only a send in
   * flight keeps an older copy of this page's text on failure, so a refused
   * send and a dead page still leave a draft to restore.
   * `sameSend`: a rewrite during a send keeps the time its text was marked, so
   * that the message of this send is not older than the stored text.
   */
  write(
    tabId: string,
    text: string,
    options?: {
      sending?: boolean;
      onlyIfUnchanged?: boolean;
      sameSend?: boolean;
    },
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
        const previous = readEntry(storage, key);
        if (
          (options?.onlyIfUnchanged || text === own) &&
          previous?.text !== own
        )
          return false;
        const keepsTime =
          options?.sending &&
          options.sameSend &&
          previous?.sending &&
          previous.text === text;
        const draft: StoredDraft = {
          text,
          updatedAt: keepsTime ? previous.updatedAt : Date.now(),
          ...(options?.sending && { sending: true as const }),
        };
        let written = false;
        try {
          if (hasRoom(storage, ownPrefix, key, text.length)) {
            storage.setItem(key, JSON.stringify(draft));
            written = true;
          }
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
      }) ?? false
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
 * Whether a draft of `size` characters of text fits under `key` within
 * `REMOTE_DRAFTS_MAX` and the total budget. A stored draft that does not grow
 * always fits: two pages writing at once can pass the limits. Expired drafts do
 * not count (`readEntry` removes them).
 */
function hasRoom(
  storage: DraftStorage,
  ownPrefix: string,
  key: string,
  size: number,
): boolean {
  const current = readEntry(storage, key);
  if (current && size <= current.text.length) return true;
  let count = 1;
  let total = size;
  for (const other of draftKeys(storage, ownPrefix)) {
    if (other === key) continue;
    const entry = readEntry(storage, other);
    if (!entry) continue;
    count++;
    total += entry.text.length;
  }
  return (
    (current !== undefined || count <= REMOTE_DRAFTS_MAX) &&
    total <= REMOTE_DRAFTS_TOTAL_CHARS
  );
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
