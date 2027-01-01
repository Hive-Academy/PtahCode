import { TestBed } from '@angular/core/testing';
import {
  TabManagerService,
  type ClosedTabEvent,
} from '@ptah-extension/chat-state';
import { ComposerDraftStore, type ComposerDraft } from './composer-draft.store';

const KEY_PREFIX = 'ptah.remote-draft.';

describe('ComposerDraftStore when storage access fails', () => {
  const findTabByIdAcrossWorkspaces = jest.fn();
  let closeTab: (event: ClosedTabEvent) => void;
  let warn: jest.SpyInstance;

  const draft = (text: string): ComposerDraft => ({
    text,
    files: [],
    images: [],
  });
  const storeText = (tabId: string, text: string): void =>
    localStorage.setItem(
      KEY_PREFIX + tabId,
      JSON.stringify({ version: 1, text, revision: 3 }),
    );
  const deny = (): never => {
    throw new DOMException('denied detail', 'SecurityError');
  };

  beforeEach(() => {
    localStorage.clear();
    warn = jest.spyOn(console, 'warn').mockImplementation();
    findTabByIdAcrossWorkspaces
      .mockReset()
      .mockReturnValue({ tab: { target: { kind: 'local' } } });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: TabManagerService,
          useValue: {
            findTabByIdAcrossWorkspaces,
            onTabClosed: (listener: typeof closeTab) => {
              closeTab = listener;
              return () => undefined;
            },
          },
        },
      ],
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  it.each([
    [
      // Jest's jsdom global reports a throwing global getter as not defined on
      // Node 26, and as the denied getter itself on Node 24 (CI).
      'the localStorage getter',
      expect.stringMatching(/^(ReferenceError|SecurityError)$/),
      () => jest.spyOn(window, 'localStorage', 'get').mockImplementation(deny),
    ],
    [
      'the length getter',
      'SecurityError',
      () =>
        jest.spyOn(Storage.prototype, 'length', 'get').mockImplementation(deny),
    ],
    [
      'key()',
      'SecurityError',
      () => jest.spyOn(Storage.prototype, 'key').mockImplementation(deny),
    ],
  ])(
    'keeps local drafts in memory when %s throws',
    (_name, errorName, denyAccess) => {
      storeText('other', 'stored');
      denyAccess();

      const store = TestBed.inject(ComposerDraftStore);
      store.save('tab', draft('typed'));

      expect(store.get('tab')?.text).toBe('typed');
      expect(store.draftRef('tab')).toEqual({
        tabId: 'tab',
        revision: 1,
        dirty: true,
      });
      store.clear('tab');
      expect(store.get('tab')).toBeUndefined();
      expect(warn.mock.calls).toEqual([
        ['[ComposerDraftStore] Failed to list protected drafts', { errorName }],
      ]);
    },
  );

  it('keeps the drafts it read before the listing failed', () => {
    storeText('first', 'recovered');
    storeText('second', 'not reached');
    jest
      .spyOn(Storage.prototype, 'key')
      .mockImplementation((index) =>
        index === 0 ? `${KEY_PREFIX}first` : deny(),
      );

    const store = TestBed.inject(ComposerDraftStore);

    expect(store.get('first')?.text).toBe('recovered');
    expect(store.draftRef('first').revision).toBe(3);
    expect(store.get('second')).toBeUndefined();
  });

  it('tracks a stored draft until its removal succeeds', () => {
    storeText('tab', 'stored');
    const store = TestBed.inject(ComposerDraftStore);
    const removeItem = jest
      .spyOn(Storage.prototype, 'removeItem')
      .mockImplementation(deny);

    expect(() => store.protect('tab')).not.toThrow();
    expect(localStorage.getItem(`${KEY_PREFIX}tab`)).not.toBeNull();
    expect(warn.mock.calls).toEqual([
      [
        '[ComposerDraftStore] Failed to discard a protected draft',
        { errorName: 'SecurityError' },
      ],
    ]);

    removeItem.mockRestore();
    store.protect('tab');
    expect(localStorage.getItem(`${KEY_PREFIX}tab`)).toBeNull();
  });

  it('finishes a tab close when the removal fails', () => {
    storeText('tab', 'stored');
    const store = TestBed.inject(ComposerDraftStore);
    findTabByIdAcrossWorkspaces.mockReturnValue(null);
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(deny);

    expect(() =>
      closeTab({ tabId: 'tab', sessionId: null, kind: 'close' }),
    ).not.toThrow();

    expect(store.get('tab')).toBeUndefined();
    expect(store.draftRef('tab').revision).toBe(0);
  });
});
