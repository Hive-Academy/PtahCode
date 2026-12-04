import { reviewLaneStopResetAt } from './review-lane-selection';
import 'reflect-metadata';
import { container } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import { REVIEW_CORE_TOKENS } from '../../di/tokens';
import { REVIEW_LANE_TOKENS } from './review-lane-admission.service';
import { ReviewLaneAttempt } from './review-lane-attempt';
import { ReviewLaneSelectionService } from './review-lane-selection.service';

describe('ReviewLaneSelectionService', () => {
  const source = {
    list: jest.fn(async () => ({ lanes: [{ id: 'a', label: 'a', family: 'fa', limitState: 'confirmed-room' as const }], maxConcurrentAgents: 2 })),
    listModels: jest.fn(async () => ({})),
    modelBlocked: jest.fn(() => false),
  };
  const store = { get: jest.fn(async () => ({ pool: [], pins: {} })), update: jest.fn() };
  const clock = { now: () => 0, setTimeout: jest.fn(), clearTimeout: jest.fn() };

  it('resolves through its tokens and hands each attempt independent state', async () => {
    const child = container.createChildContainer();
    child.register(REVIEW_LANE_TOKENS.GATEWAY, { useValue: source });
    child.register(REVIEW_CORE_TOKENS.LANE_SETTINGS_STORE, { useValue: store });
    child.register(REVIEW_LANE_TOKENS.CLOCK, { useValue: clock });
    child.register(TOKENS.LOGGER, { useValue: { warn: jest.fn() } });
    const service = child.resolve(ReviewLaneSelectionService);
    const first = service.beginAttempt();
    const second = service.beginAttempt(new AbortController().signal);
    expect(first).toBeInstanceOf(ReviewLaneAttempt);
    expect(second).not.toBe(first);
    await first.choose({ kind: 'triage' });
    await first.choose({ kind: 'verifier' });
    await second.choose({ kind: 'triage' });
    expect(store.get).toHaveBeenCalledTimes(2);
    expect(source.list).toHaveBeenCalledTimes(3);
  });
  it('shares a known multi-day stop across attempts until its actual reset', async () => {
    let now = 0;
    const service = new ReviewLaneSelectionService(source, store, { ...clock, now: () => now }, { warn: jest.fn() });
    const reset = 3 * 24 * 60 * 60_000;
    service.beginAttempt().recordLaneStop('a', `status-failed: usage-limit (resets at ${new Date(reset).toISOString()})`);
    now = 2 * 24 * 60 * 60_000;
    expect((await service.beginAttempt().choose({ kind: 'triage' })).choice).toBeNull();
    now = reset;
    expect((await service.beginAttempt().choose({ kind: 'triage' })).choice?.lane.id).toBe('a');
  });

  it('uses an hour for a usage-limit stop with no reset', async () => {
    let now = 0;
    const service = new ReviewLaneSelectionService(source, store, { ...clock, now: () => now }, { warn: jest.fn() });
    service.beginAttempt().recordLaneStop('a', 'status-failed: usage-limit');
    now = 59 * 60_000;
    expect((await service.beginAttempt().choose({ kind: 'triage' })).choice).toBeNull();
    now = 60 * 60_000;
    expect((await service.beginAttempt().choose({ kind: 'triage' })).choice?.lane.id).toBe('a');
  });

});

it('caps distant resets while retaining five-day resets', () => {
  const now = 0;
  const day = 24 * 60 * 60_000;
  const reason = (days: number) => `status-failed: usage-limit (resets at ${new Date(days * day).toISOString()})`;
  expect(reviewLaneStopResetAt(reason(999), now)).toBe(8 * day);
  expect(reviewLaneStopResetAt(reason(5), now)).toBe(5 * day);
});
