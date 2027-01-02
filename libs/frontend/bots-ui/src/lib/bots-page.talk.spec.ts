import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import {
  ClaudeRpcService,
  ElectronLayoutService,
  RpcResult,
  WORKSPACE_COORDINATOR,
} from '@ptah-extension/core';
import { BotTabLauncherService } from '@ptah-extension/chat';
import type {
  BotRecord,
  BotSummary,
  BotsListResult,
} from '@ptah-extension/shared';
import { BehaviorSubject } from 'rxjs';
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

describe('Bots page Talk to bot and bot links', () => {
  let fixture: ComponentFixture<BotsPageComponent>;
  let root: HTMLElement;
  const list = jest.fn();
  const get = jest.fn();
  const getAvatar = jest.fn();
  const runs = jest.fn();
  const transcript = jest.fn();
  const uploadAvatar = jest.fn();
  const call = jest.fn();
  const open = jest.fn();
  const confirm = jest.fn();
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
    open.mockResolvedValue({ ok: true, tabId: 'bot-tab' });
    confirm.mockResolvedValue(false);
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
            runs,
            transcript,
            uploadAvatar,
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
          useValue: { confirm },
        },
        { provide: BotTabLauncherService, useValue: { open } },
      ],
    });
  });

  afterEach(() => jest.restoreAllMocks());

  async function settle() {
    for (let i = 0; i < 4; i++) {
      fixture.detectChanges();
      await fixture.whenStable();
    }
    fixture.detectChanges();
  }
  async function createPage() {
    fixture = TestBed.createComponent(BotsPageComponent);
    root = fixture.nativeElement;
    await settle();
  }
  const talk = (from: 'row' | 'editor') =>
    root.querySelector<HTMLButtonElement>(
      `[data-testid="${from}-talk-to-bot"]`,
    );
  const errorText = () =>
    root.querySelector('ptah-alert[tone="error"]')?.textContent ?? '';

  describe('Talk to bot', () => {
    it('opens the chat tab from the row of an enabled bot', async () => {
      await createPage();
      expect(root.textContent).not.toContain('Bots cannot start yet');
      expect(
        root.querySelectorAll('[data-testid="row-talk-to-bot"]'),
      ).toHaveLength(1);

      talk('row')?.click();
      await settle();

      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith({
        botId: record.id,
        botName: record.name,
        workspaceRoot: '/work',
      });
      expect(errorText()).toBe('');
      expect(get).not.toHaveBeenCalled();
    });

    it('opens the chat tab from the editor in the workspace of the bot', async () => {
      const scoped: BotRecord = {
        ...record,
        scope: { kind: 'workspace', workspaceRoot: '/other' },
      };
      list.mockResolvedValue(
        new RpcResult(true, {
          summaries: [scoped],
          unreadable: [],
          unidentifiedRowCount: 0,
          archivedCount: 0,
          executionAvailable: true,
        }),
      );
      get.mockResolvedValue(
        new RpcResult(true, {
          record: scoped,
          diagnostics: [],
          executionAvailable: true,
        }),
      );
      await createPage();
      root.querySelector<HTMLButtonElement>('.bot-row')?.click();
      await settle();
      talk('editor')?.click();
      await settle();

      expect(open).toHaveBeenCalledWith(
        expect.objectContaining({
          botId: record.id,
          workspaceRoot: '/other',
        }),
      );
    });

    it('sends no workspace when none is open', async () => {
      folders.set([]);
      try {
        await createPage();
        talk('row')?.click();
        await settle();
        expect(open).toHaveBeenCalledWith(
          expect.objectContaining({ workspaceRoot: null }),
        );
      } finally {
        folders.set([{ path: '/work', name: 'Work' }]);
      }
    });

    it.each(['row', 'editor'] as const)(
      'shows why the tab did not open from the %s, and drops it on the next try',
      async (from) => {
        open.mockResolvedValueOnce({
          ok: false,
          message: 'Could not open User helper. Try again.',
        });
        await createPage();
        root.querySelector<HTMLButtonElement>('.bot-row')?.click();
        await settle();

        talk(from)?.click();
        await settle();
        expect(root.querySelector('.bot-row')).not.toBeNull();
        expect(root.textContent).toContain(
          'Could not open User helper. Try again.',
        );

        talk(from)?.click();
        await settle();
        expect(open).toHaveBeenCalledTimes(2);
        expect(root.textContent).not.toContain('Could not open User helper');
      },
    );

    it('ignores a second click while the tab opens', async () => {
      let finish!: () => void;
      open.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, tabId: 'bot-tab' });
        }),
      );
      await createPage();
      talk('row')?.click();
      talk('row')?.click();
      await settle();
      talk('row')?.click();
      await settle();
      expect(open).toHaveBeenCalledTimes(1);
      finish();
      await settle();
    });

    it('asks before it drops unsaved edits', async () => {
      await createPage();
      root.querySelector<HTMLButtonElement>('.bot-row')?.click();
      await settle();
      const store = fixture.debugElement.injector.get(BotsStore);
      store.patchDraft({ name: 'Edited' });

      talk('row')?.click();
      await settle();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(open).not.toHaveBeenCalled();
      expect(store.draft()?.definition.name).toBe('Edited');

      confirm.mockResolvedValueOnce(true);
      talk('row')?.click();
      await settle();
      expect(open).toHaveBeenCalledTimes(1);
    });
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

    it.each<Record<string, string>>([{}, { mode: 'talk' }])(
      'opens the editor once and clears the query (%j)',
      async (mode) => {
        const { navigate } = await openWith({ botId: record.id, ...mode });

        expect(root.querySelector('ptah-bot-editor article')).not.toBeNull();
        expect(get).toHaveBeenCalledTimes(1);
        expect(open).not.toHaveBeenCalled();
        expect(navigate).toHaveBeenCalledTimes(1);
        expect(navigate).toHaveBeenCalledWith(
          [],
          expect.objectContaining({ queryParams: {}, replaceUrl: true }),
        );
      },
    );

    const answer = (changes: Partial<BotRecord>) =>
      new RpcResult(true, {
        record: { ...record, ...changes },
        diagnostics: [],
        executionAvailable: true,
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

    it('waits for an avatar upload before a link reads the open bot again', async () => {
      const { queryParamMap } = await openWith({ botId: record.id });
      const store = fixture.debugElement.injector.get(BotsStore);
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

      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();
      expect(get).toHaveBeenCalledTimes(1);

      finishUpload();
      await uploading;
      await settle();

      // The link keeps the edit without a question.
      expect(confirm).not.toHaveBeenCalled();
      expect(get).toHaveBeenCalledTimes(1);
      expect(store.draft()?.definition.avatar).toEqual({
        kind: 'image',
        imageId: 'a'.repeat(64),
      });
    });

    it('keeps the editor and the error when the read of the open bot fails', async () => {
      const { queryParamMap } = await openWith({ botId: record.id });
      get.mockResolvedValueOnce(
        new RpcResult(false, undefined, 'Bot not found.', 'BOT_NOT_FOUND'),
      );

      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();

      expect(get).toHaveBeenCalledTimes(2);
      expect(root.querySelector('ptah-bot-editor')).not.toBeNull();
      expect(root.textContent).toContain('This bot no longer exists.');
    });

    it('drops a waiting link when the workspace changes', async () => {
      const { queryParamMap } = await openWith({ botId: record.id });
      uploadAvatar.mockReturnValueOnce(new Promise(() => undefined));
      void fixture.debugElement.injector
        .get(BotsStore)
        .uploadAvatar({ mediaType: 'image/png', dataBase64: 'AA==' });
      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();

      folders.set([{ path: '/next', name: 'Next' }]);
      try {
        await settle();
        expect(list).toHaveBeenCalledTimes(2);
        expect(get).toHaveBeenCalledTimes(1);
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

    it.each(['pending', 'failed'])(
      'does not take a link into another workspace while the first list is %s',
      async (state) => {
        list.mockReturnValueOnce(
          state === 'pending'
            ? new Promise(() => undefined)
            : Promise.resolve(new RpcResult(false, undefined, 'Offline')),
        );
        await openWith({ botId: record.id });

        folders.set([{ path: '/next', name: 'Next' }]);
        try {
          await settle();
          expect(list.mock.calls.length).toBeGreaterThan(1);
          expect(get).not.toHaveBeenCalled();
        } finally {
          folders.set([{ path: '/work', name: 'Work' }]);
        }
      },
    );

    it('keeps a link while the first workspace is still unknown', async () => {
      folders.set([]);
      list.mockResolvedValueOnce(new RpcResult(false, undefined, 'No folder'));
      try {
        await openWith({ botId: record.id });
      } finally {
        folders.set([{ path: '/work', name: 'Work' }]);
      }
      await settle();

      expect(get).toHaveBeenCalledTimes(1);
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
      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();

      // The router still clears the address of the newer link.
      navigate.mockReturnValueOnce(new Promise(() => undefined));
      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();
      finishUpload();
      await uploading;
      await settle();

      expect(get).toHaveBeenCalledTimes(1);
    });

    it('keeps unsaved edits when a link opens the same bot', async () => {
      const { queryParamMap } = await openWith({ botId: record.id });
      const store = fixture.debugElement.injector.get(BotsStore);
      store.patchDraft({ name: 'Edited' });

      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();

      expect(confirm).not.toHaveBeenCalled();
      expect(store.draft()?.definition.name).toBe('Edited');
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

      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();
      expect(get).toHaveBeenCalledTimes(1);
      expect(root.querySelector('ptah-bot-editor article')).not.toBeNull();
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
      queryParamMap.next(convertToParamMap({ botId: record.id }));
      await settle();
      expect(get).toHaveBeenCalledTimes(1);

      finishGet();
      await settle();
      expect(get).toHaveBeenCalledTimes(2);
      expect(root.querySelector('ptah-bot-editor article')).not.toBeNull();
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
});
