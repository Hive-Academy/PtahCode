import type { IAgentAdapter, SessionId } from '@ptah-extension/shared';
import { ParentNoticeGate } from '../cli-agents/parent-delivery/parent-notice-gate';
import { transferHeldPeerMessages } from './session-held-message-transfer';

describe('transferHeldPeerMessages', () => {
  const origin = { kind: 'peer' as const, from: 'parent' };

  function adapterWith(held: unknown[], send: jest.Mock): IAgentAdapter {
    return {
      claimHeldPeerMessages: jest.fn().mockReturnValue(held),
      sendMessageToSession: send,
    } as unknown as IAgentAdapter;
  }

  it('returns an empty list when every replay succeeds', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const result = await transferHeldPeerMessages(
      adapterWith([{ content: 'a', origin }], send),
      'p' as SessionId,
      's' as SessionId,
      jest.fn(),
    );
    expect(result).toEqual([]);
  });

  it('carries the held message renderAtDelivery hook to the successor', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const renderAtDelivery = jest.fn(() => 'rendered at delivery');
    await transferHeldPeerMessages(
      adapterWith([{ content: 'a', origin, renderAtDelivery }], send),
      'p' as SessionId,
      's' as SessionId,
      jest.fn(),
    );
    expect(send).toHaveBeenCalledWith(
      's',
      'a',
      expect.objectContaining({ renderAtDelivery }),
    );
  });

  it('continues after a failure and returns collapsed, truncated previews', async () => {
    const long = `x${' y'.repeat(100)}`;
    const send = jest
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(undefined);
    const log = jest.fn();
    const result = await transferHeldPeerMessages(
      adapterWith(
        [
          {
            content: long,
            origin,
            files: ['a'],
            images: [{ data: 'd', mediaType: 'image/png' }],
          },
          { content: 'ok', origin },
        ],
        send,
      ),
      'p' as SessionId,
      's' as SessionId,
      log,
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(1);
    expect(result[0].index).toBe(1);
    expect(result[0].preview).toMatch(
      /^x y y.*\.\.\. \[1 file\(s\), 1 image\(s\)\]$/,
    );
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('names every notice of a failed joined batch and consumes no carried note', async () => {
    const report = (body: string) =>
      `<agent-report agent-id="c1" agent="Child" cli="codex">\n${body}\n</agent-report>`;
    const takeQuietCarried = jest.fn().mockReturnValue([]);
    const gate = new ParentNoticeGate();
    gate.setCarrySource({ takeQuietCarried });
    const queued: { content: string; renderAtDelivery?: () => unknown }[] = [];
    const predecessor = {
      isSessionActive: () => true,
      batchesPeerNotices: () => true,
      isTurnQueued: () => true,
      sendMessageToSession: async (
        _id: unknown,
        content: string,
        options: { renderAtDelivery?: () => unknown },
      ) => {
        queued.push({ content, renderAtDelivery: options.renderAtDelivery });
      },
    } as unknown as IAgentAdapter;
    for (const name of ['One', 'Two', 'Three']) {
      await gate.send(predecessor, 'p', {
        text: report(`${name} is ready`),
        label: `codex · ${name}`,
        origin,
      });
    }
    expect(queued).toHaveLength(1);

    const [undelivered] = await transferHeldPeerMessages(
      adapterWith(
        queued.map((turn) => ({ ...turn, origin })),
        jest.fn().mockRejectedValue(new Error('boom')),
      ),
      'p' as SessionId,
      's' as SessionId,
      jest.fn(),
    );

    expect(undelivered).toEqual({
      index: 1,
      preview:
        '3 notices: codex · One: One is ready; codex · Two: Two is ready; codex · Three: Three is ready',
    });
    expect(takeQuietCarried).not.toHaveBeenCalled();
  });

  it('reports every message queued before any turn is admitted, in order', async () => {
    const order: string[] = [];
    const releases: Array<() => void> = [];
    const send = jest.fn(
      (_id: string, content: string, options?: { onQueued?: () => void }) =>
        new Promise<void>((resolve) => {
          order.push(content);
          releases.push(resolve);
          options?.onQueued?.();
        }),
    );
    const onAllQueued = jest.fn(() => order.push('all-queued'));
    const pending = transferHeldPeerMessages(
      adapterWith(
        [
          { content: 'a', origin },
          { content: 'b', origin },
        ],
        send,
      ),
      'p' as SessionId,
      's' as SessionId,
      jest.fn(),
      [],
      onAllQueued,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(order).toEqual(['a', 'b', 'all-queued']);
    releases.forEach((release) => release());
    await expect(pending).resolves.toEqual([]);
  });
});
