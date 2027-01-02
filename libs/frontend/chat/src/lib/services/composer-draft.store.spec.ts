import { v5 as uuidv5 } from 'uuid';
import { TestBed } from '@angular/core/testing';
import { VSCodeService } from '@ptah-extension/core';
import {
  TabManagerService,
  type ClosedTabEvent,
} from '@ptah-extension/chat-state';
import { PromptDeliveryStore } from './prompt-delivery.store';
import {
  ComposerDraftStore,
  TARGET_DRAFTS_KEY_PREFIX,
  type ComposerDraft,
  type LiveComposer,
} from './composer-draft.store';
import {
  REMOTE_DEVICE_TOKEN_STORAGE_KEY,
  REMOTE_DRAFT_DEBOUNCE_MS,
  REMOTE_DRAFT_MAX_CHARS,
  REMOTE_DRAFTS_MAX,
  REMOTE_DRAFTS_KEY_PREFIX,
  REMOTE_PAIRING_ID_STORAGE_KEY,
} from './remote-draft-storage';

const OWN_PREFIX =
  REMOTE_DRAFTS_KEY_PREFIX +
  uuidv5(JSON.stringify(['id-1', 'test-token']), uuidv5.URL) +
  '.';

const draft = (text: string): ComposerDraft => ({
  text,
  files: [],
  images: [],
});
const showing = (shown: ComposerDraft): LiveComposer => ({
  read: () => shown,
  dropSent: () => undefined,
  dropAttachments: () => undefined,
  saveEdit: () => undefined,
});

