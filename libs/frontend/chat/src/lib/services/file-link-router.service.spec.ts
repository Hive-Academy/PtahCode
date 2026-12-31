/**
 * `FileLinkRouterService` — the one implementation behind `FILE_LINK_OPENER`
 * and `MARKDOWN_FILE_LINK_HANDLER`.
 *
 * The fixtures build REAL DOM, because the whole contract of `resolveContext`
 * is which ancestor wins: a marker an agent authored inside its own rendered
 * markdown must never be the match (TASK_2026_413 R8).
 *
 * `git-ui` is mocked at the module boundary and never imported by the
 * service under test any more (issue #1524: a chat or tool-call link is
 * routed to the display dock, never to the Git panel) — `mockOpenFile` is
 * asserted NOT called throughout, as the regression guard for that.
 */
import { TestBed } from '@angular/core/testing';
import { VSCodeService } from '@ptah-extension/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import {
  FileLinkRouterService,
  STANDALONE_FILE_DOCK_TAB_ID,
} from './file-link-router.service';
import { ChangeSetActionsService } from './change-set/change-set-actions.service';
import {
  DisplayDockRegistry,
  DisplayDockState,
} from './display-dock/display-dock.state';
import {
  DisplayWindowSync,
  type DisplayWindowSource,
} from './display-window/display-window-sync.service';

const mockOpenFile = jest.fn<
  void,
  [string, number | undefined, Record<string, unknown> | undefined]
>();
jest.mock('@ptah-extension/git-ui', () => {
  class ReviewNavigationService {
    openFile = mockOpenFile;
  }
  return { ReviewNavigationService };
});

/** Same boundary mock as `workspace-coordinator.service.spec.ts`. */
const mockRpcCall = jest.fn();
jest.mock('@ptah-extension/core', () => {
  const actual = jest.requireActual<Record<string, unknown>>(
    '@ptah-extension/core',
  );
  return { ...actual, rpcCall: (...args: unknown[]) => mockRpcCall(...args) };
});

