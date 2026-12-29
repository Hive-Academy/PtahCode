import { randomUUID } from 'node:crypto';
import { BotRunRepositoryError } from '@ptah-extension/persistence-sqlite';
import type { BotDefinitionV2 } from '@ptah-extension/shared';
import { BotRunRetentionParticipant } from './bot-run-retention';

function makeBot(): BotDefinitionV2 {
  return {
    schemaVersion: 2,
    id: randomUUID(),
    revision: 1,
    name: 'Helper',
    description: '',
    instructions: 'Help',
    scope: { kind: 'user' },
    runtime: { kind: 'default' },
    memoryScope: { kind: 'private' },
    skills: [],
    toolRequirements: { allow: [], deny: [] },
    triggers: [],
    approvalRules: { mode: 'ask' },
    enabled: true,
    createdAt: 1000,
    updatedAt: 1000,
    archivedAt: null,
    origin: { kind: 'manual' },
  };
}

describe('BotRunRetentionParticipant', () => {
  it('reports total run count and activeWork from active runs or rollovers', () => {
    const bot = makeBot();
    const participant = new BotRunRetentionParticipant({
      countRuns: () => ({ total: 4, active: 0, rollingOver: 0 }),
      purgeInTransaction: () => ({
        runsRemoved: 0,
        linksRemoved: 0,
        conversationsRemoved: 0,
      }),
    });
    expect(participant.ownsHistory).toBe(true);
    expect(participant.inspect(bot)).toEqual({
      memory: 0,
      history: 4,
      activeWork: false,
      supported: true,
    });

    const withActive = new BotRunRetentionParticipant({
      countRuns: () => ({ total: 2, active: 1, rollingOver: 0 }),
      purgeInTransaction: jest.fn(),
    });
    expect(withActive.inspect(bot).activeWork).toBe(true);

    const withRollover = new BotRunRetentionParticipant({
      countRuns: () => ({ total: 2, active: 0, rollingOver: 1 }),
      purgeInTransaction: jest.fn(),
    });
    expect(withRollover.inspect(bot).activeWork).toBe(true);
  });

  it('fails closed as unsupported when countRuns throws', () => {
    const participant = new BotRunRetentionParticipant({
      countRuns: () => {
        throw new Error('DB closed');
      },
      purgeInTransaction: jest.fn(),
    });
    expect(participant.inspect(makeBot())).toEqual({
      memory: 0,
      history: 0,
      activeWork: false,
      supported: false,
    });
  });

  it('maps in-transaction active-work errors to BOT_ACTIVE_WORK and returns runsRemoved', () => {
    const purgeInTransaction = jest
      .fn()
      .mockReturnValueOnce({
        runsRemoved: 3,
        linksRemoved: 1,
        conversationsRemoved: 1,
      })
      .mockImplementationOnce(() => {
        throw new BotRunRepositoryError('active-work', 'Active run started.');
      });
    const participant = new BotRunRetentionParticipant({
      countRuns: () => ({ total: 3, active: 0, rollingOver: 0 }),
      purgeInTransaction,
    });

    expect(
      participant.applyInTransaction('bot-1', {
        memory: 'keep',
        history: 'purge',
      }),
    ).toEqual({ memoryRemoved: 0, historyRemoved: 3 });

    expect(() =>
      participant.applyInTransaction('bot-1', {
        memory: 'keep',
        history: 'keep',
      }),
    ).toThrow(expect.objectContaining({ code: 'BOT_ACTIVE_WORK' }));
  });
});
