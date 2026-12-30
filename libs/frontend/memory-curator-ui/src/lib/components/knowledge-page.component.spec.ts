import { Component, output, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';

import { AppStateManager, VSCodeService } from '@ptah-extension/core';

import { KnowledgeStateService } from '../services/knowledge-state.service';
import { MemoryRpcService } from '../services/memory-rpc.service';
import { CorpusListComponent } from './corpus-list.component';
import { KnowledgeLibraryPaneComponent } from './knowledge-library-pane.component';
import { KnowledgePageComponent } from './knowledge-page.component';

@Component({
  selector: 'ptah-corpus-list',
  standalone: true,
  template: '<div data-testid="corpus-list-stub"></div>',
})
class StubCorpusListComponent {
  public readonly corporaStateChange = output<{
    readonly count: number | null;
    readonly error: boolean;
  }>();
}

@Component({
  selector: 'ptah-knowledge-library-pane',
  standalone: true,
  template: '<div data-testid="knowledge-library-stub"></div>',
})
class StubKnowledgeLibraryPaneComponent {}

function makeKnowledgeStateStub(basesCount = 2, preparing = false) {
  const bases = Array.from({ length: basesCount }, (_, i) => ({
    id: `base-${i}`,
    name: `Base ${i}`,
  }));
  return {
    bases: signal(bases).asReadonly(),
    basesState: signal<'idle' | 'loading' | 'ready' | 'error'>(
      'ready',
    ).asReadonly(),
    sources: signal(
      preparing ? [{ id: 's1', syncState: 'running' }] : [],
    ).asReadonly(),
    progress: signal(null).asReadonly(),
    refreshBases: jest.fn(() => Promise.resolve()),
  };
}

describe('KnowledgePageComponent', () => {
  function setup(
    options: {
      isElectron?: boolean;
      isRemoteClient?: boolean;
      corporaCount?: number;
      basesCount?: number;
      preparing?: boolean;
    } = {},
  ) {
    const isElectron = options.isElectron ?? true;
    const isRemoteClient = options.isRemoteClient ?? false;
    const workspaceInfo = signal<{
      path: string;
      name: string;
      type: string;
    } | null>({ path: '/ws', name: 'ws', type: 'workspace' });
    const corpora = Array.from(
      { length: options.corporaCount ?? 4 },
      (_, i) => ({ id: `c-${i}`, name: `board-${i}` }),
    );
    const memoryRpc = {
      listCorpora: jest.fn(async () => ({ corpora })),
    };
    const knowledgeState = makeKnowledgeStateStub(
      options.basesCount ?? 2,
      options.preparing ?? false,
    );

    TestBed.overrideComponent(KnowledgePageComponent, {
      remove: {
        imports: [CorpusListComponent, KnowledgeLibraryPaneComponent],
      },
      add: {
        imports: [StubCorpusListComponent, StubKnowledgeLibraryPaneComponent],
      },
    });

    TestBed.configureTestingModule({
      imports: [KnowledgePageComponent],
      providers: [
        {
          provide: VSCodeService,
          useValue: {
            config: signal({ isElectron }),
            isRemoteClient,
          },
        },
        {
          provide: AppStateManager,
          useValue: {
            workspaceInfo,
          },
        },
        { provide: MemoryRpcService, useValue: memoryRpc },
        { provide: KnowledgeStateService, useValue: knowledgeState },
      ],
    });

    const fixture = TestBed.createComponent(KnowledgePageComponent);
    fixture.detectChanges();
    return { fixture, memoryRpc, knowledgeState, workspaceInfo };
  }

  it('shows desktop-only placeholder on non-Electron host and skips RPCs', () => {
    const { fixture, memoryRpc, knowledgeState } = setup({ isElectron: false });
    const root = fixture.nativeElement as HTMLElement;

    expect(
      root.querySelector('[data-testid="knowledge-desktop-only"]')?.textContent,
    ).toContain('Knowledge lives in the desktop app');
    expect(memoryRpc.listCorpora).not.toHaveBeenCalled();
    expect(knowledgeState.refreshBases).not.toHaveBeenCalled();
  });

  it('renders Boards and Library tabs with counts and switches between them', async () => {
    const { fixture, knowledgeState } = setup({
      corporaCount: 4,
      basesCount: 2,
      preparing: true,
    });
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    expect(knowledgeState.refreshBases).toHaveBeenCalledTimes(1);
    const tabs = Array.from(
      root.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    );
    expect(tabs.map((t) => t.getAttribute('aria-label'))).toEqual([
      'Boards, 4 boards',
      'Library, 2 bases · 1 preparing',
    ]);

    expect(
      root.querySelector('[data-testid="corpus-list-stub"]'),
    ).not.toBeNull();
    expect(
      root.querySelector('[data-testid="knowledge-library-stub"]'),
    ).toBeNull();

    tabs[1].click();
    fixture.detectChanges();

    expect(fixture.componentInstance['activeView']()).toBe('library');
    expect(
      root.querySelector('[data-testid="knowledge-library-stub"]'),
    ).not.toBeNull();
    expect(root.querySelector('[data-testid="corpus-list-stub"]')).toBeNull();
  });

  it('shows Boards only (no tab bar, no knowledge:* calls) on a remote client', () => {
    const { fixture, knowledgeState } = setup({
      isRemoteClient: true,
      corporaCount: 3,
    });
    fixture.componentRef.setInput('view', 'library');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(
      root.querySelector('[data-testid="corpus-list-stub"]'),
    ).not.toBeNull();
    expect(
      root.querySelector('[data-testid="knowledge-library-stub"]'),
    ).toBeNull();
    expect(knowledgeState.refreshBases).not.toHaveBeenCalled();
    expect(root.textContent).toContain(
      'Boards are snapshots of your memories.',
    );
    expect(root.textContent).not.toContain('library holds your own documents');
  });

  it('refreshes Boards tab meta and emits boardsStateChange when CorpusList reloads', async () => {
    const { fixture } = setup({ corporaCount: 4 });
    const emitted: Array<{
      count: number | null;
      error: boolean;
      workspaceRoot: string | null;
    }> = [];
    fixture.componentInstance.boardsStateChange.subscribe((e) =>
      emitted.push(e),
    );
    await fixture.whenStable();
    fixture.detectChanges();

    const corpusStub = fixture.debugElement.query(
      By.directive(StubCorpusListComponent),
    ).componentInstance as StubCorpusListComponent;
    corpusStub.corporaStateChange.emit({ count: 6, error: false });
    fixture.detectChanges();

    const boardsTab = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-tab-id="boards"]',
    );
    expect(boardsTab?.getAttribute('aria-label')).toBe('Boards, 6 boards');
    expect(emitted).toEqual([{ count: 6, error: false, workspaceRoot: '/ws' }]);
  });

  it('shows Unavailable instead of a stale count when reload fails after a workspace switch or corpus error', async () => {
    const { fixture, memoryRpc, workspaceInfo } = setup({ corporaCount: 4 });
    await fixture.whenStable();
    fixture.detectChanges();

    const boardsTab = () =>
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-tab-id="boards"]',
      );
    expect(boardsTab()?.getAttribute('aria-label')).toBe('Boards, 4 boards');

    memoryRpc.listCorpora.mockRejectedValueOnce(new Error('rpc failed'));
    workspaceInfo.set({ path: '/ws-b', name: 'ws-b', type: 'workspace' });
    fixture.detectChanges();
    // Stale count is invalidated immediately while loading.
    expect(boardsTab()?.getAttribute('aria-label')).toBe('Boards, —');

    await fixture.whenStable();
    fixture.detectChanges();
    expect(boardsTab()?.getAttribute('aria-label')).toBe('Boards, Unavailable');

    // Also when CorpusList reports an error after a prior non-null count.
    const corpusStub = fixture.debugElement.query(
      By.directive(StubCorpusListComponent),
    ).componentInstance as StubCorpusListComponent;
    corpusStub.corporaStateChange.emit({ count: 2, error: false });
    fixture.detectChanges();
    expect(boardsTab()?.getAttribute('aria-label')).toBe('Boards, 2 boards');

    corpusStub.corporaStateChange.emit({ count: null, error: true });
    fixture.detectChanges();
    expect(boardsTab()?.getAttribute('aria-label')).toBe('Boards, Unavailable');
  });

  it('derives activeView from view input in routed mode so canceled navigation keeps Boards mounted and restores focus', () => {
    const { fixture } = setup({ corporaCount: 2, basesCount: 1 });
    fixture.componentRef.setInput('routed', true);
    fixture.componentRef.setInput('view', 'boards');
    fixture.detectChanges();

    const emitted: string[] = [];
    fixture.componentInstance.viewChange.subscribe((v) => emitted.push(v));

    const root = fixture.nativeElement as HTMLElement;
    const libraryTab = root.querySelector<HTMLButtonElement>(
      '[data-tab-id="library"]',
    );
    libraryTab?.focus();
    libraryTab?.click();
    fixture.detectChanges();

    expect(emitted).toEqual(['library']);
    expect(fixture.componentInstance['activeView']()).toBe('boards');
    expect(
      root.querySelector('[data-testid="corpus-list-stub"]'),
    ).not.toBeNull();
    expect(
      root.querySelector('[data-testid="knowledge-library-stub"]'),
    ).toBeNull();

    fixture.componentRef.setInput('syncRevision', 1);
    fixture.detectChanges();
    expect(document.activeElement).toBe(
      root.querySelector('[data-tab-id="boards"]'),
    );
  });
});