describe('FileLinkRouterService', () => {
  let findTabByIdAcrossWorkspaces: jest.Mock;
  let isElectron: boolean;
  let hasDisplayWindow: boolean;
  const openLinkedFile = jest.fn(async () => undefined);
  const bindSource = jest.fn<() => void, [DisplayWindowSource]>(
    () => () => undefined,
  );

  function configure(workspaceRoot = 'D:/active'): FileLinkRouterService {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        FileLinkRouterService,
        {
          provide: VSCodeService,
          useValue: {
            get isElectron() {
              return isElectron;
            },
            isAvailableRemotely: () => hasDisplayWindow,
            config: () => ({ workspaceRoot }),
          },
        },
        {
          provide: TabManagerService,
          useValue: { findTabByIdAcrossWorkspaces, activeTabId: () => 'tab-1' },
        },
        { provide: DisplayWindowSync, useValue: { bindSource } },
        { provide: ChangeSetActionsService, useValue: { openLinkedFile } },
      ],
    });
    return TestBed.inject(FileLinkRouterService);
  }

  /** Registers a dock for `tabId` on the current TestBed and returns it. */
  function registerDock(tabId = 'tab-1'): DisplayDockState {
    const dock = new DisplayDockState();
    TestBed.inject(DisplayDockRegistry).register(tabId, dock);
    return dock;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockOpenFile.mockReset();
    isElectron = true;
    hasDisplayWindow = true;
    findTabByIdAcrossWorkspaces = jest.fn(() => null);
    mockRpcCall.mockResolvedValue({ success: true, data: { success: true } });
  });

  it.each([
    'notes.md',
    'photo.png',
    'report.pdf',
    'clip.mp4',
    'song.mp3',
    'page.html',
  ])('routes %s to the display dock when available', async (filePath) => {
    const router = configure();
    const dock = registerDock();
    await router.open({ path: filePath });
    expect(dock.tab('tab-1').files).toHaveLength(1);
    expect(dock.tab('tab-1').selection?.kind).toBe('file');
    expect(mockOpenFile).not.toHaveBeenCalled();
  });

  it('keeps the task root guard on a paired device', async () => {
    hasDisplayWindow = false;
    const router = configure();
    const task = {
      path: 'task.md',
      workspaceRoot: 'D:/task',
      requireRegisteredTaskRoot: true as const,
    };
    await router.open(task);
    expect(openLinkedFile).toHaveBeenCalledWith(
      expect.objectContaining(task),
      null,
    );
  });

  it('opens a link in the read-only file view where no Display window can open', async () => {
    hasDisplayWindow = false;
    const router = configure();
    const dock = registerDock();
    await router.open({ path: 'src/a.ts', line: 7 });
    expect(openLinkedFile).toHaveBeenCalledWith(
      {
        path: 'src/a.ts',
        line: 7,
        column: undefined,
        workspaceRoot: 'D:/active',
        documentPath: undefined,
      },
      null,
    );
    expect(dock.tab('tab-1').files).toEqual([]);
    expect(bindSource).not.toHaveBeenCalled();
  });

  it('routes an unsupported extension to the display dock, never to git review', async () => {
    const router = configure();
    const dock = registerDock();
    await router.open({ path: 'source.ts' });
    expect(dock.tab('tab-1').files).toMatchObject([{ kind: 'text-file' }]);
    expect(mockOpenFile).not.toHaveBeenCalled();
  });

  it('omits the line field when the link carries none', async () => {
    const router = configure();
    const dock = registerDock();
    await router.open({ path: 'source.ts' });
    expect(dock.tab('tab-1').files[0]).not.toHaveProperty('line');
  });

  it('routes a relative display file to the dock even without a root or document base', async () => {
    const router = configure('');
    const dock = registerDock();
    await router.open({ path: 'notes.md' });
    expect(dock.tab('tab-1').files).toHaveLength(1);
    expect(mockOpenFile).not.toHaveBeenCalled();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  /**
   * `<section data-ptah-file-links [markers]><markdown>…<a></markdown></section>`
   * — the shape an agent-output container plus ngx-markdown actually renders.
   */
  function renderAgentSurface(
    markers: Record<string, string>,
    innerHtml = '<p><a href="#">open</a></p>',
  ): HTMLAnchorElement {
    const surface = document.createElement('section');
    surface.setAttribute('data-ptah-file-links', '');
    for (const [name, value] of Object.entries(markers)) {
      surface.setAttribute(name, value);
    }
    const host = document.createElement('markdown');
    host.innerHTML = innerHtml;
    surface.appendChild(host);
    document.body.appendChild(surface);
    const anchor = host.querySelector('a');
    if (!anchor) throw new Error('fixture has no anchor');
    return anchor;
  }

  describe('context resolution', () => {
    it('resolves a background workspace root from the tab marker', async () => {
      findTabByIdAcrossWorkspaces.mockReturnValue({
        tab: { id: 'tab-bg' },
        workspacePath: 'D:/background-ws',
      });
      const router = configure();
      const dock = registerDock('tab-bg');
      const anchor = renderAgentSurface({ 'data-ptah-tab-id': 'tab-bg' });

      await router.open({ path: 'src/a.ts', line: 12, origin: anchor });

      expect(findTabByIdAcrossWorkspaces).toHaveBeenCalledWith('tab-bg');
      expect(dock.tab('tab-bg').files[0]).toMatchObject({
        workspaceRoot: 'D:/background-ws',
        documentPath: undefined,
      });
    });

    it('IGNORES a tab marker an agent authored inside the rendered markdown', async () => {
      const router = configure('D:/active');
      const dock = registerDock('tab-1');
      const anchor = renderAgentSurface(
        {},
        '<div data-ptah-tab-id="forged"><a href="#">open</a></div>',
      );

      await router.open({ path: 'src/a.ts', origin: anchor });

      expect(findTabByIdAcrossWorkspaces).not.toHaveBeenCalled();
      // The forged marker must not even pick which tab's dock opens.
      expect(dock.tab('tab-1').files[0]).toMatchObject({
        workspaceRoot: 'D:/active',
      });
    });

    it('IGNORES a forged document marker inside the rendered markdown', async () => {
      const router = configure('D:/active');
      const dock = registerDock('tab-1');
      const anchor = renderAgentSurface(
        {},
        '<div data-ptah-link-document="D:/elsewhere/x.md" data-ptah-link-root="D:/elsewhere"><a href="#">open</a></div>',
      );

      await router.open({ path: 'src/a.ts', origin: anchor });

      expect(dock.tab('tab-1').files[0]).toMatchObject({
        documentPath: undefined,
        workspaceRoot: 'D:/active',
      });
    });

    it('passes documentPath and root from a previewed-document context', async () => {
      const router = configure();
      const dock = registerDock('tab-1');
      const anchor = renderAgentSurface({
        'data-ptah-link-document': 'D:/ws/docs/readme.md',
        'data-ptah-link-root': 'D:/ws',
      });

      await router.open({ path: './sibling.md', origin: anchor });

      expect(dock.tab('tab-1').files[0]).toMatchObject({
        workspaceRoot: 'D:/ws',
        documentPath: 'D:/ws/docs/readme.md',
      });
    });

    it('falls back to the active workspace root with no origin at all', async () => {
      const router = configure('D:/active');
      const dock = registerDock('tab-1');

      await router.open({ path: 'src/a.ts' });

      expect(dock.tab('tab-1').files[0]).toMatchObject({
        workspaceRoot: 'D:/active',
      });
    });

    it('sends no root when the active workspace root is empty', async () => {
      const router = configure('');
      const dock = registerDock('tab-1');

      await router.open({ path: 'D:/abs/a.ts' });

      expect(dock.tab('tab-1').files[0]).toMatchObject({
        workspaceRoot: undefined,
      });
    });
  });

  describe('Electron branch', () => {
    it('routes guarded task documents to the Electron dock', async () => {
      const router = configure();
      const dock = registerDock('tab-1');
      const root = 'D:/tasks-worktree';
      const path = `${root}/.ptah/specs/TASK_A/context.md`;

      await router.open({
        path,
        workspaceRoot: root,
        requireRegisteredTaskRoot: true,
      });

      expect(mockRpcCall).not.toHaveBeenCalled();
      expect(dock.tab('tab-1').files).toMatchObject([
        {
          kind: 'markdown-file',
          path,
          workspaceRoot: root,
          requireRegisteredTaskRoot: true,
        },
      ]);
    });

    it('opens the file in the display dock, read-only, and never reveals the Git panel', async () => {
      const router = configure();
      const dock = registerDock('tab-1');

      await router.open({ path: 'src/a.ts', line: 12, column: 3 });

      expect(dock.tab('tab-1').files).toMatchObject([
        { kind: 'text-file', workspaceRoot: 'D:/active', line: 12 },
      ]);
      expect(mockOpenFile).not.toHaveBeenCalled();
    });

    it('opens in its own Display-window dock when no chat dock is registered (Tasks board)', async () => {
      const router = configure();

      await router.open({ path: 'docs/plan.md' });
      await router.open({ path: 'src/a.ts', line: 4 });

      expect(bindSource).toHaveBeenCalledTimes(1);
      const source = bindSource.mock.calls[0][0];
      expect(source.passive).toBe(true);
      expect(source.tabId()).toBe(STANDALONE_FILE_DOCK_TAB_ID);
      const state = source.dock.tab(STANDALONE_FILE_DOCK_TAB_ID);
      expect(state.open).toBe(true);
      expect(state.files).toMatchObject([
        { kind: 'markdown-file', workspaceRoot: 'D:/active' },
        { kind: 'text-file', line: 4 },
      ]);
      expect(source.dock.windowRequest()).toMatchObject({
        tabId: STANDALONE_FILE_DOCK_TAB_ID,
        focus: true,
      });
      expect(mockOpenFile).not.toHaveBeenCalled();
    });

    it('prefers a registered chat dock over its own dock', async () => {
      const router = configure();
      const dock = registerDock('tab-1');

      await router.open({ path: 'src/a.ts' });

      expect(dock.tab('tab-1').files).toHaveLength(1);
      expect(bindSource).not.toHaveBeenCalled();
    });

    it('uses a caller-resolved root over the tab root (task read from a worktree)', async () => {
      findTabByIdAcrossWorkspaces.mockReturnValue({
        tab: { id: 'tab-1' },
        workspacePath: 'D:/main',
      });
      const router = configure();
      const dock = registerDock('tab-1');
      const button = renderAgentSurface({ 'data-ptah-tab-id': 'tab-1' });

      await router.open({
        path: 'D:/wt/feature/.ptah/specs/TASK_A/context.md',
        workspaceRoot: 'D:/wt/feature',
        origin: button,
      });

      expect(dock.tab('tab-1').files[0]).toMatchObject({
        path: 'D:/wt/feature/.ptah/specs/TASK_A/context.md',
        workspaceRoot: 'D:/wt/feature',
      });
    });
  });

  describe('VS Code branch', () => {
    beforeEach(() => {
      isElectron = false;
    });

    it('calls file:open with line, column and the resolved root', async () => {
      findTabByIdAcrossWorkspaces.mockReturnValue({
        tab: { id: 'tab-1' },
        workspacePath: 'D:/ws-1',
      });
      const router = configure();
      const anchor = renderAgentSurface({ 'data-ptah-tab-id': 'tab-1' });

      await router.open({
        path: 'src/a.ts',
        line: 12,
        column: 3,
        origin: anchor,
      });

      expect(mockRpcCall).toHaveBeenCalledWith(expect.anything(), 'file:open', {
        path: 'src/a.ts',
        line: 12,
        column: 3,
        workspaceRoot: 'D:/ws-1',
      });
      expect(mockOpenFile).not.toHaveBeenCalled();
    });

    it('forwards guarded task Open and its explicit root to VS Code', async () => {
      const router = configure();
      const path = 'D:/wt/.ptah/specs/TASK_A/context.md';
      await router.open({
        path,
        workspaceRoot: 'D:/wt',
        requireRegisteredTaskRoot: true,
      });

      expect(mockRpcCall).toHaveBeenCalledWith(
        expect.anything(),
        'file:open',
        expect.objectContaining({
          path,
          workspaceRoot: 'D:/wt',
          requireRegisteredTaskRoot: true,
        }),
      );
    });

    it('rejects with the host reason when the RPC refuses the path', async () => {
      const errorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      mockRpcCall.mockResolvedValue({
        success: true,
        data: { success: false, error: 'Path is outside the workspace' },
      });
      const router = configure();

      await expect(router.open({ path: 'D:/other/a.ts' })).rejects.toThrow(
        'Path is outside the workspace',
      );
      errorSpy.mockRestore();
    });

    // L-6. Cancelling the host's confirmation is a choice, not a fault. The
    // typed `cancelled` flag is the whole detection — the message is display
    // copy and is deliberately never matched on.
    it('RESOLVES when the user cancelled the host confirmation', async () => {
      const errorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      mockRpcCall.mockResolvedValue({
        success: true,
        data: {
          success: false,
          cancelled: true,
          error: 'Opening that file was cancelled.',
        },
      });
      const router = configure();

      await expect(router.open({ path: 'src/a.ts' })).resolves.toBeUndefined();
      expect(errorSpy).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });

    // L-8. An envelope that transported fine but carried no payload (handler
    // unregistered, response-shape drift) is NOT an opened file. Success is
    // asserted positively so this reports a failure instead of a silent no-op.
    it('rejects when the transport succeeded but the host returned no payload', async () => {
      const errorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      mockRpcCall.mockResolvedValue({ success: true, data: undefined });
      const router = configure();

      await expect(router.open({ path: 'src/a.ts' })).rejects.toThrow(
        'Failed to open src/a.ts',
      );
      errorSpy.mockRestore();
    });
  });

  describe('VS Code branch with a caller-resolved root', () => {
    it('sends the caller root to file:open instead of the tab root', async () => {
      isElectron = false;
      findTabByIdAcrossWorkspaces.mockReturnValue({
        tab: { id: 'tab-1' },
        workspacePath: 'D:/main',
      });
      const router = configure();
      const anchor = renderAgentSurface({ 'data-ptah-tab-id': 'tab-1' });

      await router.open({
        path: 'D:/wt/a.md',
        workspaceRoot: 'D:/wt',
        origin: anchor,
      });

      expect(mockRpcCall).toHaveBeenCalledWith(expect.anything(), 'file:open', {
        path: 'D:/wt/a.md',
        line: undefined,
        column: undefined,
        workspaceRoot: 'D:/wt',
      });
    });
  });

  describe('MarkdownFileLinkHandler', () => {
    it('forwards the anchor as the origin', async () => {
      findTabByIdAcrossWorkspaces.mockReturnValue({
        tab: { id: 'tab-2' },
        workspacePath: 'D:/ws-2',
      });
      const router = configure();
      const dock = registerDock('tab-2');
      const anchor = renderAgentSurface({ 'data-ptah-tab-id': 'tab-2' });

      await router.handleMarkdownFileLink(
        { path: 'src/a.ts', line: 4, column: 2 },
        anchor,
      );

      expect(dock.tab('tab-2').files[0]).toMatchObject({
        workspaceRoot: 'D:/ws-2',
        documentPath: undefined,
      });
    });

    it('never lets a markdown link target choose the root', async () => {
      findTabByIdAcrossWorkspaces.mockReturnValue({
        tab: { id: 'tab-2' },
        workspacePath: 'D:/ws-2',
      });
      const router = configure();
      const dock = registerDock('tab-2');
      const anchor = renderAgentSurface({ 'data-ptah-tab-id': 'tab-2' });
      const forged = { path: 'src/a.ts', workspaceRoot: 'C:/elsewhere' };

      await router.handleMarkdownFileLink(forged, anchor);

      expect(dock.tab('tab-2').files[0]).toMatchObject({
        workspaceRoot: 'D:/ws-2',
      });
    });
  });
});
