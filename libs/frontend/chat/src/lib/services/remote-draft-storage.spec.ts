import {
  REMOTE_DEVICE_TOKEN_STORAGE_KEY,
  REMOTE_DRAFT_MAX_CHARS,
  REMOTE_DRAFT_TTL_MS,
  REMOTE_DRAFTS_MAX,
  REMOTE_DRAFTS_STORAGE_KEY,
  type DraftStorage,
  openDraftStorage,
  pruneDrafts,
  readDraft,
  removeDraft,
  writeDraft,
} from './remote-draft-storage';

const NOW = 1_800_000_000_000;

function fakeStorage(initial?: unknown): DraftStorage & {
  raw: () => string | null;
} {
  const values = new Map([[REMOTE_DEVICE_TOKEN_STORAGE_KEY, 'test-token']]);
  if (initial !== undefined) {
    values.set(
      REMOTE_DRAFTS_STORAGE_KEY,
      typeof initial === 'string' ? initial : JSON.stringify(initial),
    );
  }
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
    raw: () => values.get(REMOTE_DRAFTS_STORAGE_KEY) ?? null,
  };
}

const entry = (text: string, updatedAt = NOW) => ({ text, updatedAt });

describe('remote draft storage', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('writes, reads and removes one draft, and leaves no empty value', () => {
    const storage = fakeStorage();
    writeDraft(storage, 'a', 'hello');
    expect(JSON.parse(storage.raw() ?? '')).toEqual({ a: entry('hello') });
    expect(readDraft(storage, 'a')).toBe('hello');
    expect(readDraft(storage, 'b')).toBeUndefined();
    removeDraft(storage, 'a');
    expect(storage.raw()).toBeNull();
  });

  it.each([
    ['bad JSON', '{oops'],
    ['an array', [entry('x')]],
    ['a string', '"text"'],
    ['null', 'null'],
  ])('ignores %s and replaces it with the next write', (_name, initial) => {
    const storage = fakeStorage(initial);
    expect(readDraft(storage, 'a')).toBeUndefined();
    writeDraft(storage, 'a', 'new');
    expect(readDraft(storage, 'a')).toBe('new');
  });

  it('drops foreign entries and keeps the valid one', () => {
    const storage = fakeStorage({
      number: 4,
      nothing: null,
      noTime: { text: 'x' },
      wrongText: { text: 7, updatedAt: NOW },
      wrongTime: { text: 'x', updatedAt: 'today' },
      future: entry('x', NOW + 1),
      blank: entry('  '),
      tooLong: entry('x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1)),
      good: entry('keep'),
    });
    expect(readDraft(storage, 'future')).toBeUndefined();
    expect(JSON.parse(storage.raw() ?? '')).toEqual({ good: entry('keep') });
  });

  it('expires a draft after 7 days and removes its text on read', () => {
    const storage = fakeStorage();
    writeDraft(storage, 'a', 'old');
    jest.setSystemTime(NOW + REMOTE_DRAFT_TTL_MS - 1);
    expect(readDraft(storage, 'a')).toBe('old');
    jest.setSystemTime(NOW + REMOTE_DRAFT_TTL_MS);
    expect(readDraft(storage, 'a')).toBeUndefined();
    expect(storage.raw()).toBeNull();
  });

  it('prunes expired entries and writes only when something was dropped', () => {
    const storage = fakeStorage({
      old: entry('old', NOW - REMOTE_DRAFT_TTL_MS),
      good: entry('keep'),
    });
    const setItem = jest.spyOn(storage, 'setItem');
    pruneDrafts(storage);
    expect(JSON.parse(storage.raw() ?? '')).toEqual({ good: entry('keep') });
    pruneDrafts(storage);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(() => pruneDrafts(null)).not.toThrow();
  });

  it('keeps the newest drafts only', () => {
    const storage = fakeStorage();
    for (let i = 0; i <= REMOTE_DRAFTS_MAX; i++) {
      jest.setSystemTime(NOW + i);
      writeDraft(storage, `tab-${i}`, `text ${i}`);
    }
    expect(readDraft(storage, 'tab-0')).toBeUndefined();
    expect(readDraft(storage, 'tab-1')).toBe('text 1');
    expect(readDraft(storage, `tab-${REMOTE_DRAFTS_MAX}`)).toBeDefined();
  });

  it.each([
    ['too long', 'x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1)],
    ['blank', ' \n '],
  ])('removes the older version when the text is %s', (_name, text) => {
    const storage = fakeStorage({ a: entry('older'), b: entry('other') });
    writeDraft(storage, 'a', text);
    expect(JSON.parse(storage.raw() ?? '')).toEqual({ b: entry('other') });
  });

  it('stores text of exactly the maximum length', () => {
    const storage = fakeStorage();
    const text = 'x'.repeat(REMOTE_DRAFT_MAX_CHARS);
    writeDraft(storage, 'a', text);
    expect(readDraft(storage, 'a')).toBe(text);
  });

  it('writes only while the device token is present', () => {
    const storage = fakeStorage({ a: entry('older') });
    storage.removeItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY);
    writeDraft(storage, 'a', 'newer');
    writeDraft(storage, 'b', 'text');
    expect(JSON.parse(storage.raw() ?? '')).toEqual({ a: entry('older') });

    storage.setItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY, 'test-token');
    writeDraft(storage, 'a', 'newer');
    expect(readDraft(storage, 'a')).toBe('newer');
  });

  it('removes a draft without a device token', () => {
    const storage = fakeStorage({ a: entry('x'), b: entry('y') });
    storage.removeItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY);
    removeDraft(storage, 'a');
    writeDraft(storage, 'b', '');
    expect(storage.raw()).toBeNull();
  });

  it('keeps the drafts that another browser tab wrote', () => {
    const storage = fakeStorage();
    writeDraft(storage, 'a', 'mine');
    storage.setItem(
      REMOTE_DRAFTS_STORAGE_KEY,
      JSON.stringify({ a: entry('mine'), b: entry('from the other tab') }),
    );
    writeDraft(storage, 'a', 'mine, longer');
    expect(readDraft(storage, 'b')).toBe('from the other tab');
    removeDraft(storage, 'a');
    expect(readDraft(storage, 'b')).toBe('from the other tab');
  });

  it('removes the older version when the newer text does not fit', () => {
    const storage = fakeStorage({ a: entry('older'), b: entry('other') });
    const limit = storage.raw()?.length ?? 0;
    const full: DraftStorage = {
      ...storage,
      setItem: (key, value) => {
        if (value.length > limit) {
          throw new DOMException('full', 'QuotaExceededError');
        }
        storage.setItem(key, value);
      },
    };
    writeDraft(full, 'a', 'older and now longer');
    expect(JSON.parse(storage.raw() ?? '')).toEqual({ b: entry('other') });
  });

  it('does not throw when the storage is full or blocked', () => {
    const fail = (): never => {
      throw new DOMException('no', 'QuotaExceededError');
    };
    const full = { ...fakeStorage({ a: entry('x') }), setItem: fail };
    expect(() => writeDraft(full, 'b', 'text')).not.toThrow();
    const blocked = { getItem: fail, setItem: fail, removeItem: fail };
    for (const storage of [blocked, null]) {
      expect(readDraft(storage, 'a')).toBeUndefined();
      expect(() => writeDraft(storage, 'a', 'text')).not.toThrow();
      expect(() => removeDraft(storage, 'a')).not.toThrow();
    }
  });

  it('reports blocked browser storage as null', () => {
    const blockedHost = {
      get localStorage(): DraftStorage {
        throw new DOMException('blocked', 'SecurityError');
      },
    };
    expect(openDraftStorage(blockedHost)).toBeNull();
    expect(openDraftStorage()).toBe(window.localStorage);
  });
});
