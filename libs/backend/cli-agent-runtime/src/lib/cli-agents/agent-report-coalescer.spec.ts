import {
  AgentReportCoalescer,
  attachFinalReport,
  type HeldReport,
} from './agent-report-coalescer';

function report(message: string): HeldReport {
  return {
    message,
    envelopeBody: `<agent-report>${message}</agent-report>`,
    heldAt: Date.now(),
    deliverStandalone: jest.fn().mockResolvedValue(undefined),
    markEnqueued: jest.fn(),
  };
}

describe('AgentReportCoalescer', () => {
  afterEach(() => jest.useRealTimers());

  it('gives completion sole ownership and expiry cannot wake again', async () => {
    jest.useFakeTimers();
    const coalescer = new AgentReportCoalescer();
    const expire = jest.fn();
    const held = report('done');
    coalescer.hold('a', held, expire);
    expect(coalescer.take('a')).toBe(held);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(expire).not.toHaveBeenCalled();
  });

  it('expires a report and leaves no slot for completion', async () => {
    jest.useFakeTimers();
    const coalescer = new AgentReportCoalescer();
    const expire = jest.fn();
    coalescer.hold('a', report('done'), expire);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(expire).toHaveBeenCalledTimes(1);
    expect(coalescer.take('a')).toBeUndefined();
  });

  it('flushes held reports on dispose and awaits async expiry handlers without throwing', async () => {
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as never;
    const coalescer = new AgentReportCoalescer(logger);
    const settled: string[] = [];
    const expireOne = jest.fn(async () => {
      await Promise.resolve();
      settled.push('one');
    });
    const expireTwo = jest.fn(async () => {
      throw new Error('flush failed');
    });
    coalescer.hold('a', report('one'), expireOne);
    coalescer.hold('b', report('two'), expireTwo);
    await coalescer.dispose();
    expect(expireOne).toHaveBeenCalledTimes(1);
    expect(expireTwo).toHaveBeenCalledTimes(1);
    expect(settled).toEqual(['one']);
    expect(coalescer.take('a')).toBeUndefined();
    expect(coalescer.take('b')).toBeUndefined();
    expect((logger as { error: jest.Mock }).error).toHaveBeenCalledTimes(1);
  });

  it('embeds inside one completion body', () => {
    expect(
      attachFinalReport(
        '</agent-lane-completed>',
        '<agent-report>Done</agent-report>',
      ),
    ).toContain('Closing report:\n<agent-report>Done</agent-report>');
  });
});