describe('KnowledgePageComponent with real CorpusListComponent workspace switching', () => {
  it('ignores late success and late rejection from workspace A after switching to B', async () => {
    const workspaceInfo = signal<{
      path: string;
      name: string;
      type: string;
    } | null>({ path: '/ws-a', name: 'a', type: 'workspace' });

    const pendingA: Array<{
      resolve: (v: unknown) => void;
      reject: (e: unknown) => void;
    }> = [];
    const pendingB: Array<{
      resolve: (v: unknown) => void;
      reject: (e: unknown) => void;
    }> = [];

    const memoryRpc = {
      listCorpora: jest.fn((root?: string) => {
        return new Promise((resolve, reject) => {
          if (root === '/ws-a') pendingA.push({ resolve, reject });
          else pendingB.push({ resolve, reject });
        });
      }),
      suggestCorpora: jest.fn(async () => ({ suggestions: [] })),
    };

    TestBed.overrideComponent(KnowledgePageComponent, {
      remove: { imports: [KnowledgeLibraryPaneComponent] },
      add: { imports: [StubKnowledgeLibraryPaneComponent] },
    });

    TestBed.configureTestingModule({
      imports: [KnowledgePageComponent],
      providers: [
        {
          provide: VSCodeService,
          useValue: {
            config: signal({ isElectron: true }),
            isRemoteClient: false,
            postMessage: jest.fn(),
          },
        },
        { provide: AppStateManager, useValue: { workspaceInfo } },
        { provide: MemoryRpcService, useValue: memoryRpc },
        {
          provide: KnowledgeStateService,
          useValue: makeKnowledgeStateStub(1),
        },
      ],
    });

    const fixture = TestBed.createComponent(KnowledgePageComponent);
    const boardsEvents: Array<{
      count: number | null;
      error: boolean;
      workspaceRoot: string | null;
    }> = [];
    fixture.componentInstance.boardsStateChange.subscribe((e) =>
      boardsEvents.push(e),
    );
    fixture.detectChanges();

    // Switch to workspace B while workspace A's real CorpusListComponent requests are still pending.
    workspaceInfo.set({ path: '/ws-b', name: 'b', type: 'workspace' });
    fixture.detectChanges();

    // Resolve B's requests with 1 board in B.
    for (const req of pendingB) {
      req.resolve({
        corpora: [
          {
            id: 'b-1',
            name: 'ws-b-board',
            count: 3,
            builtAt: 1700000000000,
            rebuiltAt: null,
            workspaceRoot: '/ws-b',
          },
        ],
      });
    }
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('ws-b-board');
    expect(
      root.querySelector('[data-tab-id="boards"]')?.getAttribute('aria-label'),
    ).toBe('Boards, 1 board');
    expect(boardsEvents).toEqual([
      { count: 1, error: false, workspaceRoot: '/ws-b' },
    ]);

    // Now settle workspace A's deferred RPCs (one late success, one late rejection).
    pendingA[0]?.resolve({
      corpora: [
        {
          id: 'a-1',
          name: 'ws-a-board-1',
          count: 1,
          builtAt: 1700000000000,
          rebuiltAt: null,
          workspaceRoot: '/ws-a',
        },
        {
          id: 'a-2',
          name: 'ws-a-board-2',
          count: 2,
          builtAt: 1700000000000,
          rebuiltAt: null,
          workspaceRoot: '/ws-a',
        },
      ],
    });
    pendingA[1]?.reject(new Error('late A failure'));
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    // Workspace B rows, tab meta, and sidebar events remain untouched.
    expect(root.textContent).toContain('ws-b-board');
    expect(root.textContent).not.toContain('ws-a-board');
    expect(
      root.querySelector('[data-tab-id="boards"]')?.getAttribute('aria-label'),
    ).toBe('Boards, 1 board');
    expect(boardsEvents).toEqual([
      { count: 1, error: false, workspaceRoot: '/ws-b' },
    ]);
  });
});
