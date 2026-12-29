import { TestBed } from '@angular/core/testing';
import { TabManagerService } from '@ptah-extension/chat-state';
import { MessageDispatchService } from './chat-store/message-dispatch.service';
import { ChildTabCloseBlocker } from './child-tab-close-blocker.service';
import { ComposerDraftStore } from './composer-draft.store';

describe('ChildTabCloseBlocker', () => {
  let blocker: ChildTabCloseBlocker;
  const hasPendingPermissionForTab = jest.fn();
  const get = jest.fn();
  const findTabByIdAcrossWorkspaces = jest.fn();
  const isTabStreaming = jest.fn();

  beforeEach(() => {
    hasPendingPermissionForTab.mockReset().mockReturnValue(false);
    get.mockReset();
    findTabByIdAcrossWorkspaces.mockReset().mockReturnValue(null);
    isTabStreaming.mockReset().mockReturnValue(false);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MessageDispatchService,
          useValue: { hasPendingPermissionForTab },
        },
        { provide: ComposerDraftStore, useValue: { get } },
        {
          provide: TabManagerService,
          useValue: { findTabByIdAcrossWorkspaces, isTabStreaming },
        },
      ],
    });
    blocker = TestBed.inject(ChildTabCloseBlocker);
  });
  afterEach(() => TestBed.resetTestingModule());

  it('prioritizes a pending permission prompt over a draft', () => {
    hasPendingPermissionForTab.mockReturnValue(true);
    get.mockReturnValue({ text: 'hello', files: [], images: [] });

    expect(blocker.blockerOf('a')).toBe('permission-prompt');
    expect(hasPendingPermissionForTab).toHaveBeenCalledWith('a');
    expect(get).not.toHaveBeenCalled();
  });

  const openTab = (status: string, currentMessageId: string | null = null) =>
    findTabByIdAcrossWorkspaces.mockReturnValue({
      tab: { status, streamingState: { currentMessageId } },
    });

  it.each([
    ['a streaming status', 'streaming', null, false],
    ['an unsettled tree', 'loaded', 'msg-1', false],
    ['the spinner set', 'loaded', null, true],
  ] as const)('reports live-turn for %s', (_name, status, id, spinner) => {
    openTab(status, id);
    isTabStreaming.mockReturnValue(spinner);

    expect(blocker.blockerOf('a')).toBe('live-turn');
    expect(findTabByIdAcrossWorkspaces).toHaveBeenCalledWith('a');
  });

  it('reports unsent input when a streaming tab also has a draft', () => {
    openTab('streaming');
    get.mockReturnValue({ text: 'hello', files: [], images: [] });

    expect(blocker.blockerOf('a')).toBe('unsent-input');
  });

  it('prioritizes a pending permission prompt over a live turn', () => {
    hasPendingPermissionForTab.mockReturnValue(true);
    openTab('streaming');

    expect(blocker.blockerOf('a')).toBe('permission-prompt');
  });

  it('checks the draft for an unknown tab id', () => {
    isTabStreaming.mockReturnValue(true);
    get.mockReturnValue({ text: 'hello', files: [], images: [] });

    expect(blocker.blockerOf('a')).toBe('unsent-input');
  });

  it.each([
    ['text', { text: 'hello' }],
    ['whitespace only', { text: '  ' }],
    ['files only', { files: [{}] }],
    ['images only', { images: [{}] }],
  ] as const)('blocks a draft with %s', (_name, changes) => {
    get.mockReturnValue({ text: '', files: [], images: [], ...changes });

    expect(blocker.blockerOf('a')).toBe('unsent-input');
    expect(get).toHaveBeenCalledWith('a');
  });

  it('allows an empty draft', () => {
    get.mockReturnValue({ text: '', files: [], images: [] });
    expect(blocker.blockerOf('a')).toBeNull();
  });

  it('allows a tab without a draft entry', () => {
    expect(blocker.blockerOf('a')).toBeNull();
  });
});
