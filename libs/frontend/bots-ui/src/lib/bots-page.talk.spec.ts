import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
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
import { BotsClient } from './bots-client';
import { BotsPageComponent } from './bots-page.component';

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
            message: jest.fn(),
            stop: jest.fn(),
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
});
