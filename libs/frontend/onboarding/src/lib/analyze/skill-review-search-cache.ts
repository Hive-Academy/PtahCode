import type { SkillShEntry } from '@ptah-extension/shared';
import { canonicalCandidateId } from '../proposal/stack-coverage';

const SEARCH_CACHE_KEY = 'ptah.skill-review-search-entries.v1';
const STORAGE_VERSION = 1;
const MAX_CACHED_RECORDS = 20;
const MAX_ENTRIES_PER_BUCKET = 100;

interface CachedRecordEntries {
  readonly global: readonly SkillShEntry[];
  readonly byItem?: Readonly<Record<string, readonly SkillShEntry[]>>;
}

interface CachedSearchStore {
  readonly version: number;
  readonly byRecordId: Record<string, CachedRecordEntries>;
}

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // degradation-audit: optional-capability - unavailable storage skips search cache persistence without failing the review.
    return null;
  }
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseSkillShEntry(value: unknown): SkillShEntry | null {
  if (!isRecordObject(value)) return null;
  const source = value['source'];
  const skillId = value['skillId'];
  const name = value['name'];
  const description = value['description'];
  const installs = value['installs'];
  const isInstalled = value['isInstalled'];
  if (
    typeof source !== 'string' ||
    source.length === 0 ||
    typeof skillId !== 'string' ||
    skillId.length === 0 ||
    typeof name !== 'string' ||
    typeof description !== 'string' ||
    typeof installs !== 'number' ||
    !Number.isFinite(installs) ||
    typeof isInstalled !== 'boolean'
  ) {
    return null;
  }
  return {
    source,
    skillId,
    name,
    description,
    installs,
    isInstalled,
    ...(typeof value['id'] === 'string' ? { id: value['id'] } : {}),
    ...(typeof value['slug'] === 'string' ? { slug: value['slug'] } : {}),
    ...(typeof value['sourceType'] === 'string'
      ? { sourceType: value['sourceType'] }
      : {}),
    ...(typeof value['url'] === 'string' ? { url: value['url'] } : {}),
    ...(typeof value['installUrl'] === 'string'
      ? { installUrl: value['installUrl'] }
      : {}),
  };
}

function parseEntryList(value: unknown): SkillShEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: SkillShEntry[] = [];
  for (const item of value) {
    if (entries.length >= MAX_ENTRIES_PER_BUCKET) break;
    const parsed = parseSkillShEntry(item);
    if (parsed) entries.push(parsed);
  }
  return entries;
}

function readStore(storage: Storage): Record<string, CachedRecordEntries> {
  try {
    const raw = storage.getItem(SEARCH_CACHE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecordObject(parsed) || parsed['version'] !== STORAGE_VERSION) {
      return {};
    }
    const rawByRecord = parsed['byRecordId'];
    if (!isRecordObject(rawByRecord)) return {};
    const result: Record<string, CachedRecordEntries> = {};
    for (const [recordId, entry] of Object.entries(rawByRecord)) {
      if (!recordId || !isRecordObject(entry)) continue;
      const global = parseEntryList(entry['global']);
      const rawByItem = entry['byItem'];
      const byItem: Record<string, readonly SkillShEntry[]> = {};
      if (isRecordObject(rawByItem)) {
        for (const [itemId, list] of Object.entries(rawByItem)) {
          if (!itemId) continue;
          const parsedList = parseEntryList(list);
          if (parsedList.length > 0) byItem[itemId] = parsedList;
        }
      }
      if (global.length > 0 || Object.keys(byItem).length > 0) {
        result[recordId] = {
          global,
          ...(Object.keys(byItem).length > 0 ? { byItem } : {}),
        };
      }
    }
    return result;
  } catch {
    // degradation-audit: optional-capability - corrupt search cache is ignored safely.
    return {};
  }
}

function writeStore(
  storage: Storage,
  byRecordId: Record<string, CachedRecordEntries>,
): void {
  const keys = Object.keys(byRecordId);
  if (keys.length === 0) {
    try {
      storage.removeItem(SEARCH_CACHE_KEY);
    } catch {
      // degradation-audit: optional-capability - unavailable storage leaves the cache empty without blocking.
    }
    return;
  }
  const bounded: Record<string, CachedRecordEntries> = {};
  for (const key of keys.slice(-MAX_CACHED_RECORDS)) {
    bounded[key] = byRecordId[key];
  }
  const payload: CachedSearchStore = {
    version: STORAGE_VERSION,
    byRecordId: bounded,
  };
  try {
    storage.setItem(SEARCH_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // degradation-audit: optional-capability - storage quota errors do not fail selection persistence.
  }
}

/** Read cached search-only skill entries matching `selectedKeys` for `recordId`. */
export function readCachedSkillReviewSearchEntries(
  recordId: string,
  selectedKeys: readonly string[],
): {
  readonly global: readonly SkillShEntry[];
  readonly byItem: ReadonlyMap<string, readonly SkillShEntry[]>;
} {
  const empty = {
    global: [] as readonly SkillShEntry[],
    byItem: new Map<string, readonly SkillShEntry[]>(),
  };
  const storage = browserStorage();
  if (!storage || !recordId || !selectedKeys.length) return empty;
  const entry = readStore(storage)[recordId];
  if (!entry) return empty;
  const selectedCids = new Set(selectedKeys.map(canonicalCandidateId));
  const global = entry.global.filter((skill) =>
    selectedCids.has(canonicalCandidateId(skill)),
  );
  const byItem = new Map<string, readonly SkillShEntry[]>();
  if (entry.byItem) {
    for (const [itemId, list] of Object.entries(entry.byItem)) {
      const filtered = list.filter((skill) =>
        selectedCids.has(canonicalCandidateId(skill)),
      );
      if (filtered.length > 0) byItem.set(itemId, filtered);
    }
  }
  return { global, byItem };
}

/** Persist selected search-only skill entries for `recordId`, or clear when empty. */
export function writeCachedSkillReviewSearchEntries(
  recordId: string,
  globalEntries: readonly SkillShEntry[],
  itemEntries: ReadonlyMap<string, readonly SkillShEntry[]>,
): void {
  const storage = browserStorage();
  if (!storage || !recordId) return;
  const store = readStore(storage);
  const byItem: Record<string, readonly SkillShEntry[]> = {};
  for (const [itemId, list] of itemEntries) {
    if (list.length > 0) {
      byItem[itemId] = list.slice(0, MAX_ENTRIES_PER_BUCKET);
    }
  }
  const hasEntries = globalEntries.length > 0 || Object.keys(byItem).length > 0;
  if (!hasEntries) {
    if (!Object.hasOwn(store, recordId)) return;
    delete store[recordId];
    writeStore(storage, store);
    return;
  }
  delete store[recordId];
  store[recordId] = {
    global: globalEntries.slice(0, MAX_ENTRIES_PER_BUCKET),
    ...(Object.keys(byItem).length > 0 ? { byItem } : {}),
  };
  writeStore(storage, store);
}
