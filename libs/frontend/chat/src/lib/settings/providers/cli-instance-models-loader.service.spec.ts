import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, RpcResult } from '@ptah-extension/core';
import type { PtahCliListModelsResult } from '@ptah-extension/shared';
import { CliInstanceModelsLoader } from './cli-instance-models-loader.service';

describe('CliInstanceModelsLoader', () => {
  const call = jest.fn();

  beforeEach(() => {
    call.mockReset();
    TestBed.configureTestingModule({
      providers: [{ provide: ClaudeRpcService, useValue: { call } }],
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('lists through ptahCli:listModels with the instance id, so the host uses the instance key', async () => {
    const data: PtahCliListModelsResult = {
      models: [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }],
      source: 'persisted',
      savedAt: 1,
      notice: 'Showing the list saved on 1 Nov.',
    };
    call.mockResolvedValue(new RpcResult(true, data));

    await expect(
      TestBed.inject(CliInstanceModelsLoader).listModels('cli-7'),
    ).resolves.toEqual(data);
    expect(call).toHaveBeenCalledWith('ptahCli:listModels', { id: 'cli-7' });
    expect(call).not.toHaveBeenCalledWith(
      'provider:listModels',
      expect.anything(),
    );
  });

  it('throws when the RPC fails, so the dialog shows its Retry row', async () => {
    call.mockResolvedValue(new RpcResult(false, undefined, 'boom'));
    await expect(
      TestBed.inject(CliInstanceModelsLoader).listModels('cli-7'),
    ).rejects.toThrow('Could not load the instance models. Retry.');
  });
});
