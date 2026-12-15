import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TabManagerService } from '@ptah-extension/chat-state';
import {
  AppStateManager,
  ClaudeRpcService,
  ElectronLayoutService,
  FILE_LINK_OPENER,
  LoggingService,
  RpcResult,
  VSCodeService,
  rpcCall,
} from '@ptah-extension/core';
import { TasksChangedFeed } from '@ptah-extension/tasks-ui/presentation';
import type {
  ChatSessionSummary,
  SessionTaskLinkResolution,
  SessionGetOrganizationResult,
  SessionOrganizationSummary,
  SessionTaskLinkSummary,
  TaskDigest,
  TaskDigestDocument,
  TasksListFolderEntriesResult,
} from '@ptah-extension/shared';
import { ChatStore } from '../../../services/chat.store';
import { SessionOrganizationCache } from '../../../services/session-organization/session-organization-cache.store';
import {
  documentExcerpt,
  SessionTaskReader,
  taskDocumentPath,
  WORKTREE_REFRESH_MS,
} from './session-task-reader';

describe('task document helpers', () => {
  it('strips immediately closed front matter and preserves its body', () => {
    expect(documentExcerpt('---\n---\nFirst line\nSecond line')).toBe('First line\nSecond line');
    expect(documentExcerpt('---\nnot closed\n\nBody\n---\nTail')).toContain('Body');
    expect(documentExcerpt('---\nBody text\n---\nTail')).toContain('Body text');
  });

  it('limits excerpts to 12 lines and 1500 characters', () => {
    const lines = Array.from({ length: 13 }, (_, index) => `Line ${index + 1}`);
    expect(documentExcerpt(lines.join('\n'))).toBe(`${lines.slice(0, 12).join('\n')}…`);
    expect(documentExcerpt('x'.repeat(1501))).toBe(`${'x'.repeat(1500)}…`);
  });

  it('builds the document path with the root\'s own separator', () => {
    expect(taskDocumentPath('C:\\repo\\wt\\', 'TASK_A', 'context.md'))
      .toBe('C:\\repo\\wt\\.ptah\\specs\\TASK_A\\context.md');
    expect(taskDocumentPath('C:/repo/wt/', 'TASK_A', 'context.md'))
      .toBe('C:/repo/wt/.ptah/specs/TASK_A/context.md');
    expect(taskDocumentPath('/home/u/wt', 'TASK_A', 'task.md'))
      .toBe('/home/u/wt/.ptah/specs/TASK_A/task.md');
  });

});

jest.mock('@ptah-extension/core', () => {
  const actual = jest.requireActual('@ptah-extension/core');
  return { ...actual, rpcCall: jest.fn() };
});

function digestDocument(name: string, openable = true): TaskDigestDocument {
  return {
    name, openable, kind: 'other', group: name, revision: 0, latest: true,
    readable: null, extraction: 'none', size: 100, mtime: 100,
  };
}

function digestFor(taskId: string, overrides: Partial<TaskDigest> = {}): TaskDigest {
  return {
    task: {
      id: taskId, folderName: taskId, title: taskId, status: 'backlog', type: null,
      dependsOn: [], labels: [], duplicates: [], relatesTo: [], created: null, updated: null,
      frontmatterValid: true, validationIssues: [],
    },
    truncated: false,
    truncatedReasons: [],
    entryCount: 3,
    lastModified: null,
    documents: [digestDocument('task.md'), digestDocument('context.md'), digestDocument('implementation-plan.md')],
    counts: {
      carrier: 1, handoff: 0, requirements: 1, design: 0, plan: 1,
      batches: 0, decisions: 0, reviews: 0, reports: 0, other: 0,
    },
    ...overrides,
  };
}

type Response = Awaited<ReturnType<typeof rpcCall>>;

function ok(data: object): Response {
  return { success: true, data };
}

function markdown(taskId: string, file: string, state = 'ready', content = 'Document'): Response {
  return ok({ taskId, file, state, content });
}

function organization(
  overrides: Partial<SessionOrganizationSummary> = {},
): SessionOrganizationSummary {
  return {
    priority: 'normal',
    status: 'active',
    pinned: false,
    worktreePath: null,
    branch: null,
    parentSessionId: null,
    forkOfSessionId: null,
    startedBy: 'user',
    origin: 'chat',
    tasks: [],
    prLinks: [],
    childCount: 0,
    updatedAt: null,
    todos: null,
    ...overrides,
  };
}

type OrganizationRead = RpcResult<SessionGetOrganizationResult>;

function okRead(summary: SessionOrganizationSummary): OrganizationRead {
  return new RpcResult<SessionGetOrganizationResult>(true, {
    ok: true,
    organization: summary,
  });
}

function notFoundRead(): OrganizationRead {
  return new RpcResult<SessionGetOrganizationResult>(true, {
    ok: false,
    reason: 'session-not-found',
    message: 'not found',
  });
}

