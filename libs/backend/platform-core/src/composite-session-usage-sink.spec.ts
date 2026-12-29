import { CompositeSessionUsageSink } from './composite-session-usage-sink';
import type {
  SessionUsageContribution,
  SessionUsageSink,
} from './interfaces/session-usage-sink.interface';

const event = {
  sessionId: 's', producer: 'sdk-owner', runId: 'r', turnId: '1', eventKey: 'r#1',
  parentSessionId: null, subagentId: null, providerId: null, occurredAtMs: 1,
  revision: 1, models: [], totalCostMicroUsd: null, totalCostAuthority: 'unpriced',
  pricingVersion: null,
} as SessionUsageContribution;

function sink(overrides: Partial<SessionUsageSink> = {}): jest.Mocked<Required<SessionUsageSink>> {
  return {
    recordFirstCall: jest.fn(),
    recordUsage: jest.fn().mockResolvedValue(undefined),
    readSessionUsage: jest.fn().mockResolvedValue(null),
    requestFinalization: jest.fn(),
    resumeSession: jest.fn(),
    setLiveSessionIdsProvider: jest.fn(),
    flush: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as jest.Mocked<Required<SessionUsageSink>>;
}

describe('CompositeSessionUsageSink', () => {
  const logger = { warn: jest.fn() };
  beforeEach(() => logger.warn.mockClear());

  it('keeps first calls primary-only and silently tolerates missing or failing writers', async () => {
    const primary = sink();
    const ledger = sink();
    const composite = new CompositeSessionUsageSink(primary, [ledger], logger);
    const sample = {} as Parameters<typeof composite.recordFirstCall>[0];
    primary.recordFirstCall.mockImplementationOnce(() => { throw new Error('private'); })
      .mockRejectedValueOnce(new Error('private'));
    await composite.recordFirstCall(sample);
    await composite.recordFirstCall(sample);
    await composite.recordFirstCall(sample);
    await new CompositeSessionUsageSink(sink({ recordFirstCall: undefined }), [ledger], logger).recordFirstCall(sample);
    expect(primary.recordFirstCall).toHaveBeenCalledTimes(3);
    expect(primary.recordFirstCall).toHaveBeenCalledWith(sample);
    expect(ledger.recordFirstCall).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('fans recordUsage out to every wrapped sink', async () => {
    const primary = sink();
    const ledger = sink();
    await new CompositeSessionUsageSink(primary, [ledger], logger).recordUsage(event);
    expect(primary.recordUsage).toHaveBeenCalledWith(event);
    expect(ledger.recordUsage).toHaveBeenCalledWith(event);
  });

  it('isolates a secondary that throws or rejects from the primary and the caller', async () => {
    const primary = sink();
    const throwing = sink({ recordUsage: jest.fn(() => { throw new Error('sync'); }) });
    const rejecting = sink({ recordUsage: jest.fn().mockRejectedValue(new Error('async')) });
    const last = sink();
    const composite = new CompositeSessionUsageSink(primary, [throwing, rejecting, last], logger);
    await expect(composite.recordUsage(event)).resolves.toBeUndefined();
    await composite.flush();
    expect(primary.recordUsage).toHaveBeenCalledTimes(1);
    expect(last.recordUsage).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('keeps the primary rejection for the caller and still reaches the secondaries', async () => {
    const failure = new Error('sqlite');
    const primary = sink({ recordUsage: jest.fn(() => { throw failure; }) });
    const ledger = sink();
    const composite = new CompositeSessionUsageSink(primary, [ledger], logger);
    await expect(composite.recordUsage(event)).rejects.toBe(failure);
    expect(ledger.recordUsage).toHaveBeenCalledWith(event);
  });

  it('answers reads from the primary and drains every sink on flush', async () => {
    const totals = { events: 1, maxRevision: 1, durationMs: 0, models: [] };
    const primary = sink({ readSessionUsage: jest.fn().mockResolvedValue(totals) });
    const ledger = sink({ flush: jest.fn().mockRejectedValue(new Error('disk')) });
    const composite = new CompositeSessionUsageSink(primary, [ledger], logger);
    await expect(composite.readSessionUsage('s', 'sdk-owner')).resolves.toBe(totals);
    await expect(composite.flush()).resolves.toBeUndefined();
    expect(primary.flush).toHaveBeenCalled();
    expect(ledger.flush).toHaveBeenCalled();
    const provider = () => ['s'];
    composite.setLiveSessionIdsProvider(provider);
    await composite.requestFinalization('s');
    await composite.resumeSession('s');
    for (const target of [primary, ledger]) {
      expect(target.setLiveSessionIdsProvider).toHaveBeenCalledWith(provider);
      expect(target.requestFinalization).toHaveBeenCalledWith('s');
      expect(target.resumeSession).toHaveBeenCalledWith('s');
    }
  });

  it('skips sinks without optional methods', async () => {
    const primary: SessionUsageSink = { recordUsage: jest.fn() };
    const composite = new CompositeSessionUsageSink(primary, [{ recordUsage: jest.fn() }], logger);
    await expect(composite.readSessionUsage('s', 'sdk-owner')).resolves.toBeNull();
    await expect(composite.flush()).resolves.toBeUndefined();
    await expect(composite.requestFinalization('s')).resolves.toBeUndefined();
  });
});
