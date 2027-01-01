import { v5 as uuidv5 } from 'uuid';
import {
  REMOTE_DEVICE_TOKEN_STORAGE_KEY as TOKEN_KEY,
  REMOTE_DRAFT_CLOCK_SKEW_MS,
  REMOTE_DRAFT_MAX_CHARS,
  REMOTE_DRAFT_TTL_MS,
  REMOTE_DRAFTS_KEY_PREFIX as PREFIX,
  REMOTE_DRAFTS_MAX,
  REMOTE_DRAFTS_TOTAL_CHARS,
  REMOTE_PAIRING_ID_STORAGE_KEY as ID_KEY,
  RemoteDraftStorage,
  type DraftStorage,
} from './remote-draft-storage';

const NOW = 1_800_000_000_000;
/** The keys of the pairing `id-1`. */
const prefixFor = (id: string, token: string) =>
  PREFIX + uuidv5(JSON.stringify([id, token]), uuidv5.URL) + '.';
const OWN = prefixFor('id-1', 'pairing-1');

/** One browser storage, which several pages (browser tabs) can share. */
class FakeStorage implements DraftStorage {
  readonly values = new Map<string, string>([
    [TOKEN_KEY, 'pairing-1'],
    [ID_KEY, 'id-1'],
  ]);
  get length(): number {
    return this.values.size;
  }
  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  put(tabId: string, value: unknown): void {
    this.values.set(OWN + tabId, JSON.stringify(value));
  }
  tabIds(): string[] {
    return [...this.values.keys()]
      .filter((key) => key.startsWith(OWN))
      .map((key) => key.slice(OWN.length));
  }
}

const entry = (text: string, updatedAt = NOW) => ({ text, updatedAt });
const openPage = (storage: DraftStorage) =>
  new RemoteDraftStorage({ localStorage: storage });

