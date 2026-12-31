import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import {
  ClaudeRpcService,
  ElectronLayoutService,
  RpcResult,
  WORKSPACE_COORDINATOR,
} from '@ptah-extension/core';
import type {
  BotRecord,
  BotSummary,
  BotsListResult,
} from '@ptah-extension/shared';
import { BehaviorSubject } from 'rxjs';
import { BotConversationStore } from './bot-conversation.store';
import { BotsClient } from './bots-client';
import { BotsPageComponent } from './bots-page.component';
import { BotsStore } from './bots.store';

const record: BotRecord = {
  id: '00000000-0000-4000-8000-000000000001',
  schemaVersion: 2,
  revision: 1,
  name: 'User helper',
  description: 'Writes notes',
  instructions: 'Help me',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
  origin: { kind: 'manual' },
  scope: { kind: 'user' },
  skills: [],
  runtime: { kind: 'default' },
  memoryScope: { kind: 'private' },
  toolRequirements: { allow: [], deny: [] },
  triggers: [],
  approvalRules: { mode: 'ask' },
};

describe('Bots page Talk to bot integration', () => {
  let fixture: ComponentFixture<BotsPageComponent>;
  let root: HTMLElement;
  const list = jest.fn();
  const get = jest.fn();
  const getAvatar = jest.fn();
  const start = jest.fn();
  const status = jest.fn();
  const runs = jest.fn();
  const transcript = jest.fn();
  const message = jest.fn();
  const stop = jest.fn();
  const setEnabled = jest.fn();
  const uploadAvatar = jest.fn();
  const call = jest.fn();
  const folders = signal([{ path: '/work', name: 'Work' }]);

  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
  });

  beforeEach(() => {
    jest.resetAllMocks();
    const disabledBot: BotSummary = {
      ...record,
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Disabled helper',
      enabled: false,
    };
    const listResult: BotsListResult = {
      summaries: [record, disabledBot],
      unreadable: [],
      unidentifiedRowCount: 0,
      archivedCount: 0,
      executionAvailable: true,
    };
    list.mockResolvedValue(new RpcResult(true, listResult));
    get.mockResolvedValue(
      new RpcResult(true, {
        record,
        diagnostics: [],
        executionAvailable: true,
      }),
    );
    getAvatar.mockResolvedValue(
      new RpcResult(true, { mediaType: 'image/png', dataBase64: 'AA==' }),
    );
    const conversation = {
      id: '00000000-0000-4000-8000-000000000010',
      botId: record.id,
      botName: record.name,
      workspaceRoot: '/work',
      phase: 'idle' as const,
      currentRevision: record.revision,
      activeRun: null,
      queued: [],
      activeLink: null,
      rolloverPrompt: null,
      lastRolloverFailure: null,
    };
    start.mockResolvedValue(new RpcResult(true, { conversation }));
    status.mockResolvedValue(new RpcResult(true, { conversation }));
    runs.mockResolvedValue(
      new RpcResult(true, { runs: [], links: [], nextCursor: null }),
    );
    transcript.mockResolvedValue(
      new RpcResult(true, { entries: [], nextCursor: null }),
    );
    call.mockImplementation(async (method: string) => {
      if (method === 'skillsSh:listInstalled')
        return new RpcResult(true, { skills: [] });
      if (method === 'agent:getClaudeBuiltins')
        return new RpcResult(true, { tools: [{ id: 'Bash' }] });
      if (method === 'agent:detectClis')
        return new RpcResult(true, { clis: [] });
      if (method === 'agent:listCliModels') return new RpcResult(true, {});
      if (method === 'ptahCli:list') return new RpcResult(true, { agents: [] });
      return new RpcResult(true, { models: [], totalCount: 0 });
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: BotsClient,
          useValue: {
            list,
            get,
            getAvatar,
            start,
            status,
            runs,
            transcript,
            message,
            stop,
            setEnabled,
            uploadAvatar,
            rollover: jest.fn(),
          },
        },
        {
          provide: ElectronLayoutService,
          useValue: {
            workspaceFolders: folders,
            activeWorkspace: () => folders()[0],
          },
        },
        {
          provide: WORKSPACE_COORDINATOR,
          useValue: { confirm: jest.fn(async () => false) },
        },
      ],
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it('shows Talk to bot only for enabled bots when executionAvailable is true and toggles between conversation panel and editor', async () => {
    fixture = TestBed.createComponent(BotsPageComponent);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(root.textContent).not.toContain('Bots cannot start yet');
    const talkButtons = root.querySelectorAll(
      '[data-testid="row-talk-to-bot"]',
    );
    expect(talkButtons).toHaveLength(1);
    expect(talkButtons[0]?.getAttribute('aria-label')).toBe(
      'Talk to bot - User helper',
    );
    (talkButtons[0] as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('ptah-bot-conversation-panel')).not.toBeNull();
    expect(root.querySelector('ptah-bot-editor')).toBeNull();
    expect(start).toHaveBeenCalledWith({
      botId: record.id,
      workspaceRoot: '/work',
    });

    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-edit-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('ptah-bot-conversation-panel')).toBeNull();
    expect(root.querySelector('ptah-bot-editor')).not.toBeNull();
  });

  describe('bot link in the query', () => {
    async function openWith(params: Record<string, string>) {
      const queryParamMap = new BehaviorSubject(convertToParamMap(params));
      TestBed.overrideProvider(ActivatedRoute, {
        useValue: { queryParamMap },
      });
      const navigate = jest
        .spyOn(TestBed.inject(Router), 'navigate')
        .mockImplementation(async () => {
          queryParamMap.next(convertToParamMap({}));
          return true;
        });
      fixture = TestBed.createComponent(BotsPageComponent);
      root = fixture.nativeElement;
      for (let i = 0; i < 4; i++) {
        fixture.detectChanges();
        await fixture.whenStable();
      }
      return { navigate, queryParamMap };
    }

    it('opens the conversation once for mode=talk and clears the query', async () => {
      const { navigate } = await openWith({ botId: record.id, mode: 'talk' });

      expect(root.querySelector('ptah-bot-conversation-panel')).not.toBeNull();
      expect(start).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledWith(
        [],
        expect.objectContaining({ queryParams: {}, replaceUrl: true }),
      );
    });

    it('opens the editor and starts nothing without mode=talk', async () => {
      await openWith({ botId: record.id });

      expect(root.querySelector('ptah-bot-conversation-panel')).toBeNull();
      expect(root.querySelector('ptah-bot-editor')).not.toBeNull();
      expect(get).toHaveBeenCalledTimes(1);
      expect(start).not.toHaveBeenCalled();
    });

    it('reads a selected bot again when a link opens it, because the draft card can change it', async () => {
      const off = new RpcResult(true, {
        record: { ...record, enabled: false },
        diagnostics: [],
        executionAvailable: true,
      });
      get.mockResolvedValueOnce(off).mockResolvedValueOnce(off);
      const { queryParamMap } = await openWith({ botId: record.id });
      expect(get).toHaveBeenCalledTimes(1);

      for (const [params, reads] of [
        [{ botId: record.id }, 2],
        [{ botId: record.id, mode: 'talk' }, 3],
      ] as const) {
        queryParamMap.next(convertToParamMap(params));
        for (let i = 0; i < 4; i++) {
          fixture.detectChanges();
          await fixture.whenStable();
        }
        expect(get).toHaveBeenCalledTimes(reads);
      }
      expect(start).toHaveBeenCalledTimes(1);
    });

    async function settle() {
      for (let i = 0; i < 4; i++) {
        fixture.detectChanges();
        await fixture.whenStable();
      }
    }
    const answer = (changes: Partial<BotRecord>, executionAvailable = true) =>
      new RpcResult(true, {
        record: { ...record, ...changes },
        diagnostics: [],
        executionAvailable,
      });

    it('shows the changed record in the editor after a link to the open bot', async () => {
      const { queryParamMap } = await openWith({ botId: record.id });
      const title = () => root.querySelector('#bot-editor-title')?.textContent;
      expect(title()).toContain('User helper');

      get.mockResolvedValueOnce(answer({ name: 'Renamed helper' }));
      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();

      expect(title()).toContain('Renamed helper');
    });

    it.each([{}, { mode: 'talk' }])(
      'waits for an avatar upload before a link reads the open bot again (%j)',
      async (mode) => {
        const { queryParamMap } = await openWith({ botId: record.id });
        const store = fixture.debugElement.injector.get(BotsStore);
        const confirm = TestBed.inject(WORKSPACE_COORDINATOR)
          .confirm as jest.Mock;
        let finishUpload!: () => void;
        uploadAvatar.mockReturnValueOnce(
          new Promise((resolve) => {
            finishUpload = () =>
              resolve(new RpcResult(true, { imageId: 'a'.repeat(64) }));
          }),
        );
        const uploading = store.uploadAvatar({
          mediaType: 'image/png',
          dataBase64: 'AA==',
        });

        queryParamMap.next(convertToParamMap({ botId: record.id, ...mode }));
        await settle();
        expect(get).toHaveBeenCalledTimes(1);

        finishUpload();
        await uploading;
        await settle();

        // Talk asks first and the user keeps the edit; the editor link keeps it.
        expect(confirm).toHaveBeenCalledTimes('mode' in mode ? 1 : 0);
        expect(get).toHaveBeenCalledTimes(1);
        expect(start).not.toHaveBeenCalled();
        expect(store.draft()?.definition.avatar).toEqual({
          kind: 'image',
          imageId: 'a'.repeat(64),
        });
      },
    );

    it('keeps the editor and the error when the read of the open bot fails', async () => {
      const { queryParamMap } = await openWith({ botId: record.id });
      get.mockResolvedValueOnce(
        new RpcResult(false, undefined, 'Bot not found.', 'BOT_NOT_FOUND'),
      );

      queryParamMap.next(convertToParamMap({ botId: record.id, mode: 'talk' }));
      await settle();

      expect(get).toHaveBeenCalledTimes(2);
      expect(start).not.toHaveBeenCalled();
      expect(root.querySelector('ptah-bot-conversation-panel')).toBeNull();
      expect(root.querySelector('ptah-bot-editor')).not.toBeNull();
      expect(root.textContent).toContain('This bot no longer exists.');
    });

    it('opens the editor when the read says that bots cannot run here', async () => {
      get.mockResolvedValueOnce(answer({}, false));
      await openWith({ botId: record.id, mode: 'talk' });

      expect(get).toHaveBeenCalledTimes(1);
      expect(start).not.toHaveBeenCalled();
      expect(root.querySelector('ptah-bot-conversation-panel')).toBeNull();
      expect(root.querySelector('ptah-bot-editor')).not.toBeNull();
    });

    it('keeps the open panel and its unsent text when bots cannot run any more', async () => {
      const { queryParamMap } = await openWith({
        botId: record.id,
        mode: 'talk',
      });
      const composer = () =>
        root.querySelector<HTMLTextAreaElement>('textarea');
      const text = composer();
      if (!text) throw new Error('Missing composer');
      text.value = 'Not sent yet';
      text.dispatchEvent(new Event('input'));

      get.mockResolvedValue(answer({}, false));
      // The second link starts when the page already knows it.
      for (const reads of [2, 3]) {
        queryParamMap.next(
          convertToParamMap({ botId: record.id, mode: 'talk' }),
        );
        await settle();
        expect(get).toHaveBeenCalledTimes(reads);
        expect(composer()?.value).toBe('Not sent yet');
      }
      expect(start).toHaveBeenCalledTimes(1);
    });

    it('drops a waiting link when the workspace changes', async () => {
      const { queryParamMap } = await openWith({ botId: record.id });
      uploadAvatar.mockReturnValueOnce(new Promise(() => undefined));
      void fixture.debugElement.injector
        .get(BotsStore)
        .uploadAvatar({ mediaType: 'image/png', dataBase64: 'AA==' });
      queryParamMap.next(convertToParamMap({ botId: record.id, mode: 'talk' }));
      await settle();

      folders.set([{ path: '/next', name: 'Next' }]);
      try {
        await settle();
        expect(list).toHaveBeenCalledTimes(2);
        expect(get).toHaveBeenCalledTimes(1);
        expect(start).not.toHaveBeenCalled();
      } finally {
        folders.set([{ path: '/work', name: 'Work' }]);
      }
    });

    it('does not let an older link replace a newer one', async () => {
      const newer = '44444444-4444-4444-8444-444444444444';
      const { queryParamMap } = await openWith({});
      const before = (await list.mock.results[0]
        .value) as RpcResult<BotsListResult>;
      let finishList!: () => void;
      list.mockReturnValueOnce(
        new Promise((resolve) => {
          finishList = () =>
            resolve(
              new RpcResult(true, {
                ...before.data,
                summaries: [record, { ...record, id: newer }],
              }),
            );
        }),
      );
      queryParamMap.next(convertToParamMap({ botId: newer }));
      await settle();
      expect(list).toHaveBeenCalledTimes(2);
      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();
      expect(get).toHaveBeenCalledTimes(1);

      finishList();
      await settle();
      expect(get).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledWith({ id: record.id });
    });

    it('shows a failed read of another bot after Back closed the detail', async () => {
      const other = '33333333-3333-4333-8333-333333333333';
      const { queryParamMap } = await openWith({ botId: record.id });
      fixture.componentInstance['back']();
      await settle();
      get.mockResolvedValueOnce(
        new RpcResult(false, undefined, 'Bot not found.', 'BOT_NOT_FOUND'),
      );

      queryParamMap.next(convertToParamMap({ botId: other, mode: 'talk' }));
      await settle();

      expect(root.querySelector('ptah-bot-editor')).toBeNull();
      expect(root.textContent).toContain('This bot no longer exists.');
    });

    it.each(['pending', 'failed'])(
      'does not take a link into another workspace while the first list is %s',
      async (state) => {
        list.mockReturnValueOnce(
          state === 'pending'
            ? new Promise(() => undefined)
            : Promise.resolve(new RpcResult(false, undefined, 'Offline')),
        );
        await openWith({ botId: record.id, mode: 'talk' });

        folders.set([{ path: '/next', name: 'Next' }]);
        try {
          await settle();
          expect(list.mock.calls.length).toBeGreaterThan(1);
          expect(get).not.toHaveBeenCalled();
          expect(start).not.toHaveBeenCalled();
        } finally {
          folders.set([{ path: '/work', name: 'Work' }]);
        }
      },
    );

    it('keeps a link while the first workspace is still unknown', async () => {
      folders.set([]);
      list.mockResolvedValueOnce(new RpcResult(false, undefined, 'No folder'));
      try {
        await openWith({ botId: record.id, mode: 'talk' });
        expect(start).not.toHaveBeenCalled();
      } finally {
        folders.set([{ path: '/work', name: 'Work' }]);
      }
      await settle();

      expect(start).toHaveBeenCalledTimes(1);
    });

    it('waits for the last list when another read overtakes the read of a link', async () => {
      const newer = '44444444-4444-4444-8444-444444444444';
      const { queryParamMap } = await openWith({ botId: record.id });
      const store = fixture.debugElement.injector.get(BotsStore);
      const before = store.list() as BotsListResult;
      const after = new RpcResult(true, {
        ...before,
        summaries: [record, { ...record, id: newer }],
      });
      const finish: (() => void)[] = [];
      for (let i = 0; i < 2; i++) {
        list.mockReturnValueOnce(
          new Promise((resolve) => finish.push(() => resolve(after))),
        );
      }
      list.mockResolvedValue(after);
      queryParamMap.next(convertToParamMap({ botId: newer }));
      await settle();
      // A finished save reads the list again.
      void store.refresh();
      finish[0]();
      await settle();
      expect(get).toHaveBeenCalledTimes(1);
      expect(list).toHaveBeenCalledTimes(3);
      finish[1]();
      await settle();

      expect(list).toHaveBeenCalledTimes(3);
      expect(root.textContent).not.toContain('is not in this list');
      expect(get).toHaveBeenLastCalledWith({ id: newer });
    });

    it('drops a queued link as soon as a newer one arrives', async () => {
      const { navigate, queryParamMap } = await openWith({ botId: record.id });
      const store = fixture.debugElement.injector.get(BotsStore);
      let finishUpload!: () => void;
      uploadAvatar.mockReturnValueOnce(
        new Promise((resolve) => {
          finishUpload = () =>
            resolve(new RpcResult(false, undefined, 'Upload failed'));
        }),
      );
      const uploading = store.uploadAvatar({
        mediaType: 'image/png',
        dataBase64: 'AA==',
      });
      queryParamMap.next(convertToParamMap({ botId: record.id, mode: 'talk' }));
      await settle();

      // The router still clears the address of the newer link.
      navigate.mockReturnValueOnce(new Promise(() => undefined));
      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();
      finishUpload();
      await uploading;
      await settle();

      expect(get).toHaveBeenCalledTimes(1);
      expect(start).not.toHaveBeenCalled();
    });

    it('keeps unsaved edits when a link meets a held run and bots cannot run', async () => {
      const { queryParamMap } = await openWith({
        botId: record.id,
        mode: 'talk',
      });
      const running = {
        ...(await start.mock.results[0].value).data.conversation,
        phase: 'working' as const,
      };
      status.mockResolvedValue(new RpcResult(true, { conversation: running }));
      await fixture.debugElement.injector.get(BotConversationStore).refresh();
      get.mockResolvedValue(answer({}, false));
      queryParamMap.next(convertToParamMap({ botId: record.id, mode: 'talk' }));
      await settle();
      root
        .querySelector<HTMLButtonElement>('[data-testid="bot-edit-btn"]')
        ?.click();
      await settle();
      const store = fixture.debugElement.injector.get(BotsStore);
      store.patchDraft({ name: 'Edited' });

      queryParamMap.next(convertToParamMap({ botId: record.id, mode: 'talk' }));
      await settle();

      expect(
        TestBed.inject(WORKSPACE_COORDINATOR).confirm,
      ).not.toHaveBeenCalled();
      expect(store.draft()?.definition.name).toBe('Edited');
      expect(root.querySelector('ptah-bot-editor')).not.toBeNull();
    });

    it('does not repeat an editor error after Back', async () => {
      const { queryParamMap } = await openWith({ botId: record.id });
      get.mockResolvedValueOnce(
        new RpcResult(false, undefined, 'Bot not found.', 'BOT_NOT_FOUND'),
      );
      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();
      expect(root.textContent).toContain('This bot no longer exists.');

      fixture.componentInstance['back']();
      await settle();
      expect(root.textContent).not.toContain('This bot no longer exists.');
    });

    it('opens a second link while the page stays open', async () => {
      const { queryParamMap } = await openWith({});
      expect(get).not.toHaveBeenCalled();

      queryParamMap.next(convertToParamMap({ botId: record.id, mode: 'talk' }));
      for (let i = 0; i < 4; i++) {
        fixture.detectChanges();
        await fixture.whenStable();
      }
      expect(start).toHaveBeenCalledTimes(1);
    });

    it('keeps a link that meets a busy page and opens it when the page is free', async () => {
      const { navigate, queryParamMap } = await openWith({});
      let finishGet!: () => void;
      get.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishGet = () =>
              resolve(new RpcResult(false, undefined, 'Not available'));
          }),
      );
      // The page gets busy while the query is being cleared.
      navigate.mockImplementationOnce(async () => {
        queryParamMap.next(convertToParamMap({}));
        root
          .querySelector<HTMLButtonElement>('ptah-bot-list-row button')
          ?.click();
        return true;
      });
      queryParamMap.next(convertToParamMap({ botId: record.id, mode: 'talk' }));
      for (let i = 0; i < 4; i++) {
        fixture.detectChanges();
        await fixture.whenStable();
      }
      expect(get).toHaveBeenCalledTimes(1);
      expect(start).not.toHaveBeenCalled();

      finishGet();
      for (let i = 0; i < 4; i++) {
        fixture.detectChanges();
        await fixture.whenStable();
      }
      expect(start).toHaveBeenCalledTimes(1);
      expect(root.querySelector('ptah-bot-conversation-panel')).not.toBeNull();
    });

    it('reloads the list once for an unknown bot, then says that it is not there', async () => {
      await openWith({ botId: '99999999-9999-4999-8999-999999999999' });
      fixture.detectChanges();

      expect(list).toHaveBeenCalledTimes(2);
      expect(get).not.toHaveBeenCalled();
      expect(root.querySelector('p[role="status"]')?.textContent).toContain(
        'The linked bot is not in this list.',
      );
    });
  });

  it('CR-5076076353: keeps current view and shows selection error when bots:get fails in talkToBot', async () => {
    const botB: BotSummary = {
      ...record,
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Second helper',
    };
    list.mockResolvedValue(
      new RpcResult(true, {
        summaries: [record, botB],
        unreadable: [],
        unidentifiedRowCount: 0,
        archivedCount: 0,
        executionAvailable: true,
      }),
    );

    fixture = TestBed.createComponent(BotsPageComponent);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    // Select bot A into Talk mode first.
    const talkButtons = () =>
      root.querySelectorAll<HTMLButtonElement>(
        '[data-testid="row-talk-to-bot"]',
      );
    expect(talkButtons()).toHaveLength(2);
    talkButtons()[0].click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(root.querySelector('ptah-bot-conversation-panel')).not.toBeNull();
    expect(root.textContent).toContain('User helper');
    start.mockClear();

    // Clicking Talk on bot B fails bots:get -> must stay on bot A, not call start, and show error.
    get.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'Bot not found.', 'BOT_NOT_FOUND'),
    );
    talkButtons()[1].click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(start).not.toHaveBeenCalled();
    expect(root.querySelector('ptah-bot-conversation-panel')).not.toBeNull();
    expect(
      root.querySelector('#bot-conversation-title')?.textContent,
    ).toContain('User helper');
    expect(root.textContent).toContain('This bot no longer exists.');

    // Switch to Edit mode for bot A, then fail bots:get on Talk for bot B -> stays in Edit mode for bot A.
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-edit-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('ptah-bot-editor')).not.toBeNull();

    get.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'Bot not found.', 'BOT_NOT_FOUND'),
    );
    talkButtons()[1].click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(start).not.toHaveBeenCalled();
    expect(root.querySelector('ptah-bot-conversation-panel')).toBeNull();
    expect(root.querySelector('ptah-bot-editor')).not.toBeNull();
    expect(root.querySelector('#bot-editor-title')?.textContent).toContain(
      'User helper',
    );
    expect(root.textContent).toContain('This bot no longer exists.');
  });

  it('Major 4: clicking Talk again for the active bot and workspace preserves draft and clientMessageId deduplication', async () => {
    const uuidSpy = jest
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce('11111111-1111-4111-8111-111111111111')
      .mockReturnValueOnce('22222222-2222-4222-8222-222222222222');

    fixture = TestBed.createComponent(BotsPageComponent);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const talkBtn = () =>
      root.querySelector<HTMLButtonElement>('[data-testid="row-talk-to-bot"]');
    talkBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(start).toHaveBeenCalledTimes(1);

    const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('Missing conversation textarea');
    textarea.value = 'Retry after reopening Talk';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    message.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'RPC timeout', 'SEND_TIMEOUT'),
    );
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(message).toHaveBeenCalledTimes(1);
    expect(message.mock.calls[0]?.[0].clientMessageId).toBe(
      '11111111-1111-4111-8111-111111111111',
    );

    // Clicking Talk on the same row again must not restart the store or clear deduplication.
    talkBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(start).toHaveBeenCalledTimes(1);
    expect(root.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe(
      'Retry after reopening Talk',
    );

    message.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'RPC timeout', 'SEND_TIMEOUT'),
    );
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(message).toHaveBeenCalledTimes(2);
    expect(message.mock.calls[1]?.[0].clientMessageId).toBe(
      '11111111-1111-4111-8111-111111111111',
    );

    // Leaving Talk for Edit clears the conversation store; returning to Talk allocates a fresh ID.
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-edit-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    talkBtn()?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(start).toHaveBeenCalledTimes(2);
    const reopenedTextarea =
      root.querySelector<HTMLTextAreaElement>('textarea');
    if (!reopenedTextarea) throw new Error('Missing reopened textarea');
    reopenedTextarea.value = 'Fresh after edit';
    reopenedTextarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    message.mockResolvedValueOnce(
      new RpcResult(false, undefined, 'RPC timeout', 'SEND_TIMEOUT'),
    );
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(message).toHaveBeenCalledTimes(3);
    expect(message.mock.calls[2]?.[0].clientMessageId).toBe(
      '22222222-2222-4222-8222-222222222222',
    );
    expect(uuidSpy).toHaveBeenCalledTimes(2);
  });

  it('keeps Talk reachable from editor and Stop enabled after disabling a bot with an active conversation, and hides Talk when idle', async () => {
    const activeRun = {
      id: '00000000-0000-4000-8000-000000000181',
      sequence: 1,
      kind: 'message' as const,
      source: 'ui' as const,
      state: 'running' as const,
      prompt: 'Long running task',
      botName: record.name,
      revision: record.revision,
      config: null,
      steersRunId: null,
      sessionId: 'sdk-1',
      error: null,
      queuedAt: 1000,
      startedAt: 1001,
      endedAt: null,
    };
    const workingConv = {
      id: '00000000-0000-4000-8000-000000000010',
      botId: record.id,
      botName: record.name,
      workspaceRoot: '/work',
      phase: 'working' as const,
      currentRevision: record.revision,
      activeRun,
      queued: [],
      activeLink: null,
      rolloverPrompt: null,
      lastRolloverFailure: null,
    };
    const idleConv = {
      ...workingConv,
      phase: 'idle' as const,
      activeRun: null,
    };

    fixture = TestBed.createComponent(BotsPageComponent);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    // Open Talk and start an active run.
    root
      .querySelector<HTMLButtonElement>('[data-testid="row-talk-to-bot"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(start).toHaveBeenCalledTimes(1);

    const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('Missing textarea');
    textarea.value = 'Long running task';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    message.mockResolvedValueOnce(
      new RpcResult(true, { run: activeRun, conversation: workingConv }),
    );
    status.mockResolvedValueOnce(
      new RpcResult(true, { conversation: workingConv }),
    );
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    // Switch to editor while active run is still running, then disable the bot.
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-edit-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('ptah-bot-editor')).not.toBeNull();

    setEnabled.mockResolvedValueOnce(
      new RpcResult(true, {
        record: { ...record, revision: 2, enabled: false },
        diagnostics: [],
      }),
    );
    const toggle = root.querySelector<HTMLInputElement>('[role="switch"]');
    if (!toggle) throw new Error('Missing Enabled switch');
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();

    // Talk stays reachable in editor because the active conversation is still open.
    const editorTalkBtn = root.querySelector<HTMLButtonElement>(
      '[data-testid="editor-talk-to-bot"]',
    );
    expect(editorTalkBtn).not.toBeNull();

    // Selecting the same bot in the roster keeps its active conversation.
    root.querySelector<HTMLButtonElement>('button.bot-row')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(
      root.querySelector('[data-testid="editor-talk-to-bot"]'),
    ).not.toBeNull();

    // Clicking Talk returns to the conversation panel without calling bots:start on the disabled bot.
    editorTalkBtn?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(start).toHaveBeenCalledTimes(1);
    expect(root.querySelector('ptah-bot-conversation-panel')).not.toBeNull();
    expect(
      root.querySelector('[data-testid="bot-conversation-disabled"]')
        ?.textContent,
    ).toContain('disabled');
    expect(
      root.querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]')
        ?.disabled,
    ).toBe(true);
    expect(
      root.querySelector<HTMLButtonElement>('[data-testid="bot-steer-btn"]')
        ?.disabled,
    ).toBe(true);

    const stopBtn = root.querySelector<HTMLButtonElement>(
      '[data-testid="bot-stop-btn"]',
    );
    expect(stopBtn?.disabled).toBe(false);

    // Stopping succeeds and disables Stop once idle.
    stop.mockResolvedValueOnce(
      new RpcResult(true, {
        stoppedRunId: activeRun.id,
        cancelled: [],
        conversation: idleConv,
      }),
    );
    status.mockResolvedValueOnce(
      new RpcResult(true, { conversation: idleConv }),
    );
    stopBtn?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(
      root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]')
        ?.disabled,
    ).toBe(true);

    // Returning to editor once idle hides Talk for the disabled bot.
    root
      .querySelector<HTMLButtonElement>('[data-testid="bot-edit-btn"]')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="editor-talk-to-bot"]')).toBeNull();
  });
  describe('active work of a disabled bot', () => {
    const activeRun = {
      id: '00000000-0000-4000-8000-000000000181',
      sequence: 1,
      kind: 'message' as const,
      source: 'ui' as const,
      state: 'running' as const,
      prompt: 'Long running task',
      botName: record.name,
      revision: record.revision,
      config: null,
      steersRunId: null,
      sessionId: 'sdk-1',
      error: null,
      queuedAt: 1000,
      startedAt: 1001,
      endedAt: null,
    };
    const convOf = (phase: 'working' | 'idle') => ({
      id: '00000000-0000-4000-8000-000000000010',
      botId: record.id,
      botName: record.name,
      workspaceRoot: '/work',
      phase,
      currentRevision: record.revision,
      activeRun: phase === 'working' ? activeRun : null,
      queued: [],
      activeLink: null,
      rolloverPrompt: null,
      lastRolloverFailure: null,
    });
    const editorTalk = () =>
      root.querySelector<HTMLButtonElement>(
        '[data-testid="editor-talk-to-bot"]',
      );
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };

    /** Talk, send a long run, open the editor and disable the bot. */
    const startRunThenDisable = async () => {
      fixture = TestBed.createComponent(BotsPageComponent);
      root = fixture.nativeElement;
      fixture.detectChanges();
      await settle();
      root
        .querySelector<HTMLButtonElement>('[data-testid="row-talk-to-bot"]')
        ?.click();
      await settle();
      const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
      if (!textarea) throw new Error('Missing textarea');
      textarea.value = 'Long running task';
      textarea.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      message.mockResolvedValueOnce(
        new RpcResult(true, {
          run: activeRun,
          conversation: convOf('working'),
        }),
      );
      status.mockResolvedValue(
        new RpcResult(true, { conversation: convOf('working') }),
      );
      root
        .querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]')
        ?.click();
      await settle();
      root
        .querySelector<HTMLButtonElement>('[data-testid="bot-edit-btn"]')
        ?.click();
      await settle();
      setEnabled.mockResolvedValueOnce(
        new RpcResult(true, {
          record: { ...record, revision: 2, enabled: false },
          diagnostics: [],
        }),
      );
      const toggle = root.querySelector<HTMLInputElement>('[role="switch"]');
      if (!toggle) throw new Error('Missing Enabled switch');
      toggle.checked = false;
      toggle.dispatchEvent(new Event('change'));
      await settle();
    };

    it('keeps Talk and Stop after Back and selecting the same bot (narrow layout)', async () => {
      await startRunThenDisable();
      expect(editorTalk()).not.toBeNull();
      editorTalk()?.click();
      await settle();
      expect(
        root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]')
          ?.disabled,
      ).toBe(false);

      const back = Array.from(root.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Back to bots'),
      );
      if (!back) throw new Error('Missing Back button');
      back.click();
      await settle();
      root.querySelector<HTMLButtonElement>('button.bot-row')?.click();
      await settle();

      expect(editorTalk()).not.toBeNull();
      editorTalk()?.click();
      await settle();
      expect(
        root.querySelector<HTMLButtonElement>('[data-testid="bot-stop-btn"]')
          ?.disabled,
      ).toBe(false);
      expect(start).toHaveBeenCalledTimes(1);
    });

    it('drops the conversation that is held outside the Talk view when its work ends', async () => {
      await startRunThenDisable();
      expect(editorTalk()).not.toBeNull();
      const convStore = fixture.debugElement.injector.get(BotConversationStore);
      expect(convStore.botId()).toBe(record.id);

      status.mockResolvedValue(
        new RpcResult(true, { conversation: convOf('idle') }),
      );
      await convStore.refresh();
      fixture.detectChanges();

      expect(convStore.botId()).toBeNull();
      expect(editorTalk()).toBeNull();
    });
  });

  describe('Back during a pending send', () => {
    it('keeps the conversation so the reply of the pending send still applies', async () => {
      fixture = TestBed.createComponent(BotsPageComponent);
      root = fixture.nativeElement;
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      root
        .querySelector<HTMLButtonElement>('[data-testid="row-talk-to-bot"]')
        ?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      const activeRun = {
        id: '00000000-0000-4000-8000-000000000201',
        sequence: 1,
        kind: 'message' as const,
        source: 'ui' as const,
        state: 'running' as const,
        prompt: 'Pending send',
        botName: record.name,
        revision: record.revision,
        config: null,
        steersRunId: null,
        sessionId: 'sdk-1',
        error: null,
        queuedAt: 1000,
        startedAt: 1001,
        endedAt: null,
      };
      const workingConv = {
        id: '00000000-0000-4000-8000-000000000010',
        botId: record.id,
        botName: record.name,
        workspaceRoot: '/work',
        phase: 'working' as const,
        currentRevision: record.revision,
        activeRun,
        queued: [],
        activeLink: null,
        rolloverPrompt: null,
        lastRolloverFailure: null,
      };

      const textarea = root.querySelector<HTMLTextAreaElement>('textarea');
      if (!textarea) throw new Error('Missing textarea');
      textarea.value = 'Pending send';
      textarea.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      let resolveMessage!: (value: unknown) => void;
      message.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveMessage = resolve;
        }),
      );
      root
        .querySelector<HTMLButtonElement>('[data-testid="bot-send-btn"]')
        ?.click();
      await fixture.whenStable();
      fixture.detectChanges();

      const back = Array.from(root.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Back to bots'),
      );
      if (!back) throw new Error('Missing Back button');
      back.click();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(root.querySelector('ptah-bot-conversation-panel')).toBeNull();
      const convStore = fixture.debugElement.injector.get(BotConversationStore);
      expect(convStore.botId()).toBe(record.id);

      status.mockResolvedValue(
        new RpcResult(true, { conversation: workingConv }),
      );
      resolveMessage(
        new RpcResult(true, { run: activeRun, conversation: workingConv }),
      );
      await fixture.whenStable();
      fixture.detectChanges();

      expect(convStore.conversation()?.phase).toBe('working');
    });
  });
});
