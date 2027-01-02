import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, RpcResult } from '@ptah-extension/core';
import { BotsClient } from './bots-client';

const BOT_ID = '00000000-0000-4000-8000-000000000001';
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
