/**
 * KnowledgeLibraryPaneComponent — the version 1 journey, rendered.
 *
 * The pane is driven by a stubbed `KnowledgeStateService`, so the suite checks
 * what the user sees and which state method a click reaches, not the RPC
 * plumbing (that is `knowledge-state.service.spec.ts`).
 */
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import { signal } from '@angular/core';
import type {
  KnowledgeBaseEntry,
  KnowledgeImportedMemoryWire,
  KnowledgeProgressPayload,
  KnowledgeReviewDocument,
  KnowledgeSourceEntry,
} from '@ptah-extension/shared';

import {
  KnowledgeStateService,
  type KnowledgeExportReceipt,
  type KnowledgeImportReceipt,
  type KnowledgeMemoryAction,
  type KnowledgeMemoryReviewReceipt,
} from '../services/knowledge-state.service';
import { KnowledgeLibraryPaneComponent } from './knowledge-library-pane.component';

const baseEntry = (
  overrides: Partial<KnowledgeBaseEntry> = {},
): KnowledgeBaseEntry => ({
  id: 'b1',
  name: 'Product handbook',
  description: null,
  sourceCount: 1,
  documentCount: 12,
  chunkCount: 140,
  conceptCount: 8,
  lastPreparedAt: null,
  createdAt: 1,
  ...overrides,
});

const sourceEntry = (
  overrides: Partial<KnowledgeSourceEntry> = {},
): KnowledgeSourceEntry => ({
  id: 's1',
  baseId: 'b1',
  kind: 'markdown-folder',
  title: 'Handbook',
  rootPath: '/tmp/fixture/handbook',
  imported: false,
  importing: false,
  sourceUrl: null,
  capturedDate: '2026-01-02',
  revision: null,
  enabled: true,
  syncState: 'idle',
  lastError: null,
  lastSyncedAt: null,
  documentCount: 12,
  chunkCount: 140,
  ...overrides,
});

const reviewDoc = (
  overrides: Partial<KnowledgeReviewDocument> = {},
): KnowledgeReviewDocument => ({
  id: 'd1',
  relativePath: 'docs/intro.md',
  title: 'Introduction',
  qualityStatus: 'pass',
  qualityReason: null,
  origin: 'user-authored',
  language: 'en',
  chunkCount: 4,
  duplicateOfDocumentId: null,
  containmentRatio: null,
  redactedSecretCount: 0,
  hiddenCharacterCount: 0,
  decision: null,
  preview: 'A short extract.',
  ...overrides,
});

const heldMemory = (
  overrides: Partial<KnowledgeImportedMemoryWire> = {},
): KnowledgeImportedMemoryWire => ({
  id: 'm1',
  tier: 'core',
  kind: 'preference',
  subject: 'Commit style',
  content: 'Use short subjects.\n  Wrap the body.',
  request: null,
  investigated: null,
  learned: null,
  completed: null,
  nextSteps: null,
  concepts: [],
  files: [],
  passages: ['Use short subjects.', 'Wrap the body.'],
  ...overrides,
});

/** A stub with the same signal surface the pane reads. */
function makeStateStub() {
  const bases = signal<readonly KnowledgeBaseEntry[]>([]);
  const selectedBaseId = signal<string | null>(null);
  const sources = signal<readonly KnowledgeSourceEntry[]>([]);
  const reviewSourceId = signal<string | null>(null);
  const reviewDocuments = signal<readonly KnowledgeReviewDocument[]>([]);
  const progress = signal<KnowledgeProgressPayload | null>(null);
  const progressLabel = signal<string | null>(null);
  const error = signal<string | null>(null);

  return {
    bases,
    basesState: signal<'idle' | 'loading' | 'ready' | 'error'>('ready'),
    selectedBaseId,
    selectedBase: signal<KnowledgeBaseEntry | null>(null),
    sources,
    sourcesState: signal<'idle' | 'loading' | 'ready' | 'error'>('ready'),
    reviewSourceId,
    reviewDocuments,
    reviewState: signal<'idle' | 'loading' | 'ready' | 'error'>('idle'),
    reviewRejectedCount: signal(0),
    reviewFlaggedCount: signal(0),
    reviewPendingChunkCount: signal(0),
    progress,
    progressLabel,
    busySourceId: signal<string | null>(null),
    error,
    commitReceipt: signal<Record<string, unknown> | null>(null),
    deletionReceipt: signal<Record<string, unknown> | null>(null),
    exportReceipt: signal<KnowledgeExportReceipt | null>(null),
    importReceipt: signal<KnowledgeImportReceipt | null>(null),
    exportBusy: signal(false),
    importBusy: signal(false),
    hasWorkspace: signal(true),
    includeMemories: signal(false),
    importedMemories: signal<readonly KnowledgeImportedMemoryWire[]>([]),
    importedMemoriesTotal: signal(0),
    memoryAction: signal<KnowledgeMemoryAction | null>(null),
    memoryReviewReceipt: signal<KnowledgeMemoryReviewReceipt | null>(null),
    setIncludeMemories: jest.fn(),
    refreshImportedMemories: jest.fn().mockResolvedValue(undefined),
    acceptImportedMemories: jest.fn().mockResolvedValue(undefined),
    acceptAllImportedMemories: jest.fn().mockResolvedValue(undefined),
    discardImportedMemory: jest.fn().mockResolvedValue(undefined),
    discardAllImportedMemories: jest.fn().mockResolvedValue(undefined),
    boundBaseId: signal<string | null>(null),
    bindingEnabled: signal(false),
    disclosureAckAt: signal<number | null>(null),
    excludedCount: signal(0),
    keptCount: signal(0),
    refreshBases: jest.fn().mockResolvedValue(undefined),
    refreshBinding: jest.fn().mockResolvedValue(undefined),
    startWatching: jest.fn(),
    stopWatching: jest.fn(),
    refreshSources: jest.fn().mockResolvedValue(undefined),
    createBase: jest.fn().mockResolvedValue(undefined),
    selectBase: jest.fn().mockResolvedValue(undefined),
    exportBase: jest.fn().mockResolvedValue(undefined),
    importBase: jest.fn().mockResolvedValue(undefined),
    addSource: jest.fn().mockResolvedValue(undefined),
    prepareSource: jest.fn().mockResolvedValue(undefined),
    cancelPrepare: jest.fn().mockResolvedValue(undefined),
    deleteSource: jest.fn().mockResolvedValue(undefined),
    openReview: jest.fn().mockResolvedValue(undefined),
    closeReview: jest.fn(),
    setDecision: jest.fn().mockResolvedValue(undefined),
    commitSource: jest.fn().mockResolvedValue(undefined),
    dismissError: jest.fn(),
    dismissReceipts: jest.fn(),
  };
}

