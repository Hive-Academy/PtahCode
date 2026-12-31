/**
 * Unsent composer text of a paired phone or browser, kept in the localStorage
 * of that browser. Text only: never files, images or upload ids.
 *
 * Every call reads the stored map again, so the drafts that another browser tab
 * wrote are kept. For the same chat the last write (or removal) wins.
 */

/** `remote-access/bridge.js` repeats this key and removes it on sign-out. */
export const REMOTE_DRAFTS_STORAGE_KEY = 'ptah.remote.drafts.v1';
/** Present while this browser is paired. Only its presence matters here. */
export const REMOTE_DEVICE_TOKEN_STORAGE_KEY = 'ptah.remote.deviceToken.v1';
export const REMOTE_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const REMOTE_DRAFT_MAX_CHARS = 20_000;
export const REMOTE_DRAFTS_MAX = 50;
export const REMOTE_DRAFT_DEBOUNCE_MS = 300;

export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

interface StoredDraft {
  text: string;
  updatedAt: number;
}

/** The browser storage, or `null` when the browser blocks it. */
export function openDraftStorage(
  host: { readonly localStorage: DraftStorage } = window,
): DraftStorage | null {
  try {
    return host.localStorage;
  } catch {
    // degradation-audit: optional-capability — blocked site storage only means no stored drafts
    return null;
  }
}

export function readDraft(
  storage: DraftStorage | null,
  tabId: string,
): string | undefined {
  const { drafts, dropped } = load(storage);
  // Expired text must leave the browser, not only be skipped.
  if (dropped) store(storage, drafts);
  return drafts.get(tabId)?.text;
}

/**
 * Blank or too long text removes the entry: an older version must not return.
 * Without a device token nothing is written: sign-out removes the drafts and then
 * leaves the page, and that `pagehide` must not store them again.
 */
export function writeDraft(
  storage: DraftStorage | null,
  tabId: string,
  text: string,
): void {
  if (!isStorableText(text)) {
    removeDraft(storage, tabId);
    return;
  }
  if (!isPaired(storage)) return;
  const { drafts } = load(storage);
  drafts.delete(tabId);
  drafts.set(tabId, { text, updatedAt: Date.now() });
  // Full storage: the older, shorter version must not return after a reload.
  if (!store(storage, drafts)) removeDraft(storage, tabId);
}

export function removeDraft(storage: DraftStorage | null, tabId: string): void {
  const { drafts, dropped } = load(storage);
  if (drafts.delete(tabId) || dropped) store(storage, drafts);
}

/** Removes expired and invalid entries, for chats that nobody opens again. */
export function pruneDrafts(storage: DraftStorage | null): void {
  const { drafts, dropped } = load(storage);
  if (dropped) store(storage, drafts);
}

function isPaired(storage: DraftStorage | null): boolean {
  try {
    return Boolean(storage?.getItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY));
  } catch {
    // degradation-audit: optional-capability — blocked storage: a write would fail too
    return false;
  }
}

function load(storage: DraftStorage | null): {
  drafts: Map<string, StoredDraft>;
  /** The stored value held something invalid or expired. */
  dropped: boolean;
} {
  const drafts = new Map<string, StoredDraft>();
  let parsed: unknown;
  try {
    const raw = storage?.getItem(REMOTE_DRAFTS_STORAGE_KEY) ?? null;
    if (raw === null) return { drafts, dropped: false };
    parsed = JSON.parse(raw);
  } catch {
    // Blocked storage or bad JSON: there is no draft to restore.
    return { drafts, dropped: true };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { drafts, dropped: true };
  }
  const entries = Object.entries(parsed);
  const now = Date.now();
  for (const [tabId, value] of entries) {
    if (isStoredDraft(value, now)) {
      drafts.set(tabId, { text: value.text, updatedAt: value.updatedAt });
    }
  }
  return { drafts, dropped: drafts.size !== entries.length };
}

/** Returns `false` when the browser refused the write. */
function store(
  storage: DraftStorage | null,
  drafts: ReadonlyMap<string, StoredDraft>,
): boolean {
  // The sort is stable, so the entry written last survives a timestamp tie.
  const newest = [...drafts]
    .sort(([, a], [, b]) => a.updatedAt - b.updatedAt)
    .slice(-REMOTE_DRAFTS_MAX);
  try {
    if (newest.length === 0) storage?.removeItem(REMOTE_DRAFTS_STORAGE_KEY);
    else {
      storage?.setItem(
        REMOTE_DRAFTS_STORAGE_KEY,
        JSON.stringify(Object.fromEntries(newest)),
      );
    }
    return true;
  } catch {
    // degradation-audit: optional-capability — full or blocked storage: the draft stays in memory only
    return false;
  }
}

function isStorableText(text: string): boolean {
  return text.trim() !== '' && text.length <= REMOTE_DRAFT_MAX_CHARS;
}

function isStoredDraft(value: unknown, now: number): value is StoredDraft {
  if (typeof value !== 'object' || value === null) return false;
  const { text, updatedAt } = value as Partial<Record<string, unknown>>;
  return (
    typeof text === 'string' &&
    isStorableText(text) &&
    typeof updatedAt === 'number' &&
    updatedAt <= now &&
    now - updatedAt < REMOTE_DRAFT_TTL_MS
  );
}