/** Let the queued cache read, its awaited RPC result and the code after run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

describe('SessionTaskReader workspace identity', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('drops an old root response and opens only the new root task folder', async () => {
    const workspace = signal('C:/first');
    const link = {
      taskId: 'TASK_1',
      role: 'primary',
      source: 'user',
      createdAt: 1,
      missing: false,
    };
    const sessions = signal([
      { id: 'session-1', organization: { tasks: [link] } },
    ]);
    const open = jest.fn().mockResolvedValue(undefined);
    const reads: Array<(result: Awaited<ReturnType<typeof rpcCall>>) => void> = [];
    const rpc = jest.mocked(rpcCall);
    rpc.mockImplementation(
      () =>
        new Promise((resolve) => {
          reads.push(resolve);
        }),
    );
    TestBed.configureTestingModule({
      providers: [
        SessionTaskReader,
        { provide: ChatStore, useValue: { organizationAvailable: () => true, sessions } },
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        { provide: LoggingService, useValue: { warn: jest.fn(), error: jest.fn() } },
        {
          provide: TabManagerService,
          useValue: {
            findTabByIdAcrossWorkspaces: () => ({
              tab: { claudeSessionId: 'session-1' },
              workspacePath: workspace(),
            }),
          },
        },
        { provide: AppStateManager, useValue: { workspaceInfo: () => ({ path: workspace() }) } },
        { provide: ElectronLayoutService, useValue: { workspaceFolders: () => [] } },
        { provide: VSCodeService, useValue: {} },
        { provide: TasksChangedFeed, useValue: { changes: () => null } },
        { provide: FILE_LINK_OPENER, useValue: { open } },
      ],
    });
    const reader = TestBed.inject(SessionTaskReader);
    reader.bind(signal('tab-1'));
    TestBed.tick();
    expect(reads).toHaveLength(1);

    reads[0]({
      success: true,
      data: { digest: digestFor('TASK_1', { entryCount: 41 }) },
    });
    await Promise.resolve();
    expect(reader.state()?.data?.digest?.entryCount).toBe(41);
    reader.retry();
    expect(reads).toHaveLength(2);

    workspace.set('C:/second');
    expect(reader.state()?.status).toBe('loading');
    await reader.openDocument('task.md');
    expect(open).not.toHaveBeenCalled();
    TestBed.tick();
    reads[1]({
      success: true,
      data: { digest: digestFor('TASK_1', { entryCount: 41 }) },
    });
    await Promise.resolve();
    TestBed.tick();
    expect(reader.state()?.data?.task).toBeNull();
    expect(reads).toHaveLength(3);

    reads[2]({
      success: true,
      data: { digest: digestFor('TASK_1', { entryCount: 42 }) },
    });
    await Promise.resolve();
    expect(reader.state()?.data?.digest?.entryCount).toBe(42);
    const opening = reader.openDocument('task.md');
    expect(rpc).toHaveBeenLastCalledWith(expect.anything(), 'tasks:readFolderMarkdown', {
      workspaceRoot: 'C:/second', taskId: 'TASK_1', file: 'task.md',
      requireRegisteredTaskRoot: true,
    });
    reads[3](markdown('TASK_1', 'task.md'));
    await opening;
    expect(open).toHaveBeenCalledWith({
      path: 'C:/second/.ptah/specs/TASK_1/task.md',
      workspaceRoot: 'C:/second',
      requireRegisteredTaskRoot: true,
      origin: undefined,
    });
  });
});

describe('SessionTaskReader organization cache', () => {
  const TASK_A: SessionTaskLinkSummary = {
    taskId: 'TASK_A',
    role: 'primary',
    source: 'user',
    createdAt: 1,
    missing: false,
  };
  const TASK_B: SessionTaskLinkSummary = {
    taskId: 'TASK_B',
    role: 'primary',
    source: 'user',
    createdAt: 2,
    missing: false,
  };

  let sessions: WritableSignal<readonly ChatSessionSummary[]>;
  let cacheReads: jest.Mock;
  let cache: SessionOrganizationCache;
  let reader: SessionTaskReader;

  beforeEach(() => {
    sessions = signal<readonly ChatSessionSummary[]>([]);
    cacheReads = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        SessionTaskReader,
        {
          provide: ChatStore,
          useValue: { sessions, organizationAvailable: signal(true) },
        },
        { provide: ClaudeRpcService, useValue: { call: cacheReads } },
        { provide: LoggingService, useValue: { warn: jest.fn(), error: jest.fn() } },
        {
          provide: TabManagerService,
          useValue: {
            findTabByIdAcrossWorkspaces: () => ({
              tab: { claudeSessionId: 'session-1' },
              workspacePath: 'C:/ws',
            }),
          },
        },
        { provide: AppStateManager, useValue: { workspaceInfo: () => ({ path: 'C:/ws' }) } },
        { provide: ElectronLayoutService, useValue: { workspaceFolders: () => [] } },
        { provide: VSCodeService, useValue: {} },
        { provide: TasksChangedFeed, useValue: { changes: () => null } },
        { provide: FILE_LINK_OPENER, useValue: { open: jest.fn() } },
      ],
    });
    jest
      .mocked(rpcCall)
      .mockImplementation(() => new Promise(() => undefined));
    cache = TestBed.inject(SessionOrganizationCache);
    reader = TestBed.inject(SessionTaskReader);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('shows the section for a tab whose session row is not in the loaded list', async () => {
    cacheReads.mockResolvedValue(okRead(organization({ tasks: [TASK_A] })));
    reader.bind(signal('tab-1'));
    TestBed.tick();
    await settle();

    expect(cacheReads).toHaveBeenCalledWith('session:getOrganization', {
      sessionId: 'session-1',
    });
    expect(reader.link()?.lead.taskId).toBe('TASK_A');
    expect(reader.state()).not.toBeNull();
    expect(reader.state()?.data?.lead.taskId).toBe('TASK_A');
  });

  it('updates the link when a session:organizationChanged push re-reads the cache', async () => {
    cacheReads.mockResolvedValueOnce(okRead(organization({ tasks: [TASK_A] })));
    reader.bind(signal('tab-1'));
    TestBed.tick();
    await settle();
    expect(reader.link()?.lead.taskId).toBe('TASK_A');

    cacheReads.mockResolvedValueOnce(okRead(organization({ tasks: [TASK_B] })));
    cache.onOrganizationChanged(['session-1']);
    await settle();

    expect(cacheReads).toHaveBeenCalledTimes(2);
    expect(reader.link()?.lead.taskId).toBe('TASK_B');
    expect(reader.state()?.data?.lead.taskId).toBe('TASK_B');
  });

  it('keeps the section hidden when the session has no linked tasks', async () => {
    cacheReads.mockResolvedValueOnce(okRead(organization({ tasks: [] })));
    reader.bind(signal('tab-1'));
    TestBed.tick();
    await settle();

    expect(reader.link()).toBeNull();
    expect(reader.state()).toBeNull();
  });

  it('keeps the section hidden when the session organization is unknown', async () => {
    cacheReads.mockResolvedValueOnce(notFoundRead());
    reader.bind(signal('tab-1'));
    TestBed.tick();
    await settle();

    expect(reader.link()).toBeNull();
    expect(reader.state()).toBeNull();
  });
});

describe('SessionTaskReader digest and documents', () => {
  const link = (taskId: string): SessionTaskLinkSummary => ({
    taskId, role: 'primary', source: 'user', createdAt: 1, missing: false,
  });

  type Pending = {
    method: string;
    params: unknown;
    resolve: (value: Response) => void;
    reject: (reason: Error) => void;
  };
  type Change = { workspaceRoot: string; folderNames?: string[] };
  let pending: Pending[];
  let reader: SessionTaskReader;
  let tabId: WritableSignal<string>;
  let changes: WritableSignal<{ seq: number; change: Change } | null>;
  let open: jest.Mock;

  function take(method: string): Pending {
    const index = pending.findIndex(call => call.method === method);
    expect(index).toBeGreaterThanOrEqual(0);
    return pending.splice(index, 1)[0];
  }

  async function finishDigest(digest: TaskDigest | null = digestFor('TASK_A')): Promise<void> {
    take('tasks:getDigest').resolve(ok({ digest }));
    await settle();
  }

  function folderEntries(entries: TasksListFolderEntriesResult['entries']): Response {
    return ok({ taskId: 'TASK_A', directory: '', state: 'ready', entries } satisfies TasksListFolderEntriesResult);
  }

  function notify(change: Change): void {
    changes.set({ seq: 1, change });
    TestBed.tick();
    jest.advanceTimersByTime(300);
  }

  beforeEach(() => {
    jest.useFakeTimers();
    pending = [];
    tabId = signal('tab-a');
    changes = signal<{ seq: number; change: Change } | null>(null);
    open = jest.fn().mockResolvedValue(undefined);
    const sessions = signal([
      { id: 'session-a', organization: { tasks: [link('TASK_A')] } },
      { id: 'session-b', organization: { tasks: [link('TASK_B')] } },
    ]);
    jest.mocked(rpcCall).mockClear().mockImplementation((_vscode, method, params) => new Promise((resolve, reject) => {
      pending.push({ method, params, resolve, reject });
    }));
    TestBed.configureTestingModule({ providers: [
      SessionTaskReader,
      { provide: ChatStore, useValue: { organizationAvailable: () => true, sessions } },
      { provide: LoggingService, useValue: { error: jest.fn() } },
      { provide: TabManagerService, useValue: { findTabByIdAcrossWorkspaces: (id: string) => ({
        tab: { claudeSessionId: id === 'tab-a' ? 'session-a' : 'session-b' }, workspacePath: 'C:/ws',
      }) } },
      { provide: AppStateManager, useValue: { workspaceInfo: () => ({ path: 'C:/ws' }) } },
      { provide: ElectronLayoutService, useValue: { workspaceFolders: () => [] } },
      { provide: VSCodeService, useValue: {} },
      { provide: TasksChangedFeed, useValue: { changes } },
      { provide: FILE_LINK_OPENER, useValue: { open } },
    ] });
    reader = TestBed.inject(SessionTaskReader);
    reader.bind(tabId);
    TestBed.tick();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
  });

  it('loads the TaskSectionData and progress from exactly one digest RPC', async () => {
    const digest = digestFor('TASK_A', { progress: { done: 4, total: 9, source: 'batches.md' } });
    expect(reader.state()?.status).toBe('loading');
    await finishDigest(digest);
    expect(rpcCall).toHaveBeenCalledTimes(1);
    expect(rpcCall).toHaveBeenCalledWith(expect.anything(), 'tasks:getDigest', {
      workspaceRoot: 'C:/ws', taskId: 'TASK_A',
      requireRegisteredTaskRoot: true,
    });
    expect(reader.state()).toEqual({
      status: 'ready',
      data: {
        lead: { taskId: 'TASK_A', missing: false, resolution: null },
        digest, task: digest.task, nullDigestOutcome: null,
        documents: ['task.md', 'context.md', 'implementation-plan.md'], related: [],
      },
    });
    expect(reader.state()?.data?.digest).toBe(digest);
    expect(reader.progress()).toBe(digest.progress);
  });

  it('reports no task for a successful null digest without calling an unresolved link missing', async () => {
    await finishDigest(null);
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    expect(reader.state()).toMatchObject({
      status: 'unknown',
      data: {
        lead: { missing: false, resolution: null },
        digest: null,
        task: null,
        documents: [],
        nullDigestOutcome: 'listing-missing',
      },
    });
    expect(reader.progress()).toBeNull();
  });

  it('keeps unknown digest values absent', async () => {
    await finishDigest();
    expect(reader.progress()).toBeNull();
    expect(reader.state()?.data?.digest?.lastModified).toBeNull();
    expect(reader.state()?.data?.digest?.openQuestions).toBeUndefined();
  });

  it('drops a late digest after a lead switch and runs only one digest request at a time', async () => {
    const old = take('tasks:getDigest');
    tabId.set('tab-b');
    TestBed.tick();
    expect(reader.state()).toMatchObject({ status: 'loading', data: { lead: { taskId: 'TASK_B' }, digest: null } });
    expect(pending).toHaveLength(0);
    old.resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    expect(reader.state()?.data?.digest).toBeNull();
    await finishDigest(digestFor('TASK_B'));
    expect(reader.state()?.data?.task?.id).toBe('TASK_B');
  });

  it('drops a digest from an earlier request after switching away and back to the same link', async () => {
    const old = take('tasks:getDigest');
    tabId.set('tab-b');
    TestBed.tick();
    tabId.set('tab-a');
    TestBed.tick();
    old.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 91 }) }));
    await settle();
    expect(reader.state()).toMatchObject({ status: 'loading', data: { digest: null } });
    await finishDigest();
    expect(reader.state()?.data?.digest?.entryCount).toBe(3);
  });

  it('keeps listed files usable after an observable digest failure and replaces data on retry', async () => {
    const first = digestFor('TASK_A');
    await finishDigest(first);
    reader.retry();
    expect(reader.state()?.status).toBe('loading');
    take('tasks:getDigest').resolve({ success: false, error: 'Cannot read C:/private/workspace' });
    await settle();
    expect(pending).toHaveLength(0);
    expect(reader.state()).toMatchObject({
      status: 'error', error: 'Could not load task details',
      data: { digest: first, documents: ['task.md', 'context.md', 'implementation-plan.md'] },
    });
    const preview = reader.previewDocument('context.md');
    take('tasks:getArtifact').resolve(ok({ file: 'context.md', content: 'Still usable' }));
    await preview;
    expect(reader.preview()?.content).toBe('Still usable');

    reader.retry();
    const refreshed = digestFor('TASK_A', { progress: { done: 1, total: 1, source: 'tasks.md' } });
    await finishDigest(refreshed);
    expect(reader.state()?.status).toBe('ready');
    expect(reader.progress()).toBe(refreshed.progress);
  });

  it('previews and opens eligible top-level Markdown after a coded first digest failure', async () => {
    take('tasks:getDigest').resolve(new RpcResult(false, undefined, 'Invalid task.md at C:/private/workspace', 'INVALID_PARAMS'));
    await settle();
    const listing = take('tasks:listFolderEntries');
    expect(listing.params).toEqual({ workspaceRoot: 'C:/ws', taskId: 'TASK_A', directory: '', requireRegisteredTaskRoot: true });
    listing.resolve(folderEntries([
      { name: 'task.md', kind: 'file' },
      { name: 'extra.md', kind: 'file' },
      { name: 'archive.md', kind: 'directory' },
      { name: 'link.md', kind: 'symlink' },
      { name: 'notes.txt', kind: 'file' },
      { name: 'nested/notes.md', kind: 'file' },
    ]));
    await settle();
    expect(reader.state()).toMatchObject({
      status: 'error',
      error: 'Could not load task details',
      data: { task: null, digest: null, documents: ['task.md', 'extra.md'] },
    });
    expect(reader.progress()).toBeNull();

    const preview = reader.previewDocument('extra.md');
    take('tasks:readFolderMarkdown').resolve(markdown('TASK_A', 'extra.md'));
    await preview;
    expect(reader.preview()).toMatchObject({ status: 'ready', content: 'Document' });

    const opening = reader.openDocument('extra.md');
    const check = take('tasks:readFolderMarkdown');
    expect(check.params).toEqual({ workspaceRoot: 'C:/ws', taskId: 'TASK_A', file: 'extra.md', requireRegisteredTaskRoot: true });
    expect(open).not.toHaveBeenCalled();
    check.resolve(markdown('TASK_A', 'extra.md'));
    await opening;
    expect(open).toHaveBeenCalledWith({
      path: 'C:/ws/.ptah/specs/TASK_A/extra.md', workspaceRoot: 'C:/ws', origin: undefined,
      requireRegisteredTaskRoot: true,
    });

    reader.retry();
    await finishDigest();
    expect(reader.state()).toMatchObject({
      status: 'ready',
      data: { documents: ['task.md', 'context.md', 'implementation-plan.md'] },
    });
  });

  it('lists the fallback documents again on each failed retry and keeps the held list when the listing fails', async () => {
    const documents = () => reader.state()?.data.documents;
    take('tasks:getDigest').resolve({ success: false });
    await settle();
    take('tasks:listFolderEntries').resolve(folderEntries([{ name: 'notes.md', kind: 'file' }]));
    await settle();
    expect(documents()).toEqual(['notes.md']);

    reader.retry();
    await settle();
    take('tasks:getDigest').resolve({ success: false });
    await settle();
    take('tasks:listFolderEntries').resolve(folderEntries([{ name: 'updated-notes.md', kind: 'file' }]));
    await settle();
    expect(documents()).toEqual(['updated-notes.md']);

    reader.retry();
    await settle();
    take('tasks:getDigest').resolve({ success: false });
    await settle();
    take('tasks:listFolderEntries').reject(new Error('listing failed'));
    await settle();
    expect(reader.state()?.status).toBe('error');
    expect(documents()).toEqual(['updated-notes.md']);
  });

  it('keeps an empty file list and allows a retry when both the first digest and folder listing reject', async () => {
    take('tasks:getDigest').reject(new Error('C:/private/workspace'));
    await settle();
    take('tasks:listFolderEntries').reject(new Error('C:/private/workspace/.ptah/specs'));
    await settle();
    expect(reader.state()).toMatchObject({
      status: 'error', error: 'Could not load task details', data: { digest: null, documents: [] },
    });
    reader.retry();
    await finishDigest();
    expect(reader.state()?.status).toBe('ready');
  });

  it('drops a fallback listing after switching away and back to the same link', async () => {
    take('tasks:getDigest').resolve({ success: false });
    await settle();
    const old = take('tasks:listFolderEntries');
    tabId.set('tab-b');
    TestBed.tick();
    tabId.set('tab-a');
    TestBed.tick();
    expect(pending).toHaveLength(0);
    old.resolve(folderEntries([{ name: 'old.md', kind: 'file' }]));
    await settle();
    expect(reader.state()).toMatchObject({ status: 'loading', data: { digest: null, documents: [] } });
    await finishDigest();
    expect(reader.state()?.status).toBe('ready');
  });

  it.each([
    ['absent folder names', { workspaceRoot: 'C:/ws' }, true],
    ['an empty (root-wide) folder list', { workspaceRoot: 'C:/ws', folderNames: [] }, true],
    ['the listed task folder', { workspaceRoot: 'C:/ws', folderNames: ['TASK_A'] }, true],
    ['an unlisted task folder', { workspaceRoot: 'C:/ws', folderNames: ['TASK_B'] }, false],
    ['a different workspace', { workspaceRoot: 'C:/other', folderNames: ['TASK_A'] }, false],
  ])('filters refreshes for %s', async (_case, change, refresh) => {
    await finishDigest();
    notify(change);
    expect(pending.map(call => call.method)).toEqual(refresh ? ['tasks:getDigest'] : []);
  });

  it('refreshes an unknown folder when a folder list is present', async () => {
    await finishDigest(null);
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    notify({ workspaceRoot: 'C:/ws', folderNames: ['TASK_B'] });
    expect(pending.map(call => call.method)).toEqual(['tasks:getDigest']);
  });

  it('invalidates cached previews when the held task changes', async () => {
    await finishDigest();
    const preview = reader.previewDocument('context.md');
    take('tasks:getArtifact').resolve(ok({ file: 'context.md', content: 'Before change' }));
    await preview;
    notify({ workspaceRoot: 'C:/ws', folderNames: ['TASK_A'] });
    take('tasks:getArtifact').resolve(ok({ file: 'context.md', content: 'After change' }));
    await finishDigest();
    expect(reader.preview()?.content).toBe('After change');
  });

  it('shows an error for a non-openable preview without making a document RPC', async () => {
    await finishDigest(digestFor('TASK_A', { documents: [digestDocument('context.md', false)] }));
    await reader.previewDocument('context.md');
    expect(reader.preview()).toEqual({
      file: 'context.md', status: 'error', content: '', reason: 'not-openable',
    });
    expect(pending).toHaveLength(0);
  });

  it('surfaces the backend state for a non-ready Markdown preview', async () => {
    await finishDigest(digestFor('TASK_A', { documents: [digestDocument('extra.md')] }));
    const preview = reader.previewDocument('extra.md');
    take('tasks:readFolderMarkdown').resolve(markdown('TASK_A', 'extra.md', 'missing'));
    await preview;
    expect(reader.preview()).toMatchObject({ status: 'error', reason: 'missing' });
  });

  it('drops a late preview rejection after a lead switch', async () => {
    await finishDigest();
    const oldPreview = reader.previewDocument('context.md');
    const oldRead = take('tasks:getArtifact');
    tabId.set('tab-b');
    TestBed.tick();
    oldRead.reject(new Error('old task failed'));
    await oldPreview;
    expect(reader.preview()).toBeNull();
    await finishDigest(digestFor('TASK_B'));
    const nextPreview = reader.previewDocument('context.md');
    take('tasks:getArtifact').resolve(ok({ file: 'context.md', content: 'New task' }));
    await nextPreview;
    expect(reader.preview()?.content).toBe('New task');
  });

  it('checks a recognized document through readFolderMarkdown before every editor path open', async () => {
    await finishDigest();
    const file = 'implementation-plan.md';
    const origin = document.createElement('button');
    for (const priorOpenCount of [0, 1]) {
      const opening = reader.openDocument(file, origin);
      expect(open).toHaveBeenCalledTimes(priorOpenCount);
      const check = take('tasks:readFolderMarkdown');
      expect(check.params).toEqual({ workspaceRoot: 'C:/ws', taskId: 'TASK_A', file, requireRegisteredTaskRoot: true });
      check.resolve(markdown('TASK_A', file));
      await opening;
      expect(open).toHaveBeenCalledTimes(priorOpenCount + 1);
    }
    expect(open).toHaveBeenLastCalledWith({
      path: 'C:/ws/.ptah/specs/TASK_A/implementation-plan.md', workspaceRoot: 'C:/ws', origin, requireRegisteredTaskRoot: true,
    });
    expect(jest.mocked(rpcCall).mock.calls.map(([, method]) => method)).toEqual([
      'tasks:getDigest', 'tasks:readFolderMarkdown', 'tasks:readFolderMarkdown',
    ]);
  });

  it.each([
    ['rejected', markdown('TASK_A', 'context.md', 'rejected'), 'rejected'],
    ['missing', markdown('TASK_A', 'context.md', 'missing'), 'missing'],
    ['a different file', markdown('TASK_A', 'task.md'), 'unavailable'],
    ['a different task', markdown('TASK_B', 'context.md'), 'unavailable'],
    ['an RPC failure', { success: false, error: 'C:/private/workspace' }, 'unavailable'],
  ])('blocks the editor open when its fresh check returns %s', async (_case, response, reason) => {
    await finishDigest();
    const opening = reader.openDocument('context.md');
    take('tasks:readFolderMarkdown').resolve(response);
    await opening;
    expect(reader.openError()).toEqual({ file: 'context.md', reason });
    expect(open).not.toHaveBeenCalled();
  });

  it('silently drops a pending editor verification if the tab switches before it settles', async () => {
    await finishDigest();
    const opening = reader.openDocument('context.md');
    const check = take('tasks:readFolderMarkdown');
    tabId.set('tab-b');
    TestBed.tick();
    await finishDigest(digestFor('TASK_B'));
    check.resolve(markdown('TASK_A', 'context.md'));
    await opening;
    expect(reader.openError()).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it('silently drops an opener rejection owned by a previous tab/session', async () => {
    await finishDigest();
    let rejectOpener: (error: Error) => void = () => undefined;
    open.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectOpener = reject;
      }),
    );
    const opening = reader.openDocument('context.md');
    take('tasks:readFolderMarkdown').resolve(markdown('TASK_A', 'context.md'));
    await settle();
    expect(open).toHaveBeenCalledTimes(1);

    tabId.set('tab-b');
    TestBed.tick();
    await finishDigest(digestFor('TASK_B'));

    rejectOpener(new Error('editor closed'));
    await opening;
    expect(reader.openError()).toBeNull();
  });

  it('guards openError publication by the active Open request and keeps same-context failure feedback', async () => {
    await finishDigest();
    const firstOpen = reader.openDocument('context.md');
    const firstCheck = take('tasks:readFolderMarkdown');

    const secondOpen = reader.openDocument('implementation-plan.md');
    const secondCheck = take('tasks:readFolderMarkdown');

    // Second (active) Open succeeds; older first Open fails later and must not overwrite.
    secondCheck.resolve(markdown('TASK_A', 'implementation-plan.md'));
    await secondOpen;
    expect(reader.openError()).toBeNull();

    firstCheck.resolve(markdown('TASK_A', 'context.md', 'missing'));
    await firstOpen;
    expect(reader.openError()).toBeNull();

    // Same-context opener rejection still reports unavailable feedback.
    open.mockRejectedValueOnce(new Error('editor failed'));
    const thirdOpen = reader.openDocument('context.md');
    take('tasks:readFolderMarkdown').resolve(markdown('TASK_A', 'context.md'));
    await thirdOpen;
    expect(reader.openError()).toEqual({ file: 'context.md', reason: 'unavailable' });
  });

  it('blocks the editor open if the current digest revokes eligibility during the check', async () => {
    await finishDigest();
    const opening = reader.openDocument('context.md');
    const check = take('tasks:readFolderMarkdown');
    reader.retry();
    await finishDigest(digestFor('TASK_A', { documents: [digestDocument('context.md', false)] }));
    check.resolve(markdown('TASK_A', 'context.md'));
    await opening;
    expect(reader.openError()).toEqual({ file: 'context.md', reason: 'not-openable' });
    expect(open).not.toHaveBeenCalled();
  });

  it('blocks the editor open if the held task disappears during the check', async () => {
    await finishDigest();
    const opening = reader.openDocument('context.md');
    const check = take('tasks:readFolderMarkdown');
    reader.retry();
    await finishDigest(null);
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    check.resolve(markdown('TASK_A', 'context.md'));
    await opening;
    expect(reader.openError()).toEqual({ file: 'context.md', reason: 'stale' });
    expect(open).not.toHaveBeenCalled();
  });

  it('drops a ready editor check after the reader is destroyed', async () => {
    await finishDigest();
    const opening = reader.openDocument('context.md');
    const check = take('tasks:readFolderMarkdown');
    TestBed.resetTestingModule();
    check.resolve(markdown('TASK_A', 'context.md'));
    await opening;
    expect(open).not.toHaveBeenCalled();
  });
});

describe('SessionTaskReader resolved task root (TASK_2026_2412 0f-S1)', () => {
  const WORKTREE = 'C:/repo/.claude-worktrees/feature';
  const worktreeResolution: SessionTaskLinkResolution = {
    resolvedFrom: 'worktree', root: WORKTREE, branch: 'feat/x', searchedWorktrees: 2,
  };

  type Pending = { method: string; params: unknown; resolve: (value: Response) => void };
  type Change = { workspaceRoot: string; folderNames?: string[] };
  let pending: Pending[];
  let reader: SessionTaskReader;
  let lead: WritableSignal<SessionTaskLinkSummary>;
  let listed: WritableSignal<boolean>;
  let changes: WritableSignal<{ seq: number; change: Change } | null>;
  let open: jest.Mock;

  function take(method: string): Pending {
    const index = pending.findIndex(call => call.method === method);
    expect(index).toBeGreaterThanOrEqual(0);
    return pending.splice(index, 1)[0];
  }

  let activeTab: WritableSignal<string | null>;
  let tabRoot: WritableSignal<string>;

  function leadLink(fields: Partial<SessionTaskLinkSummary> = {}): SessionTaskLinkSummary {
    return { taskId: 'TASK_A', role: 'primary', source: 'user', createdAt: 1, missing: false, ...fields };
  }

  beforeEach(() => {
    jest.useFakeTimers();
    pending = [];
    lead = signal(leadLink({ resolution: worktreeResolution }));
    listed = signal(true);
    activeTab = signal<string | null>('tab-a');
    tabRoot = signal('C:/repo');
    changes = signal<{ seq: number; change: Change } | null>(null);
    open = jest.fn().mockResolvedValue(undefined);
    jest.mocked(rpcCall).mockClear().mockImplementation((_vscode, method, params) => new Promise(resolve => {
      pending.push({ method, params, resolve });
    }));
    TestBed.configureTestingModule({ providers: [
      SessionTaskReader,
      {
        provide: ChatStore,
        useValue: {
          organizationAvailable: () => true,
          sessions: () => listed() ? [{ id: 'session-a', organization: { tasks: [lead()] } }] : [],
          invalidateTaskLinkRows: () => listed.set(false),
        },
      },
      { provide: ClaudeRpcService, useValue: { call: async () => okRead(organization({ tasks: [lead()] })) } },
      { provide: LoggingService, useValue: { error: jest.fn(), warn: jest.fn() } },
      { provide: TabManagerService, useValue: {
        activeTabId: activeTab,
        findTabByIdAcrossWorkspaces: () => ({
          tab: { claudeSessionId: 'session-a' }, workspacePath: tabRoot(),
        }),
      } },
      { provide: AppStateManager, useValue: { workspaceInfo: () => ({ path: 'C:/repo' }) } },
      { provide: ElectronLayoutService, useValue: { workspaceFolders: () => [] } },
      { provide: VSCodeService, useValue: {} },
      { provide: TasksChangedFeed, useValue: { changes } },
      { provide: FILE_LINK_OPENER, useValue: { open } },
    ] });
    reader = TestBed.inject(SessionTaskReader);
    reader.bind(signal('tab-a'));
    TestBed.tick();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
  });

  it('reads the digest, previews and opens documents from the worktree that resolved the link', async () => {
    const digest = take('tasks:getDigest');
    expect(digest.params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    digest.resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    expect(reader.state()).toMatchObject({
      status: 'ready',
      data: { lead: { taskId: 'TASK_A', missing: false, resolution: worktreeResolution } },
    });

    const preview = reader.previewDocument('context.md');
    // context.md is a known document, so the preview reads it as an artifact.
    expect(pending).toHaveLength(1);
    const read = pending.splice(0, 1)[0];
    expect(read.params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', file: 'context.md', requireRegisteredTaskRoot: true });
    read.resolve(markdown('TASK_A', 'context.md'));
    await preview;

    const opening = reader.openDocument('context.md');
    const check = take('tasks:readFolderMarkdown');
    expect(check.params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', file: 'context.md', requireRegisteredTaskRoot: true });
    check.resolve(markdown('TASK_A', 'context.md'));
    await opening;
    expect(open).toHaveBeenCalledWith({
      path: `${WORKTREE}/.ptah/specs/TASK_A/context.md`,
      workspaceRoot: WORKTREE,
      requireRegisteredTaskRoot: true,
      origin: undefined,
    });
  });

  it('opens a document under a Windows backslash root with its own separator and root', async () => {
    // A different checkout: a same-root backslash spelling is the same link.
    const root = 'D:\\wt\\feature';
    lead.set(leadLink({ resolution: { ...worktreeResolution, root } }));
    TestBed.tick();
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();

    const opening = reader.openDocument('context.md');
    take('tasks:readFolderMarkdown').resolve(markdown('TASK_A', 'context.md'));
    await opening;
    expect(open).toHaveBeenCalledWith({
      path: 'D:\\wt\\feature\\.ptah\\specs\\TASK_A\\context.md',
      workspaceRoot: root,
      requireRegisteredTaskRoot: true,
      origin: undefined,
    });
  });

  it('requires current registration on initial mount and Retry before the first poll', async () => {
    const rejected = { success: false, error: 'Workspace root is no longer registered' };
    for (const retry of [false, true]) {
      if (retry) reader.retry();
      const digest = take('tasks:getDigest');
      expect(digest.params).toEqual({
        workspaceRoot: WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true,
      });
      digest.resolve(rejected);
      await settle();
      const listing = take('tasks:listFolderEntries');
      expect(listing.params).toEqual({
        workspaceRoot: WORKTREE, taskId: 'TASK_A', directory: '', requireRegisteredTaskRoot: true,
      });
      listing.resolve(rejected);
      await settle();
      expect(reader.state()).toMatchObject({ status: 'error', data: { task: null, documents: [] } });
    }
    expect(pending).toHaveLength(0);
  });

  it('requires current registration for direct preview and Open before the first poll', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    const first = reader.previewDocument('context.md');
    take('tasks:getArtifact').resolve(markdown('TASK_A', 'context.md'));
    await first;
    expect(reader.preview()?.status).toBe('ready');

    reader.closePreview();
    const preview = reader.previewDocument('context.md');
    const opening = reader.openDocument('context.md');
    for (const method of ['tasks:getArtifact', 'tasks:readFolderMarkdown']) {
      const read = take(method);
      expect(read.params).toEqual({
        workspaceRoot: WORKTREE, taskId: 'TASK_A', file: 'context.md', requireRegisteredTaskRoot: true,
      });
      read.resolve({ success: false, error: 'Workspace root is no longer registered' });
    }
    await Promise.all([preview, opening]);
    expect(reader.preview()).toMatchObject({ status: 'error', reason: 'unavailable' });
    expect(reader.openError()).toEqual({ file: 'context.md', reason: 'unavailable' });
    expect(open).not.toHaveBeenCalled();
  });

  it('ignores the old root\'s digest when it resolves after the root changed', async () => {
    const old = take('tasks:getDigest');
    lead.set(leadLink({
      resolution: { resolvedFrom: 'main-worktree-removed', root: 'C:/repo', branch: null, searchedWorktrees: 1 },
    }));
    TestBed.tick();
    old.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 99 }) }));
    await settle();
    // The new root's read is queued behind the old one and still loading.
    expect(reader.state()).toMatchObject({ status: 'loading', data: { digest: null } });

    const next = take('tasks:getDigest');
    expect(next.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    next.resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    expect(reader.state()?.status).toBe('ready');
    expect(reader.state()?.data?.digest?.entryCount).toBe(3);
  });

  it('does not re-read when only the searched worktree count changes', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    lead.set(leadLink({ resolution: { ...worktreeResolution, searchedWorktrees: 5 } }));
    TestBed.tick();
    expect(pending).toHaveLength(0);
  });

  it('keeps an unlisted inspector and its preview mounted through 65 cache lookups', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    listed.set(false);
    TestBed.tick();
    jest.runAllTicks();
    await settle();
    TestBed.tick();

    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    const showing = reader.previewDocument('context.md');
    take('tasks:getArtifact').resolve(markdown('TASK_A', 'context.md'));
    await showing;
    const cache = TestBed.inject(SessionOrganizationCache);
    const view = cache.organizationFor('session-a');
    for (let i = 0; i < 65; i++) cache.organizationFor(`other-${i}`);
    TestBed.tick();
    expect(cache.organizationFor('session-a')).toBe(view);
    expect(reader.state()?.status).toBe('ready');
    expect(reader.preview()).toMatchObject({ file: 'context.md', status: 'ready' });
    expect(pending).toHaveLength(0);
  });

  it.each(['C:/repo-junction', 'c:/REPO'])(
    'dispatches a legacy fallback for %s through guarded host admission',
    async root => {
      take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
      await settle();
      tabRoot.set(root);
      lead.set(leadLink());
      reader.bind(signal('tab-b'));
      TestBed.tick();
      const read = take('tasks:getDigest');
      expect(read.params).toEqual({
        workspaceRoot: root, taskId: 'TASK_A', requireRegisteredTaskRoot: true,
      });
      read.resolve(ok({ digest: digestFor('TASK_A') }));
      await settle();
      expect(reader.state()?.status).toBe('ready');
    },
  );

  describe('worktree refresh without tasks:changed (design D18)', () => {
    const MAIN: SessionTaskLinkResolution = {
      resolvedFrom: 'main', root: 'C:/repo', branch: null, searchedWorktrees: 1,
    };

    async function ready(): Promise<void> {
      take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
      await settle();
      expect(reader.state()?.status).toBe('ready');
    }

    it('re-reads a worktree task on the period and keeps it shown while reading', async () => {
      await ready();
      jest.advanceTimersByTime(WORKTREE_REFRESH_MS - 1);
      expect(pending).toHaveLength(0);
      jest.advanceTimersByTime(1);
      await settle();
      const poll = take('tasks:getDigest');
      expect(poll.params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
      expect(reader.state()?.status).toBe('ready');
      poll.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 7 }) }));
      await settle();
      expect(reader.state()?.data?.digest?.entryCount).toBe(7);
    });

    it('reloads the open preview without flashing loading on a worktree refresh', async () => {
      await ready();
      const first = reader.previewDocument('context.md');
      take('tasks:getArtifact').resolve(markdown('TASK_A', 'context.md', 'ready', 'Version A'));
      await first;
      expect(reader.preview()).toEqual({ file: 'context.md', status: 'ready', content: 'Version A' });

      jest.advanceTimersByTime(WORKTREE_REFRESH_MS);
      await settle();
      const reload = take('tasks:getArtifact');
      expect(reload.params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', file: 'context.md', requireRegisteredTaskRoot: true });
      // The shown excerpt stays while the background reload runs.
      expect(reader.preview()).toEqual({ file: 'context.md', status: 'ready', content: 'Version A' });
      reload.resolve(markdown('TASK_A', 'context.md', 'ready', 'Version B'));
      take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
      await settle();
      expect(reader.preview()).toEqual({ file: 'context.md', status: 'ready', content: 'Version B' });
    });

    it('re-resolves a silently removed worktree before the next poll reads task files', async () => {
      await ready();
      jest.spyOn(TestBed.inject(ClaudeRpcService), 'call').mockResolvedValueOnce(
        okRead(organization({ tasks: [leadLink({ resolution: MAIN })] })),
      );
      jest.advanceTimersByTime(WORKTREE_REFRESH_MS);
      await settle();
      TestBed.tick();
      expect(take('tasks:getDigest').params).toEqual({ workspaceRoot: MAIN.root, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
      expect(pending).toHaveLength(0);
    });

    it('requires registration at digest dispatch after the poll resolves the worktree', async () => {
      await ready();
      const refresh = jest.spyOn(TestBed.inject(ClaudeRpcService), 'call');
      jest.advanceTimersByTime(WORKTREE_REFRESH_MS);
      await settle();
      expect(refresh).toHaveBeenCalledTimes(1);
      const digest = take('tasks:getDigest');
      expect(digest.params).toEqual({
        workspaceRoot: WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true,
      });
      digest.resolve({ success: false, error: 'Workspace root is no longer registered' });
      await settle();
      expect(reader.state()?.status).toBe('error');
      expect(pending).toHaveLength(0);
    });

    it.each([true, false])('skips file reads for a stale tab after a fresh result with missing=%s', async (missing) => {
      tabRoot.set(WORKTREE);
      await ready();
      const showing = reader.previewDocument('context.md');
      take('tasks:getArtifact').resolve(markdown('TASK_A', 'context.md'));
      await showing;
      jest.spyOn(TestBed.inject(ClaudeRpcService), 'call').mockResolvedValueOnce(
        okRead(organization({ tasks: [leadLink({ missing })] })),
      );

      jest.advanceTimersByTime(WORKTREE_REFRESH_MS);
      await settle();
      TestBed.tick();
      expect(reader.state()).toMatchObject({
        status: 'unknown',
        data: { lead: { missing, resolution: null }, digest: null, documents: [] },
      });
      expect(reader.preview()).toBeNull();
      reader.retry();
      await reader.previewDocument('context.md');
      await reader.openDocument('context.md');
      expect(open).not.toHaveBeenCalled();
      expect(pending).toHaveLength(0);
    });

    it('settles Re-check without a digest or listing when the stale tab has no resolved root', async () => {
      tabRoot.set(WORKTREE);
      await ready();
      jest.spyOn(TestBed.inject(ClaudeRpcService), 'call').mockResolvedValueOnce(
        okRead(organization({ tasks: [leadLink({ missing: true })] })),
      );
      expect(await reader.recheck()).toBe('confirmed-missing');
      TestBed.tick();
      expect(reader.state()).toMatchObject({ status: 'unknown', data: { digest: null, documents: [] } });
      expect(pending).toHaveLength(0);
    });

    it.each([
      ['unresolved', {}],
      ['main-worktrees-unchecked', { resolution: { ...MAIN, resolvedFrom: 'main-worktrees-unchecked' } }],
    ] as const)(
      'automatically recovers from an inconclusive worktree lookup (%s)',
      async (_kind, fields) => {
        tabRoot.set(WORKTREE);
        await ready();
        const refresh = jest.spyOn(TestBed.inject(ClaudeRpcService), 'call')
          .mockResolvedValueOnce(okRead(organization({ tasks: [leadLink(fields)] })));

        jest.advanceTimersByTime(WORKTREE_REFRESH_MS);
        await settle();
        TestBed.tick();
        expect(reader.state()).toMatchObject({ status: 'unknown', data: { digest: null } });
        expect(pending).toHaveLength(0);

        jest.advanceTimersByTime(WORKTREE_REFRESH_MS);
        expect(refresh).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(WORKTREE_REFRESH_MS);
        await settle();
        TestBed.tick();
        expect(refresh).toHaveBeenCalledTimes(2);
        await ready();
      },
    );

    it('retries an inconclusive lookup after the removal notice briefly clears the row', async () => {
      tabRoot.set(WORKTREE);
      await ready();
      const refresh = jest.spyOn(TestBed.inject(ClaudeRpcService), 'call')
        .mockResolvedValueOnce(okRead(organization({ tasks: [leadLink()] })));
      TestBed.inject(SessionOrganizationCache).onWorktreeRemoved(WORKTREE);
      TestBed.tick();
      expect(reader.link()).toBeNull();
      jest.runAllTicks();
      await settle();
      TestBed.tick();
      expect(reader.state()?.status).toBe('unknown');
      expect(pending).toHaveLength(0);
      jest.advanceTimersByTime(WORKTREE_REFRESH_MS * 2);
      await settle();
      TestBed.tick();
      expect(refresh).toHaveBeenCalledTimes(2);
      await ready();
    });

    it.each(['recovered', 'unlinked'])(
      'retries a rejected removal refresh without a list update until %s',
      async outcome => {
        await ready();
        const refresh = jest.spyOn(TestBed.inject(ClaudeRpcService), 'call')
          .mockRejectedValueOnce(new Error('Host temporarily unavailable'))
          .mockResolvedValueOnce(okRead(organization({
            tasks: outcome === 'recovered' ? [lead()] : [],
          })));

        TestBed.inject(SessionOrganizationCache).onWorktreeRemoved('C:/worktree-junction');
        TestBed.tick();
        jest.runAllTicks();
        await settle();
        TestBed.tick();
        expect(reader.link()).toBeNull();
        expect(reader.state()).toMatchObject({
          status: 'unknown',
          data: { lead: { taskId: 'TASK_A', resolution: null }, digest: null, documents: [] },
        });
        expect(pending).toHaveLength(0);
        expect(refresh).toHaveBeenCalledTimes(1);

        jest.advanceTimersByTime(WORKTREE_REFRESH_MS * 2);
        await settle();
        TestBed.tick();
        expect(refresh).toHaveBeenCalledTimes(2);
        if (outcome === 'recovered') {
          await ready();
        } else {
          expect(reader.state()).toBeNull();
          jest.advanceTimersByTime(WORKTREE_REFRESH_MS * 4);
          expect(refresh).toHaveBeenCalledTimes(2);
          expect(pending).toHaveLength(0);
        }
      },
    );

    it('stops the period when the resolution leaves the worktree', async () => {
      await ready();
      lead.set(leadLink({ resolution: MAIN }));
      TestBed.tick();
      take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
      await settle();
      jest.advanceTimersByTime(WORKTREE_REFRESH_MS * 3);
      expect(pending).toHaveLength(0);
    });

    it('stops the period when the reader is destroyed', async () => {
      await ready();
      const calls = jest.mocked(rpcCall).mock.calls.length;
      TestBed.resetTestingModule();
      jest.advanceTimersByTime(WORKTREE_REFRESH_MS * 3);
      expect(jest.mocked(rpcCall).mock.calls.length).toBe(calls);
    });

    it('re-reads when the session is selected again', async () => {
      await ready();
      activeTab.set('tab-b');
      TestBed.tick();
      expect(pending).toHaveLength(0);
      activeTab.set('tab-a');
      TestBed.tick();
      await settle();
      expect(take('tasks:getDigest').params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    });

    it('re-reads when the window becomes visible', async () => {
      await ready();
      const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      try {
        document.dispatchEvent(new Event('visibilitychange'));
        await settle();
        expect(take('tasks:getDigest').params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
      } finally {
        visibility.mockRestore();
      }
    });

    it('does not poll, re-select or visibility-read a main-checkout task', async () => {
      lead.set(leadLink({ resolution: MAIN }));
      TestBed.tick();
      take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
      await settle();
      take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
      await settle();
      activeTab.set('tab-b');
      TestBed.tick();
      activeTab.set('tab-a');
      TestBed.tick();
      document.dispatchEvent(new Event('visibilitychange'));
      jest.advanceTimersByTime(WORKTREE_REFRESH_MS * 2);
      expect(pending).toHaveLength(0);
    });
  });

  it('lists fallback documents from the resolved root after a digest failure', async () => {
    take('tasks:getDigest').resolve({ success: false, error: 'boom' });
    await settle();
    expect(take('tasks:listFolderEntries').params).toEqual({
      workspaceRoot: WORKTREE, taskId: 'TASK_A', directory: '',
      requireRegisteredTaskRoot: true,
    });
  });

  it('refreshes on tasks:changed only for the resolved root', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    changes.set({ seq: 1, change: { workspaceRoot: 'C:/repo' } });
    TestBed.tick();
    jest.advanceTimersByTime(300);
    expect(pending).toHaveLength(0);

    changes.set({ seq: 2, change: { workspaceRoot: WORKTREE } });
    TestBed.tick();
    jest.advanceTimersByTime(300);
    expect(take('tasks:getDigest').params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
  });

  it('re-reads from the main checkout when the worktree is removed, and shows the new resolution', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    const removed: SessionTaskLinkResolution = {
      resolvedFrom: 'main-worktree-removed', root: 'C:/repo', branch: null, searchedWorktrees: 1,
    };
    lead.set(leadLink({ resolution: removed }));
    TestBed.tick();
    expect(take('tasks:getDigest').params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    expect(reader.state()?.data?.lead.resolution).toEqual(removed);
  });

  it('shows a new resolution for the same root while the held data stays', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    lead.set(leadLink({ resolution: { resolvedFrom: 'main', root: 'C:/repo', branch: null, searchedWorktrees: 1 } }));
    TestBed.tick();
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    expect(reader.state()?.status).toBe('ready');

    lead.set(leadLink({
      resolution: { resolvedFrom: 'main-worktree-removed', root: 'C:/repo', branch: null, searchedWorktrees: 1 },
    }));
    expect(reader.state()?.data?.task?.id).toBe('TASK_A');
    expect(reader.state()?.data?.lead.resolution?.resolvedFrom).toBe('main-worktree-removed');
  });

  it('shows a confirmed miss after the previous checkout disappears without another file read', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    lead.set(leadLink({ missing: true }));
    TestBed.tick();
    expect(reader.state()).toMatchObject({
      status: 'unknown', data: { lead: { missing: true, resolution: null } },
    });
    expect(pending).toHaveLength(0);
  });
});

describe('SessionTaskReader recheck, carrierless and display metadata (TASK_2026_2435)', () => {
  const WORKTREE = 'C:/repo/.claude-worktrees/feature';
  const OTHER_WORKTREE = 'C:/repo/.claude-worktrees/other';
  const SESSION_A = 'session-a';
  const SESSION_B = 'session-b';

  type Pending = {
    method: string;
    params: unknown;
    resolve: (value: Response) => void;
    reject: (reason: Error) => void;
  };
  type DeferredOrg = {
    promise: Promise<OrganizationRead>;
    resolve: (value: OrganizationRead) => void;
    reject: (error: Error) => void;
  };

  function deferredOrg(): DeferredOrg {
    let resolve: (value: OrganizationRead) => void = () => undefined;
    let reject: (error: Error) => void = () => undefined;
    const promise = new Promise<OrganizationRead>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function linkSummary(
    overrides: Partial<SessionTaskLinkSummary> = {},
  ): SessionTaskLinkSummary {
    return {
      taskId: 'TASK_A',
      role: 'primary',
      source: 'user',
      createdAt: 1,
      missing: false,
      ...overrides,
    };
  }

  let pending: Pending[];
  let sessions: WritableSignal<readonly ChatSessionSummary[]>;
  let tabId: WritableSignal<string>;
  let changes: WritableSignal<{
    readonly seq: number;
    readonly change: { readonly workspaceRoot: string; readonly folderNames?: readonly string[] };
  } | null>;
  let orgRpc: jest.Mock<Promise<OrganizationRead>, [string, { sessionId: string; refreshTaskLinks?: boolean }]>;
  let open: jest.Mock;
  let cache: SessionOrganizationCache;
  let reader: SessionTaskReader;

  function take(method: string): Pending {
    const index = pending.findIndex((c) => c.method === method);
    expect(index).toBeGreaterThanOrEqual(0);
    return pending.splice(index, 1)[0];
  }

  function sessionRow(
    id: string,
    tasks: SessionTaskLinkSummary[],
  ): ChatSessionSummary {
    return {
      id: id as ChatSessionSummary['id'],
      name: id,
      createdAt: 1,
      lastActivityAt: 2,
      messageCount: 1,
      isActive: false,
      organization: organization({ tasks }),
    };
  }

  beforeEach(() => {
    pending = [];
    tabId = signal('tab-a');
    changes = signal(null);
    sessions = signal<readonly ChatSessionSummary[]>([
      sessionRow(SESSION_A, [linkSummary()]),
      sessionRow(SESSION_B, [linkSummary({ taskId: 'TASK_B' })]),
    ]);
    orgRpc = jest.fn();
    open = jest.fn().mockResolvedValue(undefined);
    jest.mocked(rpcCall).mockClear().mockImplementation((_vscode, method, params) =>
      new Promise((resolve, reject) => {
        pending.push({ method, params, resolve, reject });
      }),
    );
    TestBed.configureTestingModule({
      providers: [
        SessionTaskReader,
        { provide: ChatStore, useValue: { organizationAvailable: () => true, sessions } },
        { provide: ClaudeRpcService, useValue: { call: orgRpc } },
        { provide: LoggingService, useValue: { warn: jest.fn(), error: jest.fn() } },
        {
          provide: TabManagerService,
          useValue: {
            activeTabId: () => tabId(),
            findTabByIdAcrossWorkspaces: (id: string) => ({
              tab: { claudeSessionId: id === 'tab-a' ? SESSION_A : SESSION_B },
              workspacePath: 'C:/repo',
            }),
          },
        },
        { provide: AppStateManager, useValue: { workspaceInfo: () => ({ path: 'C:/repo' }) } },
        { provide: ElectronLayoutService, useValue: { workspaceFolders: () => [] } },
        { provide: VSCodeService, useValue: {} },
        { provide: TasksChangedFeed, useValue: { changes } },
        { provide: FILE_LINK_OPENER, useValue: { open } },
      ],
    });
    cache = TestBed.inject(SessionOrganizationCache);
    reader = TestBed.inject(SessionTaskReader);
    reader.bind(tabId);
    TestBed.tick();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
  });

  it('forces one digest read on recheck even when the returned link compares equal', async () => {
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    expect(reader.state()?.status).toBe('unknown');

    orgRpc.mockResolvedValueOnce(okRead(organization({ tasks: [linkSummary()] })));
    const rechecking = reader.recheck();
    expect(reader.rechecking()).toBe(true);
    await settle();

    // Exactly one forced digest read against the same root.
    expect(pending.filter((p) => p.method === 'tasks:getDigest')).toHaveLength(1);
    const forced = take('tasks:getDigest');
    expect(forced.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    forced.resolve(ok({ digest: digestFor('TASK_A') }));
    const outcome = await rechecking;

    expect(outcome).toBe('loaded');
    expect(reader.rechecking()).toBe(false);
    expect(reader.state()?.status).toBe('ready');
    expect(pending).toHaveLength(0);
  });

  it.each([0, 65])('reads the new Re-check root after viewing %i other sessions', async (count) => {
    const others = Array.from({ length: count }, (_, i) => sessionRow('other-' + i, []));
    sessions.update(rows => [...rows, ...others]);
    for (const other of others) cache.organizationFor(other.id);
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();

    const moved = linkSummary({
      resolution: {
        resolvedFrom: 'worktree',
        root: WORKTREE,
        branch: 'feat/x',
        searchedWorktrees: 1,
      },
    });
    orgRpc.mockResolvedValueOnce(okRead(organization({ tasks: [moved] })));
    const rechecking = reader.recheck();
    await settle();
    TestBed.tick();

    // Even after Angular effects run, only one digest RPC targets the new root.
    expect(pending.filter((p) => p.method === 'tasks:getDigest')).toHaveLength(1);
    const forced = take('tasks:getDigest');
    expect(forced.params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    forced.resolve(ok({ digest: digestFor('TASK_A') }));
    expect(await rechecking).toBe('loaded');
    expect(reader.rechecking()).toBe(false);
    expect(pending).toHaveLength(0);
  });

  it('shows the no-link state when recheck applies a null organization summary', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();
    expect(reader.state()?.status).toBe('ready');

    orgRpc.mockResolvedValueOnce(notFoundRead());
    const outcome = await reader.recheck();

    expect(outcome).toBe('unlinked');
    expect(reader.rechecking()).toBe(false);
    expect(reader.state()).toBeNull();
    expect(pending).toHaveLength(0);
  });

  it('ends recheck quietly and keeps newer data when an organization push arrives during refresh', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A', { entryCount: 3 }) }));
    await settle();

    const deferred = deferredOrg();
    orgRpc.mockReturnValueOnce(deferred.promise);
    const rechecking = reader.recheck();
    expect(reader.rechecking()).toBe(true);

    // Push arrives while refresh is in flight; list reloads with the newer worktree root.
    cache.onOrganizationChanged([SESSION_A]);
    sessions.set([
      sessionRow(SESSION_A, [
        linkSummary({
          resolution: {
            resolvedFrom: 'worktree',
            root: OTHER_WORKTREE,
            branch: 'feat/other',
            searchedWorktrees: 2,
          },
        }),
      ]),
    ]);
    TestBed.tick();

    // The pushed link triggers a read on OTHER_WORKTREE and clears rechecking.
    expect(reader.rechecking()).toBe(false);
    const pushedRead = take('tasks:getDigest');
    expect(pushedRead.params).toEqual({ workspaceRoot: OTHER_WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    pushedRead.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 19 }) }));
    await settle();

    // Now the stale refresh RPC resolves with a different root — must be superseded.
    deferred.resolve(
      okRead(
        organization({
          tasks: [
            linkSummary({
              resolution: {
                resolvedFrom: 'worktree',
                root: WORKTREE,
                branch: 'feat/stale',
                searchedWorktrees: 1,
              },
            }),
          ],
        }),
      ),
    );
    const outcome = await rechecking;

    expect(outcome).toBe('superseded');
    expect(reader.rechecking()).toBe(false);
    expect(reader.recheckError()).toBeNull();
    expect(reader.state()?.data?.digest?.entryCount).toBe(19);
    expect(reader.state()?.data?.lead.resolution?.root).toBe(OTHER_WORKTREE);
    expect(pending).toHaveLength(0);
  });

  it('invalidates the recheck token and resets busy state on switching away and back', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();

    const deferred = deferredOrg();
    orgRpc.mockReturnValueOnce(deferred.promise);
    const rechecking = reader.recheck();
    expect(reader.rechecking()).toBe(true);

    // Switch away to tab-b, then back to tab-a while refresh is still pending.
    tabId.set('tab-b');
    TestBed.tick();
    expect(reader.rechecking()).toBe(false);
    const tabBRead = take('tasks:getDigest');
    expect(tabBRead.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_B', requireRegisteredTaskRoot: true });

    tabId.set('tab-a');
    TestBed.tick();
    tabBRead.resolve(ok({ digest: digestFor('TASK_B') }));
    await settle();

    // Normal read for tab-a after returning.
    const returnedRead = take('tasks:getDigest');
    expect(returnedRead.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    returnedRead.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 8 }) }));
    await settle();
    expect(pending).toHaveLength(0);

    // Stale refresh from before switching away settles — must not fire a forced digest.
    deferred.resolve(okRead(organization({ tasks: [linkSummary()] })));
    const outcome = await rechecking;

    expect(outcome).toBe('superseded');
    expect(reader.rechecking()).toBe(false);
    expect(pending).toHaveLength(0);
    expect(reader.state()?.data?.digest?.entryCount).toBe(8);
  });

  it('drops an older in-flight digest that settles during recheck and runs one forced digest on the returned root', async () => {
    const oldDigest = take('tasks:getDigest');

    const deferred = deferredOrg();
    orgRpc.mockReturnValueOnce(deferred.promise);
    const rechecking = reader.recheck();
    expect(reader.rechecking()).toBe(true);

    // Older digest resolves while Re-check is awaiting organization refresh.
    oldDigest.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 99 }) }));
    await settle();

    // Dropped: state did not adopt entryCount 99 and no extra digest drained.
    expect(reader.state()?.data?.digest).toBeNull();
    expect(pending).toHaveLength(0);

    const moved = linkSummary({
      resolution: {
        resolvedFrom: 'worktree',
        root: WORKTREE,
        branch: 'feat/x',
        searchedWorktrees: 1,
      },
    });
    deferred.resolve(okRead(organization({ tasks: [moved] })));
    await settle();

    expect(pending.filter((p) => p.method === 'tasks:getDigest')).toHaveLength(1);
    const forced = take('tasks:getDigest');
    expect(forced.params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    forced.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 5 }) }));
    expect(await rechecking).toBe('loaded');
    expect(reader.rechecking()).toBe(false);
    expect(reader.state()?.data?.digest?.entryCount).toBe(5);
  });

  it('drops an older in-flight fallback listing that settles during recheck', async () => {
    take('tasks:getDigest').resolve({ success: false, error: 'boom' });
    await settle();
    const oldListing = take('tasks:listFolderEntries');

    const deferred = deferredOrg();
    orgRpc.mockReturnValueOnce(deferred.promise);
    const rechecking = reader.recheck();
    expect(reader.rechecking()).toBe(true);

    // Older fallback listing settles during Re-check — must be dropped.
    oldListing.resolve(ok({
      taskId: 'TASK_A',
      directory: '',
      state: 'ready',
      entries: [{ name: 'stale.md', kind: 'file' }],
    } satisfies TasksListFolderEntriesResult));
    await settle();

    expect(reader.state()?.data?.documents).toEqual([]);
    expect(pending).toHaveLength(0);

    deferred.resolve(okRead(organization({ tasks: [linkSummary()] })));
    await settle();

    const forced = take('tasks:getDigest');
    expect(forced.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    forced.resolve(ok({ digest: digestFor('TASK_A') }));
    expect(await rechecking).toBe('loaded');
    expect(reader.rechecking()).toBe(false);
  });

  it('preserves last usable data and reports recheckError when refresh fails', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A', { entryCount: 11 }) }));
    await settle();

    orgRpc.mockRejectedValueOnce(new Error('offline'));
    const outcome = await reader.recheck();

    expect(outcome).toBe('failed');
    expect(reader.rechecking()).toBe(false);
    expect(reader.recheckError()).toBe('Could not re-check task folder. Try again.');
    expect(reader.state()?.status).toBe('ready');
    expect(reader.state()?.data?.digest?.entryCount).toBe(11);
  });

  it('classifies a carrierless folder (Bug B) and previews/opens its documents via real opener after verification', async () => {
    sessions.set([
      sessionRow(SESSION_A, [
        linkSummary({
          resolution: {
            resolvedFrom: 'worktree',
            root: WORKTREE,
            branch: 'feat/x',
            searchedWorktrees: 1,
          },
        }),
      ]),
    ]);
    TestBed.tick();
    // Drain initial digest read on C:/repo then resolve WORKTREE digest as null.
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    const wtDigest = take('tasks:getDigest');
    expect(wtDigest.params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    wtDigest.resolve(ok({ digest: null }));
    await settle();

    const listing = take('tasks:listFolderEntries');
    expect(listing.params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', directory: '', requireRegisteredTaskRoot: true });
    listing.resolve(ok({
      taskId: 'TASK_A',
      directory: '',
      state: 'ready',
      entries: [
        { name: 'context.md', kind: 'file' },
        { name: 'notes.md', kind: 'file' },
        { name: 'image.png', kind: 'file' },
        { name: 'prototype', kind: 'directory' },
      ],
    } satisfies TasksListFolderEntriesResult));
    await settle();

    expect(reader.state()).toMatchObject({
      status: 'unknown',
      data: {
        task: null,
        digest: null,
        nullDigestOutcome: 'carrier-missing',
        documents: ['context.md', 'notes.md'],
      },
    });

    // Preview works on the resolved worktree root.
    const previewing = reader.previewDocument('notes.md');
    const previewCall = take('tasks:readFolderMarkdown');
    expect(previewCall.params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', file: 'notes.md', requireRegisteredTaskRoot: true });
    previewCall.resolve(markdown('TASK_A', 'notes.md', 'ready', '# Notes\nBody'));
    await previewing;
    expect(reader.preview()).toEqual({ file: 'notes.md', status: 'ready', content: '# Notes\nBody' });

    // Open verifies via tasks:readFolderMarkdown and exercises the real opener on WORKTREE.
    const opening = reader.openDocument('notes.md');
    const verifyCall = take('tasks:readFolderMarkdown');
    expect(verifyCall.params).toEqual({ workspaceRoot: WORKTREE, taskId: 'TASK_A', file: 'notes.md', requireRegisteredTaskRoot: true });
    verifyCall.resolve(markdown('TASK_A', 'notes.md', 'ready', '# Notes\nBody'));
    await opening;

    expect(reader.openError()).toBeNull();
    expect(open).toHaveBeenCalledWith({
      path: `${WORKTREE}/.ptah/specs/TASK_A/notes.md`,
      workspaceRoot: WORKTREE,
      requireRegisteredTaskRoot: true,
      origin: undefined,
    });
  });

  it('classifies empty carrierless folder and folder-present-digest-null distinctly', async () => {
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'ready', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    expect(reader.state()?.data?.nullDigestOutcome).toBe('carrier-missing');
    expect(reader.state()?.data?.documents).toEqual([]);

    reader.retry();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A',
      directory: '',
      state: 'ready',
      entries: [
        { name: 'task.md', kind: 'file' },
        { name: 'context.md', kind: 'file' },
      ],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    expect(reader.state()?.data?.nullDigestOutcome).toBe('folder-present-digest-null');
    expect(reader.state()?.data?.documents).toEqual(['task.md', 'context.md']);

    const opening = reader.openDocument('context.md');
    take('tasks:readFolderMarkdown').resolve(markdown('TASK_A', 'context.md'));
    await opening;
    expect(open).toHaveBeenCalledWith({
      path: 'C:/repo/.ptah/specs/TASK_A/context.md',
      workspaceRoot: 'C:/repo',
      requireRegisteredTaskRoot: true,
      origin: undefined,
    });
  });

  it.each([
    ['missing', 'listing-missing'],
    ['unreadable', 'listing-unreadable'],
    ['rejected', 'listing-rejected'],
    ['too_many', 'listing-too-many'],
  ] as const)(
    'maps tasks:listFolderEntries state %s to nullDigestOutcome %s',
    async (listingState, expectedOutcome) => {
      take('tasks:getDigest').resolve(ok({ digest: null }));
      await settle();
      take('tasks:listFolderEntries').resolve(ok({
        taskId: 'TASK_A', directory: '', state: listingState, entries: [],
      } satisfies TasksListFolderEntriesResult));
      await settle();
      expect(reader.state()?.data?.nullDigestOutcome).toBe(expectedOutcome);
      expect(reader.state()?.data?.documents).toEqual([]);
    },
  );

  it('maps a failed or rejected tasks:listFolderEntries transport call to listing-failed', async () => {
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').reject(new Error('rpc down'));
    await settle();
    expect(reader.state()?.data?.nullDigestOutcome).toBe('listing-failed');
  });

  it('updates display-only lead metadata without firing tasks:getDigest or clearing preview cache', async () => {
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    await settle();

    // Populate preview cache.
    const previewing = reader.previewDocument('context.md');
    take('tasks:getArtifact').resolve(markdown('TASK_A', 'context.md', 'ready', 'Cached excerpt'));
    await previewing;
    reader.closePreview();

    // Update display-only metadata (otherWorktreeCount, otherWorktrees, branch, searchedWorktrees).
    sessions.set([
      sessionRow(SESSION_A, [
        linkSummary({
          searchedWorktrees: 3,
          resolution: {
            resolvedFrom: 'main',
            root: 'C:/repo',
            branch: 'main',
            searchedWorktrees: 3,
            otherWorktreeCount: 2,
            otherWorktrees: ['feat/alpha', 'wt-detached'],
          },
        }),
      ]),
    ]);
    TestBed.tick();

    expect(pending).toHaveLength(0);
    expect(reader.state()?.data?.lead.searchedWorktrees).toBe(3);
    expect(reader.state()?.data?.lead.resolution?.otherWorktreeCount).toBe(2);
    expect(reader.state()?.data?.lead.resolution?.otherWorktrees).toEqual([
      'feat/alpha',
      'wt-detached',
    ]);

    // Preview cache is still warm (no new artifact RPC).
    await reader.previewDocument('context.md');
    expect(pending).toHaveLength(0);
    expect(reader.preview()).toEqual({
      file: 'context.md',
      status: 'ready',
      content: 'Cached excerpt',
    });
  });

  it('reserves digest ownership during pending refresh so live updates queue and an older same-key result settling after forced digest is dropped (F1)', async () => {
    jest.useFakeTimers();
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A', { entryCount: 3 }) }));
    await settle();
    expect(reader.state()?.data?.digest?.entryCount).toBe(3);

    // Start a pre-click live refresh whose RPC stays pending.
    changes.set({ seq: 1, change: { workspaceRoot: 'C:/repo', folderNames: ['TASK_A'] } });
    TestBed.tick();
    jest.advanceTimersByTime(300);
    const olderLiveRead = take('tasks:getDigest');

    // Click Re-check while the organization refresh stays pending.
    const deferred = deferredOrg();
    orgRpc.mockReturnValueOnce(deferred.promise);
    const rechecking = reader.recheck();
    expect(reader.rechecking()).toBe(true);

    // A second live update fires DURING pending organization refresh — must queue
    // rather than starting a concurrent digest alongside Re-check.
    changes.set({ seq: 2, change: { workspaceRoot: 'C:/repo', folderNames: ['TASK_A'] } });
    TestBed.tick();
    jest.advanceTimersByTime(300);
    expect(pending).toHaveLength(0);

    // Organization refresh applies on the same key -> single forced digest runs.
    deferred.resolve(okRead(organization({ tasks: [linkSummary()] })));
    await settle();
    expect(pending.filter((p) => p.method === 'tasks:getDigest')).toHaveLength(1);
    const forced = take('tasks:getDigest');
    expect(forced.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });

    // Forced digest settles FIRST with fresh data.
    forced.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 42 }) }));
    expect(await rechecking).toBe('loaded');
    expect(reader.rechecking()).toBe(false);
    expect(reader.state()?.data?.digest?.entryCount).toBe(42);

    // Now the older same-key live read settles AFTER the forced digest — must be dropped.
    olderLiveRead.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 1 }) }));
    await settle();
    expect(reader.state()?.data?.digest?.entryCount).toBe(42);
    expect(pending).toHaveLength(0);
  });

  it('restores settled absence and drains queued live work when Re-check fails with a pre-click foreground read still pending (F2)', async () => {
    jest.useFakeTimers();
    // Settle as confirmed-missing absence card.
    sessions.set([
      sessionRow(SESSION_A, [linkSummary({ missing: true, searchedWorktrees: 1 })]),
      sessionRow(SESSION_B, [linkSummary({ taskId: 'TASK_B' })]),
    ]);
    TestBed.tick();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    expect(reader.state()?.status).toBe('unknown');

    // Start a pre-click foreground refresh (e.g. debounced task change).
    changes.set({ seq: 1, change: { workspaceRoot: 'C:/repo' } });
    TestBed.tick();
    jest.advanceTimersByTime(300);
    const preClickRead = take('tasks:getDigest');
    expect(reader.state()?.status).toBe('loading');

    // Click Re-check while pre-click foreground read is still pending.
    const deferred = deferredOrg();
    orgRpc.mockReturnValueOnce(deferred.promise);
    const rechecking = reader.recheck();
    expect(reader.rechecking()).toBe(true);
    // Settled absence is immediately preserved (not stuck loading).
    expect(reader.state()?.status).toBe('unknown');

    // A live update arrives while Re-check owns the slot — queued for Re-check exit.
    changes.set({ seq: 2, change: { workspaceRoot: 'C:/repo' } });
    TestBed.tick();
    jest.advanceTimersByTime(300);
    expect(pending).toHaveLength(0);

    // Organization RPC fails -> restores absence + inline error and drains queued live work.
    deferred.reject(new Error('offline'));
    expect(await rechecking).toBe('failed');
    expect(reader.rechecking()).toBe(false);
    expect(reader.recheckError()).toBe('Could not re-check task folder. Try again.');
    expect(reader.state()?.status).toBe('unknown');

    // Queued live update drained in background (card remains unknown, not stuck loading).
    expect(pending.filter((p) => p.method === 'tasks:getDigest')).toHaveLength(1);
    const drained = take('tasks:getDigest');
    expect(drained.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });

    // Late pre-click foreground read settles -> dropped silently.
    preClickRead.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 99 }) }));
    await settle();
    expect(reader.state()?.status).toBe('unknown');

    // Drained live read completes cleanly.
    drained.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 7 }) }));
    await settle();
    expect(reader.state()?.status).toBe('ready');
    expect(reader.state()?.data?.digest?.entryCount).toBe(7);
  });

  it('restores settled absence and drains queued live work when Re-check is superseded by a same-target list update with a pre-click foreground read pending (F2)', async () => {
    jest.useFakeTimers();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    expect(reader.state()?.status).toBe('unknown');

    // Pre-click foreground read pending.
    reader.retry();
    const preClickRead = take('tasks:getDigest');
    expect(reader.state()?.status).toBe('loading');

    const deferred = deferredOrg();
    orgRpc.mockReturnValueOnce(deferred.promise);
    const rechecking = reader.recheck();
    expect(reader.rechecking()).toBe(true);
    expect(reader.state()?.status).toBe('unknown');

    // Queue a live update while Re-check is pending.
    changes.set({ seq: 1, change: { workspaceRoot: 'C:/repo' } });
    TestBed.tick();
    jest.advanceTimersByTime(300);
    expect(pending).toHaveLength(0);

    // Same-target list update arrives (only display metadata changed, so effect does not fire).
    sessions.set([
      sessionRow(SESSION_A, [linkSummary({ searchedWorktrees: 2 })]),
      sessionRow(SESSION_B, [linkSummary({ taskId: 'TASK_B' })]),
    ]);
    TestBed.tick();

    // Old pre-click read settles during refresh -> dropped.
    preClickRead.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 88 }) }));
    await settle();
    expect(reader.state()?.status).toBe('unknown');

    // Refresh resolves as superseded -> clears busy, keeps absence visible, drains queued live work.
    deferred.resolve(okRead(organization({ tasks: [linkSummary()] })));
    expect(await rechecking).toBe('superseded');
    expect(reader.rechecking()).toBe(false);
    expect(reader.recheckError()).toBeNull();
    expect(reader.state()?.status).toBe('unknown');

    expect(pending.filter((p) => p.method === 'tasks:getDigest')).toHaveLength(1);
    const drained = take('tasks:getDigest');
    expect(drained.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    drained.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 12 }) }));
    await settle();
    expect(reader.state()?.status).toBe('ready');
    expect(reader.state()?.data?.digest?.entryCount).toBe(12);
  });

  it('drops a same-key digest and handles coalesced away-and-back synchronously before Angular effects flush (F4)', async () => {
    // Both tab-a and tab-b share the exact same task and root (TASK_A @ C:/repo).
    sessions.set([
      sessionRow(SESSION_A, [linkSummary({ taskId: 'TASK_A' })]),
      sessionRow(SESSION_B, [linkSummary({ taskId: 'TASK_A' })]),
    ]);
    TestBed.tick();

    const tabARead = take('tasks:getDigest');

    // Switch to tab-b WITHOUT flushing effects, and settle tab-a's read immediately.
    tabId.set('tab-b');
    tabARead.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 77 }) }));
    await settle();

    // Synchronous context check dropped tab-a's same-key digest before effect flush.
    expect(reader.state()?.status).toBe('loading');
    expect(reader.state()?.data?.digest).toBeNull();

    // Now flush effects -> tab-b starts its own read.
    TestBed.tick();
    const tabBRead = take('tasks:getDigest');
    tabBRead.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 15 }) }));
    await settle();
    expect(reader.state()?.data?.digest?.entryCount).toBe(15);

    // Coalesced away-and-back during a pending Re-check without flushing effects in between.
    const deferred = deferredOrg();
    orgRpc.mockReturnValueOnce(deferred.promise);
    const rechecking = reader.recheck();
    expect(reader.rechecking()).toBe(true);

    tabId.set('tab-a');
    tabId.set('tab-b');

    // Refresh settles BEFORE TestBed.tick() — coalesced away-and-back must invalidate it.
    deferred.resolve(okRead(organization({ tasks: [linkSummary({ taskId: 'TASK_A' })] })));
    expect(await rechecking).toBe('superseded');
    expect(reader.rechecking()).toBe(false);
    expect(pending).toHaveLength(0);

    // Flushing effects observes the transition and runs a fresh normal read for tab-b.
    TestBed.tick();
    expect(pending.filter((p) => p.method === 'tasks:getDigest')).toHaveLength(1);
    const nextRead = take('tasks:getDigest');
    expect(nextRead.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    nextRead.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 16 }) }));
    await settle();
    expect(reader.state()?.data?.digest?.entryCount).toBe(16);
  });

  it('keeps the settled absence card mounted during a same-target forced digest refresh (F6)', async () => {
    sessions.set([
      sessionRow(SESSION_A, [linkSummary({ missing: true, searchedWorktrees: 1 })]),
      sessionRow(SESSION_B, [linkSummary({ taskId: 'TASK_B' })]),
    ]);
    TestBed.tick();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    expect(reader.state()?.status).toBe('unknown');

    orgRpc.mockResolvedValueOnce(
      okRead(organization({ tasks: [linkSummary({ missing: true, searchedWorktrees: 1 })] })),
    );
    const rechecking = reader.recheck();
    await settle();

    // While the forced digest is pending, state stays 'unknown' (not 'loading') while rechecking is true.
    expect(reader.rechecking()).toBe(true);
    expect(reader.state()?.status).toBe('unknown');
    const forced = take('tasks:getDigest');
    forced.resolve(ok({ digest: null }));
    await settle();

    // Still 'unknown' while the null-digest folder inspection is pending.
    expect(reader.rechecking()).toBe(true);
    expect(reader.state()?.status).toBe('unknown');
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A',
      directory: '',
      state: 'ready',
      entries: [{ name: 'context.md', kind: 'file' }],
    } satisfies TasksListFolderEntriesResult));

    expect(await rechecking).toBe('carrier-missing');
    expect(reader.rechecking()).toBe(false);
    expect(reader.state()?.status).toBe('unknown');
    expect(reader.state()?.data?.nullDigestOutcome).toBe('carrier-missing');
  });

  it('classifies Re-check outcomes accurately for folder-present and all four R2-3 failure/lead pairs (F5)', async () => {
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();

    // Folder present with task.md but digest null -> folder-present-digest-null (never confirmed-missing).
    orgRpc.mockResolvedValueOnce(
      okRead(organization({ tasks: [linkSummary({ missing: false })] })),
    );
    const presentRecheck = reader.recheck();
    await settle();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A',
      directory: '',
      state: 'ready',
      entries: [{ name: 'task.md', kind: 'file' }],
    } satisfies TasksListFolderEntriesResult));
    expect(await presentRecheck).toBe('folder-present-digest-null');

    // Four rejected/transport × missing/unresolved pairs -> listing-error.
    const pairs: Array<readonly [boolean, 'rejected' | 'transport']> = [
      [true, 'rejected'],
      [true, 'transport'],
      [false, 'rejected'],
      [false, 'transport'],
    ];
    for (const [missing, failure] of pairs) {
      orgRpc.mockResolvedValueOnce(
        okRead(
          organization({
            tasks: [
              linkSummary({
                missing,
                ...(missing ? { searchedWorktrees: 2 } : {}),
              }),
            ],
          }),
        ),
      );
      const checking = reader.recheck();
      await settle();
      take('tasks:getDigest').resolve(ok({ digest: null }));
      await settle();
      const listing = take('tasks:listFolderEntries');
      if (failure === 'rejected') {
        listing.resolve(ok({
          taskId: 'TASK_A', directory: '', state: 'rejected', entries: [],
        } satisfies TasksListFolderEntriesResult));
      } else {
        listing.reject(new Error('transport down'));
      }
      expect(await checking).toBe('listing-error');
    }
  });

  it('queues live work while only the Re-check organization RPC is pending and the digest slot is free (F1 free-slot)', async () => {
    jest.useFakeTimers();
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A', { entryCount: 3 }) }));
    await settle();
    expect(reader.state()?.data?.digest?.entryCount).toBe(3);
    expect(pending).toHaveLength(0);

    // Digest slot is free; click Re-check while only the organization RPC stays pending.
    const deferred = deferredOrg();
    orgRpc.mockReturnValueOnce(deferred.promise);
    const rechecking = reader.recheck();
    expect(reader.rechecking()).toBe(true);

    // Live work arrives during the pending organization RPC — must NOT start a digest yet.
    changes.set({ seq: 1, change: { workspaceRoot: 'C:/repo', folderNames: ['TASK_A'] } });
    TestBed.tick();
    jest.advanceTimersByTime(300);
    expect(pending).toHaveLength(0);

    // Organization refresh applies -> starts the single forced digest on the resolved root.
    deferred.resolve(okRead(organization({ tasks: [linkSummary()] })));
    await settle();
    expect(pending.filter((p) => p.method === 'tasks:getDigest')).toHaveLength(1);
    const forced = take('tasks:getDigest');
    expect(forced.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });

    forced.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 55 }) }));
    expect(await rechecking).toBe('loaded');
    expect(reader.rechecking()).toBe(false);
    expect(reader.state()?.data?.digest?.entryCount).toBe(55);
    expect(pending).toHaveLength(0);
  });

  it('returns superseded quietly without classifying the new target loading state when the root changes while a forced digest is pending (F5)', async () => {
    // Settle initial absence card on C:/repo.
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    expect(reader.state()?.status).toBe('unknown');

    // Start explicit Re-check; org refresh resolves on C:/repo so forced digest runs on C:/repo.
    orgRpc.mockResolvedValueOnce(
      okRead(organization({ tasks: [linkSummary({ missing: true, searchedWorktrees: 1 })] })),
    );
    const rechecking = reader.recheck();
    await settle();
    expect(reader.rechecking()).toBe(true);
    const forcedOld = take('tasks:getDigest');
    expect(forcedOld.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });

    // While the forced digest is pending — BEFORE Angular effects flush — a list update
    // changes the digest root to OTHER_WORKTREE (with missing: true on the new lead).
    sessions.set([
      sessionRow(SESSION_A, [
        linkSummary({
          missing: true,
          searchedWorktrees: 2,
          resolution: {
            resolvedFrom: 'worktree',
            root: OTHER_WORKTREE,
            branch: 'feat/other',
            searchedWorktrees: 2,
          },
        }),
      ]),
      sessionRow(SESSION_B, [linkSummary({ taskId: 'TASK_B' })]),
    ]);
    // New target is in loading state (its root has not been checked yet).
    expect(reader.state()?.status).toBe('loading');

    // Old forced digest settles BEFORE effects flush -> must drop silently and return 'superseded'
    // (never classify the new target's loading state as 'confirmed-missing').
    forcedOld.resolve(ok({ digest: null }));
    expect(await rechecking).toBe('superseded');
    expect(reader.rechecking()).toBe(false);
    expect(reader.recheckError()).toBeNull();
    expect(pending).toHaveLength(0);

    // Flushing effects issues the next request on the new root.
    TestBed.tick();
    expect(pending.filter((p) => p.method === 'tasks:getDigest')).toHaveLength(1);
    const nextRootRead = take('tasks:getDigest');
    expect(nextRootRead.params).toEqual({ workspaceRoot: OTHER_WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
    nextRootRead.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 19 }) }));
    await settle();
    expect(reader.state()?.status).toBe('ready');
    expect(reader.state()?.data?.digest?.entryCount).toBe(19);
  });

  it('returns superseded when the root changes after the forced digest published but before Re-check resumes (r3 F5)', async () => {
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    expect(reader.state()?.status).toBe('unknown');

    orgRpc.mockResolvedValueOnce(
      okRead(organization({ tasks: [linkSummary({ missing: false })] })),
    );
    const rechecking = reader.recheck();
    await settle();
    const forced = take('tasks:getDigest');
    expect(forced.params).toEqual({ workspaceRoot: 'C:/repo', taskId: 'TASK_A', requireRegisteredTaskRoot: true });

    // Let the forced read publish "ready" on C:/repo, and stop in the
    // microtask gap before the Re-check continuation clears `rechecking`.
    forced.resolve(ok({ digest: digestFor('TASK_A', { entryCount: 7 }) }));
    let hitGap = false;
    for (let i = 0; i < 50; i++) {
      if (reader.state()?.status === 'ready' && reader.rechecking()) {
        hitGap = true;
        break;
      }
      await Promise.resolve();
    }
    expect(hitGap).toBe(true);
    expect(reader.isRecheckTargetCurrent()).toBe(false);

    // A list update moves the task to another worktree in that gap.
    sessions.set([
      sessionRow(SESSION_A, [
        linkSummary({
          missing: false,
          resolution: {
            resolvedFrom: 'worktree',
            root: OTHER_WORKTREE,
            branch: 'feat/other',
            searchedWorktrees: 2,
          },
        }),
      ]),
      sessionRow(SESSION_B, [linkSummary({ taskId: 'TASK_B' })]),
    ]);

    expect(await rechecking).toBe('superseded');
    expect(reader.rechecking()).toBe(false);
    expect(reader.isRecheckTargetCurrent()).toBe(false);

    TestBed.tick();
    const next = take('tasks:getDigest');
    expect(next.params).toEqual({ workspaceRoot: OTHER_WORKTREE, taskId: 'TASK_A', requireRegisteredTaskRoot: true });
  });

  it('marks the Re-check target current when nothing moves (r3 F5)', async () => {
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();

    orgRpc.mockResolvedValueOnce(
      okRead(organization({ tasks: [linkSummary({ missing: false })] })),
    );
    const rechecking = reader.recheck();
    await settle();
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A', { entryCount: 7 }) }));
    expect(await rechecking).toBe('loaded');
    expect(reader.isRecheckTargetCurrent()).toBe(true);
  });

  it('invalidates isRecheckTargetCurrent when missing or resolution presence changes on the same root and task, while allowing display-only metadata updates (PR #1747 thread 4)', async () => {
    sessions.set([
      sessionRow(SESSION_A, [linkSummary({ missing: true, searchedWorktrees: 1 })]),
      sessionRow(SESSION_B, [linkSummary({ taskId: 'TASK_B' })]),
    ]);
    TestBed.tick();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();

    // Settle Re-check on confirmed-missing (missing: true, resolution: null).
    orgRpc.mockResolvedValueOnce(
      okRead(organization({ tasks: [linkSummary({ missing: true, searchedWorktrees: 1 })] })),
    );
    const first = reader.recheck();
    await settle();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    expect(await first).toBe('confirmed-missing');
    expect(reader.isRecheckTargetCurrent()).toBe(true);

    // Display-only metadata change (searchedWorktrees 1 -> 2) stays current.
    sessions.set([
      sessionRow(SESSION_A, [linkSummary({ missing: true, searchedWorktrees: 2 })]),
      sessionRow(SESSION_B, [linkSummary({ taskId: 'TASK_B' })]),
    ]);
    expect(reader.isRecheckTargetCurrent()).toBe(true);

    // Flipping `missing` to false on the exact same root+task invalidates the classified outcome.
    sessions.set([
      sessionRow(SESSION_A, [linkSummary({ missing: false })]),
      sessionRow(SESSION_B, [linkSummary({ taskId: 'TASK_B' })]),
    ]);
    expect(reader.isRecheckTargetCurrent()).toBe(false);

    // Flush effects and settle Re-check on unresolved (missing: false, resolution: null).
    TestBed.tick();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    await settle();

    orgRpc.mockResolvedValueOnce(
      okRead(organization({ tasks: [linkSummary({ missing: false })] })),
    );
    const second = reader.recheck();
    await settle();
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A', directory: '', state: 'missing', entries: [],
    } satisfies TasksListFolderEntriesResult));
    expect(await second).toBe('search-incomplete');
    expect(reader.isRecheckTargetCurrent()).toBe(true);

    // Adding a resolution on the same root+task (search-incomplete -> stale-positive) invalidates it.
    sessions.set([
      sessionRow(SESSION_A, [
        linkSummary({
          missing: false,
          resolution: {
            resolvedFrom: 'main',
            root: 'C:/repo',
            branch: null,
            searchedWorktrees: 1,
          },
        }),
      ]),
      sessionRow(SESSION_B, [linkSummary({ taskId: 'TASK_B' })]),
    ]);
    expect(reader.isRecheckTargetCurrent()).toBe(false);
  });

  it('keeps an in-flight validated Open request alive during a same-target Re-check on a carrierless card (PR #1747 thread 5)', async () => {
    // Settle initial carrierless state with `context.md` openable.
    take('tasks:getDigest').resolve(ok({ digest: null }));
    await settle();
    take('tasks:listFolderEntries').resolve(ok({
      taskId: 'TASK_A',
      directory: '',
      state: 'ready',
      entries: [{ name: 'context.md', kind: 'file' }],
    } satisfies TasksListFolderEntriesResult));
    await settle();
    expect(reader.state()?.data?.nullDigestOutcome).toBe('carrier-missing');

    // Start opening `context.md` and leave verification pending.
    const opening = reader.openDocument('context.md');
    const verify = take('tasks:readFolderMarkdown');
    expect(verify.params).toEqual({
      workspaceRoot: 'C:/repo',
      taskId: 'TASK_A',
      file: 'context.md',
      requireRegisteredTaskRoot: true,
    });

    // Click Re-check on the same target while verification is still pending.
    const deferred = deferredOrg();
    orgRpc.mockReturnValueOnce(deferred.promise);
    const rechecking = reader.recheck();
    expect(reader.rechecking()).toBe(true);

    // Verification succeeds -> must open the document rather than reporting 'stale'.
    verify.resolve(markdown('TASK_A', 'context.md'));
    await opening;
    expect(reader.openError()).toBeNull();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith({
      path: 'C:/repo/.ptah/specs/TASK_A/context.md',
      workspaceRoot: 'C:/repo',
      requireRegisteredTaskRoot: true,
      origin: undefined,
    });

    // Cleanly settle the pending Re-check.
    deferred.resolve(okRead(organization({ tasks: [linkSummary()] })));
    await settle();
    take('tasks:getDigest').resolve(ok({ digest: digestFor('TASK_A') }));
    expect(await rechecking).toBe('loaded');
  });
});
