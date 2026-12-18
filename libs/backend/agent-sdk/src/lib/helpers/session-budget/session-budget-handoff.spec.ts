import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { MainThreadNoticeQueue } from '../main-thread-notice-queue';
import { SESSION_BUDGET_DEFAULT_CONFIG as config } from './session-budget-config.provider';
import type { SessionBudgetFigure } from './session-budget-stage';
import { handoffNotice, SessionBudgetHandoff } from './session-budget-handoff';

const figure: SessionBudgetFigure = {
  stage: 'handoff',
  measure: 'weighted-tokens',
  unit: 'tokens',
  used: 8_300_000,
  limit: 10_000_000,
  percent: 83,
  lowerBound: false,
  compactions: 0,
  revision: 1,
};

function setup() {
  const logger = createMockLogger() as unknown as Logger;
  const queue = new MainThreadNoticeQueue(logger);
  const route = new SessionBudgetHandoff('s', queue, logger);
  return { logger, queue, route };
}

describe('session budget handoff', () => {
  it('checks boundary eligibility without settling a pending attempt', () => {
    const { queue, route } = setup();
    expect(route.allowsBoundary(true)).toBe(false);
    route.consider('normal', figure, config);
    expect(route.allowsBoundary(true)).toBe(false);
    expect(queue.take('s')).toContain('/session-handoff');
    expect(route.settle()).toBe('delivered');
    expect(route.allowsBoundary(true)).toBe(false);
    const boundary = setup().route;
    boundary.canQueue('handoff', true);
    expect(boundary.allowsBoundary(true)).toBe(true);
    expect(boundary.allowsBoundary(false)).toBe(false);
  });

  it('keeps the boundary route when the queue would ignore an empty session id', () => {
    const { logger, queue } = setup();
    const route = new SessionBudgetHandoff('', queue, logger);
    route.consider('normal', figure, config);
    expect(route.settle()).toBe('boundary');
    expect(route.canQueue('handoff', true)).toBe(true);
  });

  it('includes spend, percent, units and one short instruction', () => {
    expect(handoffNotice(figure, 80)).toBe(
      'Estimated session spend reached 8.3M of 10M weighted tokens (83%). Finish your current step and run /session-handoff.',
    );
    expect(
      handoffNotice({ ...figure, measure: 'tokens', percent: 112 }, 80),
    ).toContain('raw tokens (112%)');
    expect(
      handoffNotice({ ...figure, measure: 'weighted-fallback' }, 80),
    ).toContain('weighted fallback tokens');
    expect(
      handoffNotice(
        {
          ...figure,
          measure: 'cost-lower-bound',
          lowerBound: true,
          used: 6,
          limit: 10,
          percent: 60,
          compactions: 3,
        },
        80,
      ),
    ).toContain('at least 6.00 of 10.00 USD (60%) after 3 compactions');
    expect(handoffNotice({ ...figure, percent: Infinity }, 80)).toBeNull();
  });

  it('waits for a measured figure and reserves only one attempt', () => {
    const { queue, route } = setup();
    route.consider('normal', { ...figure, used: null, percent: null }, config);
    expect(queue.take('s')).toBeUndefined();
    route.consider('handoff', figure, config);
    expect(queue.take('s')).toBe(handoffNotice(figure, 80));
    route.consider('normal', figure, config);
    expect(queue.take('s')).toBeUndefined();
    expect(route.settle()).toBe('delivered');
    expect(route.canQueue('limit', true)).toBe(false);
  });

  it.each(['overflow', 'clear', 'withdraw', 'post failure'])(
    'falls back after %s',
    (cause) => {
      const { queue, route } = setup();
      if (cause === 'post failure')
        jest.spyOn(queue, 'post').mockImplementationOnce(() => {
          throw new Error('post');
        });
      route.consider('normal', figure, config);
      if (cause === 'overflow') {
        for (let i = 0; i < 4; i++) queue.post('s', 'other');
      }
      if (cause === 'clear') queue.clear('s');
      expect(route.canQueue('handoff', true)).toBe(true);
      expect(route.settle()).toBe('boundary');
      expect(queue.take('s') ?? '').not.toContain('/session-handoff');
    },
  );

  it('suppresses duplicate requests if withdrawal fails', () => {
    const { queue, route } = setup();
    route.consider('normal', figure, config);
    jest.spyOn(queue, 'withdraw').mockImplementation(() => {
      throw new Error('withdraw');
    });
    expect(route.canQueue('limit', true)).toBe(false);
    expect(route.settle()).toBe('uncertain');
  });

  it('leaves the renderer eligible without a queue', () => {
    const route = new SessionBudgetHandoff('s', undefined, setup().logger);
    route.consider('normal', figure, config);
    expect(route.canQueue('handoff', true)).toBe(true);
  });
});
