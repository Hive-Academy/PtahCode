import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, RpcResult } from '@ptah-extension/core';
import { CHAT_ADMISSION_RPC_TIMEOUT_MS } from '@ptah-extension/shared';
import { BOT_ROLLOVER_RPC_TIMEOUT_MS, BotsClient } from './bots-client';

const BOT_ID = '00000000-0000-4000-8000-000000000001';
const CLIENT_MSG_ID = '11111111-1111-4111-8111-111111111111';
const WORKSPACE = '/workspace/project';

describe('BotsClient', () => {
  let client: BotsClient;
  const call = jest.fn();

  beforeEach(() => {
    jest.resetAllMocks();
    call.mockResolvedValue(new RpcResult(true, {}));
    TestBed.configureTestingModule({
      providers: [
        BotsClient,
        { provide: ClaudeRpcService, useValue: { call } },
      ],
    });
    client = TestBed.inject(BotsClient);
  });

  it('passes CHAT_ADMISSION_RPC_TIMEOUT_MS for bots:start and bots:message', async () => {
    expect(CHAT_ADMISSION_RPC_TIMEOUT_MS).toBe(120_000);

    await client.start({ botId: BOT_ID, workspaceRoot: WORKSPACE });
    expect(call).toHaveBeenLastCalledWith(
      'bots:start',
      { botId: BOT_ID, workspaceRoot: WORKSPACE },
      { timeout: CHAT_ADMISSION_RPC_TIMEOUT_MS },
    );

    await client.message({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      prompt: 'Hello',
      clientMessageId: CLIENT_MSG_ID,
      mode: 'queue',
    });
    expect(call).toHaveBeenLastCalledWith(
      'bots:message',
      {
        botId: BOT_ID,
        workspaceRoot: WORKSPACE,
        prompt: 'Hello',
        clientMessageId: CLIENT_MSG_ID,
        mode: 'queue',
      },
      { timeout: CHAT_ADMISSION_RPC_TIMEOUT_MS },
    );
  });

  it('passes 210_000 ms timeout for bots:rollover', async () => {
    expect(BOT_ROLLOVER_RPC_TIMEOUT_MS).toBe(210_000);
    await client.rollover({ botId: BOT_ID, workspaceRoot: WORKSPACE });
    expect(call).toHaveBeenLastCalledWith(
      'bots:rollover',
      { botId: BOT_ID, workspaceRoot: WORKSPACE },
      { timeout: 210_000 },
    );
  });

  it('forwards bots:transcript with standard RPC options', async () => {
    await client.transcript({
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      limit: 25,
    });
    expect(call).toHaveBeenLastCalledWith('bots:transcript', {
      botId: BOT_ID,
      workspaceRoot: WORKSPACE,
      limit: 25,
    });
  });
});
