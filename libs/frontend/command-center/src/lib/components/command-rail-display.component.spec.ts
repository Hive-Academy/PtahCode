import { Component, input, output, signal } from '@angular/core';
import { DeferBlockBehavior, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { DisplayPanelComponent } from '@ptah-extension/chat-ui/display-panel';
import type { DisplayFileItem, DisplaySurface } from '@ptah-extension/chat-ui';
import {
  ArtifactStore,
  DisplayDockState,
  DisplayWindowSync,
} from '@ptah-extension/chat';
import { TabManagerService } from '@ptah-extension/chat-state';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import type { ArtifactRecord } from '@ptah-extension/shared';
import {
  CommandRailDisplayComponent,
  railDisplayCards,
  railDisplayKeys,
  type RailBindingKind,
} from './command-rail-display.component';

@Component({
  selector: 'ptah-display-panel',
  standalone: true,
  template: '',
})
class StubDisplayPanelComponent {
  public readonly surfaces = input<readonly DisplaySurface[]>([]);
  public readonly artifacts = input<readonly unknown[]>([]);
  public readonly files = input<readonly DisplayFileItem[]>([]);
  public readonly open = input(true);
  public readonly fullscreenArtifactId = input<string | null>(null);
  public readonly selectedKey = input<string | null>(null);
  public readonly scrollToSelectedOnMount = input(false);
  public readonly pinned = input(false);
  public readonly viewStates = input<ReadonlyMap<string, unknown>>(new Map());
  public readonly selectedKeyChange = output<string>();
  public readonly viewStateChange = output<unknown>();
  public readonly fullscreenChange = output<boolean>();
  public readonly openExternal = output<string>();
  public readonly retryArtifacts = output<void>();
}

const NOW = Date.parse('2026-10-20T12:10:00.000Z');

function surface(
  key: string,
  seq: { created?: number; updated?: number; title?: string | null } = {},
): DisplaySurface {
  return {
    key,
    title: seq.title === undefined ? null : seq.title,
    createdSeq: seq.created ?? 0,
    updatedSeq: seq.updated ?? seq.created ?? 0,
  } as unknown as DisplaySurface;
}

function artifact(
  id: string,
  sessionId: string,
  extra: Partial<ArtifactRecord> = {},
): ArtifactRecord {
  const artifactId = id.padEnd(16, 'x');
  return {
    id: artifactId,
    title: id,
    revision: 1,
    sessionId,
    viewerUrl: `ptah-artifact://${artifactId}/index.html`,
    createdAt: '2026-10-20T12:00:00.000Z',
    ...extra,
  };
}

function file(kind: DisplayFileItem['kind'], title: string): DisplayFileItem {
  return {
    kind,
    key: `file:${title}`,
    path: `/root/${title}`,
    title,
    readStatus: 'unread',
  };
}

describe('railDisplayCards / railDisplayKeys', () => {
  const dock = {
    surfaces: [
      surface('id:old', { created: 1, updated: 1, title: 'Old chart' }),
      surface('id:updated', { created: 2, updated: 5 }),
      surface('id:tie-a', { created: 3, updated: 4, title: 'Tie A' }),
      surface('id:tie-b', { created: 4, updated: 4, title: 'Tie B' }),
    ],
    files: [
      file('markdown-file', 'notes.md'),
      file('image-file', 'photo.png'),
      file('pdf-file', 'paper.pdf'),
      file('html-file', 'page.html'),
      file('text-file', 'data.json'),
      file('video-file', 'clip.mp4'),
    ],
  };
  const artifacts = [
    artifact('older', 's', { createdAt: '2026-10-20T11:00:00.000Z' }),
    artifact('broken', 's', { createdAt: 'not a date', revision: 9 }),
    artifact('rev1', 's', {
      createdAt: '2026-10-20T12:00:00.000Z',
      revision: 1,
    }),
    artifact('rev2', 's', {
      createdAt: '2026-10-20T12:00:00.000Z',
      revision: 2,
    }),
  ];

  it('orders surfaces, then artifacts, then files, each newest first', () => {
    const titles = railDisplayCards(dock, artifacts, NOW).map(
      (card) => card.title,
    );
    expect(titles).toEqual([
      'Display', // updatedSeq 5
      'Tie B', // updatedSeq 4, createdSeq 4
      'Tie A',
      'Old chart',
      'rev2', // same time, higher revision
      'rev1',
      'older',
      'broken', // unparsable dates sort last
      'clip.mp4', // reverse insertion order
      'data.json',
      'page.html',
      'paper.pdf',
      'photo.png',
      'notes.md',
    ]);
  });

  it('writes kind meta in sentence case and the artifact time only when parseable', () => {
    const cards = railDisplayCards(dock, artifacts, NOW);
    const meta = new Map(cards.map((card) => [card.title, card.meta]));
    expect(meta.get('Old chart')).toBe('Display');
    expect(meta.get('rev2')).toMatch(/^Artifact, \S/);
    expect(meta.get('broken')).toBe('Artifact');
    expect(meta.get('notes.md')).toBe('Markdown file');
    expect(meta.get('photo.png')).toBe('Image');
    expect(meta.get('paper.pdf')).toBe('PDF');
    expect(meta.get('page.html')).toBe('HTML file');
    expect(meta.get('data.json')).toBe('File');
    expect(meta.get('clip.mp4')).toBe('File');
    expect(cards.map((card) => card.icon).slice(-6)).toEqual([
      'file',
      'file',
      'html',
      'pdf',
      'image',
      'markdown',
    ]);
  });

  it('returns the same identity list the cards use', () => {
    expect(railDisplayKeys(dock, artifacts)).toEqual(
      railDisplayCards(dock, artifacts, NOW).map((card) => card.key),
    );
    expect(railDisplayKeys(dock, artifacts)).toContain(
      `artifact:${artifacts[0].id}`,
    );
  });

  it('marks exactly the keys missing from the seen set as new', () => {
    const small = {
      surfaces: [surface('a'), surface('b'), surface('c')],
      files: [],
    };
    const cards = railDisplayCards(small, [], NOW, new Set(['a', 'c']));
    expect(cards.filter((card) => card.isNew).map((card) => card.key)).toEqual([
      'b',
    ]);
    expect(railDisplayCards(small, [], NOW).some((card) => card.isNew)).toBe(
      false,
    );
  });
});

describe('CommandRailDisplayComponent', () => {
  let dock: DisplayDockState;
  let store: ArtifactStore;
  const call = jest.fn();
  const displayWindow = {
    detached: signal(false),
    error: signal<string | null>(null),
    focus: jest.fn(async () => undefined),
  };

  function mount(
    desktop = false,
    bindingKind: RailBindingKind = 'tab',
    client?: Partial<
      Pick<VSCodeService, 'openExternalLinkFallback' | 'isAvailableRemotely'>
    >,
  ) {
    dock = new DisplayDockState();
    TestBed.configureTestingModule({
      imports: [CommandRailDisplayComponent],
      deferBlockBehavior: DeferBlockBehavior.Playthrough,
      providers: [
        // The real store, so the card list comes from its cross-bucket lookup.
        { provide: TabManagerService, useValue: { activeTabId: signal(null) } },
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: DisplayWindowSync, useValue: displayWindow },
        {
          provide: VSCodeService,
          useValue: {
            isElectron: desktop,
            isAvailableRemotely: () => true,
            ...client,
          },
        },
      ],
    });
    TestBed.overrideComponent(CommandRailDisplayComponent, {
      remove: { imports: [DisplayPanelComponent] },
      add: { imports: [StubDisplayPanelComponent] },
    });
    store = TestBed.inject(ArtifactStore);
    const fixture = TestBed.createComponent(CommandRailDisplayComponent);
    fixture.componentRef.setInput('dock', dock);
    fixture.componentRef.setInput(
      'tabId',
      bindingKind === 'tab' ? 'tab-1' : null,
    );
    fixture.componentRef.setInput('bindingKind', bindingKind);
    fixture.componentRef.setInput('now', NOW);
    return fixture;
  }

  async function settle(
    fixture: ReturnType<typeof mount>,
  ): Promise<StubDisplayPanelComponent | null> {
    for (let round = 0; round < 3; round += 1) {
      fixture.detectChanges();
      await fixture.whenStable();
    }
    return (
      fixture.debugElement.query(By.directive(StubDisplayPanelComponent))
        ?.componentInstance ?? null
    );
  }

  function root(fixture: ReturnType<typeof mount>): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function cardButtons(fixture: ReturnType<typeof mount>): HTMLButtonElement[] {
    return Array.from(
      root(fixture).querySelectorAll<HTMLButtonElement>(
        '[data-testid="rail-display-card"]',
      ),
    );
  }

  function buttonNamed(fixture: ReturnType<typeof mount>, name: string) {
    return Array.from(root(fixture).querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === name,
    );
  }

  afterEach(() => {
    jest.clearAllMocks();
    displayWindow.detached.set(false);
    displayWindow.error.set(null);
    TestBed.resetTestingModule();
  });

  it('shows the empty state with direction when the tab has nothing to display', async () => {
    const fixture = mount();
    expect(await settle(fixture)).toBeNull();
    expect(
      root(fixture).querySelector('[data-testid="rail-display-empty"]')
        ?.textContent,
    ).toContain(
      'Nothing displayed yet. Tables, charts and files the agent shows appear',
    );
    const empty = root(fixture).querySelector(
      '[data-testid="rail-display-empty"]',
    );
    expect(empty?.tagName.toLowerCase()).toBe('ptah-state-panel');
    expect(
      empty?.querySelector('[data-testid="state-panel-icon"]'),
    ).not.toBeNull();
    expect(empty?.querySelector('[data-density="compact"]')).not.toBeNull();
  });

  it.each<RailBindingKind>(['subagent', 'lane'])(
    'shows the worker empty state for a %s binding',
    async (kind) => {
      const fixture = mount(true, kind);
      dock.setSurfaces('tab-1', {
        surfaces: [surface('id:chart')],
        statuses: new Map(),
      });
      await settle(fixture);
      expect(
        root(fixture).querySelector('[data-testid="rail-display-worker-empty"]')
          ?.textContent,
      ).toContain('This agent has not shown anything.');
      expect(
        root(fixture).querySelector(
          'ptah-state-panel[data-testid="rail-display-worker-empty"] [data-testid="state-panel-icon"]',
        ),
      ).not.toBeNull();
      expect(cardButtons(fixture)).toHaveLength(0);
      const emitted = jest.fn();
      fixture.componentInstance.showOrchestrator.subscribe(emitted);
      buttonNamed(fixture, 'Show orchestrator')?.click();
      expect(emitted).toHaveBeenCalledTimes(1);
    },
  );

  it('shows the worker empty state for a not-started worker and the plain one otherwise', async () => {
    const fixture = mount(true, 'none');
    fixture.componentRef.setInput('noneReason', 'not-started');
    await settle(fixture);
    expect(
      root(fixture).querySelector('[data-testid="rail-display-worker-empty"]'),
    ).not.toBeNull();
    fixture.componentRef.setInput('noneReason', 'no-session');
    await settle(fixture);
    expect(
      root(fixture).querySelector('[data-testid="rail-display-worker-empty"]'),
    ).toBeNull();
    expect(
      root(fixture).querySelector('[data-testid="rail-display-empty"]'),
    ).not.toBeNull();
  });

  it('lists only the target tab surfaces from the shared dock', async () => {
    const fixture = mount();
    dock.setSurfaces('tab-1', {
      surfaces: [surface('id:chart', { title: 'Chart' })],
      statuses: new Map(),
    });
    dock.setSurfaces('tab-2', {
      surfaces: [surface('id:other')],
      statuses: new Map(),
    });
    const panel = await settle(fixture);
    expect(
      cardButtons(fixture).map((button) =>
        button
          .querySelector('[data-testid="rail-display-card-title"]')
          ?.textContent?.trim(),
      ),
    ).toEqual(['Chart']);
    expect(panel?.surfaces()).toHaveLength(1);
  });

  it('shows the inline panel on a client that cannot open the Display window', async () => {
    const fixture = mount(true, 'tab', { isAvailableRemotely: () => false });
    dock.openFile('tab-1', {
      kind: 'image-file',
      path: '/root/photo.png',
      workspaceRoot: '/root',
      title: 'photo.png',
    });
    await settle(fixture);
    expect(buttonNamed(fixture, 'Open Display window')).toBeUndefined();
    expect(await settle(fixture)).not.toBeNull();
  });

  it('shows cards and the Open Display window button but no inline panel on Electron', async () => {
    const fixture = mount(true);
    dock.openFile('tab-1', {
      kind: 'image-file',
      path: '/root/photo.png',
      workspaceRoot: '/root',
      title: 'photo.png',
    });
    expect(await settle(fixture)).toBeNull();
    expect(cardButtons(fixture)).toHaveLength(1);
    const open = buttonNamed(fixture, 'Open Display window');
    expect(open).toBeDefined();
    expect(open?.querySelector('lucide-angular')).not.toBeNull();
    const previous = dock.windowRequest()?.sequence ?? 0;
    open?.click();
    expect(dock.windowRequest()).toEqual({
      tabId: 'tab-1',
      focus: true,
      sequence: previous + 1,
    });
  });

  it('selects the item in the dock and opens the window when a card is activated on Electron', async () => {
    const fixture = mount(true);
    dock.setSurfaces('tab-1', {
      surfaces: [
        surface('id:a', { created: 1 }),
        surface('id:b', { created: 2 }),
      ],
      statuses: new Map(),
    });
    await settle(fixture);
    const previous = dock.windowRequest()?.sequence ?? 0;
    cardButtons(fixture)[1].click(); // id:a (older, second)
    await settle(fixture);
    expect(dock.tab('tab-1').selection).toEqual({
      kind: 'surface',
      surfaceKey: 'id:a',
    });
    expect(dock.windowRequest()?.sequence).toBe(previous + 1);
    expect(
      cardButtons(fixture).map((button) => button.getAttribute('aria-current')),
    ).toEqual([null, 'true']);
  });

  it.each([false, true])(
    'routes remote links with artifacts:openLink available=%s',
    async (available) => {
      const openExternalLinkFallback = jest.fn((url: string) => {
        if (available) return false;
        window.open(url, '_blank', 'noopener,noreferrer');
        return true;
      });
      const fixture = mount(false, 'tab', { openExternalLinkFallback });
      dock.setSurfaces('tab-1', {
        surfaces: [surface('id:chart')],
        statuses: new Map(),
      });
      const panel = await settle(fixture);
      if (available)
        call.mockResolvedValueOnce({ success: true, data: { opened: true } });
      const open = jest.spyOn(window, 'open').mockImplementation(() => null);
      const url = 'https://example.com';
      try {
        panel?.openExternal.emit(url);
        expect(openExternalLinkFallback).toHaveBeenCalledWith(url);
        if (available) {
          expect(call).toHaveBeenCalledWith('artifacts:openLink', { url });
          expect(open).not.toHaveBeenCalled();
        } else {
          expect(open).toHaveBeenCalledWith(
            url,
            '_blank',
            'noopener,noreferrer',
          );
          expect(call).not.toHaveBeenCalledWith(
            'artifacts:openLink',
            expect.anything(),
          );
        }
      } finally {
        open.mockRestore();
      }
    },
  );

  it('keeps the inline panel below the cards on other hosts and selects through it', async () => {
    const fixture = mount();
    dock.openFile('tab-1', {
      kind: 'markdown-file',
      path: '/root/report.md',
      workspaceRoot: '/root',
      title: 'report.md',
    });
    const panel = await settle(fixture);
    expect(cardButtons(fixture)).toHaveLength(1);
    expect(buttonNamed(fixture, 'Open Display window')).toBeUndefined();
    expect(panel?.files()).toHaveLength(1);
    const key = panel?.files()[0].key;
    if (!key) throw new Error('missing file key');
    panel?.selectedKeyChange.emit(key);
    expect(dock.tab('tab-1').selection).toEqual({ kind: 'file', fileKey: key });
  });

  it('shows the New chip exactly on keys missing from seenKeys', async () => {
    const fixture = mount(true);
    dock.setSurfaces('tab-1', {
      surfaces: [
        surface('a', { created: 3 }),
        surface('b', { created: 2 }),
        surface('c', { created: 1 }),
      ],
      statuses: new Map(),
    });
    fixture.componentRef.setInput('seenKeys', new Set(['a', 'c']));
    await settle(fixture);
    expect(
      cardButtons(fixture).map(
        (button) =>
          button.querySelector('[data-testid="rail-display-card-new"]') !==
          null,
      ),
    ).toEqual([false, true, false]);
    expect(
      root(fixture)
        .querySelector('[data-testid="rail-display-new-count"]')
        ?.textContent?.trim(),
    ).toBe('1 new since you last looked');
  });

  it('keeps the cards and says the window is open when the Display is detached', async () => {
    const fixture = mount(true);
    displayWindow.detached.set(true);
    dock.setSurfaces('tab-1', {
      surfaces: [surface('id:chart')],
      statuses: new Map(),
    });
    await settle(fixture);
    expect(root(fixture).textContent).toContain('The Display window is open.');
    expect(
      root(fixture).querySelector(
        '[data-testid="rail-display-detached"][role="status"] ptah-state-panel',
      ),
    ).not.toBeNull();
    expect(cardButtons(fixture)).toHaveLength(1);
  });

  it('shows window errors as an alert row at the top', async () => {
    const fixture = mount(true);
    displayWindow.error.set('The Display window failed to open.');
    await settle(fixture);
    expect(
      root(fixture).querySelector('[role="alert"]')?.textContent,
    ).toContain('The Display window failed to open.');
    expect(
      root(fixture).querySelector(
        'ptah-alert[data-testid="rail-display-errors"]',
      ),
    ).not.toBeNull();
  });

  // Regression: the rail read only `records()[tabId]`, so an artifact published
  // under another tab id (a resumed session) showed "not loaded in this tab".
  it('lists the selected artifact held in another tab bucket', async () => {
    const fixture = mount();
    const foreign = artifact('foreign', 'registry-tab');
    store.upsert(foreign);
    store.upsert(artifact('unrelated', 'other-tab'));
    dock.openArtifact('tab-1', foreign.id);
    const panel = await settle(fixture);
    expect(panel?.artifacts()).toEqual([foreign]);
    expect(panel?.selectedKey()).toBe(`artifact:${foreign.id}`);
    const card = cardButtons(fixture)[0];
    expect(card.getAttribute('aria-current')).toBe('true');
    expect(
      card.querySelector('[data-testid="rail-display-card-meta"]')?.textContent,
    ).toMatch(/^Artifact, /);
  });

  it('reloads the tab artifacts when the panel asks to retry', async () => {
    call.mockResolvedValue({ success: true, data: { artifacts: [] } });
    const fixture = mount();
    store.upsert(artifact('own', 'tab-1'));
    const panel = await settle(fixture);
    panel?.retryArtifacts.emit();
    expect(call).toHaveBeenCalledWith('artifacts:list', { sessionId: 'tab-1' });
  });
});