describe('RemoteDraftStorage', () => {
  let storage: FakeStorage;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    storage = new FakeStorage();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('keeps one entry per chat, with the text and its time only', () => {
    const page = openPage(storage);
    page.write('a', 'hello');
    page.write('b', 'other');
    expect(JSON.parse(storage.getItem(`${OWN}a`) ?? '')).toEqual(
      entry('hello'),
    );
    expect(page.read('a')).toBe('hello');
    expect(page.read('c')).toBeUndefined();
    page.remove('a');
    expect(storage.tabIds()).toEqual(['b']);
  });

  describe('is bound to the pairing of the page', () => {
    it.each([
      ['another pairing', 'pairing-2', 'id-2'],
      ['a new token alone', 'pairing-2', 'id-1'],
      ['a new id alone', 'pairing-1', 'id-2'],
      ['the loss of the id', 'pairing-1', null],
      ['a sign-out', null, null],
    ])('and does nothing after %s', (_name, token, id) => {
      const page = openPage(storage);
      page.write('a', 'old pairing');
      storage.values.clear();
      if (token) storage.setItem(TOKEN_KEY, token);
      if (id) storage.setItem(ID_KEY, id);
      storage.put('a', entry('new pairing'));
      storage.put('expired', entry('x', 1));
      const before = new Map(storage.values);

      expect(page.read('a')).toBeUndefined();
      expect(page.write('a', 'late text')).toBe(false);
      expect(page.write('b', 'late text')).toBe(false);
      expect(page.write('a', '')).toBe(true);
      page.remove('a');
      page.prune();
      expect(storage.values).toEqual(before);
    });

    it('and does nothing when there was no token at the start', () => {
      storage.removeItem(TOKEN_KEY);
      storage.put('a', entry('text'));
      const page = openPage(storage);
      expect(page.write('b', 'text')).toBe(false);
      storage.setItem(TOKEN_KEY, 'pairing-2');
      expect(page.write('b', 'text')).toBe(false);
      page.remove('a');
      expect(page.read('a')).toBeUndefined();
      expect(storage.tabIds()).toEqual(['a']);
    });

    it('and a write that overlaps a new pairing stays under the old id', () => {
      const oldPage = openPage(storage);
      const setItem = storage.setItem.bind(storage);
      // The new pairing lands between the check and the write of the old page.
      jest.spyOn(storage, 'setItem').mockImplementationOnce((key, value) => {
        setItem(ID_KEY, 'id-2');
        setItem(TOKEN_KEY, 'pairing-2');
        setItem(key, value);
      });
      oldPage.write('a', 'text of the old pairing');
      const newPage = openPage(storage);
      expect(storage.getItem(`${OWN}a`)).not.toBeNull();
      expect(newPage.read('a')).toBeUndefined();
      newPage.prune();
      expect(storage.getItem(`${OWN}a`)).toBeNull();
    });

    it('and a prune that overlaps a new pairing keeps the new drafts', () => {
      const oldPage = openPage(storage);
      storage.put('a', entry('old pairing'));
      const newKey = prefixFor('id-2', 'pairing-2') + 'a';
      const key = storage.key.bind(storage);
      // The new pairing lands while the old page lists the keys.
      jest.spyOn(storage, 'key').mockImplementationOnce((index) => {
        storage.setItem(ID_KEY, 'id-2');
        storage.setItem(TOKEN_KEY, 'pairing-2');
        storage.setItem(newKey, JSON.stringify(entry('new pairing')));
        return key(index);
      });
      oldPage.prune();
      expect(storage.getItem(newKey)).not.toBeNull();
      expect(openPage(storage).read('a')).toBe('new pairing');
    });

    it('and never writes the token into a draft', () => {
      openPage(storage).write('a', 'text');
      expect(storage.getItem(`${OWN}a`)).not.toContain('pairing-1');
    });
  });

  describe('a device paired before the pairing id existed', () => {
    beforeEach(() => storage.removeItem(ID_KEY));

    it('never replaces a real id when pairing completes after an empty lookup', () => {
      const setItem = storage.setItem.bind(storage);
      let paired: RemoteDraftStorage | undefined;
      // Pause at the first write, after the last check for an existing id.
      jest.spyOn(storage, 'setItem').mockImplementationOnce((key, value) => {
        setItem(ID_KEY, 'id-2');
        setItem(TOKEN_KEY, 'pairing-2');
        paired = openPage(storage);
        setItem(key, value);
      });
      const legacy = openPage(storage);
      legacy.write('a', 'stale');
      paired?.write('a', 'new');
      expect(storage.getItem(ID_KEY)).toBe('id-2');
      expect(openPage(storage).read('a')).toBe('new');
    });

    it('isolates a write between publication of the new id and token', () => {
      const legacy = openPage(storage);
      storage.setItem(ID_KEY, 'id-2');
      legacy.write('a', 'stale');
      expect(storage.length).toBe(2);
      const between = openPage(storage);
      const setItem = storage.setItem.bind(storage);
      jest.spyOn(storage, 'setItem').mockImplementationOnce((key, value) => {
        setItem(TOKEN_KEY, 'pairing-2');
        setItem(key, value);
      });
      between.write('a', 'old token');
      expect(openPage(storage).read('a')).toBeUndefined();
    });

    it('keeps a first save made before another legacy page completes its first write', () => {
      const setItem = storage.setItem.bind(storage);
      jest.spyOn(storage, 'setItem').mockImplementationOnce((key, value) => {
        openPage(storage).write('a', 'first');
        setItem(key, value);
      });
      const second = openPage(storage);
      second.write('b', 'second');
      expect(second.read('a')).toBe('first');
      const reload = openPage(storage);
      reload.prune();
      expect(reload.read('a')).toBe('first');
      expect(reload.read('b')).toBe('second');
      expect(storage.getItem(ID_KEY)).toBeNull();
      expect([...storage.values.keys()].join()).not.toContain('pairing-1');
    });

    it('ignores legacy drafts after a token change alone', () => {
      openPage(storage).write('a', 'old');
      storage.setItem(TOKEN_KEY, 'pairing-2');
      expect(openPage(storage).read('a')).toBeUndefined();
    });

    it('creates no id without a device token', () => {
      storage.removeItem(TOKEN_KEY);
      openPage(storage);
      expect(storage.getItem(ID_KEY)).toBeNull();
    });
  });

  it('does not bring back a draft that another tab removes during a write', () => {
    storage.put('x', entry('sent in the other tab'));
    const page = openPage(storage);
    const setItem = storage.setItem.bind(storage);
    jest.spyOn(storage, 'setItem').mockImplementation((key, value) => {
      storage.removeItem(`${OWN}x`);
      setItem(key, value);
    });
    page.write('a', 'text');
    expect(storage.tabIds()).toEqual(['a']);
  });

  it.each([
    ['bad JSON', '{oops'],
    ['an array', '[]'],
    ['a string', '"text"'],
    ['null', 'null'],
    ['no time', '{"text":"x"}'],
    ['wrong text', `{"text":7,"updatedAt":${NOW}}`],
    ['wrong time', '{"text":"x","updatedAt":"today"}'],
    [
      'a time far in the future',
      JSON.stringify(entry('x', NOW + REMOTE_DRAFT_CLOCK_SKEW_MS + 1)),
    ],
    ['blank text', JSON.stringify(entry('  '))],
    [
      'too long text',
      JSON.stringify(entry('x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1))),
    ],
  ])('ignores and removes an entry with %s', (_name, raw) => {
    storage.setItem(`${OWN}a`, raw);
    expect(openPage(storage).read('a')).toBeUndefined();
    expect(storage.tabIds()).toEqual([]);
  });

  it('keeps a draft after the phone clock was set back a little', () => {
    const page = openPage(storage);
    page.write('a', 'kept');
    jest.setSystemTime(NOW - REMOTE_DRAFT_CLOCK_SKEW_MS);
    expect(page.read('a')).toBe('kept');
  });

  it('expires a draft after 7 days', () => {
    const page = openPage(storage);
    page.write('a', 'old');
    jest.setSystemTime(NOW + REMOTE_DRAFT_TTL_MS - 1);
    expect(page.read('a')).toBe('old');
    jest.setSystemTime(NOW + REMOTE_DRAFT_TTL_MS);
    expect(page.read('a')).toBeUndefined();
    expect(storage.tabIds()).toEqual([]);
  });

  it('prunes expired and invalid entries and no other key', () => {
    storage.put('old', entry('old', NOW - REMOTE_DRAFT_TTL_MS));
    storage.put('older', entry('older', 1));
    storage.setItem(`${OWN}bad`, '{oops');
    // Another pairing, the key format before the pairing id, and junk.
    for (const key of ['id-0.a', 'id-10.a', 'tab-a', ''])
      storage.setItem(PREFIX + key, JSON.stringify(entry('foreign')));
    storage.put('good', entry('keep'));
    storage.setItem('ptah.tabs.main', '{oops');
    openPage(storage).prune();
    expect([...storage.values.keys()]).toEqual([
      TOKEN_KEY,
      ID_KEY,
      `${OWN}good`,
      'ptah.tabs.main',
    ]);
  });

  it('keeps the newest drafts only and never evicts the one just written', () => {
    const page = openPage(storage);
    // The highest index is the oldest draft.
    for (let i = 0; i < REMOTE_DRAFTS_MAX; i++) {
      storage.put(`tab-${i}`, entry('text', NOW - i));
    }
    // Entries of another pairing do not count and are not evicted.
    storage.setItem(`${PREFIX}id-0.a`, JSON.stringify(entry('x', 1)));
    storage.removeItem(`${OWN}tab-0`);
    page.write('fits', 'text');
    expect(storage.tabIds()).toHaveLength(REMOTE_DRAFTS_MAX);
    expect(storage.tabIds()).toContain(`tab-${REMOTE_DRAFTS_MAX - 1}`);

    page.write('new', 'text');
    expect(storage.getItem(`${PREFIX}id-0.a`)).not.toBeNull();
    expect(storage.tabIds()).toHaveLength(REMOTE_DRAFTS_MAX);
    expect(storage.tabIds()).toContain('new');
    expect(storage.tabIds()).not.toContain(`tab-${REMOTE_DRAFTS_MAX - 1}`);
    expect(storage.tabIds()).toContain(`tab-${REMOTE_DRAFTS_MAX - 2}`);
  });

  it.each([
    ['too long', 'x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1)],
    ['blank', ' \n '],
  ])('removes the older version when the text is %s', (_name, text) => {
    storage.put('a', entry('older'));
    storage.put('b', entry('other'));
    const page = openPage(storage);
    expect(page.read('a')).toBe('older');
    page.write('a', text);
    expect(storage.tabIds()).toEqual(['b']);
  });

  it('removes only text that this page wrote or read', () => {
    const first = openPage(storage);
    const second = openPage(storage);
    first.write('a', 'sent text');
    second.write('a', 'newer text of another page');
    // The first page removes its own sent text: the newer one stays.
    first.remove('a');
    expect(second.read('a')).toBe('newer text of another page');
    // A page that never read or wrote an entry does not remove it, also blank.
    openPage(storage).remove('a');
    openPage(storage).write('a', ' ');
    expect(storage.tabIds()).toEqual(['a']);
    second.remove('a');
    expect(storage.tabIds()).toEqual([]);
  });

  it('stores text of exactly the maximum length', () => {
    const page = openPage(storage);
    const text = 'x'.repeat(REMOTE_DRAFT_MAX_CHARS);
    page.write('a', text);
    expect(page.read('a')).toBe(text);
  });

  it('keeps a pasted text far above the old limit of 20 000 characters', () => {
    const page = openPage(storage);
    const text = 'log line\n'.repeat(10_000);
    expect(text.length).toBeGreaterThan(20_000);
    expect(page.write('a', text)).toBe(true);
    expect(page.read('a')).toBe(text);
  });

  it('says so when a text is too long, and drops its older version', () => {
    storage.put('a', entry('older'));
    const page = openPage(storage);
    expect(page.read('a')).toBe('older');
    expect(page.write('a', 'x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1))).toBe(false);
    expect(storage.tabIds()).toEqual([]);
  });

  it('removes the oldest other drafts when all of them pass the total budget', () => {
    const chunk = REMOTE_DRAFT_MAX_CHARS;
    const count = Math.ceil(REMOTE_DRAFTS_TOTAL_CHARS / chunk);
    const page = openPage(storage);
    for (let i = 0; i < count; i++)
      storage.put(`old-${i}`, entry('x'.repeat(chunk), NOW - 1000 + i));
    expect(page.write('new', 'y'.repeat(chunk))).toBe(true);
    const ids = storage.tabIds();
    expect(ids).toContain('new');
    // The oldest goes first, and the newest of the others stays.
    expect(ids).not.toContain('old-0');
    expect(ids).toContain(`old-${count - 1}`);
    const total = ids
      .map((id) => page.read(id)?.length ?? 0)
      .reduce((sum, size) => sum + size, 0);
    expect(total).toBeLessThanOrEqual(REMOTE_DRAFTS_TOTAL_CHARS);
  });

  it('removes the oldest other drafts, one by one, while the storage is full', () => {
    storage.put('a', entry('older'));
    storage.put('b', entry('oldest', NOW - 2));
    storage.put('c', entry('middle', NOW - 1));
    const page = openPage(storage);
    const real = storage.setItem.bind(storage);
    // The browser has room for two more entries only.
    jest.spyOn(storage, 'setItem').mockImplementation((key, value) => {
      if (storage.tabIds().length >= 3 && !storage.values.has(key))
        throw new DOMException('full', 'QuotaExceededError');
      real(key, value);
    });
    expect(page.write('d', 'newest')).toBe(true);
    expect(storage.tabIds()).not.toContain('b');
    expect(storage.tabIds()).toEqual(expect.arrayContaining(['a', 'c', 'd']));
  });

  it('keeps other drafts when a write is blocked at the draft limit', () => {
    for (let i = 0; i < REMOTE_DRAFTS_MAX; i++)
      storage.put(`tab-${i}`, entry('text', NOW - i));
    const before = storage.tabIds();
    const write = jest.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });

    expect(openPage(storage).write('new', 'unsaved')).toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
    expect(storage.tabIds()).toEqual(before);
  });

  it('says so and keeps no older version when nothing helps against a full storage', () => {
    storage.put('a', entry('older'));
    storage.put('b', entry('other'));
    const page = openPage(storage);
    expect(page.read('a')).toBe('older');
    jest.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(page.write('a', 'newer')).toBe(false);
    expect(storage.tabIds()).toEqual([]);
  });

  it('keeps the newer text of another page when its own write fails', () => {
    storage.put('a', entry('older'));
    const page = openPage(storage);
    expect(page.read('a')).toBe('older');
    const other = openPage(storage);
    other.write('a', 'newer text of another page');
    jest.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(page.write('a', 'mine')).toBe(false);
    expect(other.read('a')).toBe('newer text of another page');
  });

  it('keeps the older copy when a text that goes out cannot be stored', () => {
    storage.put('a', entry('older copy'));
    const page = openPage(storage);
    expect(page.read('a')).toBe('older copy');
    expect(
      page.write('a', 'x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1), {
        sending: true,
      }),
    ).toBe(false);
    jest.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(page.write('a', 'going out', { sending: true })).toBe(false);
    expect(openPage(storage).read('a')).toBe('older copy');
  });

  it('says so when the storage fails while it is read', () => {
    const page = openPage(storage);
    jest.spyOn(storage, 'key').mockImplementation(() => {
      throw new Error('blocked');
    });
    storage.put('b', entry('x'));
    expect(page.write('a', 'text')).toBe(false);
  });

  it('removes draft of "being sent" text last, when it makes room', () => {
    const page = openPage(storage);
    // The highest index is the oldest draft; the oldest one is marked.
    for (let i = 0; i < REMOTE_DRAFTS_MAX; i++)
      storage.put(
        `tab-${i}`,
        i === REMOTE_DRAFTS_MAX - 1
          ? { ...entry('going out', NOW - i), sending: true }
          : entry('text', NOW - i),
      );
    expect(page.write('new', 'text')).toBe(true);
    expect(storage.tabIds()).toContain(`tab-${REMOTE_DRAFTS_MAX - 1}`);
    expect(storage.tabIds()).not.toContain(`tab-${REMOTE_DRAFTS_MAX - 2}`);
  });

  it('counts the text of the new draft, not its JSON, against the budget', () => {
    const page = openPage(storage);
    // Newlines double in JSON; the budget counts characters of text.
    const others = Math.floor(
      (REMOTE_DRAFTS_TOTAL_CHARS - REMOTE_DRAFT_MAX_CHARS) /
        REMOTE_DRAFT_MAX_CHARS,
    );
    for (let i = 0; i < others; i++)
      storage.put(`old-${i}`, entry('x'.repeat(REMOTE_DRAFT_MAX_CHARS)));
    page.write('new', 'a\n'.repeat(REMOTE_DRAFT_MAX_CHARS / 2));
    expect(storage.tabIds()).toHaveLength(others + 1);
  });

  it('stores the "being sent" mark with the text, and reads it back', () => {
    const page = openPage(storage);
    expect(page.write('a', 'going out', { sending: true })).toBe(true);
    expect(openPage(storage).readDraft('a')).toEqual({
      text: 'going out',
      sending: true,
      updatedAt: NOW,
    });
    page.write('a', 'going out');
    expect(openPage(storage).readDraft('a')).toEqual({
      text: 'going out',
      sending: false,
      updatedAt: NOW,
    });
  });

  it('drops an entry with a "being sent" mark that is not true', () => {
    storage.put('a', { text: 'x', updatedAt: NOW, sending: 'yes' });
    expect(openPage(storage).readDraft('a')).toBeUndefined();
    expect(storage.tabIds()).toEqual([]);
  });

  it('reports a failed write when the browser blocks storage', () => {
    const blockedGetter = new RemoteDraftStorage({
      get localStorage(): DraftStorage {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    const blockedLater = openPage(storage);
    jest.spyOn(storage, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const blockedOnFirstRead = openPage(storage);
    for (const page of [blockedGetter, blockedOnFirstRead, blockedLater]) {
      expect(page.read('a')).toBeUndefined();
      expect(page.write('a', 'text')).toBe(false);
      expect(page.write('a', ' ')).toBe(true);
      expect(() => {
        page.remove('a');
        page.prune();
      }).not.toThrow();
    }
  });
});
