import { TestBed } from '@angular/core/testing';
import { MessageDispatchService } from './chat-store/message-dispatch.service';
import { ChildTabCloseBlocker } from './child-tab-close-blocker.service';
import { ComposerDraftStore } from './composer-draft.store';

describe('ChildTabCloseBlocker', () => {
  let blocker: ChildTabCloseBlocker;
  const hasPendingPermissionForTab = jest.fn();
  const get = jest.fn();

  beforeEach(() => {
    hasPendingPermissionForTab.mockReset().mockReturnValue(false);
    get.mockReset();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MessageDispatchService,
          useValue: { hasPendingPermissionForTab },
        },
        { provide: ComposerDraftStore, useValue: { get } },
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
