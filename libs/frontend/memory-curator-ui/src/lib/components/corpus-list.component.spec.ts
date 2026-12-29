import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';

import { AppStateManager, VSCodeService } from '@ptah-extension/core';

import { MemoryRpcService } from '../services/memory-rpc.service';

import {
  CORPUS_CHAT_NAVIGATOR,
  CorpusListComponent,
} from './corpus-list.component';

const VALID_SESSION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('CorpusListComponent', () => {
  let rpcMock: {
    listCorpora: jest.Mock;
    suggestCorpora: jest.Mock;
    buildCorpus: jest.Mock;
    primeCorpus: jest.Mock;
    queryCorpus: jest.Mock;
    reprimeCorpus: jest.Mock;
    rebuildCorpus: jest.Mock;
    deleteCorpus: jest.Mock;
  };
  let navigatorMock: { switchSession: jest.Mock };
  let postMessageMock: jest.Mock;

  beforeEach(async () => {
    rpcMock = {
      listCorpora: jest.fn().mockResolvedValue({ corpora: [] }),
      suggestCorpora: jest.fn().mockResolvedValue({ suggestions: [] }),
      buildCorpus: jest.fn(),
      primeCorpus: jest.fn(),
      queryCorpus: jest.fn(),
      reprimeCorpus: jest.fn(),
      rebuildCorpus: jest.fn(),
      deleteCorpus: jest.fn(),
    };
    navigatorMock = {
      switchSession: jest.fn().mockResolvedValue(undefined),
    };
    postMessageMock = jest.fn();

    await TestBed.configureTestingModule({
      imports: [CorpusListComponent],
      providers: [
        { provide: MemoryRpcService, useValue: rpcMock },
        { provide: CORPUS_CHAT_NAVIGATOR, useValue: navigatorMock },
        { provide: VSCodeService, useValue: { postMessage: postMessageMock } },
        {
          provide: AppStateManager,
          useValue: {
            workspaceInfo: signal({
              name: 'w',
              path: '/ws',
              type: 'workspace',
            }),
          },
        },
      ],
    }).compileComponents();
  });

  it('loads corpora on init and renders the empty state when none', async () => {
    const fixture = TestBed.createComponent(CorpusListComponent);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(rpcMock.listCorpora).toHaveBeenCalledWith('/ws');
    // ngOnInit must fetch suggestions exactly once — `refresh()` tail-calls
    // `loadSuggestions()`, so ngOnInit must NOT call it a second time directly.
    expect(rpcMock.suggestCorpora).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
    });
    expect(rpcMock.suggestCorpora).toHaveBeenCalledTimes(1);
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('No boards yet');
  });

  it('renders corpus rows and triggers prime + switchSession on click', async () => {
    rpcMock.listCorpora.mockResolvedValue({
      corpora: [
        {
          id: 'c-1',
          name: 'auth',
          count: 12,
          builtAt: 1700000000000,
          rebuiltAt: null,
          workspaceRoot: '/ws',
        },
      ],
    });
    rpcMock.primeCorpus.mockResolvedValue({ sessionId: VALID_SESSION_ID });

    const fixture = TestBed.createComponent(CorpusListComponent);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('auth');
    expect(text).toContain('12 memories');

    const primeBtn = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button'),
    ).find(
      (b) => (b.textContent ?? '').trim() === 'Prime in new chat',
    ) as HTMLButtonElement;
    primeBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(rpcMock.primeCorpus).toHaveBeenCalledWith('auth');
    expect(navigatorMock.switchSession).toHaveBeenCalledWith(VALID_SESSION_ID);
    expect(postMessageMock).not.toHaveBeenCalled();
  });

  it('falls back to postMessage(CHAT_SWITCH_SESSION) when no navigator is provided', async () => {
    TestBed.resetTestingModule();
    rpcMock.listCorpora.mockResolvedValue({
      corpora: [
        {
          id: 'c-2',
          name: 'auth',
          count: 1,
          builtAt: 1700000000000,
          rebuiltAt: null,
          workspaceRoot: '/ws',
        },
      ],
    });
    rpcMock.primeCorpus.mockResolvedValue({ sessionId: VALID_SESSION_ID });

    await TestBed.configureTestingModule({
      imports: [CorpusListComponent],
      providers: [
        { provide: MemoryRpcService, useValue: rpcMock },
        { provide: VSCodeService, useValue: { postMessage: postMessageMock } },
        {
          provide: AppStateManager,
          useValue: {
            workspaceInfo: signal({
              name: 'w',
              path: '/ws',
              type: 'workspace',
            }),
          },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(CorpusListComponent);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const primeBtn = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button'),
    ).find(
      (b) => (b.textContent ?? '').trim() === 'Prime in new chat',
    ) as HTMLButtonElement;
    primeBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(postMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'chat:switchSession',
        payload: { sessionId: VALID_SESSION_ID },
      }),
    );
  });

  it('confirms before delete and skips RPC when cancelled', async () => {
    rpcMock.listCorpora.mockResolvedValue({
      corpora: [
        {
          id: 'c-1',
          name: 'auth',
          count: 4,
          builtAt: 1700000000000,
          rebuiltAt: null,
          workspaceRoot: '/ws',
        },
      ],
    });
    const fixture = TestBed.createComponent(CorpusListComponent);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      const deleteBtn = Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('button'),
      ).find(
        (b) => (b.textContent ?? '').trim() === 'Delete',
      ) as HTMLButtonElement;
      deleteBtn.click();
      await Promise.resolve();

      expect(rpcMock.deleteCorpus).not.toHaveBeenCalled();
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('surfaces an error banner when listCorpora rejects', async () => {
    rpcMock.listCorpora.mockRejectedValueOnce(new Error('store gone'));

    const fixture = TestBed.createComponent(CorpusListComponent);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('store gone');
  });

  it('loadSuggestions populates the Suggested boards strip', async () => {
    rpcMock.suggestCorpora.mockResolvedValue({
      suggestions: [
        {
          suggestedName: 'auth',
          filter: { name: 'auth', concepts: ['auth'], limit: 100 },
          memberCount: 8,
          topConcepts: ['auth'],
          rationale: '8 memories tagged "auth"',
          signal: 'concept',
        },
      ],
    });

    const fixture = TestBed.createComponent(CorpusListComponent);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(rpcMock.suggestCorpora).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
    });
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Suggested boards');
    expect(text).toContain('8 memories tagged "auth"');
  });

  it('clears the strip without breaking the corpus list when suggestCorpora rejects', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    rpcMock.suggestCorpora.mockRejectedValue(new Error('suggest gone'));
    rpcMock.listCorpora.mockResolvedValue({
      corpora: [
        {
          id: 'c-1',
          name: 'auth',
          count: 4,
          builtAt: 1700000000000,
          rebuiltAt: null,
          workspaceRoot: '/ws',
        },
      ],
    });

    const fixture = TestBed.createComponent(CorpusListComponent);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    // Corpus list still renders …
    expect(text).toContain('auth');
    expect(text).toContain('4 memories');
    // … and the failure did not raise the error banner nor the strip.
    expect(text).not.toContain('suggest gone');
    expect(text).not.toContain('Suggested boards');
    // The failure is logged, so it is not lost.
    expect(warn).toHaveBeenCalledWith(
      '[corpus-list] suggestCorpora failed',
      expect.any(Error),
    );
    warn.mockRestore();
  });

  it('onCreateSuggestion routes through runBuild (corpus:build)', async () => {
    const suggestion = {
      suggestedName: 'auth',
      filter: { name: 'auth', concepts: ['auth'], limit: 100 },
      memberCount: 8,
      topConcepts: ['auth'],
      rationale: '8 memories tagged "auth"',
      signal: 'concept' as const,
    };
    rpcMock.suggestCorpora.mockResolvedValue({ suggestions: [suggestion] });
    rpcMock.buildCorpus.mockResolvedValue({
      corpus: {
        id: 'c-1',
        name: 'auth',
        count: 8,
        builtAt: 1700000000000,
        rebuiltAt: null,
        workspaceRoot: '/ws',
      },
    });

    const fixture = TestBed.createComponent(CorpusListComponent);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const createBtn = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button'),
    ).find(
      (b) => (b.textContent ?? '').trim() === 'Create',
    ) as HTMLButtonElement;
    createBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(rpcMock.buildCorpus).toHaveBeenCalledWith(suggestion.filter);
  });

  it('emits corporaStateChange on load, build, prime, delete, and failure', async () => {
    const events: Array<{ count: number | null; error: boolean }> = [];
    const board = (name: string) => ({
      id: `c-${name}`,
      name,
      count: 3,
      builtAt: 1700000000000,
      rebuiltAt: null,
      workspaceRoot: '/ws',
    });
    rpcMock.listCorpora.mockResolvedValueOnce({ corpora: [board('alpha')] });
    rpcMock.buildCorpus.mockResolvedValue({ corpus: board('beta') });
    rpcMock.primeCorpus.mockResolvedValue({ sessionId: VALID_SESSION_ID });
    rpcMock.deleteCorpus.mockResolvedValue({ deleted: true });

    const fixture = TestBed.createComponent(CorpusListComponent);
    fixture.componentInstance.corporaStateChange.subscribe((e) =>
      events.push(e),
    );
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(events).toEqual([{ count: 1, error: false }]);

    // Build
    rpcMock.listCorpora.mockResolvedValueOnce({
      corpora: [board('alpha'), board('beta')],
    });
    fixture.componentInstance['onSubmitBuild']({
      name: 'beta',
      concepts: ['beta'],
      limit: 50,
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual([
      { count: 1, error: false },
      { count: 2, error: false },
    ]);

    // Prime
    rpcMock.listCorpora.mockResolvedValueOnce({
      corpora: [board('alpha'), board('beta')],
    });
    fixture.componentInstance['onPrimeInNewChat'](board('alpha'));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual([
      { count: 1, error: false },
      { count: 2, error: false },
      { count: 2, error: false },
    ]);

    // Delete
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      rpcMock.listCorpora.mockResolvedValueOnce({ corpora: [board('beta')] });
      fixture.componentInstance['onDelete'](board('alpha'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(events.at(-1)).toEqual({ count: 1, error: false });
    } finally {
      confirmSpy.mockRestore();
    }

    // Failed reload
    rpcMock.listCorpora.mockRejectedValueOnce(new Error('boom'));
    fixture.componentInstance['onRefresh']();
    await Promise.resolve();
    await Promise.resolve();
    expect(events.at(-1)).toEqual({ count: null, error: true });
  });

  it('drops stale workspace A list/suggest success and rejection after switching to workspace B', async () => {
    const wsInfo = TestBed.inject(AppStateManager).workspaceInfo as ReturnType<
      typeof signal<{ name: string; path: string; type: string } | null>
    >;
    wsInfo.set({ name: 'a', path: '/ws-a', type: 'workspace' });

    let resolveA!: (v: unknown) => void;
    let rejectA!: (err: unknown) => void;
    let resolveSuggestA!: (v: unknown) => void;
    let resolveB!: (v: unknown) => void;

    rpcMock.listCorpora
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveA = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveB = resolve;
          }),
      );
    rpcMock.suggestCorpora.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSuggestA = resolve;
        }),
    );

    const events: Array<{ count: number | null; error: boolean }> = [];
    const fixture = TestBed.createComponent(CorpusListComponent);
    fixture.componentInstance.corporaStateChange.subscribe((e) =>
      events.push(e),
    );
    fixture.detectChanges();

    // Switch to workspace B while A's listCorpora is still pending.
    wsInfo.set({ name: 'b', path: '/ws-b', type: 'workspace' });
    fixture.detectChanges();

    // Resolve B first with 1 board.
    resolveB({
      corpora: [
        {
          id: 'b-1',
          name: 'b-board',
          count: 5,
          builtAt: 1700000000000,
          rebuiltAt: null,
          workspaceRoot: '/ws-b',
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    expect(events).toEqual([{ count: 1, error: false }]);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'b-board',
    );

    // Late resolution from workspace A must NOT overwrite B's rows or emit A's count.
    resolveA({
      corpora: [
        {
          id: 'a-1',
          name: 'a-board',
          count: 9,
          builtAt: 1700000000000,
          rebuiltAt: null,
          workspaceRoot: '/ws-a',
        },
      ],
    });
    resolveSuggestA?.({ suggestions: [] });
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    expect(events).toEqual([{ count: 1, error: false }]);
    const textAfterLateSuccess =
      (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(textAfterLateSuccess).toContain('b-board');
    expect(textAfterLateSuccess).not.toContain('a-board');

    // Now test late rejection from workspace B when switching to C.
    let resolveC!: (v: unknown) => void;
    rpcMock.listCorpora
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectA = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveC = resolve;
          }),
      );

    fixture.componentInstance['onRefresh']();
    wsInfo.set({ name: 'c', path: '/ws-c', type: 'workspace' });
    fixture.detectChanges();

    // B's request rejects while C is still loading: must not set error or clear C's loading!
    rejectA(new Error('stale A failed'));
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();
    expect(fixture.componentInstance['loading']()).toBe(true);
    expect(fixture.componentInstance['error']()).toBeNull();

    resolveC({ corpora: [] });
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();
    expect(events.at(-1)).toEqual({ count: 0, error: false });
  });

  describe('overlapping row actions', () => {
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const board = (name: string) => ({
      id: `c-${name}`,
      name,
      count: 3,
      builtAt: 1700000000000,
      rebuiltAt: null,
      workspaceRoot: '/ws',
    });

    function deferred() {
      let resolve!: (v: unknown) => void;
      let reject!: (err: unknown) => void;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    async function startPrimeThenRebuild() {
      const prime = deferred();
      const rebuild = deferred();
      rpcMock.listCorpora.mockResolvedValue({
        corpora: [board('alpha'), board('beta')],
      });
      rpcMock.primeCorpus.mockReturnValue(prime.promise);
      rpcMock.rebuildCorpus.mockReturnValue(rebuild.promise);
      const fixture = TestBed.createComponent(CorpusListComponent);
      fixture.detectChanges();
      await flush();
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      const button = (label: string) =>
        root.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement;
      button('Prime corpus alpha in a new chat').click();
      button('Rebuild corpus beta').click();
      fixture.detectChanges();
      const settle = async () => {
        await flush();
        fixture.detectChanges();
      };
      return { fixture, root, button, prime, rebuild, settle };
    }

    it('opens the primed session of one row while another row rebuilds', async () => {
      const { button, prime, rebuild, settle } = await startPrimeThenRebuild();
      expect(button('Delete corpus alpha').disabled).toBe(true);
      expect(button('Delete corpus beta').disabled).toBe(true);

      prime.resolve({ sessionId: VALID_SESSION_ID });
      await settle();

      expect(navigatorMock.switchSession).toHaveBeenCalledWith(
        VALID_SESSION_ID,
      );
      expect(button('Delete corpus alpha').disabled).toBe(false);
      expect(button('Delete corpus beta').disabled).toBe(true);

      rebuild.resolve({ added: 1, removed: 0 });
      await settle();
      expect(button('Delete corpus beta').disabled).toBe(false);
    });

    it('keeps the prime error of one row when another row then succeeds', async () => {
      const { root, prime, rebuild, settle } = await startPrimeThenRebuild();

      prime.reject(new Error('prime failed'));
      await settle();
      expect(root.textContent).toContain('prime failed');

      rebuild.resolve({ added: 1, removed: 0 });
      await settle();
      expect(root.textContent).toContain('prime failed');
      expect(root.textContent).toContain('added 1, removed 0');
    });

    it('drops both answers after a workspace change', async () => {
      const { fixture, root, prime, rebuild, settle } =
        await startPrimeThenRebuild();
      const wsInfo = TestBed.inject(AppStateManager)
        .workspaceInfo as unknown as ReturnType<
        typeof signal<{ name: string; path: string; type: string } | null>
      >;
      const original = wsInfo();
      wsInfo.set({ name: 'b', path: '/ws-b', type: 'workspace' });
      fixture.detectChanges();
      // Returning to the first workspace does not make the old answers current.
      wsInfo.set(original);
      fixture.detectChanges();

      prime.resolve({ sessionId: VALID_SESSION_ID });
      rebuild.reject(new Error('rebuild failed'));
      await settle();

      expect(navigatorMock.switchSession).not.toHaveBeenCalled();
      expect(root.textContent).not.toContain('rebuild failed');
    });

    it('drops the prime answer after destruction', async () => {
      const { fixture, prime } = await startPrimeThenRebuild();
      fixture.destroy();
      prime.resolve({ sessionId: VALID_SESSION_ID });
      await flush();
      expect(navigatorMock.switchSession).not.toHaveBeenCalled();
    });
  });
});