type StateStub = ReturnType<typeof makeStateStub>;

describe('KnowledgeLibraryPaneComponent', () => {
  let state: StateStub;
  let fixture: ComponentFixture<KnowledgeLibraryPaneComponent>;

  function render(): HTMLElement {
    fixture = TestBed.createComponent(KnowledgeLibraryPaneComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function query<T extends Element = HTMLElement>(testId: string): T | null {
    return (fixture.nativeElement as HTMLElement).querySelector<T>(
      `[data-testid="${testId}"]`,
    );
  }

  /** The visible text of an element, with the template's line breaks folded. */
  function text(testId: string): string {
    return (query(testId)?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  beforeEach(() => {
    state = makeStateStub();
    TestBed.configureTestingModule({
      imports: [KnowledgeLibraryPaneComponent],
      providers: [{ provide: KnowledgeStateService, useValue: state }],
    });
  });

  it('reads the bases, the project binding and the held memories on init', () => {
    render();

    expect(state.refreshBases).toHaveBeenCalledTimes(1);
    expect(state.refreshBinding).toHaveBeenCalledTimes(1);
    expect(state.refreshImportedMemories).toHaveBeenCalledTimes(1);
  });

  it('starts the source watch on init and stops it on destroy', () => {
    const fixture = TestBed.createComponent(KnowledgeLibraryPaneComponent);
    fixture.detectChanges();
    expect(state.startWatching).toHaveBeenCalledTimes(1);
    expect(state.stopWatching).not.toHaveBeenCalled();

    fixture.destroy();

    expect(state.stopWatching).toHaveBeenCalledTimes(1);
  });

  it('says preparation stays on this machine', () => {
    const host = render();

    expect(host.textContent).toContain('prepared on this machine');
  });

  it('explains an empty library instead of showing a blank pane', () => {
    const host = render();

    expect(host.textContent).toContain('No knowledge base yet');
    // With no base selected the sources section stays out of the way.
    expect(query('knowledge-add-source-form')).toBeNull();
  });

  it('creates a base from the form and clears the field', () => {
    render();
    const input = query<HTMLInputElement>('knowledge-new-base-name');
    if (input === null) throw new Error('name field missing');
    input.value = '  Handbook  ';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    query<HTMLButtonElement>('knowledge-create-base')?.click();
    fixture.detectChanges();

    expect(state.createBase).toHaveBeenCalledWith('  Handbook  ');
    expect(query<HTMLInputElement>('knowledge-new-base-name')?.value).toBe('');
  });

  it('does not create a base from an empty name', () => {
    render();

    const button = query<HTMLButtonElement>('knowledge-create-base');
    expect(button?.disabled).toBe(true);
    button?.click();

    expect(state.createBase).not.toHaveBeenCalled();
  });

  it('shows each base as a chip and selects the clicked one', () => {
    state.bases.set([baseEntry(), baseEntry({ id: 'b2', name: 'Payments' })]);
    state.selectedBaseId.set('b1');
    state.selectedBase.set(baseEntry());
    render();

    expect(query('knowledge-base-chip-b1')?.getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(query('knowledge-base-counts')?.textContent).toContain(
      '12 documents',
    );

    query<HTMLButtonElement>('knowledge-base-chip-b2')?.click();

    expect(state.selectBase).toHaveBeenCalledWith('b2');
  });

  it('says how many documents a count leaves out, so it adds up to the receipt', () => {
    const counted = baseEntry({ documentCount: 40, excludedDocumentCount: 1 });
    state.bases.set([counted]);
    state.selectedBaseId.set('b1');
    state.selectedBase.set(counted);
    render();

    expect(query('knowledge-base-counts')?.textContent).toContain(
      '40 documents (1 excluded)',
    );
  });

  it('marks the base that is on for this project', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    state.boundBaseId.set('b1');
    state.bindingEnabled.set(true);
    const host = render();

    expect(host.textContent).toContain('On for this project');
  });

  it('adds a source with the chosen kind, name and folder', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    render();

    const kind = query<HTMLSelectElement>('knowledge-new-source-kind');
    const title = query<HTMLInputElement>('knowledge-new-source-title');
    const path = query<HTMLInputElement>('knowledge-new-source-path');
    if (!kind || !title || !path) throw new Error('add-source form missing');
    kind.value = 'local-repo';
    kind.dispatchEvent(new Event('change'));
    title.value = 'App';
    title.dispatchEvent(new Event('input'));
    path.value = '/tmp/fixture/app';
    path.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    query<HTMLButtonElement>('knowledge-add-source')?.click();

    expect(state.addSource).toHaveBeenCalledWith({
      kind: 'local-repo',
      title: 'App',
      rootPath: '/tmp/fixture/app',
      capturedDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
  });

  it('keeps Add source disabled until a name and a folder are given', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    render();

    expect(query<HTMLButtonElement>('knowledge-add-source')?.disabled).toBe(
      true,
    );

    const title = query<HTMLInputElement>('knowledge-new-source-title');
    if (title === null) throw new Error('title field missing');
    title.value = 'App';
    title.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    // A name alone is not enough: there is nothing to read without a folder.
    expect(query<HTMLButtonElement>('knowledge-add-source')?.disabled).toBe(
      true,
    );
  });

  it('offers the three version 1 source kinds', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    render();

    const options = Array.from(
      query<HTMLSelectElement>('knowledge-new-source-kind')?.options ?? [],
    ).map((option) => option.value);
    expect(options).toEqual(['markdown-folder', 'html-folder', 'local-repo']);
  });

  it('shows a source row with its folder, counts and state', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    state.sources.set([
      sourceEntry({ syncState: 'ready', revision: 'abcdef1234567' }),
    ]);
    render();

    const row = query('knowledge-source-row-s1');
    expect(row?.textContent).toContain('Handbook');
    expect(row?.textContent).toContain('/tmp/fixture/handbook');
    expect(row?.textContent).toContain('Stored');
    expect(row?.textContent).toContain('Markdown folder');
    // The revision is shortened, as a commit is everywhere else in Ptah.
    expect(row?.textContent).toContain('abcdef12');
  });

  it('shows the error of a failed source', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    state.sources.set([
      sourceEntry({
        syncState: 'error',
        lastError: 'The folder is unreadable',
      }),
    ]);
    const host = render();

    expect(host.textContent).toContain('The folder is unreadable');
    expect(host.textContent).toContain('Failed');
  });

  it('starts a prepare run from the row', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    state.sources.set([sourceEntry()]);
    render();

    query<HTMLButtonElement>('knowledge-prepare-s1')?.click();

    expect(state.prepareSource).toHaveBeenCalledWith('s1', false);
  });

  it.each([
    ['idle', false],
    ['running', false],
    ['ready', true],
    ['review', true],
    ['error', true],
  ] as const)(
    'restarts a %s source: %s, and labels the button to match',
    (syncState, restart) => {
      state.bases.set([baseEntry()]);
      state.selectedBaseId.set('b1');
      state.sources.set([sourceEntry({ syncState })]);
      render();

      const button = query<HTMLButtonElement>('knowledge-prepare-s1');
      expect(button?.textContent?.trim()).toBe(
        restart ? 'Prepare again' : 'Prepare',
      );
      button?.click();

      // Without a restart the host skips every finished stage, so changed and
      // new files would never be read.
      expect(state.prepareSource).toHaveBeenCalledWith('s1', restart);
    },
  );

  it('offers Stop only while a run is going', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    state.sources.set([sourceEntry()]);
    render();
    expect(query('knowledge-cancel-s1')).toBeNull();

    state.sources.set([sourceEntry({ syncState: 'running' })]);
    fixture.detectChanges();
    query<HTMLButtonElement>('knowledge-cancel-s1')?.click();

    expect(state.cancelPrepare).toHaveBeenCalledWith('s1');
  });

  it.each([
    ['a source that is still being imported', true, true, false],
    ['an imported source that is being stored', true, false, true],
    ['a source with a folder', false, false, true],
  ])(
    'offers Stop only for a run it can end: %s',
    (_what, imported, importing, stop) => {
      state.selectedBaseId.set('b1');
      state.sources.set([
        sourceEntry({ syncState: 'running', imported, importing }),
      ]);
      render();

      expect(query('knowledge-source-row-s1')).not.toBeNull();
      expect(query('knowledge-cancel-s1') !== null).toBe(stop);
      expect(query('knowledge-review-s1')).toBeNull();
    },
  );

  it('offers Review only once the run is waiting for it', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    state.sources.set([sourceEntry()]);
    render();
    expect(query('knowledge-review-s1')).toBeNull();

    state.sources.set([sourceEntry({ syncState: 'review' })]);
    fixture.detectChanges();
    expect(query('knowledge-source-row-s1')?.textContent).toContain(
      'Waiting for your review',
    );
    query<HTMLButtonElement>('knowledge-review-s1')?.click();

    expect(state.openReview).toHaveBeenCalledWith('s1', 'b1');
  });

  it('offers Review and no Prepare for an imported source', () => {
    state.selectedBaseId.set('b1');
    state.sources.set([
      sourceEntry({
        syncState: 'review',
        imported: true,
        lastError: 'Storing failed: no model',
      }),
    ]);
    render();

    expect(query('knowledge-prepare-s1')).toBeNull();
    expect(text('knowledge-source-row-s1')).toContain(
      'Storing failed: no model',
    );
    query<HTMLButtonElement>('knowledge-review-s1')?.click();
    expect(state.openReview).toHaveBeenCalledWith('s1', 'b1');
  });

  it('disables Delete while the import of a source still runs', () => {
    state.selectedBaseId.set('b1');
    state.sources.set([
      sourceEntry({
        syncState: 'running',
        imported: true,
        importing: true,
      }),
    ]);
    render();

    expect(query<HTMLButtonElement>('knowledge-delete-s1')?.disabled).toBe(
      true,
    );
  });

  it('does not ask or delete when an importing source is deleted', () => {
    state.selectedBaseId.set('b1');
    state.sources.set([
      sourceEntry({ syncState: 'running', imported: true, importing: true }),
    ]);
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    render();
    const pane = fixture.componentInstance as unknown as {
      onDeleteSource(source: KnowledgeSourceEntry): void;
    };

    pane.onDeleteSource(state.sources()[0]);

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(state.deleteSource).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('keeps Delete for a source that no import is running', () => {
    state.selectedBaseId.set('b1');
    state.sources.set([sourceEntry({ imported: true })]);
    render();

    expect(query<HTMLButtonElement>('knowledge-delete-s1')?.disabled).toBe(
      false,
    );
  });

  it('shows the live progress bar and the file in flight', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    state.progressLabel.set('Reading text — 3 of 10');
    state.progress.set({
      runId: 'r1',
      sourceId: 's1',
      baseId: 'b1',
      stage: 'extract',
      done: 3,
      total: 10,
      current: 'docs/intro.md',
      at: 1,
    });
    render();

    const progress = query('knowledge-progress');
    expect(progress?.textContent).toContain('Reading text — 3 of 10');
    expect(progress?.textContent).toContain('docs/intro.md');
  });

  it('hides the progress bar when nothing is running', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    render();

    expect(query('knowledge-progress')).toBeNull();
  });

  it('confirms before deleting a source and reports what went', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    state.sources.set([sourceEntry()]);
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);
    render();

    query<HTMLButtonElement>('knowledge-delete-s1')?.click();
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringContaining('everything Ptah derived from it'),
    );
    expect(state.deleteSource).not.toHaveBeenCalled();

    confirmSpy.mockReturnValue(true);
    query<HTMLButtonElement>('knowledge-delete-s1')?.click();
    expect(state.deleteSource).toHaveBeenCalledWith('s1');

    confirmSpy.mockRestore();
  });

  it('renders the review and forwards a verdict', () => {
    state.bases.set([baseEntry()]);
    state.selectedBaseId.set('b1');
    state.sources.set([sourceEntry({ syncState: 'review' })]);
    state.reviewSourceId.set('s1');
    state.reviewDocuments.set([reviewDoc()]);
    state.keptCount.set(1);
    render();

    expect(query('knowledge-review-section')).not.toBeNull();
    query<HTMLButtonElement>('knowledge-review-exclude-d1')?.click();

    expect(state.setDecision).toHaveBeenCalledWith('d1', 'exclude');
  });

  it('stores the kept documents and names the count on the button', () => {
    state.reviewSourceId.set('s1');
    state.reviewDocuments.set([reviewDoc(), reviewDoc({ id: 'd2' })]);
    state.keptCount.set(2);
    render();

    const commit = query<HTMLButtonElement>('knowledge-commit');
    expect(commit?.textContent).toContain('Store 2 kept documents');
    commit?.click();

    expect(state.commitSource).toHaveBeenCalledTimes(1);
  });

  it('cannot store when everything is excluded', () => {
    state.reviewSourceId.set('s1');
    state.reviewDocuments.set([reviewDoc({ decision: 'exclude' })]);
    state.keptCount.set(0);
    state.excludedCount.set(1);
    const host = render();

    expect(query<HTMLButtonElement>('knowledge-commit')?.disabled).toBe(true);
    expect(host.textContent).toContain('1 excluded so far');
  });

  it('closes the review on demand', () => {
    state.reviewSourceId.set('s1');
    state.reviewDocuments.set([reviewDoc()]);
    render();

    query<HTMLButtonElement>('knowledge-close-review')?.click();

    expect(state.closeReview).toHaveBeenCalledTimes(1);
  });

  it('shows and dismisses an error', () => {
    state.error.set('The folder is unreadable');
    render();

    expect(query('knowledge-error')?.textContent).toContain(
      'The folder is unreadable',
    );
    (
      (fixture.nativeElement as HTMLElement).querySelector(
        'ptah-alert button',
      ) as HTMLButtonElement
    ).click();

    expect(state.dismissError).toHaveBeenCalledTimes(1);
  });

  it('reports what a commit stored', () => {
    state.commitReceipt.set({
      sourceTitle: 'Handbook',
      storedDocumentCount: 4,
      storedChunkCount: 52,
      conceptCount: 7,
      excludedDocumentCount: 1,
    });
    render();

    const receipt = query('knowledge-commit-receipt');
    expect(receipt?.textContent).toContain('Stored 4 documents');
    expect(receipt?.textContent).toContain('52 passages');
    expect(receipt?.textContent).toContain('1 excluded');
  });

  it('reports the whole cascade a delete removed', () => {
    state.deletionReceipt.set({
      sourceTitle: 'Handbook',
      documentCount: 3,
      chunkCount: 40,
      conceptCount: 2,
      linkCount: 6,
      vectorCount: 40,
    });
    render();

    const receipt = query('knowledge-deletion-receipt');
    expect(receipt?.textContent).toContain('Deleted everything from Handbook');
    expect(receipt?.textContent).toContain('40 index');
  });

  describe('export and import', () => {
    function openBase(syncState: KnowledgeSourceEntry['syncState']): void {
      state.bases.set([baseEntry()]);
      state.selectedBaseId.set('b1');
      state.selectedBase.set(baseEntry());
      state.sources.set([sourceEntry({ syncState })]);
    }

    it('exports the selected base when a source is stored', () => {
      openBase('ready');
      render();

      const button = query<HTMLButtonElement>('knowledge-export-base');
      expect(button?.textContent).toContain('Export base');
      expect(button?.disabled).toBe(false);
      expect(query('knowledge-export-hint')).toBeNull();
      button?.click();

      expect(state.exportBase).toHaveBeenCalledTimes(1);
    });

    it('disables Export and says why while no source is stored', () => {
      openBase('review');
      render();

      const button = query<HTMLButtonElement>('knowledge-export-base');
      const hint = query('knowledge-export-hint');
      expect(button?.disabled).toBe(true);
      expect(hint?.textContent).toContain('Store at least one source');
      expect(button?.getAttribute('aria-describedby')).toBe(hint?.id);
    });

    it('gives no reason before the sources are read', () => {
      openBase('ready');
      state.sources.set([]);
      state.sourcesState.set('loading');
      render();

      expect(query<HTMLButtonElement>('knowledge-export-base')?.disabled).toBe(
        true,
      );
      expect(query('knowledge-export-hint')).toBeNull();
    });

    it('offers Import with no base yet, and does not submit the form', () => {
      render();

      expect(query('knowledge-export-base')).toBeNull();
      query<HTMLButtonElement>('knowledge-import-base')?.click();

      expect(state.importBase).toHaveBeenCalledTimes(1);
      expect(state.createBase).not.toHaveBeenCalled();
    });

    it('blocks both buttons and marks the busy one', () => {
      openBase('ready');
      state.importBusy.set(true);
      render();

      const exportButton = query<HTMLButtonElement>('knowledge-export-base');
      const importButton = query<HTMLButtonElement>('knowledge-import-base');
      expect(exportButton?.disabled).toBe(true);
      expect(exportButton?.getAttribute('aria-busy')).toBeNull();
      expect(importButton?.disabled).toBe(true);
      expect(importButton?.getAttribute('aria-busy')).toBe('true');
    });

    it('says what the file holds', () => {
      render();

      expect(query('knowledge-exchange-note')?.textContent).toContain(
        'not the search vectors',
      );
    });

    it('reports what an export wrote', () => {
      state.exportReceipt.set({
        fileName: 'handbook.json',
        sourceCount: 1,
        documentCount: 4,
        memoryCount: 0,
      });
      render();

      expect(
        query('knowledge-export-receipt')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      ).toBe('Exported 1 source and 4 documents to handbook.json.');
    });

    it('reports an import and what is left to do', () => {
      state.importReceipt.set({
        baseName: 'Handbook',
        sourceCount: 2,
        documentCount: 1,
        droppedLinkCount: 0,
        renamed: false,
        memoriesImported: 0,
        memoryDuplicateCount: 0,
        memoryImportIncomplete: false,
      });
      render();

      const text = (
        query('knowledge-import-receipt')?.textContent ?? ''
      ).replace(/\s+/g, ' ');
      expect(text).toContain('Imported Handbook: 2 sources, 1 document.');
      expect(text).toContain('Nothing is searchable until you do.');
      expect(text).not.toContain('already in use');
      expect(text).not.toContain('left out');
      expect(text).not.toContain('incomplete');
      expect(
        query('knowledge-import-receipt')?.closest('.alert-success'),
      ).toBeTruthy();
    });

    it('warns that retrying an incomplete memory import creates another base', () => {
      state.importReceipt.set({
        baseName: 'Handbook',
        sourceCount: 1,
        documentCount: 2,
        droppedLinkCount: 0,
        renamed: false,
        memoriesImported: 1,
        memoryDuplicateCount: 2,
        memoryImportIncomplete: true,
      });
      render();

      const receipt = text('knowledge-import-receipt');
      expect(
        query('knowledge-import-receipt')?.closest('.alert-warning'),
      ).toBeTruthy();
      expect(receipt).toContain('Imported Handbook: 1 source, 2 documents.');
      expect(receipt).toContain('The memory import is incomplete.');
      expect(receipt).toContain(
        'Importing this file again creates another base.',
      );
      expect(receipt).toContain('1 memory is held for review');
      expect(receipt).toContain('2 already existed.');
    });

    it('adds the rename and the dropped links to the import receipt', () => {
      state.importReceipt.set({
        baseName: 'Handbook (2)',
        sourceCount: 1,
        documentCount: 1,
        droppedLinkCount: 3,
        renamed: true,
        memoriesImported: 0,
        memoryDuplicateCount: 0,
        memoryImportIncomplete: false,
      });
      render();

      const text = (
        query('knowledge-import-receipt')?.textContent ?? ''
      ).replace(/\s+/g, ' ');
      expect(text).toContain('The name was already in use');
      expect(text).toContain(
        '3 links did not match any passage and were left out.',
      );
    });

    it('offers memories unchecked, with the privacy hint', () => {
      openBase('ready');
      render();

      const box = query<HTMLInputElement>('knowledge-export-include-memories');
      const hint = query('knowledge-export-memories-hint');
      if (box === null) throw new Error('memory checkbox missing');
      expect(box.checked).toBe(false);
      expect(box.closest('label')?.textContent?.trim()).toBe(
        'Include my memories from this workspace',
      );
      expect(box.getAttribute('aria-describedby')).toBe(hint?.id);
      expect(hint?.textContent).toContain('private notes');
      expect(hint?.textContent).not.toContain('No workspace is open');

      box.click();

      expect(state.setIncludeMemories).toHaveBeenCalledWith(true);
    });

    it('says which memories are meant when no workspace is open', () => {
      openBase('ready');
      state.hasWorkspace.set(false);
      render();

      expect(query('knowledge-export-memories-hint')?.textContent).toContain(
        'No workspace is open',
      );
    });

    it('adds the memories to the export receipt', () => {
      state.exportReceipt.set({
        fileName: 'handbook.json',
        sourceCount: 1,
        documentCount: 4,
        memoryCount: 3,
      });
      render();

      expect(text('knowledge-export-receipt')).toBe(
        'Exported 1 source, 4 documents and 3 memories to handbook.json.',
      );
    });

    it.each([
      [
        3,
        '3 memories are held for review and are not active until you accept them.',
      ],
      [1, '1 memory is held for review and is not active until you accept it.'],
    ])('says that %i imported memories are held', (count, expected) => {
      state.importReceipt.set({
        baseName: 'Handbook',
        sourceCount: 1,
        documentCount: 1,
        droppedLinkCount: 0,
        renamed: false,
        memoriesImported: count,
        memoryDuplicateCount: 2,
        memoryImportIncomplete: false,
      });
      render();

      expect(text('knowledge-import-receipt')).toContain(expected);
      expect(text('knowledge-import-receipt')).toContain('2 already existed.');
    });
  });

  describe('imported memories', () => {
    function hold(memories: readonly KnowledgeImportedMemoryWire[]): void {
      state.importedMemories.set(memories);
      state.importedMemoriesTotal.set(memories.length);
    }

    it('shows no panel while nothing is held', () => {
      render();

      expect(query('knowledge-imported-memories')).toBeNull();
    });

    it('shows the badges, the full content and every passage', () => {
      const content = `First line\n  second line\n${'long '.repeat(400)}end`;
      hold([heldMemory({ content })]);
      render();

      const row = query('knowledge-imported-memory-m1');
      expect(row?.querySelector('summary')?.textContent).toContain('core');
      expect(row?.querySelector('summary')?.textContent).toContain(
        'preference',
      );
      expect(row?.querySelector('summary')?.textContent).toContain(
        'Commit style',
      );
      expect(query('knowledge-memory-content-m1')?.textContent).toBe(content);
      expect(
        Array.from(
          query('knowledge-memory-passages-m1')?.querySelectorAll('li') ?? [],
          (item) => item.textContent,
        ),
      ).toEqual(['Use short subjects.', 'Wrap the body.']);
      expect(query('knowledge-imported-memories-truncated')).toBeNull();
    });

    it('shows every other stored field under its label, before the passages', () => {
      hold([
        heldMemory({
          request: 'Asked text',
          investigated: 'Investigated text',
          learned: 'Learned line\n  <img src=x>',
          completed: 'Completed text',
          nextSteps: 'Next text',
          concepts: ['billing', 'seats, plans'],
          files: ['src/a.ts', 'src/b.ts'],
        }),
      ]);
      const host = render();

      const fields = Array.from(
        host.querySelectorAll('[data-testid^="knowledge-memory-field-"]'),
      );
      expect(
        fields.map((field) => [
          field.getAttribute('data-testid'),
          field.querySelector('dt')?.textContent?.trim(),
          Array.from(field.querySelectorAll('dd'), (dd) => dd.textContent),
        ]),
      ).toEqual([
        ['knowledge-memory-field-request-m1', 'Request', ['Asked text']],
        [
          'knowledge-memory-field-investigated-m1',
          'Investigated',
          ['Investigated text'],
        ],
        [
          'knowledge-memory-field-learned-m1',
          'Learned',
          ['Learned line\n  <img src=x>'],
        ],
        [
          'knowledge-memory-field-completed-m1',
          'Completed',
          ['Completed text'],
        ],
        ['knowledge-memory-field-nextSteps-m1', 'Next steps', ['Next text']],
        [
          'knowledge-memory-field-concepts-m1',
          'Concepts',
          ['billing', 'seats, plans'],
        ],
        ['knowledge-memory-field-files-m1', 'Files', ['src/a.ts', 'src/b.ts']],
      ]);
      expect(host.querySelector('img')).toBeNull();
      const order = Array.from(
        host.querySelectorAll('details [data-testid]'),
        (element) => element.getAttribute('data-testid'),
      );
      expect(order[0]).toBe('knowledge-memory-content-m1');
      expect(order.at(-1)).toBe('knowledge-memory-passages-m1');
    });

    it('shows nothing for an empty field', () => {
      hold([heldMemory({ request: '', learned: 'Learned text', files: [''] })]);
      const host = render();

      expect(
        Array.from(
          host.querySelectorAll('[data-testid^="knowledge-memory-field-"]'),
          (field) => field.getAttribute('data-testid'),
        ),
      ).toEqual(['knowledge-memory-field-learned-m1']);
    });

    it('shows imported markup as text', () => {
      hold([heldMemory({ content: '<img src=x>' })]);
      const host = render();

      expect(query('knowledge-memory-content-m1')?.textContent).toBe(
        '<img src=x>',
      );
      expect(host.querySelector('img')).toBeNull();
    });

    it('names a memory without a subject by its content', () => {
      hold([heldMemory({ subject: null, content: 'Use tabs.' })]);
      render();

      expect(
        query('knowledge-accept-memory-m1')?.getAttribute('aria-label'),
      ).toBe('Accept: Use tabs.');
    });

    describe('hidden characters', () => {
      /** Tag characters, zero-width characters and bidi controls. */
      const RAW_HIDDEN =
        /[\u{E0000}-\u{E007F}\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/u;

      it('shows them as markers in every text and warns on the closed row', () => {
        hold([
          heldMemory({
            subject: 'Commit\u200B style',
            content: 'Use tabs.\u{E0049}\u{E0067}\u{E006E}',
            request: 'request\u202E',
            investigated: 'investigated\u202E',
            learned: 'learned\u202E',
            completed: 'completed\u202E',
            nextSteps: 'next\u202E',
            concepts: ['billing', 'seats\u2066'],
            files: ['src/a.ts', 'src/\u202Eb.ts'],
            passages: ['Use tabs.', 'Passage\u{E0049}'],
          }),
        ]);
        const host = render();

        expect(query('knowledge-memory-content-m1')?.textContent).toBe(
          'Use tabs.⟦U+E0049⟧⟦U+E0067⟧⟦U+E006E⟧',
        );
        expect(
          Array.from(host.querySelectorAll('dd'), (dd) => dd.textContent),
        ).toEqual([
          'request⟦U+202E⟧',
          'investigated⟦U+202E⟧',
          'learned⟦U+202E⟧',
          'completed⟦U+202E⟧',
          'next⟦U+202E⟧',
          'billing',
          'seats⟦U+2066⟧',
          'src/a.ts',
          'src/⟦U+202E⟧b.ts',
        ]);
        expect(text('knowledge-memory-passages-m1')).toContain(
          'Passage⟦U+E0049⟧',
        );
        const row = query('knowledge-imported-memory-m1');
        const summary = row?.querySelector('summary');
        expect(summary?.textContent).toContain('Commit⟦U+200B⟧ style');
        expect(
          query('knowledge-accept-memory-m1')?.getAttribute('aria-label'),
        ).toBe('Accept: Commit⟦U+200B⟧ style');
        expect(host.innerHTML).not.toMatch(RAW_HIDDEN);

        // Accept works on a closed row, so the warning is in its summary.
        expect(row?.querySelector('details')?.open).toBe(false);
        expect(summary?.contains(query('knowledge-memory-hidden-m1'))).toBe(
          true,
        );
        expect(text('knowledge-memory-hidden-m1')).toBe(
          'Hidden characters shown as ⟦U+…⟧ (12)',
        );
      });

      it('warns only on the memory that has them', () => {
        hold([
          heldMemory(),
          heldMemory({ id: 'm2', passages: ['Passage\u{E0049}'] }),
        ]);
        render();

        expect(query('knowledge-memory-hidden-m1')).toBeNull();
        expect(text('knowledge-memory-hidden-m2')).toContain('(1)');
      });

      it('lists a field made only of a hidden character', () => {
        // U+FEFF counts as white space for trim(); U+200B does not.
        hold([heldMemory({ learned: '\uFEFF', concepts: ['\u200B'] })]);
        render();

        expect(
          query('knowledge-memory-field-learned-m1')?.querySelector('dd')
            ?.textContent,
        ).toBe('⟦U+FEFF⟧');
        expect(
          query('knowledge-memory-field-concepts-m1')?.querySelector('dd')
            ?.textContent,
        ).toBe('⟦U+200B⟧');
      });

      it('does not cut a marker in a title made from the content', () => {
        hold([
          heldMemory({
            subject: null,
            content: `${'a'.repeat(59)}\u{E0049}\u{E0067}`,
          }),
        ]);
        render();

        expect(
          query('knowledge-accept-memory-m1')?.getAttribute('aria-label'),
        ).toBe(`Accept: ${'a'.repeat(59)}⟦U+E0049⟧…`);
      });
    });

    it('accepts and discards one row, and accepts all', () => {
      hold([heldMemory(), heldMemory({ id: 'm2' })]);
      render();
      expect(state.acceptImportedMemories).not.toHaveBeenCalled();

      query<HTMLButtonElement>('knowledge-accept-memory-m1')?.click();
      query<HTMLButtonElement>('knowledge-discard-memory-m2')?.click();
      query<HTMLButtonElement>('knowledge-accept-all-memories')?.click();

      expect(state.acceptImportedMemories).toHaveBeenCalledWith(['m1']);
      expect(state.discardImportedMemory).toHaveBeenCalledWith('m2');
      expect(state.acceptAllImportedMemories).toHaveBeenCalledTimes(1);
    });

    it('discards all only on a second, separate click', () => {
      hold([heldMemory(), heldMemory({ id: 'm2' })]);
      render();
      const button = query<HTMLButtonElement>('knowledge-discard-all-memories');

      button?.click();
      fixture.detectChanges();
      expect(state.discardAllImportedMemories).not.toHaveBeenCalled();
      expect(button?.textContent).toContain('Confirm: discard 2 memories');
      expect(text('knowledge-discard-all-prompt')).toContain(
        'cannot be undone',
      );

      // The second half of a double-click does not confirm.
      button?.dispatchEvent(new MouseEvent('click', { detail: 2 }));
      expect(state.discardAllImportedMemories).not.toHaveBeenCalled();

      button?.click();
      expect(state.discardAllImportedMemories).toHaveBeenCalledTimes(1);
    });

    it('asks again after Cancel or after the list changed', () => {
      hold([heldMemory()]);
      render();
      const button = query<HTMLButtonElement>('knowledge-discard-all-memories');

      button?.click();
      fixture.detectChanges();
      query<HTMLButtonElement>('knowledge-discard-all-cancel')?.click();
      fixture.detectChanges();
      expect(button?.textContent?.trim()).toBe('Discard all');

      button?.click();
      hold([heldMemory(), heldMemory({ id: 'm2' })]);
      fixture.detectChanges();
      expect(button?.textContent?.trim()).toBe('Discard all');
      expect(state.discardAllImportedMemories).not.toHaveBeenCalled();
    });

    it('blocks every action while one runs and marks that one', () => {
      hold([heldMemory()]);
      state.memoryAction.set({ kind: 'accept', memoryId: 'm1' });
      render();

      const accept = query<HTMLButtonElement>('knowledge-accept-memory-m1');
      const discard = query<HTMLButtonElement>('knowledge-discard-memory-m1');
      expect(accept?.disabled).toBe(true);
      expect(accept?.getAttribute('aria-busy')).toBe('true');
      expect(discard?.disabled).toBe(true);
      expect(discard?.getAttribute('aria-busy')).toBeNull();
      expect(
        query<HTMLButtonElement>('knowledge-accept-all-memories')?.disabled,
      ).toBe(true);
    });

    it('says when the list is cut', () => {
      hold([heldMemory()]);
      state.importedMemoriesTotal.set(140);
      render();

      expect(text('knowledge-imported-memories-truncated')).toContain(
        'Showing the first 1 of 140.',
      );
    });

    it('announces the result of a review action', () => {
      state.memoryReviewReceipt.set({ kind: 'discard', count: 1 });
      render();

      expect(text('knowledge-memory-review-receipt')).toBe(
        'Discarded 1 memory.',
      );
    });
  });
});
