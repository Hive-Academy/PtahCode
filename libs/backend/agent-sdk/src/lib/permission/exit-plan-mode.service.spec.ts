import 'reflect-metadata';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import type { PermissionResult } from '../types/sdk-types/claude-sdk.types';
import type { WebviewManagerLike } from './ask-user-question.service';
import { ExitPlanModeService } from './exit-plan-mode.service';

interface SentMessage {
  viewType: string;
  type: string;
  payload: Record<string, unknown>;
}

function asLogger(mock: MockLogger): Logger {
  return mock as unknown as Logger;
}

function makeService(
  requestUserPermission: jest.Mock<Promise<PermissionResult>, unknown[]>,
  approvals?: ConstructorParameters<typeof ExitPlanModeService>[3],
): {
  service: ExitPlanModeService;
  logger: MockLogger;
  sent: SentMessage[];
} {
  const logger = createMockLogger();
  const sent: SentMessage[] = [];

  const webviewManager = {
    sendMessage: jest.fn(
      async (
        viewType: string,
        type: string,
        payload: Record<string, unknown>,
      ) => {
        sent.push({ viewType, type, payload });
        return true;
      },
    ),
  };

  const service = new ExitPlanModeService(
    webviewManager as unknown as WebviewManagerLike,
    asLogger(logger),
    requestUserPermission as unknown as ConstructorParameters<
      typeof ExitPlanModeService
    >[2],
    approvals,
  );

  return { service, logger, sent };
}

describe('ExitPlanModeService', () => {
  it('keeps approval allowed if notification fails and logs no plan text', async () => {
    const delegate = jest
      .fn<Promise<PermissionResult>, unknown[]>()
      .mockResolvedValue({
        behavior: 'allow',
        updatedInput: { plan: 'private plan text' },
      });
    const notifyAll = jest.fn(() => {
      throw new Error('private plan text');
    });
    const { service, logger } = makeService(delegate, { notifyAll });
    await expect(
      service.handleExitPlanMode(
        { plan: 'private plan text' },
        'tool',
        'session' as never,
        undefined,
        'tab' as never,
      ),
    ).resolves.toMatchObject({ behavior: 'allow' });
    expect(notifyAll).toHaveBeenCalledWith({
      plan: 'private plan text',
      sessionId: 'session',
      tabId: 'tab',
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
      'private plan text',
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('returns deny when input is missing plan field', async () => {
    const delegate = jest.fn<Promise<PermissionResult>, unknown[]>();
    const { service, logger } = makeService(delegate);

    const result = await service.handleExitPlanMode(
      { not_plan: 'oops' },
      'tool-1',
    );

    expect(result.behavior).toBe('deny');
    expect(delegate).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Invalid ExitPlanMode input'),
    );
  });

  it('delegates to requestUserPermission with toolName ExitPlanMode and forwards routing context', async () => {
    const delegate = jest.fn<Promise<PermissionResult>, unknown[]>(
      async () => ({
        behavior: 'allow',
        updatedInput: { plan: 'do it' },
      }),
    );
    const { service } = makeService(delegate);

    const SESSION_ID = '11111111-2222-4333-8444-555555555555';
    const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    await service.handleExitPlanMode(
      { plan: 'do it' },
      'tool-2',
      SESSION_ID as never,
      undefined,
      TAB_ID as never,
    );

    expect(delegate).toHaveBeenCalledTimes(1);
    const args = delegate.mock.calls[0]!;
    expect(args[0]).toBe('ExitPlanMode');
    expect(args[1]).toEqual({ plan: 'do it' });
    expect(args[2]).toBe('tool-2');
    expect(args[3]).toBe(SESSION_ID);
    expect(args[7]).toBe(TAB_ID);
  });

  it('broadcasts PLAN_MODE_CHANGED active:false on approval', async () => {
    const delegate = jest.fn<Promise<PermissionResult>, unknown[]>(
      async () => ({
        behavior: 'allow',
        updatedInput: { plan: 'do it' },
      }),
    );
    const { service, sent } = makeService(delegate);

    await service.handleExitPlanMode({ plan: 'do it' }, 'tool-3');

    await Promise.resolve();
    await Promise.resolve();

    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.PLAN_MODE_CHANGED,
    );
    expect(broadcast).toBeDefined();
    expect(broadcast!.payload).toEqual({ active: false });
  });

  it('does not broadcast PLAN_MODE_CHANGED when denied', async () => {
    const delegate = jest.fn<Promise<PermissionResult>, unknown[]>(
      async () => ({
        behavior: 'deny',
        message: 'nope',
      }),
    );
    const { service, sent, logger } = makeService(delegate);

    const result = await service.handleExitPlanMode(
      { plan: 'do it' },
      'tool-4',
    );

    expect(result.behavior).toBe('deny');
    const broadcast = sent.find(
      (m) => m.type === MESSAGE_TYPES.PLAN_MODE_CHANGED,
    );
    expect(broadcast).toBeUndefined();
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('ExitPlanMode denied'),
    );
  });

  it('returns deny immediately when signal is already aborted', async () => {
    const delegate = jest.fn<Promise<PermissionResult>, unknown[]>();
    const notifyAll = jest.fn();
    const { service, sent } = makeService(delegate, { notifyAll });

    const result = await service.handleExitPlanMode(
      { plan: 'do it' },
      'tool-aborted',
      '11111111-2222-4333-8444-555555555555' as never,
      AbortSignal.abort(),
      'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' as never,
    );

    expect(result).toMatchObject({
      behavior: 'deny',
      message: expect.stringContaining('aborted'),
    });
    expect(delegate).not.toHaveBeenCalled();
    expect(notifyAll).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it('notifies planApprovals without broadcasting global PLAN_MODE_CHANGED when broadcastPlanModeChange is false', async () => {
    const delegate = jest.fn<Promise<PermissionResult>, unknown[]>(
      async () => ({
        behavior: 'allow',
        updatedInput: { plan: '# Pi plan' },
      }),
    );
    const notifyAll = jest.fn();
    const { service, sent } = makeService(delegate, { notifyAll });
    const SESSION_ID = '11111111-2222-4333-8444-555555555555';
    const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    const result = await service.handleExitPlanMode(
      { plan: '# Pi plan' },
      'tool-pi',
      SESSION_ID as never,
      undefined,
      TAB_ID as never,
      { broadcastPlanModeChange: false },
    );

    await Promise.resolve();
    expect(result).toMatchObject({ behavior: 'allow' });
    expect(notifyAll).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      tabId: TAB_ID,
      plan: '# Pi plan',
    });
    expect(sent.some((m) => m.type === MESSAGE_TYPES.PLAN_MODE_CHANGED)).toBe(
      false,
    );
  });
});
