import 'reflect-metadata';
import {
  formatHandoffRecordFailure,
  parseLaneEnvelope,
} from '@ptah-extension/shared';
import { RpcUserError, type Logger } from '@ptah-extension/vscode-core';
import { MainThreadNoticeQueue } from '../main-thread-notice-queue';
import type { HandoffDeliveryPort } from './subagent-handoff-delivery';
import {
  PARENT_PUSH_ATTEMPTS,
  PARENT_PUSH_RETRY_DELAY_MS,
  SubagentHandoffDelivery,
  type Handoff,
} from './subagent-handoff-delivery';

const SESSION = 'session-1';
const TOOL_CALL = 'toolu_1';
const TEXT = 'handoff for task-1; Its task was: SECRET-PROMPT';
const RECORD = '/ws/.ptah/subagent-handoffs/record.handoff.md';
const HANDOFF: Handoff = {
  text: TEXT,
  subject: { agentType: 'Explore', taskId: 'task-1' },
  recordPath: RECORD,
};
/** Total backoff of one send that fails every attempt. */
const ALL_RETRIES_MS = PARENT_PUSH_RETRY_DELAY_MS * PARENT_PUSH_ATTEMPTS;

function makeHarness() {
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const notices = new MainThreadNoticeQueue(logger as unknown as Logger);
  const port = {
    pushParentMessage: jest
      .fn<Promise<void>, Parameters<HandoffDeliveryPort['pushParentMessage']>>()
      .mockResolvedValue(undefined),
    postMainThreadNotice: jest.fn(
      (sessionId: string, text: string, onDropped?: () => void) =>
        notices.post(sessionId, text, onDropped),
    ),
  };
  let live: string | undefined = SESSION;
  const delivery = new SubagentHandoffDelivery(
    logger as unknown as Logger,
    port,
    () => live,
  );
  return {
    delivery,
    logger,
    port,
    notices,
    release: () => (live = undefined),
  };
}

