import 'reflect-metadata';
import { BotDraftError, type BotDraftService } from '@ptah-extension/bots';
import type { BotDraftCaller } from '@ptah-extension/vscode-lm-tools';
import { BotWorkspaceAuthorizer } from '../bot-workspace-authorizer';
import { BotDraftToolsAdapter } from './bot-draft-tools.adapter';

function makeCaller(workspaceRoot: string | null): BotDraftCaller {
  return {
    sessionId: 'session-1',
    rootSessionId: 'session-1',
    sessionKind: 'top-level',
    sessionTitle: 'Chat 1',
    workspaceRoot,
    surface: 'chat',
  };
}

describe('BotDraftToolsAdapter', () => {
  it('canonicalizes a trailing-slash root matching an open folder and sets closed roots to null', async () => {
    const listForAgent = jest.fn(async () => ({ bots: [], truncated: false }));
    const propose = jest.fn();
    const service = {
      listForAgent,
      getForAgent: jest.fn(),
      propose,
      proposeUpdate: jest.fn(),
      statusForAgent: jest.fn(),
    } as unknown as BotDraftService;
    const authorizer = new BotWorkspaceAuthorizer({
      getWorkspaceFolders: () => ['/repo'],
    });
    const adapter = new BotDraftToolsAdapter(() => service, authorizer);

    await adapter.list({}, makeCaller('/repo/'));
    expect(listForAgent).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({ workspaceRoot: '/repo' }),
    );

    await adapter.list({}, makeCaller('/closed-repo'));
    expect(listForAgent).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({ workspaceRoot: null }),
    );
  });

  it('passes through tool-contract BotDraftError codes and maps RPC-only codes to UNAVAILABLE', async () => {
    const propose = jest
      .fn()
      .mockRejectedValueOnce(new BotDraftError('DRAFT_LIMIT'))
      .mockRejectedValueOnce(new BotDraftError('PERSISTENCE_UNAVAILABLE'));
    const service = {
      listForAgent: jest.fn(),
      getForAgent: jest.fn(),
      propose,
      proposeUpdate: jest.fn(),
      statusForAgent: jest.fn(),
    } as unknown as BotDraftService;
    const authorizer = new BotWorkspaceAuthorizer({
      getWorkspaceFolders: () => ['/repo'],
    });
    const adapter = new BotDraftToolsAdapter(() => service, authorizer);

    await expect(
      adapter.propose({}, makeCaller('/repo')),
    ).rejects.toMatchObject({ code: 'DRAFT_LIMIT' });

    await expect(
      adapter.propose({}, makeCaller('/repo')),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});
