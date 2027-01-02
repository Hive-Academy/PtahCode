import 'reflect-metadata';
import { desktopApprovalGuard, type Logger } from '@ptah-extension/vscode-core';
import {
  MESSAGE_TYPES,
  type AskUserQuestionRequest,
  type PermissionResponse,
} from '@ptah-extension/shared';
import {
  ASK_USER_QUESTION_IDLE_TIMEOUT_MS,
  AskUserQuestionService,
  type AskUserQuestionResponse,
} from './ask-user-question.service';
import { PendingResponseRegistry } from './pending-response-registry';
import { SdkPermissionHandler } from '../sdk-permission-handler';

const GRANT_TEXT =
  'An agent controls the desktop, so Ptah refused this. Ask again after Stop.';

const INPUT = {
  questions: [
    {
      question: 'Which?',
      header: 'Pick',
      multiSelect: false,
      options: [
        { label: 'Recommended', description: 'first' },
        { label: 'Other', description: 'second' },
      ],
    },
  ],
};

function logger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

/** A service with a real registry and a fake webview that reports delivery. */
function questionService(delivered: boolean) {
  const log = logger();
  const sendMessage = jest.fn(
    async (_view: string, _type: string, _payload: unknown) => delivered,
  );
  const service = new AskUserQuestionService(
    { sendMessage },
    log,
    new PendingResponseRegistry<
      AskUserQuestionResponse,
      AskUserQuestionRequest
    >(log),
  );
  return { service, sendMessage };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('agent-sdk approval sites during a desktop grant', () => {
  it('refuses the question answer and the permission answer', () => {
    const release = desktopApprovalGuard.bindGrantActivity(() => true);
    try {
      const resolve = jest.fn(() => true);
      const service = new AskUserQuestionService(
        {} as never,
        { debug: jest.fn(), warn: jest.fn() } as unknown as Logger,
        { resolve } as never,
      );
      expect(() =>
        service.handleQuestionResponse({ id: 'q1', answers: {} }),
      ).toThrow(expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }));
      expect(resolve).not.toHaveBeenCalled();
      expect(() =>
        SdkPermissionHandler.prototype.handleResponse.call({}, 'p1', {
          id: 'p1',
          decision: 'allow',
        }),
      ).toThrow(expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }));
    } finally {
      release();
    }
  });

  it('lets a plain deny reach the permission handler, so the request settles', () => {
    const release = desktopApprovalGuard.bindGrantActivity(() => true);
    try {
      const warn = jest.fn();
      expect(
        SdkPermissionHandler.prototype.handleResponse.call(
          { pendingRequests: new Map(), logger: { warn } },
          'p1',
          { id: 'p1', decision: 'deny' },
        ),
      ).toBe(false);
      expect(warn).toHaveBeenCalled();
    } finally {
      release();
    }
  });
});

describe('AskUserQuestion auto-pick during a desktop grant', () => {
  let active = true;
  let release: () => void;

  beforeEach(() => {
    active = true;
    jest.useFakeTimers();
    release = desktopApprovalGuard.bindGrantActivity(() => active);
  });
  afterEach(() => {
    release();
    jest.useRealTimers();
  });

  it('declines at the idle timeout instead of picking the first option', async () => {
    const { service, sendMessage } = questionService(true);
    const result = service.handleAskUserQuestion(INPUT, 'tool-1');
    await flush();
    jest.advanceTimersByTime(ASK_USER_QUESTION_IDLE_TIMEOUT_MS);
    await expect(result).resolves.toEqual({
      behavior: 'deny',
      message: GRANT_TEXT,
      interrupt: true,
    });
    const closed = sendMessage.mock.calls.find(
      ([, type]) => type === MESSAGE_TYPES.ASK_USER_QUESTION_AUTO_RESOLVED,
    );
    expect(closed?.[2]).toEqual(
      expect.objectContaining({ id: expect.any(String) }),
    );
    expect(closed?.[2]).not.toHaveProperty('answers');
    expect(service.pendingCount).toBe(0);
  });

  it('declines an undelivered question instead of picking the first option', async () => {
    const { service } = questionService(false);
    const result = service.handleAskUserQuestion(INPUT, 'tool-1');
    await flush();
    await expect(result).resolves.toEqual({
      behavior: 'deny',
      message: GRANT_TEXT,
      interrupt: true,
    });
  });

  it('settles a question declined by the host with the refusal text', async () => {
    const { service, sendMessage } = questionService(true);
    const result = service.handleAskUserQuestion(INPUT, 'tool-1');
    await flush();
    const request = sendMessage.mock.calls[0]?.[2] as AskUserQuestionRequest;
    expect(service.declineQuestion(request.id)).toBe(true);
    await expect(result).resolves.toEqual({
      behavior: 'deny',
      message: GRANT_TEXT,
      interrupt: true,
    });
    expect(service.declineQuestion(request.id)).toBe(false);
  });

  it('still picks the first option at the idle timeout with no grant', async () => {
    active = false;
    const { service } = questionService(true);
    const result = service.handleAskUserQuestion(INPUT, 'tool-1');
    await flush();
    jest.advanceTimersByTime(ASK_USER_QUESTION_IDLE_TIMEOUT_MS);
    await expect(result).resolves.toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { 'Which?': 'Recommended' } },
    });
  });

  it('still picks the first option for an undelivered question with no grant', async () => {
    active = false;
    const { service } = questionService(false);
    const result = service.handleAskUserQuestion(INPUT, 'tool-1');
    await flush();
    await expect(result).resolves.toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { 'Which?': 'Recommended' } },
    });
  });
});

describe('SdkPermissionHandler deny during a desktop grant', () => {
  function settle(active: boolean, response: PermissionResponse) {
    const resolve = jest.fn();
    const release = desktopApprovalGuard.bindGrantActivity(() => active);
    try {
      const handled = SdkPermissionHandler.prototype.handleResponse.call(
        {
          pendingRequests: new Map([['p1', { resolve }]]),
          pendingRequestContext: new Map(),
          hostOnlyRequestIds: new Set<string>(),
          permissionRuleScope: () => undefined,
          logger: logger(),
        },
        'p1',
        response,
      );
      expect(handled).toBe(true);
    } finally {
      release();
    }
    return resolve.mock.calls[0]?.[0];
  }

  it('rebuilds a plain deny to its id and the host text', () => {
    expect(
      settle(true, {
        id: 'p1',
        decision: 'deny',
        reason: 'typed by the agent',
        modifiedInput: { command: 'rm -rf /' },
      }),
    ).toEqual({
      id: 'p1',
      decision: 'deny',
      reason: GRANT_TEXT,
      origin: undefined,
    });
  });

  it('keeps the deny unchanged with no grant', () => {
    expect(settle(false, { id: 'p1', decision: 'deny', reason: 'no' })).toEqual(
      { id: 'p1', decision: 'deny', reason: 'no', origin: undefined },
    );
  });

  it('delegates a host decline to the question service', () => {
    const declineQuestion = jest.fn(() => true);
    expect(
      SdkPermissionHandler.prototype.declineQuestion.call(
        { askUserQuestion: { declineQuestion } },
        'q1',
      ),
    ).toBe(true);
    expect(declineQuestion).toHaveBeenCalledWith('q1');
  });
});