describe('ComposerDraftStore', () => {
  let closeTab: (tabId: string) => void;
  /** The messages that the chat of each tab shows. */
  let chatMessages: Record<
    string,
    { id?: string; role: string; rawContent?: string; timestamp: number }[]
  >;
  /** The target of each tab that `chatMessages` lists; none when absent. */
  let chatTargets: Record<string, { kind: string }>;

  function create(isRemoteClient: boolean): ComposerDraftStore {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: VSCodeService, useValue: { isRemoteClient } },
        {
          provide: TabManagerService,
          useValue: {
            onTabClosed: (listener: (event: { tabId: string }) => void) => {
              closeTab = (tabId) => listener({ tabId });
              return () => undefined;
            },
            findTabByIdAcrossWorkspaces: (tabId: string) =>
              tabId in chatMessages
                ? {
                    tab: {
                      messages: chatMessages[tabId],
                      target: chatTargets[tabId],
                    },
                  }
                : null,
          },
        },
      ],
    });
    return TestBed.inject(ComposerDraftStore);
  }

  const stored = (tabId: string): string | undefined => {
    const raw = window.localStorage.getItem(OWN_PREFIX + tabId);
    return raw === null ? undefined : JSON.parse(raw).text;
  };
  /** Whether the stored copy carries the "being sent" mark. */
  const marked = (tabId: string): boolean => {
    const raw = window.localStorage.getItem(OWN_PREFIX + tabId);
    return raw !== null && JSON.parse(raw).sending === true;
  };
  const put = (
    tabId: string,
    text: string,
    updatedAt = Date.now(),
    sending?: true,
  ): void =>
    window.localStorage.setItem(
      OWN_PREFIX + tabId,
      JSON.stringify({ text, updatedAt, ...(sending && { sending }) }),
    );

  function setVisibility(state: DocumentVisibilityState): void {
    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange'));
  }

  beforeEach(() => {
    chatMessages = {};
    chatTargets = {};
    jest.useFakeTimers();
    window.localStorage.clear();
    window.localStorage.setItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY, 'test-token');
    window.localStorage.setItem(REMOTE_PAIRING_ID_STORAGE_KEY, 'id-1');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.restoreAllMocks();
    jest.useRealTimers();
    window.localStorage.clear();
  });

  it('desktop, local chat: uses no storage, timer or page listener', () => {
    put('a', 'foreign');
    const access = (['getItem', 'setItem', 'removeItem'] as const).map(
      (method) => jest.spyOn(Storage.prototype, method),
    );
    const onDocument = jest.spyOn(document, 'addEventListener');
    const onWindow = jest.spyOn(window, 'addEventListener');
    const store = create(false);

    expect(store.restoreFor('a')).toBeUndefined();
    store.save('a', draft('text'));
    expect(jest.getTimerCount()).toBe(0);
    expect(store.restoreFor('a')).toEqual(draft('text'));
    store.replaceText('a', draft('text'));
    store.beginSend('a', ['text']);
    store.endSend('a', ['text']);
    store.retireStored('a', 'text', store.revisionOf('a'));
    store.settleSend('a', draft('other'), 0);
    store.settleSend('a', draft('text'), 0);
    expect(store.get('a')).toBeUndefined();
    store.settleSend('a', draft('text'), 0);
    expect(jest.getTimerCount()).toBe(0);
    store.clear('a');

    for (const spy of access) expect(spy).not.toHaveBeenCalled();
    const events = [...onDocument.mock.calls, ...onWindow.mock.calls].map(
      ([type]) => type,
    );
    expect(events).not.toContain('visibilitychange');
    expect(events).not.toContain('pagehide');
  });

  describe('attachments that went out', () => {
    const file = (path: string) =>
      ({ path }) as unknown as ComposerDraft['files'][number];
    const image = (id: string) =>
      ({ id, data: id }) as unknown as ComposerDraft['images'][number];
    const submitted: ComposerDraft = {
      text: 'sent',
      files: [file('/ws/a.ts')],
      images: [image('img-1')],
    };

    it('drops the sent attachments of a draft and keeps its text and new ones', () => {
      const store = create(false);
      store.save('a', {
        text: 'sent, and more',
        files: [file('/ws/b.ts'), file('/ws/a.ts')],
        images: [image('img-1'), image('img-2')],
      });
      store.dropSentAttachments('a', submitted);
      expect(store.get('a')).toEqual({
        text: 'sent, and more',
        files: [file('/ws/b.ts')],
        images: [image('img-2')],
      });
    });

    it('changes nothing without a draft or without a sent attachment in it', () => {
      const store = create(false);
      store.dropSentAttachments('a', submitted);
      expect(store.get('a')).toBeUndefined();
      const kept = { text: 'other', files: [file('/ws/b.ts')], images: [] };
      store.save('a', kept);
      const revision = store.revisionOf('a');
      store.dropSentAttachments('a', submitted);
      expect(store.get('a')).toBe(kept);
      expect(store.revisionOf('a')).toBe(revision);
    });

    describe('a send whose draft a rollover moved', () => {
      function register(store: ComposerDraftStore) {
        const composer = {
          read: () => null,
          dropSent: jest.fn(),
          dropAttachments: jest.fn(),
          saveEdit: () => undefined,
        };
        store.registerLiveComposer(composer);
        return composer;
      }

      it('keeps the edit without what went out, also in each composer', () => {
        const store = create(false);
        const composer = register(store);
        store.save('new', {
          text: 'sent, and more',
          files: [file('/ws/a.ts'), file('/ws/b.ts')],
          images: [image('img-1')],
        });
        store.settleMovedSend('new', submitted);
        expect(store.get('new')).toEqual({
          text: 'sent, and more',
          files: [file('/ws/b.ts')],
          images: [],
        });
        expect(composer.dropSent).toHaveBeenCalledWith('new', submitted);
        expect(composer.dropAttachments).toHaveBeenCalledWith('new', submitted);
      });

      it('clears a moved draft that holds only what went out', () => {
        const store = create(false);
        store.save('new', { ...submitted, text: 'sent ' });
        store.settleMovedSend('new', submitted);
        expect(store.get('new')).toBeUndefined();
      });

      it('changes nothing for a tab without a draft', () => {
        const store = create(false);
        const composer = register(store);
        store.settleMovedSend('new', submitted);
        expect(store.get('new')).toBeUndefined();
        expect(composer.dropAttachments).toHaveBeenCalledWith('new', submitted);
      });
    });
  });

  describe('remote client', () => {
    it('stores the last text once, after the typing pause', () => {
      const store = create(true);
      const setItem = jest.spyOn(Storage.prototype, 'setItem');
      store.save('a', draft('h'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS - 1);
      store.save('a', draft('hello'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS - 1);
      expect(setItem).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(setItem).toHaveBeenCalledTimes(1);
      expect(stored('a')).toBe('hello');
    });

    it('stores every pending draft when the page is hidden', () => {
      const store = create(true);
      store.save('a', draft('one'));
      store.save('b', draft('two'));
      setVisibility('visible');
      expect(stored('a')).toBeUndefined();
      setVisibility('hidden');
      expect([stored('a'), stored('b')]).toEqual(['one', 'two']);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('stores an edit that its composer has not saved when the page is hidden', () => {
      const store = create(true);
      store.save('a', draft('old'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      expect(stored('a')).toBe('old');
      const release = store.registerLiveComposer({
        ...showing(draft('old and new')),
        saveEdit: () => store.save('a', draft('old and new')),
      });
      setVisibility('hidden');
      expect(stored('a')).toBe('old and new');
      release();
    });

    it('stores a pending draft on pagehide', () => {
      create(true).save('a', draft('one'));
      window.dispatchEvent(new Event('pagehide'));
      expect(stored('a')).toBe('one');
    });

    it('stores nothing when sign-out removed the token before pagehide', () => {
      const store = create(true);
      store.save('a', draft('one'));
      window.localStorage.removeItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY);
      window.dispatchEvent(new Event('pagehide'));
      expect(stored('a')).toBeUndefined();
      expect(store.get('a')?.text).toBe('one');
      expect(store.notKept().has('a')).toBe(true);
      store.clear('a');
      expect(store.notKept().has('a')).toBe(false);
    });

    it('an old page stores, restores and removes nothing after a new pairing', () => {
      const store = create(true);
      store.save('a', draft('pending'));
      store.save('kept', draft('kept'));
      window.localStorage.setItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY, 'token-2');
      store.beginSend('kept', ['kept']);
      expect(store.notKept().has('kept')).toBe(true);
      put('new', 'text of the new pairing');

      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      store.endSend('kept', ['kept']);
      expect(store.notKept().has('kept')).toBe(true);
      expect(store.notKept().has('a')).toBe(true);
      store.save('b', draft('late'));
      window.dispatchEvent(new Event('pagehide'));
      expect(store.restoreFor('new')).toBeUndefined();
      store.clear('new');
      store.beginSend('new', ['x']);

      expect(['a', 'kept', 'b'].map(stored)).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
      expect(stored('new')).toBe('text of the new pairing');
      // The page itself keeps working from memory.
      expect(store.restoreFor('kept')?.text).toBe('kept');
    });

    it('replaces text: the old copy goes at once, the new one follows the pause', () => {
      const store = create(true);
      store.save('a', draft('run the tests'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      store.replaceText('a', draft('run'));
      expect(store.get('a')?.text).toBe('run');
      expect(stored('a')).toBeUndefined();
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS - 1);
      expect(stored('a')).toBeUndefined();
      jest.advanceTimersByTime(1);
      expect(stored('a')).toBe('run');

      store.replaceText('a', draft('ru'));
      window.dispatchEvent(new Event('pagehide'));
      expect(stored('a')).toBe('ru');
    });

    it('removes the stored text at once when only attachments are left', () => {
      const store = create(true);
      store.save('a', draft('erased'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      store.save('a', draft('erased, late'));
      const files = [{ path: '/ws/a.ts' }] as unknown as ComposerDraft['files'];
      store.save('a', { text: ' \n', files, images: [] });
      expect(stored('a')).toBeUndefined();
      expect(jest.getTimerCount()).toBe(0);
      expect(store.get('a')?.files).toBe(files);
    });

    describe('settles an accepted send', () => {
      const file = (path: string) =>
        ({ path }) as unknown as ComposerDraft['files'][number];
      const image = (id: string) =>
        ({ id, data: id }) as unknown as ComposerDraft['images'][number];
      const submitted: ComposerDraft = {
        text: 'sent',
        files: [file('/ws/a.ts'), file('/ws/b.ts')],
        images: [image('img-1')],
      };

      /** Runs a send with `edits` saved while it is in flight. */
      function send(edits: ComposerDraft[]): ComposerDraftStore {
        const store = create(true);
        store.save('a', submitted);
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        const revision = store.revisionOf('a');
        store.beginSend('a', [submitted.text]);
        for (const edit of edits) store.save('a', edit);
        store.settleSend('a', submitted, revision);
        store.endSend('a', [submitted.text]);
        return store;
      }
      const afterReload = () => {
        window.dispatchEvent(new Event('pagehide'));
        return create(true).restoreFor('a')?.text;
      };

      it.each<[string, ComposerDraft[]]>([
        ['an unchanged draft', []],
        [
          'new lists of the same attachments, in any order',
          [
            {
              text: 'sent ',
              files: [file('/ws/b.ts'), file('/ws/a.ts')],
              images: [image('img-1')],
            },
          ],
        ],
        ['a removed attachment', [{ ...submitted, files: [] }]],
      ])('and clears %s', (_name, edits) => {
        const store = send(edits);
        expect(store.get('a')).toBeUndefined();
        expect(stored('a')).toBeUndefined();
        expect(afterReload()).toBeUndefined();
      });

      it('and keeps only the attachments added during the send', () => {
        const store = send([
          {
            text: 'sent',
            files: [...submitted.files, file('/ws/new.ts')],
            images: [...submitted.images, image('img-2')],
          },
        ]);
        expect(store.get('a')).toEqual({
          text: '',
          files: [file('/ws/new.ts')],
          images: [image('img-2')],
        });
        expect(stored('a')).toBeUndefined();
        expect(afterReload()).toBeUndefined();
      });

      it('and keeps a newer edit, which a reload restores', () => {
        const edit = { ...submitted, text: 'sent, and more' };
        const store = send([edit]);
        expect(store.get('a')).toBe(edit);
        expect(stored('a')).toBe('sent, and more');
        expect(afterReload()).toBe('sent, and more');
      });
    });

    describe('retires the stored copy of text that went out', () => {
      it.each([
        ['an older, shorter version in memory', 'run', []],
        ['the sent words, saved during the send', 'run', ['run the tests ']],
      ])('%s', (_name, before, during) => {
        const store = create(true);
        store.save('a', draft(before));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        expect(stored('a')).toBe(before);
        const revision = store.revisionOf('a');
        for (const text of during) store.save('a', draft(text));
        const left = store.get('a');
        store.retireStored('a', 'run the tests', revision);
        expect(stored('a')).toBeUndefined();
        expect(jest.getTimerCount()).toBe(0);
        expect(store.get('a')).toBe(left);
      });

      it('but keeps a newer edit, also the beginning of the sent words', () => {
        const store = create(true);
        store.save('a', draft('use'));
        const revision = store.revisionOf('a');
        store.beginSend('a', ['use']);
        store.save('a', draft('us'));
        store.endSend('a', ['use']);
        store.retireStored('a', 'use', revision);
        expect(stored('a')).toBe('us');
      });
    });

    it('stores the last edit, not the value of another composer on the tab', () => {
      const store = create(true);
      store.registerLiveComposer(showing(draft('hello')));
      store.registerLiveComposer(showing(draft('')));
      store.save('a', draft('hello'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      expect(stored('a')).toBe('hello');
    });

    it('keeps the text of a send marked while it is in flight, and nothing after it succeeds', () => {
      const store = create(true);
      store.save('a', draft('sent'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      expect(marked('a')).toBe(false);
      store.save('a', draft('sent!'));
      store.beginSend('a', ['sent!']);
      // A page that dies now leaves the text behind, marked "being sent".
      expect(stored('a')).toBe('sent!');
      expect(marked('a')).toBe(true);
      expect(jest.getTimerCount()).toBe(0);

      // The save effect can run after the send started: the mark stays.
      store.save('a', draft('sent!'));
      window.dispatchEvent(new Event('pagehide'));
      expect(marked('a')).toBe(true);
      store.save('a', draft('sent!'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      expect(marked('a')).toBe(true);

      store.clear('a');
      store.endSend('a', ['sent!']);
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      expect(stored('a')).toBeUndefined();
      store.save('a', draft('next'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      expect(stored('a')).toBe('next');
      expect(marked('a')).toBe(false);
    });

    it('marks a voice send with no prior draft until it succeeds', () => {
      const store = create(true);
      const revision = store.revisionOf('a');
      const marks = ['voice only', ''];
      store.beginSend('a', marks);
      expect(stored('a')).toBe('voice only');
      expect(marked('a')).toBe(true);
      expect(store.revisionOf('a')).toBe(revision);

      store.settleSend('a', draft('voice only'), revision);
      store.endSend('a', marks);
      expect(stored('a')).toBeUndefined();
    });

    it('keeps refused voice words that started with only an attachment', () => {
      const store = create(true);
      const files = [{ path: '/ws/a.ts' }] as unknown as ComposerDraft['files'];
      store.save('a', { ...draft(''), files });
      const marks = ['voice words', ''];
      store.beginSend('a', marks);
      expect(stored('a')).toBe('voice words');
      expect(marked('a')).toBe(true);

      store.save('a', { ...draft('voice words'), files });
      store.endSend('a', marks);
      expect(marked('a')).toBe(false);
      expect(create(true).restoreFor('a')).toEqual(draft('voice words'));
    });

    it('stores text typed during a send, which a reload restores', () => {
      const store = create(true);
      store.save('a', draft('sent'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      store.beginSend('a', ['sent']);
      store.save('a', draft('typed meanwhile'));
      // The page is hidden before the pause is over, and the send still runs.
      window.dispatchEvent(new Event('pagehide'));
      expect(stored('a')).toBe('typed meanwhile');
      expect(marked('a')).toBe(false);
      // The text of the send is stored again only with its mark.
      store.save('a', draft('sent'));
      window.dispatchEvent(new Event('pagehide'));
      expect(stored('a')).toBe('sent');
      expect(marked('a')).toBe(true);
    });

    it('does not mark a stored text that is not the one being sent', () => {
      const store = create(true);
      store.save('a', draft('other note'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      store.beginSend('a', ['words']);
      expect(stored('a')).toBe('other note');
      expect(marked('a')).toBe(false);
    });

    describe('two stores on one storage (two browser tabs)', () => {
      /** A second page of the same pairing, with the first one's storage. */
      const secondPage = (): ComposerDraftStore =>
        TestBed.runInInjectionContext(() => new ComposerDraftStore());

      it('keeps a draft on another page through a refused voice-only send', () => {
        const first = create(true);
        secondPage().save('a', draft('other text'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        first.beginSend('a', ['voice only', '']);
        expect(stored('a')).toBe('other text');
        expect(marked('a')).toBe(false);
        first.save('a', draft('voice only'));
        first.endSend('a', ['voice only', '']);
        expect(first.get('a')?.text).toBe('voice only');
        expect(secondPage().restoreFor('a')?.text).toBe('other text');
      });

      it('leaves a newer draft written before the other page starts sending', () => {
        const first = create(true);
        first.save('a', draft('sent'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        secondPage().save('a', draft('newer text'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);

        first.beginSend('a', ['sent']);
        expect(stored('a')).toBe('newer text');
        expect(marked('a')).toBe(false);
        first.settleSend('a', draft('sent'), first.revisionOf('a'));
        first.endSend('a', ['sent']);
        expect(secondPage().restoreFor('a')?.text).toBe('newer text');
      });

      it('leaves a newer draft when a pending send is refused', () => {
        const first = create(true);
        first.save('a', draft('refused'));
        first.beginSend('a', ['refused']);
        expect(marked('a')).toBe(true);
        secondPage().save('a', draft('newer text'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);

        // The composer's save effect runs while the request is in flight.
        first.save('a', draft('refused'));
        window.dispatchEvent(new Event('pagehide'));
        expect(stored('a')).toBe('newer text');
        first.endSend('a', ['refused']);
        expect(first.get('a')?.text).toBe('refused');
        expect(first.notKept().has('a')).toBe(true);
        expect(secondPage().restoreFor('a')?.text).toBe('newer text');
      });

      it('an accepted send does not remove the newer text of the other page', () => {
        const first = create(true);
        first.save('a', draft('sent'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        const revision = first.revisionOf('a');
        first.beginSend('a', ['sent']);
        expect(marked('a')).toBe(true);

        const second = secondPage();
        second.save('a', draft('newer text'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        expect(stored('a')).toBe('newer text');

        // The acknowledgement arrives late, with the field cleared.
        first.settleSend('a', draft('sent'), revision);
        first.clear('a');
        first.endSend('a', ['sent']);
        window.dispatchEvent(new Event('pagehide'));
        expect(stored('a')).toBe('newer text');
        expect(secondPage().restoreFor('a')?.text).toBe('newer text');
      });

      it('a send of the second page leaves the text of the first one', () => {
        const first = create(true);
        first.save('a', draft('first'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        const second = secondPage();
        second.save('a', draft('sent'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        // The second page is the last writer; the first one has not changed.
        second.beginSend('a', ['sent']);
        second.settleSend('a', draft('sent'), second.revisionOf('a'));
        second.endSend('a', ['sent']);
        expect(stored('a')).toBeUndefined();
      });
    });

    describe('a page that died during a send', () => {
      it('brings the text back when the chat does not show it', () => {
        put('a', 'lost send', Date.now(), true);
        chatMessages['a'] = [
          { role: 'user', rawContent: 'an older one', timestamp: Date.now() },
        ];
        const store = create(true);
        expect(store.restoreFor('a')?.text).toBe('lost send');
        // It is shown, never sent; the next edit stores it as a plain draft.
        store.save('a', draft('lost send'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        expect(marked('a')).toBe(false);
      });

      it('drops the text when the chat shows it as its last message', () => {
        put('a', 'taken text', Date.now(), true);
        chatMessages['a'] = [
          { role: 'user', rawContent: 'first', timestamp: Date.now() - 9 },
          { role: 'assistant', rawContent: 'answer', timestamp: Date.now() },
          { role: 'user', rawContent: ' taken text ', timestamp: Date.now() },
        ];
        const store = create(true);
        expect(store.restoreFor('a')).toBeUndefined();
        expect(stored('a')).toBeUndefined();
      });

      it('brings the text back when its bubble was never accepted by the host', () => {
        const first = create(true);
        first.save('a', draft('pending'));
        first.beginSend('a', ['pending']);
        // The sender shows the bubble before it calls the host.
        TestBed.inject(PromptDeliveryStore).markSending('m1');
        chatMessages['a'] = [
          {
            id: 'm1',
            role: 'user',
            rawContent: 'pending',
            timestamp: Date.now(),
          },
        ];
        expect(create(true).restoreFor('a')?.text).toBe('pending');
        expect(stored('a')).toBe('pending');
      });

      it('drops a taken text whose attachments changed during the send', () => {
        const first = create(true);
        first.save('a', draft('taken'));
        first.beginSend('a', ['taken']);
        chatMessages['a'] = [
          { role: 'user', rawContent: 'taken', timestamp: Date.now() },
        ];
        jest.advanceTimersByTime(1000);
        first.save('a', draft('taken'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        expect(marked('a')).toBe(true);
        expect(create(true).restoreFor('a')).toBeUndefined();
      });

      it('brings back a second send of a text whose first copy was taken', () => {
        const first = create(true);
        first.save('a', draft('continue'));
        first.beginSend('a', ['continue']);
        chatMessages['a'] = [
          { role: 'user', rawContent: 'continue', timestamp: Date.now() },
        ];
        jest.advanceTimersByTime(1000);
        // The same words again, a new send: the older message proves nothing.
        first.beginSend('a', ['continue']);
        expect(create(true).restoreFor('a')?.text).toBe('continue');
      });

      it('drops the text when the host accepted its bubble before the page died', () => {
        const first = create(true);
        first.save('a', draft('taken'));
        first.beginSend('a', ['taken']);
        const delivery = TestBed.inject(PromptDeliveryStore);
        delivery.markSending('m1');
        delivery.markAccepted('m1');
        chatMessages['a'] = [
          {
            id: 'm1',
            role: 'user',
            rawContent: 'taken',
            timestamp: Date.now(),
          },
        ];
        expect(create(true).restoreFor('a')).toBeUndefined();
        expect(stored('a')).toBeUndefined();
      });

      it('drops the text when another message of the user followed the taken one', () => {
        put('a', 'taken text', Date.now(), true);
        chatMessages['a'] = [
          { role: 'user', rawContent: 'taken text', timestamp: Date.now() },
          { role: 'assistant', rawContent: 'answer', timestamp: Date.now() },
          {
            role: 'user',
            rawContent: 'sent from the desktop',
            timestamp: Date.now(),
          },
        ];
        expect(create(true).restoreFor('a')).toBeUndefined();
      });

      it('keeps the stored copy when a text that goes out is too long to rewrite', () => {
        const store = create(true);
        store.save('a', draft('short first'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        const long = 'x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1);
        store.save('a', draft(long));
        store.beginSend('a', [long]);
        expect(stored('a')).toBe('short first');
      });

      it('restores a refused repeat of a message sent twenty seconds earlier', () => {
        chatMessages['a'] = [
          { role: 'user', rawContent: 'continue', timestamp: Date.now() },
        ];
        jest.advanceTimersByTime(20_000);
        const first = create(true);
        first.save('a', draft('continue'));
        first.beginSend('a', ['continue']);
        expect(marked('a')).toBe(true);

        expect(create(true).restoreFor('a')?.text).toBe('continue');
        expect(stored('a')).toBe('continue');
      });

      it('brings the text back when the same words were sent long before', () => {
        put('a', 'continue', Date.now(), true);
        chatMessages['a'] = [
          {
            role: 'user',
            rawContent: 'continue',
            timestamp: Date.now() - 10 * 60_000,
          },
        ];
        expect(create(true).restoreFor('a')?.text).toBe('continue');
      });

      it('keeps the mark of a restored text until the user edits it', () => {
        put('a', 'lost send', Date.now(), true);
        const store = create(true);
        store.restoreFor('a');
        expect(marked('a')).toBe(true);
        store.save('a', draft('lost send, edited'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        expect(stored('a')).toBe('lost send, edited');
        expect(marked('a')).toBe(false);
      });

      it('restores text without a mark even when the chat shows it', () => {
        put('a', 'same text');
        chatMessages['a'] = [
          { role: 'user', rawContent: 'same text', timestamp: Date.now() },
        ];
        expect(create(true).restoreFor('a')?.text).toBe('same text');
      });
    });

    describe('text that the storage cannot keep', () => {
      it('keeps the edit in memory when storage is blocked at startup', () => {
        jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
          throw new DOMException('blocked', 'SecurityError');
        });
        const store = create(true);
        store.save('a', draft('text'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        expect(store.get('a')?.text).toBe('text');
        expect(store.notKept().has('a')).toBe(true);
        store.save('a', draft(' '));
        expect(store.notKept().has('a')).toBe(false);
      });

      it('clears the warning when an edit succeeds after a blocked read', () => {
        const store = create(true);
        store.save('a', draft('text'));
        jest.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => {
          throw new DOMException('blocked', 'SecurityError');
        });
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        expect(store.notKept().has('a')).toBe(true);
        expect(store.get('a')?.text).toBe('text');
        expect(stored('a')).toBeUndefined();
        store.save('a', draft('edited'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        expect(stored('a')).toBe('edited');
        expect(store.notKept().has('a')).toBe(false);
      });

      it('is reported in notKept, and cleared when the text is short again', () => {
        const store = create(true);
        store.save('a', draft('x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1)));
        window.dispatchEvent(new Event('pagehide'));
        expect(store.notKept().has('a')).toBe(true);
        expect(stored('a')).toBeUndefined();
        store.save('a', draft('short'));
        window.dispatchEvent(new Event('pagehide'));
        expect(store.notKept().has('a')).toBe(false);
        expect(stored('a')).toBe('short');
      });

      it('is reported for the new text at the draft limit; stored drafts stay', () => {
        for (let i = 0; i < REMOTE_DRAFTS_MAX; i++) put(`old-${i}`, 'kept');
        const store = create(true);
        store.save('new', draft('text'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        expect(store.notKept()).toEqual(new Set(['new']));
        for (let i = 0; i < REMOTE_DRAFTS_MAX; i++)
          expect(stored(`old-${i}`)).toBe('kept');
        // The warning stays while the text goes out: a dead page loses it.
        store.beginSend('new', ['text']);
        expect(store.notKept().has('new')).toBe(true);
        store.settleSend('new', draft('text'), store.revisionOf('new'));
        store.endSend('new', ['text']);
        expect(store.notKept().size).toBe(0);
      });

      it('is reported when the browser storage is full', () => {
        const store = create(true);
        jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new DOMException('full', 'QuotaExceededError');
        });
        store.save('a', draft('text'));
        window.dispatchEvent(new Event('pagehide'));
        expect(store.notKept().has('a')).toBe(true);
      });

      it('is reported while a text that cannot be stored goes out', () => {
        const store = create(true);
        const long = 'x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1);
        store.save('a', draft(long));
        store.beginSend('a', [long]);
        expect(store.notKept().has('a')).toBe(true);
        store.endSend('a', [long]);
        expect(store.notKept().has('a')).toBe(true);
      });

      it('is reported for voice words sent with no composer, until they are taken', () => {
        for (let i = 0; i < REMOTE_DRAFTS_MAX; i++) put(`old-${i}`, 'kept');
        const store = create(true);
        store.beginSend('a', ['spoken words']);
        expect(store.notKept().has('a')).toBe(true);
        store.settleSend('a', draft('spoken words'), store.revisionOf('a'));
        store.endSend('a', ['spoken words']);
        expect(store.notKept().has('a')).toBe(false);
      });

      it('is not reported when only the mark of a stored text cannot be written', () => {
        const store = create(true);
        store.save('a', draft('text'));
        jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
        jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new DOMException('full', 'QuotaExceededError');
        });
        store.beginSend('a', ['text']);
        expect(stored('a')).toBe('text');
        expect(store.notKept().has('a')).toBe(false);
      });

      it('is cleared when the text is sent or the chat is closed', () => {
        const store = create(true);
        store.save('a', draft('x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1)));
        window.dispatchEvent(new Event('pagehide'));
        store.clear('a');
        expect(store.notKept().has('a')).toBe(false);
        store.save('b', draft('x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1)));
        window.dispatchEvent(new Event('pagehide'));
        closeTab('b');
        expect(store.notKept().has('b')).toBe(false);
      });

      it('is never reported on desktop', () => {
        const store = create(false);
        store.save('a', draft('x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1)));
        window.dispatchEvent(new Event('pagehide'));
        expect(store.notKept().size).toBe(0);
      });
    });

    it('takes the mark off a kept draft only after the last send of the tab ends', () => {
      const store = create(true);
      store.save('a', draft('kept'));
      store.beginSend('a', ['kept']);
      store.beginSend('a', ['kept']);
      store.endSend('a', ['kept']);
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      expect(marked('a')).toBe(true);
      // At once: a hidden page can be discarded before a timer runs.
      store.endSend('a', ['kept']);
      expect(stored('a')).toBe('kept');
      expect(marked('a')).toBe(false);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('marks text that is erased and typed again during its send', () => {
      const store = create(true);
      store.save('a', draft('sent'));
      store.beginSend('a', ['sent']);
      store.clear('a');
      expect(stored('a')).toBeUndefined();
      store.save('a', draft('sent'));
      window.dispatchEvent(new Event('pagehide'));
      expect(marked('a')).toBe(true);
      store.endSend('a', ['sent']);
      expect(stored('a')).toBe('sent');
      expect(marked('a')).toBe(false);
    });

    it('writes nothing after the store is destroyed', () => {
      const store = create(true);
      store.save('a', draft('pending'));
      TestBed.resetTestingModule();
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      expect(stored('a')).toBeUndefined();
    });

    // Live voice hands its draft back from its own destroy hook.
    it('writes nothing for a save or a send after the store is destroyed', () => {
      const store = create(true);
      TestBed.resetTestingModule();
      store.save('a', draft('late'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      store.beginSend('a', ['late']);
      store.endSend('a', ['late']);
      setVisibility('hidden');
      expect(stored('a')).toBeUndefined();
      expect(jest.getTimerCount()).toBe(0);
    });

    it('removes no stored text after the store is destroyed', () => {
      const store = create(true);
      store.save('a', draft('kept'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      TestBed.resetTestingModule();
      store.save('a', draft(''));
      store.replaceText('a', draft('other'));
      store.clear('a');
      store.settleSend('a', draft('other'), null);
      store.retireStored('a', 'other', store.revisionOf('a'));
      expect(stored('a')).toBe('kept');
      expect(jest.getTimerCount()).toBe(0);
    });

    it('removes expired drafts when it is created', () => {
      put('gone', 'old', 1);
      create(true);
      expect(stored('gone')).toBeUndefined();
    });

    it('a late write does not bring back a sent draft', () => {
      const store = create(true);
      store.save('a', draft('sent'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      expect(stored('a')).toBe('sent');
      store.save('a', draft('sent!'));
      // The composer still shows the sent text for a moment.
      store.registerLiveComposer(showing(draft('sent!')));
      store.clear('a');
      expect(stored('a')).toBeUndefined();

      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS * 2);
      setVisibility('hidden');
      window.dispatchEvent(new Event('pagehide'));
      expect(stored('a')).toBeUndefined();
    });

    it('removes the stored draft of a closed tab only', () => {
      const store = create(true);
      store.save('a', draft('one'));
      store.save('b', draft('two'));
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      closeTab('a');
      expect(stored('a')).toBeUndefined();
      expect(stored('b')).toBe('two');
    });

    it('removes the stored text of a closed chat that no composer opened since the reload', () => {
      create(true).save('a', draft('one'));
      window.dispatchEvent(new Event('pagehide'));
      expect(stored('a')).toBe('one');
      create(true);
      closeTab('a');
      expect(stored('a')).toBeUndefined();
    });

    describe('the close check after a reload', () => {
      it('sees stored text that no composer opened, and changes nothing', () => {
        put('a', 'unsent');
        const store = create(true);
        expect(store.draftForClose('a')).toEqual(draft('unsent'));
        expect(store.draftForClose('b')).toBeUndefined();
        expect(store.get('a')).toBeUndefined();
        expect(stored('a')).toBe('unsent');
      });

      it('sees the stored text of another page when the composer here is empty', () => {
        const store = create(true);
        store.registerLiveComposer(showing(draft('')));
        put('a', 'typed on another page');
        expect(store.draftForClose('a')?.text).toBe('typed on another page');
      });

      it('sees no text that the host took', () => {
        put('a', 'taken', Date.now(), true);
        chatMessages['a'] = [
          { role: 'user', rawContent: 'taken', timestamp: Date.now() },
        ];
        expect(create(true).draftForClose('a')).toBeUndefined();
      });

      it('sees no stored text on desktop', () => {
        put('a', 'foreign');
        expect(create(false).draftForClose('a')).toBeUndefined();
      });
    });

    it('restores stored text after a reload without a new write', () => {
      create(true).save('a', draft('one'));
      window.dispatchEvent(new Event('pagehide'));

      const reloaded = create(true);
      const restored = reloaded.restoreFor('a');
      expect(restored).toEqual(draft('one'));
      expect(reloaded.get('a')).toBe(restored);
      expect(jest.getTimerCount()).toBe(0);
      expect(reloaded.restoreFor('b')).toBeUndefined();
    });

    it('never replaces a draft in memory with the stored text', () => {
      const store = create(true);
      store.save('a', draft('newer'));
      put('a', 'older');
      expect(store.restoreFor('a')?.text).toBe('newer');
    });

    it('stores no file, image or upload id', () => {
      const store = create(true);
      store.save('a', {
        text: 'look',
        files: [
          { path: '/project/secret.ts' },
        ] as unknown as ComposerDraft['files'],
        images: [
          {
            id: 'img',
            data: 'base64',
            mediaType: 'image/png',
            dataUrl: 'data:base64',
            name: 'photo.png',
            uploadId: 'upload-1',
          },
        ],
      });
      jest.advanceTimersByTime(REMOTE_DRAFT_DEBOUNCE_MS);
      const raw = window.localStorage.getItem(`${OWN_PREFIX}a`);
      expect(JSON.parse(raw ?? '')).toEqual({
        text: 'look',
        updatedAt: expect.any(Number),
      });
    });

    it('keeps no protected copy of a non-local chat, so a taken send stays gone', () => {
      chatTargets['a'] = { kind: 'remote' };
      chatMessages['a'] = [];
      const first = create(true);
      first.save('a', draft('taken'));
      first.beginSend('a', ['taken']);
      chatMessages['a'] = [
        { role: 'user', rawContent: 'taken', timestamp: Date.now() },
      ];
      window.dispatchEvent(new Event('pagehide'));
      expect(
        Object.keys(window.localStorage).filter((key) =>
          key.startsWith(TARGET_DRAFTS_KEY_PREFIX),
        ),
      ).toEqual([]);
      expect(marked('a')).toBe(true);

      const reloaded = create(true);
      expect(reloaded.restoreFor('a')).toBeUndefined();
      expect(stored('a')).toBeUndefined();
    });

    it('releases its listeners and timers on destroy', () => {
      create(true).save('a', draft('one'));
      TestBed.resetTestingModule();
      expect(jest.getTimerCount()).toBe(0);
      window.dispatchEvent(new Event('pagehide'));
      setVisibility('hidden');
      expect(stored('a')).toBeUndefined();
    });
  });
});

describe('ComposerDraftStore when storage access fails', () => {
  const findTabByIdAcrossWorkspaces = jest.fn();
  let closeTab: (event: ClosedTabEvent) => void;
  let warn: jest.SpyInstance;

  const storeText = (tabId: string, text: string): void =>
    localStorage.setItem(
      TARGET_DRAFTS_KEY_PREFIX + tabId,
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
        { provide: VSCodeService, useValue: { isRemoteClient: false } },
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
        index === 0 ? `${TARGET_DRAFTS_KEY_PREFIX}first` : deny(),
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
    expect(
      localStorage.getItem(`${TARGET_DRAFTS_KEY_PREFIX}tab`),
    ).not.toBeNull();
    expect(warn.mock.calls).toEqual([
      [
        '[ComposerDraftStore] Failed to discard a protected draft',
        { errorName: 'SecurityError' },
      ],
    ]);

    removeItem.mockRestore();
    store.protect('tab');
    expect(localStorage.getItem(`${TARGET_DRAFTS_KEY_PREFIX}tab`)).toBeNull();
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

describe('ComposerDraftStore on the desktop host after it is destroyed', () => {
  const findTabByIdAcrossWorkspaces = jest.fn();

  beforeEach(() => {
    localStorage.clear();
    findTabByIdAcrossWorkspaces
      .mockReset()
      .mockReturnValue({ tab: { target: { kind: 'remote' } } });
    TestBed.configureTestingModule({
      providers: [
        { provide: VSCodeService, useValue: { isRemoteClient: false } },
        {
          provide: TabManagerService,
          useValue: {
            findTabByIdAcrossWorkspaces,
            onTabClosed: () => () => undefined,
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

  it('does not protect a draft', () => {
    const store = TestBed.inject(ComposerDraftStore);
    store.save('tab', draft('before'));
    expect(
      localStorage.getItem(`${TARGET_DRAFTS_KEY_PREFIX}tab`),
    ).not.toBeNull();

    TestBed.resetTestingModule();
    localStorage.clear();
    store.save('tab', draft('after destroy'));

    expect(store.protect('tab')).toBe(false);
    expect(localStorage.getItem(`${TARGET_DRAFTS_KEY_PREFIX}tab`)).toBeNull();
  });
});