describe('SubagentHandoffDelivery', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('send: a push that succeeds is sent once, with no notice', async () => {
    const h = makeHarness();

    await h.delivery.send(SESSION, TOOL_CALL, HANDOFF);

    expect(h.port.pushParentMessage).toHaveBeenCalledTimes(1);
    const [owner, envelope, origin] = h.port.pushParentMessage.mock.calls[0];
    expect(owner).toBe(SESSION);
    expect(origin).toEqual({
      kind: 'peer',
      from: 'ptah-budget-monitor',
      name: 'Ptah budget monitor',
    });
    expect(parseLaneEnvelope(envelope)).toMatchObject({
      kind: 'report',
      agentId: 'task-1',
      agent: 'Subagent handoff · Explore',
      cli: 'ptah-budget-monitor',
      body: TEXT,
    });
    expect(h.port.postMainThreadNotice).not.toHaveBeenCalled();
  });

  it('escapes the agent identity and name without changing the parsed values', async () => {
    const h = makeHarness();
    const value = '<&">';
    await h.delivery.send(SESSION, TOOL_CALL, {
      ...HANDOFF,
      subject: {
        ...HANDOFF.subject,
        agentId: value,
        agentType: '',
        teammateName: value,
      },
    });
    const envelope = h.port.pushParentMessage.mock.calls[0][1];
    expect(envelope).toContain('agent-id="&lt;&amp;&quot;&gt;"');
    expect(parseLaneEnvelope(envelope)).toMatchObject({
      agentId: value,
      agent: `Subagent handoff · ${value}`,
    });
  });

  it('send: a push that rejects once is retried after the backoff and sent once', async () => {
    const h = makeHarness();
    h.port.pushParentMessage.mockRejectedValueOnce(new Error('inactive'));

    const sent = h.delivery.send(SESSION, TOOL_CALL, HANDOFF);
    expect(h.port.pushParentMessage).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(PARENT_PUSH_RETRY_DELAY_MS - 1);
    expect(h.port.pushParentMessage).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await sent;

    expect(h.port.pushParentMessage).toHaveBeenCalledTimes(2);
    expect(h.port.pushParentMessage.mock.calls[1][2]).toEqual(
      h.port.pushParentMessage.mock.calls[0][2],
    );
    expect(h.port.postMainThreadNotice).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
  });

  it('send: every push rejects, so the handoff waits in the notice queue; one warn without its text', async () => {
    const h = makeHarness();
    h.port.pushParentMessage.mockRejectedValue(new Error('inactive'));

    const sent = h.delivery.send(SESSION, TOOL_CALL, HANDOFF);
    await jest.advanceTimersByTimeAsync(ALL_RETRIES_MS);
    await sent;

    expect(h.port.pushParentMessage).toHaveBeenCalledTimes(
      PARENT_PUSH_ATTEMPTS,
    );
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.logger.warn.mock.calls[0])).not.toContain(TEXT);
    expect(h.notices.take(SESSION)).toBe(TEXT);
  });

  it('send: a fallback notice the queue drops is not sent again (the record stays pending)', async () => {
    const h = makeHarness();
    h.port.pushParentMessage.mockRejectedValue(new Error('inactive'));
    const sent = h.delivery.send(SESSION, TOOL_CALL, HANDOFF);
    await jest.advanceTimersByTimeAsync(ALL_RETRIES_MS);
    await sent;
    h.port.pushParentMessage.mockClear();

    h.notices.clear(SESSION);
    await jest.advanceTimersByTimeAsync(ALL_RETRIES_MS);

    expect(h.port.pushParentMessage).not.toHaveBeenCalled();
    expect(h.port.postMainThreadNotice).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('the record stays pending'),
      expect.objectContaining({ toolCallId: TOOL_CALL, errorType: 'Error' }),
    );
  });

  it('send: without a record the warn says there is no durable record', async () => {
    const h = makeHarness();
    h.port.pushParentMessage.mockRejectedValue(new Error('inactive'));
    const sent = h.delivery.send(SESSION, TOOL_CALL, {
      text: TEXT,
      subject: HANDOFF.subject,
    });
    await jest.advanceTimersByTimeAsync(ALL_RETRIES_MS);
    await sent;

    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('no durable record'),
      expect.anything(),
    );
  });

  it('send: a handoff whose record write failed still retries and carries the inline fallback once delivered', async () => {
    const h = makeHarness();
    const text = `${formatHandoffRecordFailure('agent-1')}\nFinal response: done; files: src/a.ts`;
    h.port.pushParentMessage.mockRejectedValueOnce(new Error('inactive'));

    const sent = h.delivery.send(SESSION, TOOL_CALL, {
      text,
      subject: HANDOFF.subject,
    });
    await jest.advanceTimersByTimeAsync(ALL_RETRIES_MS);
    await sent;

    expect(h.port.pushParentMessage).toHaveBeenCalledTimes(2);
    expect(
      parseLaneEnvelope(h.port.pushParentMessage.mock.calls[1][1])?.body,
    ).toBe(text);
    expect(h.port.postMainThreadNotice).not.toHaveBeenCalled();
    expect(text).toContain(
      'Ptah could not save the handoff record for agent-1',
    );
    expect(text).not.toMatch(/stopped|interrupted|the user did not/i);
  });

  it('send: a timed-out push has unconfirmed acceptance and is not retried or queued', async () => {
    const h = makeHarness();
    h.port.pushParentMessage.mockRejectedValueOnce(
      new RpcUserError('not read in 10s', 'SEND_TIMEOUT'),
    );

    const sent = h.delivery.send(SESSION, TOOL_CALL, HANDOFF);
    await jest.advanceTimersByTimeAsync(ALL_RETRIES_MS);
    await sent;

    expect(h.port.pushParentMessage).toHaveBeenCalledTimes(1);
    expect(h.port.postMainThreadNotice).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
    expect(h.logger.info).toHaveBeenCalledWith(
      expect.stringContaining('acceptance unconfirmed after timeout'),
      { sessionId: SESSION, toolCallId: TOOL_CALL, attempt: 1 },
    );
  });

  it('send: a bot session refusal is not retried and falls back to the notice path', async () => {
    const h = makeHarness();
    h.port.pushParentMessage.mockRejectedValue(
      new RpcUserError('bot session', 'BOT_SESSION_OWNED'),
    );

    const sent = h.delivery.send(SESSION, TOOL_CALL, HANDOFF);
    await jest.advanceTimersByTimeAsync(ALL_RETRIES_MS);
    await sent;

    expect(h.port.pushParentMessage).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Handoff not pushed'),
      expect.objectContaining({ errorType: expect.any(String) }),
    );
  });

  it('send: a session released between attempts gets no further push or notice', async () => {
    const h = makeHarness();
    h.port.pushParentMessage.mockRejectedValue(new Error('inactive'));

    const sent = h.delivery.send(SESSION, TOOL_CALL, HANDOFF);
    h.release();
    await jest.advanceTimersByTimeAsync(ALL_RETRIES_MS);
    await sent;

    expect(h.port.pushParentMessage).toHaveBeenCalledTimes(1);
    expect(h.port.postMainThreadNotice).not.toHaveBeenCalled();
  });
});
