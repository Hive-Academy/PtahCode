import 'reflect-metadata';

jest.mock('@ptah-extension/workspace-intelligence', () => ({
  ProjectType: {},
  Framework: {},
  MonorepoType: {},
  FileType: {},
}));

import { DelegateFirstService } from '@ptah-extension/agent-sdk';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { SessionRpcHandlers } from './session-rpc.handlers';

const SOURCE = '11111111-1111-4111-8111-111111111111';
const FORK = '22222222-2222-4222-8222-222222222222';

function setup(delegateFirst?: Pick<DelegateFirstService, 'inherit'>) {
  let callback: (params: {
    sessionId: string;
  }) => Promise<unknown> = async () => undefined;
  const forkSession = jest.fn().mockResolvedValue({ sessionId: FORK });
  const subject = Object.assign(Object.create(SessionRpcHandlers.prototype), {
    rpcHandler: {
      registerMethod: jest.fn((_name: string, handler: typeof callback) => {
        callback = handler;
      }),
    },
    authorizeSessionAccess: jest.fn().mockResolvedValue({}),
    chatSession: { gateSessionAccount: jest.fn().mockResolvedValue(undefined) },
    sdkAdapter: { forkSession },
    // An ordinary session: the required ownership guard admits it.
    botOwnershipGuard: {
      assertNotBotOwned: jest.fn().mockResolvedValue(undefined),
    },
    sentryService: { captureException: jest.fn() },
    logger: createMockLogger(),
    delegateFirst,
  }) as SessionRpcHandlers;
  subject['registerForkSession']();
  return { fork: () => callback({ sessionId: SOURCE }), forkSession };
}

function realService(): DelegateFirstService {
  const workspace = createMockWorkspaceProvider({ folders: [] });
  workspace.getConfiguration.mockReturnValue(true);
  return new DelegateFirstService(
    { register: () => () => undefined },
    createMockLogger() as unknown as Logger,
    undefined,
    workspace,
  );
}

describe('session:forkSession and delegate-first', () => {
  it('gives the fork the record of its source and keeps the source record', async () => {
    const service = realService();
    service.begin('source-tab', 'child');
    service.inherit({ tabId: 'source-tab' }, { sessionId: SOURCE });

    await expect(setup(service).fork()).resolves.toEqual({
      newSessionId: FORK,
    });

    expect(service.isActive({ sessionId: FORK })).toBe(true);
    expect(service.isActive({ sessionId: SOURCE })).toBe(true);
  });

  it('leaves the fork of an ungated session ungated', async () => {
    const service = realService();
    await setup(service).fork();
    expect(service.isActive({ sessionId: FORK })).toBe(false);
  });

  it('copies nothing when the fork fails', async () => {
    const inherit = jest.fn();
    const { fork, forkSession } = setup({ inherit });
    forkSession.mockRejectedValue(new Error('no transcript'));
    await expect(fork()).rejects.toThrow('Failed to fork session');
    expect(inherit).not.toHaveBeenCalled();
  });

  it('forks on a host without the service', async () => {
    await expect(setup().fork()).resolves.toEqual({ newSessionId: FORK });
  });
});
