import {
  AGENT_REPORT_COALESCE_WINDOW_MS,
  AgentReportCoalescer,
  HELD_REPORT_RETRY_DELAYS_MS,
  PermanentReportRefusal,
  attachFinalReport,
  reportBody,
  type HeldReport,
} from './agent-report-coalescer';

function report(
  message: string,
  deliverStandalone: HeldReport['deliverStandalone'] = jest
    .fn()
    .mockResolvedValue(undefined),
  turn?: number,
): HeldReport {
  return {
    message,
    envelopeBody: `<agent-report>${message}</agent-report>`,
    heldAt: Date.now(),
    turn,
    deliverStandalone,
    markEnqueued: jest.fn(),
  };
}

function createLogger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
}

describe('AgentReportCoalescer', () => {
  afterEach(() => jest.useRealTimers());

  it('gives completion sole ownership and expiry cannot wake again', async () => {
    jest.useFakeTimers();
    const coalescer = new AgentReportCoalescer();
    const held = report('done');
    coalescer.hold('a', held);
    const claim = await coalescer.claim('a', 1);
    expect(claim?.reports).toEqual([held]);
    claim?.accept();
    await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);
    expect(held.deliverStandalone).not.toHaveBeenCalled();
  });

  it('expires a report and leaves nothing for the completion', async () => {
    jest.useFakeTimers();
    const coalescer = new AgentReportCoalescer();
    const held = report('done');
    coalescer.hold('a', held);
    await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);
    expect(held.deliverStandalone).toHaveBeenCalledTimes(1);
    expect(await coalescer.claim('a', 1)).toBeUndefined();
  });

  it('keeps a report whose delivery failed and delivers it on a later attempt', async () => {
    jest.useFakeTimers();
    const logger = createLogger();
    const coalescer = new AgentReportCoalescer(logger as never);
    const deliver = jest
      .fn()
      .mockRejectedValueOnce(new Error('storage-unavailable'))
      .mockResolvedValue(undefined);
    coalescer.hold('a', report('done', deliver));
    await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);
    expect(deliver).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(HELD_REPORT_RETRY_DELAYS_MS[0]);
    expect(deliver).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(3_600_000);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('bounds the attempts and logs one final failure', async () => {
    jest.useFakeTimers();
    const logger = createLogger();
    const coalescer = new AgentReportCoalescer(logger as never);
    const deliver = jest.fn().mockRejectedValue(new Error('parent-inbox-full'));
    coalescer.hold('a', report('done', deliver));
    await jest.advanceTimersByTimeAsync(3_600_000);
    expect(deliver).toHaveBeenCalledTimes(
      HELD_REPORT_RETRY_DELAYS_MS.length + 1,
    );
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('is lost: not accepted after 4 attempt(s)'),
      expect.objectContaining({ message: 'parent-inbox-full' }),
    );
  });

  it('flushes held and waiting reports on dispose without throwing', async () => {
    jest.useFakeTimers();
    const logger = createLogger();
    const coalescer = new AgentReportCoalescer(logger as never);
    const waiting = jest
      .fn()
      .mockRejectedValueOnce(new Error('storage-unavailable'))
      .mockResolvedValue(undefined);
    coalescer.hold('w', report('waiting', waiting));
    await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);
    const one = report('one');
    const two = report(
      'two',
      jest.fn().mockRejectedValue(new Error('flush failed')),
    );
    coalescer.hold('a', one);
    coalescer.hold('b', two);

    await coalescer.dispose();
    expect(waiting).toHaveBeenCalledTimes(2);
    expect(one.deliverStandalone).toHaveBeenCalledTimes(1);
    expect(two.deliverStandalone).toHaveBeenCalledTimes(1);
    expect(coalescer.pending('a')).toEqual([]);
    expect(coalescer.pending('b')).toEqual([]);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('sends a report behind the held ones at once, in order', async () => {
    jest.useFakeTimers();
    const coalescer = new AgentReportCoalescer();
    const sent: string[] = [];
    const recorded = (message: string) =>
      report(
        message,
        jest.fn(async () => void sent.push(message)),
      );
    coalescer.hold('a', recorded('one'));
    coalescer.hold('a', recorded('two'));
    coalescer.hold('b', recorded('other child'));
    coalescer.sendBehind('a', recorded('plain'));
    await jest.advanceTimersByTimeAsync(10);
    expect(sent).toEqual(['one', 'two', 'plain']);
    await jest.advanceTimersByTimeAsync(3_600_000);
    expect(sent).toEqual(['one', 'two', 'plain', 'other child']);
  });

  it('dispose waits for a delivery that the timer started before', async () => {
    jest.useFakeTimers();
    const coalescer = new AgentReportCoalescer();
    let finish!: () => void;
    coalescer.hold(
      'a',
      report('done', () => new Promise<void>((resolve) => (finish = resolve))),
    );
    await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);

    let disposed = false;
    const disposal = coalescer.dispose().then(() => (disposed = true));
    await jest.advanceTimersByTimeAsync(1_000);
    expect(disposed).toBe(false);
    finish();
    await disposal;
    expect(disposed).toBe(true);
  });

  it('delivers a report at once when it arrives after dispose', async () => {
    const coalescer = new AgentReportCoalescer();
    await coalescer.dispose();
    const late = report('late');
    coalescer.hold('a', late);
    expect(late.deliverStandalone).toHaveBeenCalledTimes(1);
    await coalescer.dispose();
    expect(coalescer.pending('a')).toEqual([]);
  });

  it('gives a completion the reports of its own and of earlier turns only', async () => {
    const coalescer = new AgentReportCoalescer();
    const [one, two, three] = [1, 2, 3].map((turn) =>
      report(`turn ${turn}`, undefined, turn),
    );
    for (const held of [one, two, three]) coalescer.hold('a', held);
    const claim = await coalescer.claim('a', 2);
    expect(claim?.reports).toEqual([one, two]);
    claim?.accept();
    expect(await coalescer.claim('a', 2)).toBeUndefined();
    expect(coalescer.pending('a')).toEqual([three]);
    await coalescer.dispose();
  });

  it('keeps later reports back until the claim on the older ones is settled', async () => {
    jest.useFakeTimers();
    const coalescer = new AgentReportCoalescer(createLogger() as never);
    const order: string[] = [];
    const older = jest
      .fn()
      .mockRejectedValueOnce(new Error('storage-unavailable'))
      .mockImplementation(async () => void order.push('older'));
    const newer = jest.fn(async () => void order.push('newer'));
    coalescer.hold('a', report('older', older, 1));
    const claim = await coalescer.claim('a', 1);
    coalescer.hold('a', report('newer', newer, 2));

    await jest.advanceTimersByTimeAsync(2 * AGENT_REPORT_COALESCE_WINDOW_MS);
    expect(newer).not.toHaveBeenCalled();
    expect(await claim?.release()).toBe(0);
    await jest.advanceTimersByTimeAsync(HELD_REPORT_RETRY_DELAYS_MS[0] + 1);
    expect(order).toEqual(['older', 'newer']);
  });

  it('dispose waits for a completion that owns a report', async () => {
    const coalescer = new AgentReportCoalescer();
    const held = report('done');
    coalescer.hold('a', held);
    const claim = await coalescer.claim('a', 1);
    let disposed = false;
    const disposal = coalescer.dispose().then(() => (disposed = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(disposed).toBe(false);
    expect(await claim?.release()).toBe(1);
    await disposal;
    expect(held.deliverStandalone).toHaveBeenCalledTimes(1);
  });

  it('delivers the later reports after an older one is lost', async () => {
    jest.useFakeTimers();
    const coalescer = new AgentReportCoalescer(createLogger() as never);
    const newer = report('newer');
    coalescer.hold(
      'a',
      report('older', jest.fn().mockRejectedValue(new Error('refused'))),
    );
    coalescer.hold('a', newer);
    await jest.advanceTimersByTimeAsync(3_600_000);
    expect(newer.deliverStandalone).toHaveBeenCalledTimes(1);
    expect(coalescer.pending('a')).toEqual([]);
  });

  it('ends a permanent refusal at once with one log line', async () => {
    jest.useFakeTimers();
    const logger = createLogger();
    const coalescer = new AgentReportCoalescer(logger as never);
    const deliver = jest
      .fn()
      .mockRejectedValue(new PermanentReportRefusal('parent-session-deleted'));
    coalescer.hold('a', report('done', deliver));
    await jest.advanceTimersByTimeAsync(3_600_000);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('embeds inside one completion body', () => {
    expect(
      attachFinalReport(
        '</agent-lane-completed>',
        '<agent-report>Done</agent-report>',
      ),
    ).toContain('Closing report:\n<agent-report>Done</agent-report>');
  });

  it('adds a summary to the body only when it differs from the message', () => {
    expect(reportBody('Done', ' Done ')).toBe('Done');
    expect(reportBody('See result.md', 'Blocked')).toBe(
      'Blocked\n\nSee result.md',
    );
  });
});
