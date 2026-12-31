import {
  REMOTE_DEVICE_TOKEN_STORAGE_KEY as TOKEN_KEY,
  REMOTE_DRAFT_MAX_CHARS,
  REMOTE_DRAFT_TTL_MS,
  REMOTE_DRAFTS_KEY_PREFIX as PREFIX,
  REMOTE_DRAFTS_MAX,
  RemoteDraftStorage,
  type DraftStorage,
} from './remote-draft-storage';

const NOW = 1_800_000_000_000;

/** One browser storage, which several pages (browser tabs) can share. */
class FakeStorage implements DraftStorage {
  readonly values = new Map<string, string>([[TOKEN_KEY, 'pairing-1']]);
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
    this.values.set(PREFIX + tabId, JSON.stringify(value));
  }
  tabIds(): string[] {
    return [...this.values.keys()]
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => key.slice(PREFIX.length));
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
    expect(JSON.parse(storage.getItem(`${PREFIX}a`) ?? '')).toEqual(
      entry('hello'),
    );
    expect(page.read('a')).toBe('hello');
    expect(page.read('c')).toBeUndefined();
    page.remove('a');
    expect(storage.tabIds()).toEqual(['b']);
  });

  describe('is bound to the pairing of the page', () => {
    it.each([
      ['another pairing', 'pairing-2'],
      ['a sign-out', null],
    ])('and does nothing after %s', (_name, token) => {
      const page = openPage(storage);
      page.write('a', 'old pairing');
      storage.values.clear();
      if (token) storage.setItem(TOKEN_KEY, token);
      storage.put('a', entry('new pairing'));
      storage.put('expired', entry('x', 1));
      const before = new Map(storage.values);

      expect(page.read('a')).toBeUndefined();
      page.write('a', 'late text');
      page.write('b', 'late text');
      page.write('a', '');
      page.remove('a');
      page.prune();
      expect(storage.values).toEqual(before);
    });

    it('and does nothing when there was no token at the start', () => {
      storage.removeItem(TOKEN_KEY);
      storage.put('a', entry('text'));
      const page = openPage(storage);
      storage.setItem(TOKEN_KEY, 'pairing-2');
      page.write('b', 'text');
      page.remove('a');
      expect(page.read('a')).toBeUndefined();
      expect(storage.tabIds()).toEqual(['a']);
    });

    it('and never writes the token into a draft', () => {
      openPage(storage).write('a', 'text');
      expect(storage.getItem(`${PREFIX}a`)).not.toContain('pairing-1');
    });
  });

  it('does not bring back a draft that another tab removes during a write', () => {
    storage.put('x', entry('sent in the other tab'));
    const page = openPage(storage);
    const setItem = storage.setItem.bind(storage);
    jest.spyOn(storage, 'setItem').mockImplementation((key, value) => {
      storage.removeItem(`${PREFIX}x`);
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
    ['a future time', JSON.stringify(entry('x', NOW + 1))],
    ['blank text', JSON.stringify(entry('  '))],
    [
      'too long text',
      JSON.stringify(entry('x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1))),
    ],
  ])('ignores and removes an entry with %s', (_name, raw) => {
    storage.setItem(`${PREFIX}a`, raw);
    expect(openPage(storage).read('a')).toBeUndefined();
    expect(storage.tabIds()).toEqual([]);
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
    storage.setItem(`${PREFIX}bad`, '{oops');
    storage.put('good', entry('keep'));
    storage.setItem('ptah.tabs.main', '{oops');
    openPage(storage).prune();
    expect([...storage.values.keys()]).toEqual([
      TOKEN_KEY,
      `${PREFIX}good`,
      'ptah.tabs.main',
    ]);
  });

  it('keeps the newest drafts only and never evicts the one just written', () => {
    const page = openPage(storage);
    // The highest index is the oldest draft.
    for (let i = 0; i < REMOTE_DRAFTS_MAX; i++) {
      storage.put(`tab-${i}`, entry('text', NOW - i));
    }
    page.write('new', 'text');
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
    openPage(storage).write('a', text);
    expect(storage.tabIds()).toEqual(['b']);
  });

  it('stores text of exactly the maximum length', () => {
    const page = openPage(storage);
    const text = 'x'.repeat(REMOTE_DRAFT_MAX_CHARS);
    page.write('a', text);
    expect(page.read('a')).toBe(text);
  });

  it('removes the older version when the storage is full', () => {
    storage.put('a', entry('older'));
    storage.put('b', entry('other'));
    jest.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    openPage(storage).write('a', 'newer');
    expect(storage.tabIds()).toEqual(['b']);
  });

  it('does not throw when the browser blocks the storage', () => {
    const blockedFromTheStart = new RemoteDraftStorage({
      get localStorage(): DraftStorage {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    const blockedLater = openPage(storage);
    jest.spyOn(storage, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    for (const page of [blockedFromTheStart, blockedLater]) {
      expect(page.read('a')).toBeUndefined();
      expect(() => {
        page.write('a', 'text');
        page.remove('a');
        page.prune();
      }).not.toThrow();
    }
  });
});
