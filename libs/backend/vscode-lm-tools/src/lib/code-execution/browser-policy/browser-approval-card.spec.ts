import 'reflect-metadata';

jest.mock('@ptah-extension/vscode-core', () => ({
  TOKENS: { LOGGER: Symbol.for('Logger') },
}));

import {
  attentionRequestKey,
  MESSAGE_TYPES,
  type PermissionRequest,
  type PermissionRule,
} from '@ptah-extension/shared';
import {
  MCP_PERMISSION_TIMEOUT_MS,
  PermissionPromptService,
} from '../../permission/permission-prompt.service';
import {
  BROWSER_APPROVAL_TIMEOUT_MS,
  BrowserApprovalCard,
} from './browser-approval-card';

const REQUEST = {
  sessionId: 'main-1',
  tool: 'evaluate',
  origin: 'https://app.example',
  summary: 'Run this script on https://app.example: document.title',
} as const;

function setup(rules: PermissionRule[] = []) {
  const update = jest.fn(async () => undefined);
  const logger = {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const service = new PermissionPromptService(
    logger as never,
    { get: () => rules, update, keys: () => [] } as never,
  );
  const sent: { type: string; payload: unknown }[] = [];
  const delivery: { result: () => Promise<boolean> | undefined } = {
    result: async () => true,
  };
  const hostAttention = { resolve: jest.fn() };
  const card = new BrowserApprovalCard({
    permissionPrompts: service,
    webviewManager: {
      sendMessage: (viewType, type, payload) => {
        expect(viewType).toBe('ptah.main');
        sent.push({ type, payload });
        return delivery.result();
      },
    },
    hostAttention,
  });
  const shown = () => sent[0].payload as PermissionRequest;
  return { service, card, sent, shown, delivery, update, hostAttention };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('BrowserApprovalCard', () => {
  it('shows the card in the tab of the caller with the full text', async () => {
    const t = setup();
    const summary = `Run: ${'x'.repeat(5_000)}`;
    const answer = t.card.prompt({ ...REQUEST, summary });
    expect(t.sent[0].type).toBe(MESSAGE_TYPES.PERMISSION_REQUEST);
    expect(t.shown()).toMatchObject({
      toolName: 'ptah_browser_evaluate',
      sessionId: 'main-1',
      tabId: 'main-1',
      description: summary,
      canAlwaysAllow: false,
    });
    t.service.resolveRequest({ id: t.shown().id, decision: 'allow' });
    await expect(answer).resolves.toBe('approved');
    expect(t.sent).toHaveLength(1);
  });

  it('removes the desktop notice of the card only after the answer', async () => {
    const t = setup();
    const answer = t.card.prompt(REQUEST);
    await settle();
    expect(t.hostAttention.resolve).not.toHaveBeenCalled();
    const { id, timestamp } = t.shown();
    t.service.resolveRequest({ id, decision: 'deny' });
    await answer;
    expect(t.hostAttention.resolve.mock.calls).toEqual([
      [attentionRequestKey('permission', id), timestamp],
    ]);
  });

  it('removes the desktop notice when the caller stops', async () => {
    const t = setup();
    const caller = new AbortController();
    const answer = t.card.prompt({ ...REQUEST, signal: caller.signal });
    await settle();
    caller.abort();
    await expect(answer).resolves.toBe('unavailable');
    expect(t.hostAttention.resolve).toHaveBeenCalledWith(
      attentionRequestKey('permission', t.shown().id),
      t.shown().timestamp,
    );
  });

  it('asks although a stored rule allows every tool', async () => {
    const t = setup([
      {
        id: 'r',
        pattern: '**',
        toolName: 'ptah_browser_evaluate',
        action: 'allow',
        createdAt: 1,
      },
    ]);
    let answered = false;
    const answer = t.card.prompt(REQUEST).finally(() => (answered = true));
    await settle();
    expect(answered).toBe(false);
    t.service.resolveRequest({ id: t.shown().id, decision: 'deny' });
    await expect(answer).resolves.toBe('rejected');
  });

  it('takes "always allow" as one approval and stores no rule', async () => {
    const t = setup();
    const answer = t.card.prompt(REQUEST);
    t.service.resolveRequest({ id: t.shown().id, decision: 'always_allow' });
    await expect(answer).resolves.toBe('approved');
    expect(t.update).not.toHaveBeenCalled();
  });

  it('cannot use one answer for a second request', async () => {
    const t = setup();
    const first = t.card.prompt(REQUEST);
    const { id } = t.shown();
    const allow = { id, decision: 'allow' } as const;
    expect(t.service.resolveRequest(allow)).toBe(true);
    await expect(first).resolves.toBe('approved');

    let answered = false;
    const second = t.card.prompt(REQUEST).finally(() => (answered = true));
    const next = (t.sent[1].payload as PermissionRequest).id;
    expect(next).not.toBe(id);
    expect(t.service.resolveRequest(allow)).toBe(false);
    await settle();
    expect(answered).toBe(false);
    t.service.resolveRequest({ id: next, decision: 'deny' });
    await expect(second).resolves.toBe('rejected');
  });

  it.each([
    ['no window', () => undefined],
    ['not delivered', async () => false],
    [
      'a send that fails',
      async () => {
        throw new Error('gone');
      },
    ],
  ])('is unavailable with %s', async (_name, result) => {
    const t = setup();
    t.delivery.result = result;
    await expect(t.card.prompt(REQUEST)).resolves.toBe('unavailable');
  });

  it('removes the card and ignores a late answer when the call ends', async () => {
    const t = setup();
    const controller = new AbortController();
    const answer = t.card.prompt({ ...REQUEST, signal: controller.signal });
    await settle();
    controller.abort();
    await expect(answer).resolves.toBe('unavailable');
    expect(t.sent[1]).toEqual({
      type: MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED,
      payload: { id: t.shown().id, toolName: 'ptah_browser_evaluate' },
    });
    expect(
      t.service.resolveRequest({ id: t.shown().id, decision: 'allow' }),
    ).toBe(false);
  });

  it('asks nothing for a call that already ended', async () => {
    const t = setup();
    await expect(
      t.card.prompt({ ...REQUEST, signal: AbortSignal.abort() }),
    ).resolves.toBe('unavailable');
    expect(t.sent).toEqual([]);
  });

  it('waits 5 minutes, then denies, removes the card and ignores an answer', async () => {
    jest.useFakeTimers();
    try {
      const t = setup();
      const outcome = jest.fn();
      void t.card.prompt(REQUEST).then(outcome);
      const { id, timestamp, timeoutAt } = t.shown();
      expect(timeoutAt - timestamp).toBe(BROWSER_APPROVAL_TIMEOUT_MS);
      expect(BROWSER_APPROVAL_TIMEOUT_MS).toBe(300_000);
      await jest.advanceTimersByTimeAsync(299_000);
      expect(outcome).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(outcome).toHaveBeenCalledWith('unavailable');
      expect(t.sent[1].type).toBe(MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED);
      expect(t.service.resolveRequest({ id, decision: 'allow' })).toBe(false);
      expect(outcome).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves every other card at 60 s', () => {
    const { service } = setup();
    const request = service.createRequest({ tool_name: 'Bash', input: {} });
    expect(request.timeoutAt - request.timestamp).toBe(60_000);
    expect(MCP_PERMISSION_TIMEOUT_MS).toBe(60_000);
  });
});
